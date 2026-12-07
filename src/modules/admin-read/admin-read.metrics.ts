import { Prisma } from '../../generated/prisma/client.js';
import { dbCall, type Db } from '../../db/prisma.js';
import {
  adoptionSeries,
  growthSeries,
  monthKeys,
  percentChange,
  round1,
  type AnalyticsView,
  type GrowthDay,
} from './admin-read.analytics.js';

const DAY_MS = 86_400_000;

function count(value: number | bigint | null | undefined): number {
  return value == null ? 0 : Number(value);
}

function nullableNumber(value: unknown): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function countsToMap(rows: Array<{ month: string; total: number | bigint }>): Map<string, number> {
  return new Map(rows.map((row) => [row.month, count(row.total)]));
}

interface DayRow {
  day: string;
  new_users: number | bigint;
  returning_users: number | bigint;
  new_sessions: number | bigint;
  returning_sessions: number | bigint;
  lookups: number | bigint;
  follows: number | bigint;
}

interface WindowRow {
  sessions: number | bigint;
  users: number | bigint;
  lookups: number | bigint;
  actions: number | bigint;
}

interface CorrectionRow {
  open: number | bigint;
  progress: number | bigint;
  risk: number | bigint;
  over: number | bigint;
  avg_days: unknown;
  prev_avg: unknown;
}

interface MapRow {
  coverage: number | bigint;
  health: number | bigint;
  usage: number | bigint;
  scale: number | bigint;
  adoption: number | bigint;
}

function currentPredicate(now: Date): Prisma.Sql {
  return Prisma.sql`(
    o.freshness_override::text <> 'FORCE_OUTDATED'
    AND NOT (
      o.freshness_override::text = 'NONE'
      AND o.last_updated_at < ${now}::timestamptz - (s.freshness_days * INTERVAL '1 day')
    )
  )`;
}

export async function loadAnalytics(db: Db, now: Date, days: number): Promise<AnalyticsView> {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const growthStart = new Date(end - (days - 1) * DAY_MS);
  const currentStart = new Date(now.getTime() - days * DAY_MS);
  const previousStart = new Date(now.getTime() - days * 2 * DAY_MS);
  const keys = monthKeys(now);
  const first = keys[0] ?? '1970-01';
  const [yearText, monthText] = first.split('-');
  const adoptionStart = new Date(Date.UTC(Number(yearText), Number(monthText) - 1, 1));
  const growthEnd = new Date(end);

  const [dayRows, currentWindow, previousWindow, createdRows, activatedRows, corrections, map] = await dbCall(() =>
    Promise.all([
      db.$queryRaw<DayRow[]>`
        WITH days AS (
          SELECT generate_series(
            (${growthStart}::timestamptz AT TIME ZONE 'UTC')::date,
            (${growthEnd}::timestamptz AT TIME ZONE 'UTC')::date,
            interval '1 day'
          )::date AS day
        )
        SELECT
          to_char(d.day, 'YYYY-MM-DD') AS day,
          (
            SELECT count(*)::int FROM users u
            WHERE u.status::text <> 'DELETED' AND (u.created_at AT TIME ZONE 'UTC')::date = d.day
          ) AS new_users,
          (
            SELECT count(DISTINCT s.user_id)::int
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE u.status::text <> 'DELETED'
              AND (s.created_at AT TIME ZONE 'UTC')::date = d.day
              AND (u.created_at AT TIME ZONE 'UTC')::date < d.day
          ) AS returning_users,
          (
            SELECT count(*)::int FROM user_sessions s
            WHERE (s.created_at AT TIME ZONE 'UTC')::date = d.day
              AND NOT EXISTS (
                SELECT 1 FROM user_sessions earlier
                WHERE earlier.user_id = s.user_id
                  AND (earlier.created_at AT TIME ZONE 'UTC')::date < d.day
              )
          ) AS new_sessions,
          (
            SELECT count(*)::int FROM user_sessions s
            WHERE (s.created_at AT TIME ZONE 'UTC')::date = d.day
              AND EXISTS (
                SELECT 1 FROM user_sessions earlier
                WHERE earlier.user_id = s.user_id
                  AND (earlier.created_at AT TIME ZONE 'UTC')::date < d.day
              )
          ) AS returning_sessions,
          (
            SELECT count(*)::int FROM lookups l
            WHERE (l.created_at AT TIME ZONE 'UTC')::date = d.day
          ) AS lookups,
          (
            SELECT count(*)::int FROM follows f
            WHERE (f.created_at AT TIME ZONE 'UTC')::date = d.day
          ) AS follows
        FROM days d
        ORDER BY d.day
      `,
      windowCounts(db, currentStart, now),
      windowCounts(db, previousStart, currentStart),
      db.$queryRaw<Array<{ month: string; total: number | bigint }>>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*)::int AS total
        FROM users
        WHERE status::text <> 'DELETED' AND created_at >= ${adoptionStart}::timestamptz
        GROUP BY 1
      `,
      db.$queryRaw<Array<{ month: string; total: number | bigint }>>`
        SELECT month, count(DISTINCT user_id)::int AS total
        FROM (
          SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month
          FROM follows
          WHERE created_at >= ${adoptionStart}::timestamptz
          UNION ALL
          SELECT user_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month
          FROM saved_locations
          WHERE created_at >= ${adoptionStart}::timestamptz
        ) activity
        GROUP BY month
      `,
      db.$queryRaw<CorrectionRow[]>`
        SELECT
          count(*) FILTER (
            WHERE status::text = 'SUBMITTED' AND created_at >= ${now}::timestamptz - interval '7 days'
          )::int AS open,
          count(*) FILTER (WHERE status::text = 'IN_REVIEW')::int AS progress,
          count(*) FILTER (
            WHERE status::text = 'SUBMITTED'
              AND created_at < ${now}::timestamptz - interval '7 days'
              AND created_at >= ${now}::timestamptz - interval '14 days'
          )::int AS risk,
          count(*) FILTER (
            WHERE status::text = 'SUBMITTED' AND created_at < ${now}::timestamptz - interval '14 days'
          )::int AS over,
          (
            SELECT avg(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 86400)
            FROM corrections
            WHERE status::text IN ('APPLIED', 'DISMISSED')
              AND resolved_at IS NOT NULL
              AND resolved_at >= ${currentStart}::timestamptz
              AND resolved_at < ${now}::timestamptz
          ) AS avg_days,
          (
            SELECT avg(EXTRACT(EPOCH FROM (resolved_at - created_at)) / 86400)
            FROM corrections
            WHERE status::text IN ('APPLIED', 'DISMISSED')
              AND resolved_at IS NOT NULL
              AND resolved_at >= ${previousStart}::timestamptz
              AND resolved_at < ${currentStart}::timestamptz
          ) AS prev_avg
        FROM corrections
      `,
      db.$queryRaw<MapRow[]>`
        SELECT
          (
            SELECT count(*)::int FROM jurisdictions j
            WHERE j.status::text = 'ACTIVE'
              AND j.boundary IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM offices o
                WHERE o.jurisdiction_id = j.id AND o.status::text = 'ACTIVE'
              )
          ) AS coverage,
          (
            (SELECT count(*)::int FROM offices o JOIN sources s ON s.id = o.source_id WHERE o.status::text = 'ACTIVE' AND ${currentPredicate(now)})
            + (SELECT count(*)::int FROM officials o JOIN sources s ON s.id = o.source_id WHERE o.status::text = 'ACTIVE' AND ${currentPredicate(now)})
            + (SELECT count(*)::int FROM jurisdictions o JOIN sources s ON s.id = o.source_id WHERE o.status::text = 'ACTIVE' AND ${currentPredicate(now)})
          ) AS health,
          (
            SELECT count(*)::int FROM lookups
            WHERE created_at >= ${currentStart}::timestamptz AND created_at < ${now}::timestamptz
          ) AS usage,
          (
            (SELECT count(*)::int FROM offices WHERE status::text = 'ACTIVE')
            + (SELECT count(*)::int FROM officials WHERE status::text = 'ACTIVE')
            + (SELECT count(*)::int FROM jurisdictions WHERE status::text = 'ACTIVE')
            + (SELECT count(*)::int FROM services WHERE status::text = 'ACTIVE')
          ) AS scale,
          (
            SELECT count(*)::int FROM (
              SELECT user_id FROM follows
              UNION
              SELECT user_id FROM saved_locations
            ) people
          ) AS adoption
      `,
    ]),
  );

  const growthDays: GrowthDay[] = dayRows.map((row) => ({
    day: row.day,
    newUsers: count(row.new_users),
    returningUsers: count(row.returning_users),
    newSessions: count(row.new_sessions),
    returningSessions: count(row.returning_sessions),
    lookups: count(row.lookups),
    follows: count(row.follows),
  }));
  const pipeline = corrections[0];
  const avgDays = round1(nullableNumber(pipeline?.avg_days));
  const previousAvg = round1(nullableNumber(pipeline?.prev_avg));
  const totals = map[0];
  return {
    growth: growthSeries(growthDays, now, days),
    activity: {
      sessions: count(currentWindow.sessions),
      activeUsers: count(currentWindow.users),
      cardViews: count(currentWindow.lookups),
      actions: count(currentWindow.actions),
      changePercent: percentChange(count(currentWindow.actions), count(previousWindow.actions)),
    },
    adoption: adoptionSeries(keys, countsToMap(createdRows), countsToMap(activatedRows)),
    corrections: {
      open: count(pipeline?.open),
      progress: count(pipeline?.progress),
      risk: count(pipeline?.risk),
      over: count(pipeline?.over),
      avgDays,
      deltaDays: avgDays != null && previousAvg != null ? round1(avgDays - previousAvg) : null,
    },
    map: {
      coverage: count(totals?.coverage),
      health: count(totals?.health),
      usage: count(totals?.usage),
      scale: count(totals?.scale),
      adoption: count(totals?.adoption),
    },
  };
}

function windowCounts(db: Db, start: Date, end: Date): Promise<WindowRow> {
  return db.$queryRaw<WindowRow[]>`
    SELECT
      (SELECT count(*)::int FROM user_sessions WHERE created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz) AS sessions,
      (SELECT count(DISTINCT user_id)::int FROM user_sessions WHERE created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz) AS users,
      (SELECT count(*)::int FROM lookups WHERE created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz) AS lookups,
      (
        (SELECT count(*)::int FROM follows WHERE created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz)
        + (SELECT count(*)::int FROM corrections WHERE created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz)
      ) AS actions
  `.then((rows) => rows[0] ?? { sessions: 0, users: 0, lookups: 0, actions: 0 });
}
