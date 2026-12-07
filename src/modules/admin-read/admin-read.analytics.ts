const DAY_MS = 86_400_000;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;

export interface GrowthDay {
  day: string;
  newUsers: number;
  returningUsers: number;
  newSessions: number;
  returningSessions: number;
  lookups: number;
  follows: number;
}

export interface GrowthPoint {
  label: string;
  users: number;
  returningUsers: number;
  sessions: number;
  returningSessions: number;
  engagement: number;
  returningEngagement: number;
}

export interface ActivitySnapshot {
  sessions: number;
  activeUsers: number;
  cardViews: number;
  actions: number;
  changePercent: number | null;
}

export interface AdoptionPoint {
  label: string;
  created: number;
  activated: number;
}

export interface CorrectionPipeline {
  open: number;
  progress: number;
  risk: number;
  over: number;
  avgDays: number | null;
  deltaDays: number | null;
}

export interface MapMetrics {
  coverage: number;
  health: number;
  usage: number;
  scale: number;
  adoption: number;
}

export interface AnalyticsView {
  growth: GrowthPoint[];
  activity: ActivitySnapshot;
  adoption: AdoptionPoint[];
  corrections: CorrectionPipeline;
  map: MapMetrics;
}

export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function round1(value: number | null): number | null {
  if (value == null || Number.isNaN(value)) return null;
  return Math.round(value * 10) / 10;
}

/** Equal buckets covering `days` UTC days ending today. Seven days stay daily; longer ranges use eight buckets. */
export function growthSeries(rows: GrowthDay[], now: Date, days: number): GrowthPoint[] {
  const bucketCount = days < 8 ? days : 8;
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + DAY_MS;
  const start = end - days * DAY_MS;
  const span = (days * DAY_MS) / bucketCount;
  return Array.from({ length: bucketCount }, (_, index) => {
    const from = start + index * span;
    const slice = rows.filter((row) => {
      const day = Date.parse(`${row.day}T00:00:00.000Z`);
      return day >= from && day < from + span;
    });
    const sum = (key: keyof Omit<GrowthDay, 'day'>) => slice.reduce((total, row) => total + row[key], 0);
    const sessions = sum('newSessions') + sum('returningSessions');
    const label = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(from));
    return {
      label,
      users: sum('newUsers'),
      returningUsers: sum('returningUsers'),
      sessions: sum('newSessions'),
      returningSessions: sum('returningSessions'),
      engagement: sessions === 0 ? 0 : Math.min(100, Math.round((sum('lookups') / sessions) * 100)),
      returningEngagement: sessions === 0 ? 0 : Math.min(100, Math.round((sum('follows') / sessions) * 100)),
    };
  });
}

/** Six month keys ending with `now`, oldest first, as `YYYY-MM`. */
export function monthKeys(now: Date): string[] {
  const keys: string[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    keys.push(`${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return keys;
}

export function adoptionSeries(keys: string[], created: Map<string, number>, activated: Map<string, number>): AdoptionPoint[] {
  return keys.map((key) => {
    const monthIndex = Number(key.slice(5)) - 1;
    return {
      label: MONTHS[monthIndex] ?? key,
      created: created.get(key) ?? 0,
      activated: activated.get(key) ?? 0,
    };
  });
}

export function emptyAnalytics(now: Date): AnalyticsView {
  return {
    growth: growthSeries([], now, 30),
    activity: { sessions: 0, activeUsers: 0, cardViews: 0, actions: 0, changePercent: null },
    adoption: adoptionSeries(monthKeys(now), new Map(), new Map()),
    corrections: { open: 0, progress: 0, risk: 0, over: 0, avgDays: null, deltaDays: null },
    map: { coverage: 0, health: 0, usage: 0, scale: 0, adoption: 0 },
  };
}
