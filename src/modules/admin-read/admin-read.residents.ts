import { dbCall, type Db } from '../../db/prisma.js';
import type { CardLevel } from './admin-read.cards.js';

export type ResidentAccountStatus = 'ACTIVE' | 'PENDING_DELETION';

export interface CivicCardResident {
  id: string;
  lookupId: string;
  displayName: string;
  email: string;
  status: ResidentAccountStatus;
  registeredAt: Date;
  level: CardLevel | null;
}

interface ResidentSqlRow {
  found: boolean;
  id: string | null;
  lookup_id: string | null;
  display_name: string | null;
  email: string | null;
  status: string | null;
  registered_at: Date | null;
  level: string | null;
}

const LEVELS = new Set<CardLevel>(['FEDERAL', 'STATE', 'COUNTY', 'MUNICIPAL', 'EDUCATION', 'SPECIAL']);

function levelOf(value: string | null): CardLevel | null {
  return value && LEVELS.has(value as CardLevel) ? (value as CardLevel) : null;
}

function statusOf(value: string | null): ResidentAccountStatus | null {
  if (value === 'ACTIVE' || value === 'PENDING_DELETION') return value;
  return null;
}

/** Registered accounts whose lookup overlaps the card's jurisdictions. No street and no lookup label. */
export async function listCivicCardResidents(
  db: Db,
  cardId: string,
): Promise<CivicCardResident[] | null> {
  const rows = await dbCall(() =>
    db.$queryRaw<ResidentSqlRow[]>`
      WITH card AS (
        SELECT id, jurisdiction_ids
        FROM lookups
        WHERE id = ${cardId}::uuid
      )
      SELECT
        true AS found,
        u.id::text AS id,
        picked.lookup_id::text AS lookup_id,
        u.display_name,
        u.email::text AS email,
        u.status::text AS status,
        u.created_at AS registered_at,
        picked.level
      FROM card
      LEFT JOIN LATERAL (
        SELECT DISTINCT ON (l.user_id)
          l.user_id,
          l.id AS lookup_id,
          (
            SELECT j.level::text
            FROM jurisdictions j
            WHERE j.id = ANY(l.jurisdiction_ids)
              AND j.id = ANY(card.jurisdiction_ids)
            ORDER BY CASE j.level::text
              WHEN 'MUNICIPAL' THEN 0
              WHEN 'COUNTY' THEN 1
              WHEN 'EDUCATION' THEN 2
              WHEN 'SPECIAL' THEN 3
              WHEN 'STATE' THEN 4
              ELSE 5
            END, j.name
            LIMIT 1
          ) AS level
        FROM lookups l
        WHERE l.user_id IS NOT NULL
          AND l.jurisdiction_ids && card.jurisdiction_ids
        ORDER BY l.user_id, l.created_at DESC
      ) picked ON true
      LEFT JOIN users u ON u.id = picked.user_id AND u.status::text <> 'DELETED'
      ORDER BY u.created_at DESC NULLS LAST, u.id
    `,
  );
  if (rows.length === 0) return null;
  if (!rows[0]?.found) return null;
  const residents: CivicCardResident[] = [];
  for (const row of rows) {
    const status = statusOf(row.status);
    if (!row.id || !row.lookup_id || !row.display_name || !row.email || !status || !row.registered_at) {
      continue;
    }
    residents.push({
      id: row.id,
      lookupId: row.lookup_id,
      displayName: row.display_name,
      email: row.email,
      status,
      registeredAt: row.registered_at,
      level: levelOf(row.level),
    });
  }
  return residents;
}
