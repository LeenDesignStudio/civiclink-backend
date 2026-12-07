import { Prisma } from '../../generated/prisma/client.js';
import { dbCall, type Db } from '../../db/prisma.js';
import type { Coverage, Freshness } from '../civic/civic.dto.js';

export type CardLevel = 'FEDERAL' | 'STATE' | 'COUNTY' | 'MUNICIPAL' | 'EDUCATION' | 'SPECIAL';
export type CardStatus = 'OPEN' | 'EXPIRED';

export interface CivicCardOffice {
  id: string;
  name: string;
  holder: string | null;
  level: CardLevel;
  jurisdiction: string | null;
  officialId: string | null;
  party: string | null;
  photoUrl: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
}

export interface CivicCardRow {
  id: string;
  createdAt: Date;
  place: string;
  state: string | null;
  level: CardLevel | null;
  officeCount: number;
  vacantOffices: number;
  services: number;
  freshness: Freshness;
  coverage: Coverage;
  status: CardStatus;
}

export interface CivicCardDetail extends CivicCardRow {
  offices: CivicCardOffice[];
}

export interface CivicCardTiles {
  total: number;
  covered: number;
  partial: number;
  outdated: number;
}

export interface CivicCardQuery {
  limit: number;
  now: Date;
  cursor?: { createdAt: Date; id: string };
  q?: string;
  level?: CardLevel;
  status?: CardStatus;
  coverage?: Coverage;
}

const LEVEL_RANK = Prisma.sql`CASE j.level::text
  WHEN 'MUNICIPAL' THEN 0
  WHEN 'COUNTY' THEN 1
  WHEN 'EDUCATION' THEN 2
  WHEN 'SPECIAL' THEN 3
  WHEN 'STATE' THEN 4
  ELSE 5
END`;

interface CardSqlRow {
  id: string;
  opened_at: Date;
  place: string;
  level: CardLevel | null;
  offices: number | bigint;
  vacant: number | bigint;
  services: number | bigint;
  freshness: Freshness;
  coverage: Coverage;
  status: CardStatus;
  state?: string | null;
  office_rows?: unknown;
}

function count(value: number | bigint | null | undefined): number {
  return value == null ? 0 : Number(value);
}

function projection(now: Date, where: Prisma.Sql, withOffices: boolean): Prisma.Sql {
  const extra = withOffices
    ? Prisma.sql`,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', o.id,
          'name', o.name,
          'level', j.level,
          'jurisdiction', j.name,
          'holder', person.full_name,
          'officialId', person.id,
          'party', person.party,
          'photoUrl', person.photo_url,
          'website', COALESCE(person.website, o.website),
          'phone', COALESCE(o.phone, addr.phone),
          'email', o.email::text,
          'address', addr.line
        ) ORDER BY o.name, o.id)
        FROM offices o
        JOIN jurisdictions j ON j.id = o.jurisdiction_id
        LEFT JOIN LATERAL (
          SELECT p.id::text AS id, p.full_name, p.party, p.photo_url, p.website
          FROM office_terms t
          JOIN officials p ON p.id = t.official_id
          WHERE t.office_id = o.id AND t.is_current AND o.holder_unknown = false
          ORDER BY t.created_at DESC
          LIMIT 1
        ) person ON true
        LEFT JOIN LATERAL (
          SELECT
            concat_ws(', ', NULLIF(a.street, ''), NULLIF(a.city, ''), NULLIF(btrim(a.state || ' ' || a.zip), '')) AS line,
            a.phone
          FROM office_addresses a
          WHERE a.office_id = o.id
          ORDER BY a.sort_order ASC, a.created_at ASC
          LIMIT 1
        ) addr ON true
        WHERE o.status::text = 'ACTIVE' AND o.jurisdiction_id = ANY(l.jurisdiction_ids)
      ), '[]'::json) AS office_rows`
    : Prisma.sql``;
  return Prisma.sql`
    SELECT
      l.id AS id,
      l.created_at AS opened_at,
      COALESCE(place.names, 'Matched place') AS place,
      (
        SELECT j.state
        FROM jurisdictions j
        WHERE j.id = ANY(l.jurisdiction_ids)
        ORDER BY ${LEVEL_RANK}, j.name
        LIMIT 1
      ) AS state,
      place.level,
      COALESCE(stats.offices, 0) AS offices,
      COALESCE(stats.vacant, 0) AS vacant,
      (
        SELECT count(DISTINCT sl.service_id)::int
        FROM service_links sl
        LEFT JOIN offices so ON so.id = sl.office_id
        WHERE sl.jurisdiction_id = ANY(l.jurisdiction_ids)
           OR (so.status::text = 'ACTIVE' AND so.jurisdiction_id = ANY(l.jurisdiction_ids))
      ) AS services,
      CASE WHEN COALESCE(stats.outdated, false) THEN 'MAY_BE_OUTDATED' ELSE 'CURRENT' END AS freshness,
      CASE
        WHEN COALESCE(stats.offices, 0) = 0 THEN 'NONE'
        WHEN COALESCE(stats.vacant, 0) > 0 OR COALESCE(cardinality(l.partial_levels), 0) > 0 THEN 'PARTIAL'
        ELSE 'COVERED'
      END AS coverage,
      CASE
        WHEN l.expires_at IS NULL OR l.expires_at > ${now}::timestamptz THEN 'OPEN'
        ELSE 'EXPIRED'
      END AS status
      ${extra}
    FROM lookups l
    LEFT JOIN LATERAL (
      SELECT
        string_agg(j.name, ', ' ORDER BY j.name) AS names,
        (array_agg(j.level::text ORDER BY ${LEVEL_RANK}, j.name))[1] AS level
      FROM jurisdictions j
      WHERE j.id = ANY(l.jurisdiction_ids)
    ) place ON true
    LEFT JOIN LATERAL (
      SELECT
        count(*)::int AS offices,
        count(*) FILTER (
          WHERE o.holder_unknown OR NOT EXISTS (
            SELECT 1 FROM office_terms t WHERE t.office_id = o.id AND t.is_current
          )
        )::int AS vacant,
        COALESCE(bool_or(
          o.freshness_override::text = 'FORCE_OUTDATED'
          OR (
            o.freshness_override::text = 'NONE'
            AND o.last_updated_at < ${now}::timestamptz - (src.freshness_days * INTERVAL '1 day')
          )
        ), false) AS outdated
      FROM offices o
      JOIN sources src ON src.id = o.source_id
      WHERE o.status::text = 'ACTIVE' AND o.jurisdiction_id = ANY(l.jurisdiction_ids)
    ) stats ON true
    WHERE ${where}
  `;
}

function listWhere(input: CivicCardQuery): Prisma.Sql {
  if (!input.q) return Prisma.sql`TRUE`;
  return Prisma.sql`EXISTS (
    SELECT 1 FROM jurisdictions jq
    WHERE jq.id = ANY(l.jurisdiction_ids) AND jq.name ILIKE ${input.q} ESCAPE '\\'
  )`;
}

function outerWhere(input: CivicCardQuery, withCursor: boolean): Prisma.Sql {
  const parts: Prisma.Sql[] = [Prisma.sql`TRUE`];
  if (input.level) parts.push(Prisma.sql`level = ${input.level}`);
  if (input.status) parts.push(Prisma.sql`status = ${input.status}`);
  if (input.coverage) parts.push(Prisma.sql`coverage = ${input.coverage}`);
  if (withCursor && input.cursor) {
    parts.push(Prisma.sql`(opened_at, id) < (${input.cursor.createdAt}::timestamptz, ${input.cursor.id}::uuid)`);
  }
  return Prisma.join(parts, ' AND ');
}

function toRow(row: CardSqlRow): CivicCardRow {
  return {
    id: row.id,
    createdAt: row.opened_at,
    place: row.place,
    state: row.state ?? null,
    level: row.level,
    officeCount: count(row.offices),
    vacantOffices: count(row.vacant),
    services: count(row.services),
    freshness: row.freshness,
    coverage: row.coverage,
    status: row.status,
  };
}

function toOffices(value: unknown): CivicCardOffice[] {
  const parsed = typeof value === 'string' ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const office = item as Record<string, unknown>;
    if (typeof office.id !== 'string' || typeof office.name !== 'string' || typeof office.level !== 'string') return [];
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);
    return [
      {
        id: office.id,
        name: office.name,
        holder: text(office.holder),
        level: office.level as CardLevel,
        jurisdiction: text(office.jurisdiction),
        officialId: text(office.officialId),
        party: text(office.party),
        photoUrl: text(office.photoUrl),
        website: text(office.website),
        phone: text(office.phone),
        email: text(office.email),
        address: text(office.address),
      },
    ];
  });
}

export async function listCivicCards(db: Db, input: CivicCardQuery): Promise<{ rows: CivicCardRow[]; total: number }> {
  const [rows, totals] = await dbCall(() =>
    Promise.all([
      db.$queryRaw<CardSqlRow[]>`
        SELECT * FROM (${projection(input.now, listWhere(input), false)}) cards
        WHERE ${outerWhere(input, true)}
        ORDER BY opened_at DESC, id DESC
        LIMIT ${input.limit}
      `,
      db.$queryRaw<Array<{ total: number | bigint }>>`
        SELECT count(*)::int AS total
        FROM (${projection(input.now, listWhere(input), false)}) cards
        WHERE ${outerWhere(input, false)}
      `,
    ]),
  );
  return { rows: rows.map(toRow), total: count(totals[0]?.total) };
}

export async function readCivicCard(db: Db, id: string, now: Date): Promise<CivicCardDetail | null> {
  const rows = await dbCall(() =>
    db.$queryRaw<CardSqlRow[]>`
      SELECT * FROM (${projection(now, Prisma.sql`l.id = ${id}::uuid`, true)}) cards
      LIMIT 1
    `,
  );
  const row = rows[0];
  if (!row) return null;
  return { ...toRow(row), offices: toOffices(row.office_rows) };
}

export async function countCivicCardTiles(db: Db, now: Date): Promise<CivicCardTiles> {
  const rows = await dbCall(() =>
    db.$queryRaw<Array<{ total: number | bigint; covered: number | bigint; partial: number | bigint; outdated: number | bigint }>>`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE coverage = 'COVERED')::int AS covered,
        count(*) FILTER (WHERE coverage IN ('PARTIAL', 'NONE'))::int AS partial,
        count(*) FILTER (WHERE freshness = 'MAY_BE_OUTDATED')::int AS outdated
      FROM (${projection(now, Prisma.sql`TRUE`, false)}) cards
    `,
  );
  const row = rows[0];
  return {
    total: count(row?.total),
    covered: count(row?.covered),
    partial: count(row?.partial),
    outdated: count(row?.outdated),
  };
}
