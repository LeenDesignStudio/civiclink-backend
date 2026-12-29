import { dbCall, type Db } from '../../db/prisma.js';
import { GOV_LEVELS, type GovLevel } from '../civic/civic.dto.js';

export interface LevelCount {
  level: GovLevel;
  count: number;
}

export interface LevelCounts {
  jurisdictions: LevelCount[];
  offices: LevelCount[];
  officials: LevelCount[];
}

interface LevelRow {
  level: string;
  /** COUNT(*) from raw SQL arrives as a bigint. */
  count: number | bigint;
}

const LEVELS = new Set<string>(GOV_LEVELS);

function counts(rows: LevelRow[]): LevelCount[] {
  return rows.flatMap((row) => {
    if (!LEVELS.has(row.level)) return [];
    return [{ level: row.level as GovLevel, count: Number(row.count) }];
  });
}

/** Full counts by government level. One row per level that has records. */
export async function countByLevel(db: Db): Promise<LevelCounts> {
  const [jurisdictions, offices, officials] = await Promise.all([
    dbCall(() =>
      db.$queryRaw<LevelRow[]>`
        SELECT level::text AS level, COUNT(*)::int AS count
        FROM jurisdictions
        GROUP BY level
      `,
    ),
    dbCall(() =>
      db.$queryRaw<LevelRow[]>`
        SELECT j.level::text AS level, COUNT(*)::int AS count
        FROM offices o
        JOIN jurisdictions j ON j.id = o.jurisdiction_id
        GROUP BY j.level
      `,
    ),
    dbCall(() =>
      db.$queryRaw<LevelRow[]>`
        SELECT j.level::text AS level, COUNT(DISTINCT t.official_id)::int AS count
        FROM office_terms t
        JOIN offices o ON o.id = t.office_id
        JOIN jurisdictions j ON j.id = o.jurisdiction_id
        WHERE t.is_current = true
        GROUP BY j.level
      `,
    ),
  ]);
  return {
    jurisdictions: counts(jurisdictions),
    offices: counts(offices),
    officials: counts(officials),
  };
}
