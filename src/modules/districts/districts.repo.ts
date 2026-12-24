import { Prisma } from '../../generated/prisma/client.js';
import type { Db } from '../../db/prisma.js';
import type { JurisdictionType } from '../civic/civic.dto.js';
import { tigerLayerPlan } from '../pipeline/tiger.js';
import {
  displayCode,
  kindLabel,
  legislativeDistrict,
  levelLabel,
  officialName,
} from './district-labels.js';
import type { ElectionAuthorityDto, FollowedDistrict, PlaceDetails } from './districts.dto.js';

interface DetailRow {
  id: string;
  type: JurisdictionType;
  name: string;
  state: string | null;
  geoid: string | null;
  district_code: string | null;
  official_name: string | null;
  display_code: string | null;
  kind_label: string | null;
  website: string | null;
  parent_name: string | null;
  has_boundary: boolean;
  vintage: string | null;
  effective_start: Date | null;
  own_boundary_source: boolean;
  source_name: string;
  source_url: string;
  boundary_source_url: string | null;
  verified_at: Date | null;
  future_version: string | null;
  future_plan: string | null;
  future_start: Date | null;
  future_elections: Date | null;
  future_adopted: Date | null;
  future_source_url: string | null;
  next_election: Date | null;
  next_election_type: string | null;
  next_election_source_url: string | null;
  population: number | null;
  population_source_name: string | null;
  population_source_url: string | null;
  population_year: number | null;
  area_sq_mi: number | null;
  area_source_name: string | null;
  area_source_url: string | null;
  area_year: number | null;
  county_id: string | null;
  state_id: string | null;
}

/** Types whose elections the county board runs; others go to the state board (or the town's own). */
const COUNTY_RUN: ReadonlySet<JurisdictionType> = new Set([
  'COUNTY',
  'COUNTY_COUNCIL_DISTRICT',
  'SCHOOL_DISTRICT',
  'SCHOOL_BOARD_DISTRICT',
  'COMMUNITY_COLLEGE_DISTRICT',
]);
const STATE_RUN: ReadonlySet<JurisdictionType> = new Set([
  'STATE',
  'CONGRESSIONAL_DISTRICT',
  'STATE_SENATE_DISTRICT',
  'STATE_HOUSE_DISTRICT',
]);
const TIGER_LAYER: Partial<Record<JurisdictionType, string>> = {
  STATE: 'STATE',
  CONGRESSIONAL_DISTRICT: 'CD',
  STATE_SENATE_DISTRICT: 'SLDU',
  STATE_HOUSE_DISTRICT: 'SLDL',
  COUNTY: 'COUNTY',
  MUNICIPALITY: 'PLACE',
  SCHOOL_DISTRICT: 'UNSD',
  ZCTA: 'ZCTA520',
};

/**
 * The exact Census file a TIGER-loaded boundary came from (the state's congressional district
 * file, not the TIGER home page). Null when it cannot be told from the vintage.
 */
export function tigerFileUrl(type: JurisdictionType, state: string | null, vintage: string | null): string | null {
  const year = /^TIGER(\d{4})$/.exec(vintage ?? '')?.[1];
  const layer = TIGER_LAYER[type];
  if (!year || !layer || !state) return null;
  try {
    return tigerLayerPlan(Number(year), state).find((plan) => plan.id === layer)?.url ?? null;
  } catch {
    return null;
  }
}

function boundarySource(row: DetailRow): PlaceDetails['source'] {
  if (!row.has_boundary) return null;
  const tiger = row.own_boundary_source ? tigerFileUrl(row.type, row.state, row.vintage) : null;
  if (tiger) {
    const generalized = tiger.includes('/GENZ');
    return {
      name: generalized ? 'U.S. Census Bureau Cartographic Boundary File (1:500,000)' : 'U.S. Census Bureau TIGER/Line Shapefile',
      url: tiger,
    };
  }
  return { name: row.source_name, url: row.boundary_source_url ?? row.source_url };
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class DistrictsRepo {
  constructor(private readonly db: Db) {}

  async details(ids: string[], today: Date, userId: string | null): Promise<Map<string, PlaceDetails>> {
    const out = new Map<string, PlaceDetails>();
    if (ids.length === 0) return out;
    const day = today.toISOString().slice(0, 10);
    const rows = await this.db.$queryRaw<DetailRow[]>`
      SELECT j.id::text AS id, j.type::text AS type, j.name, j.state, j.geoid, j.district_code,
             j.official_name, j.display_code, j.kind_label, j.website,
             p.name AS parent_name,
             (j.boundary IS NOT NULL) AS has_boundary,
             j.boundary_vintage AS vintage,
             CASE WHEN j.boundary_source_id IS NOT NULL THEN j.boundary_effective_start
                  ELSE COALESCE(j.boundary_effective_start, boundary_effective_date(j.boundary_vintage)) END AS effective_start,
             (j.boundary_source_id IS NULL) AS own_boundary_source,
             s.name AS source_name, s.url AS source_url, j.boundary_source_url,
             COALESCE(j.boundary_verified_at, j.last_updated_at) AS verified_at,
             fv.version AS future_version, fv.plan_name AS future_plan, fv.effective_start AS future_start,
             fv.elections_from AS future_elections, fv.adopted_on AS future_adopted, fv.source_url AS future_source_url,
             ne.next_election, ne.next_election_type, ne.next_election_source_url,
             ps.population, ps.population_source_name, ps.population_source_url, ps.population_year::int AS population_year,
             ps.area_sq_mi, ps.area_source_name, ps.area_source_url, ps.area_year::int AS area_year,
             CASE WHEN j.type = 'COUNTY'::"JurisdictionType" THEN j.id::text
                  WHEN j.type IN ('COUNTY_COUNCIL_DISTRICT', 'SCHOOL_BOARD_DISTRICT') AND p.type = 'COUNTY'::"JurisdictionType" THEN p.id::text
                  WHEN j.type IN ('SCHOOL_DISTRICT', 'COMMUNITY_COLLEGE_DISTRICT') AND j.boundary IS NOT NULL THEN (
                    SELECT c.id::text FROM jurisdictions c
                    WHERE c.type = 'COUNTY'::"JurisdictionType" AND c.status = 'ACTIVE'::"RecordStatus" AND c.state = j.state
                      AND c.boundary IS NOT NULL AND ST_Contains(c.boundary, ST_PointOnSurface(j.boundary))
                    LIMIT 1)
             END AS county_id,
             (SELECT st.id::text FROM jurisdictions st
              WHERE st.type = 'STATE'::"JurisdictionType" AND st.state = j.state AND st.status = 'ACTIVE'::"RecordStatus" LIMIT 1) AS state_id
      FROM jurisdictions j
      JOIN sources s ON s.id = COALESCE(j.boundary_source_id, j.source_id)
      LEFT JOIN jurisdictions p ON p.id = j.parent_id
      LEFT JOIN place_stats ps ON ps.jurisdiction_id = j.id
      LEFT JOIN LATERAL (
        SELECT v.version, v.plan_name, v.effective_start, v.elections_from, v.adopted_on, v.source_url
        FROM jurisdiction_boundary_versions v
        WHERE v.jurisdiction_id = j.id AND v.promoted_at IS NULL AND v.effective_start > ${day}::date
        ORDER BY v.effective_start LIMIT 1
      ) fv ON true
      LEFT JOIN LATERAL (
        SELECT o.next_election, o.next_election_type, o.next_election_source_url
        FROM offices o
        WHERE o.jurisdiction_id = j.id AND o.status = 'ACTIVE'::"RecordStatus"
          AND o.selection_method = 'ELECTED' AND o.next_election >= ${day}::date
        ORDER BY o.next_election LIMIT 1
      ) ne ON true
      WHERE j.id::text IN (${Prisma.join(ids)}) AND j.status = 'ACTIVE'::"RecordStatus"
    `;
    const authorityIds = [
      ...new Set(rows.flatMap((row) => [row.id, row.county_id, row.state_id].filter((id): id is string => Boolean(id)))),
    ];
    const authorities = new Map<string, ElectionAuthorityDto & { pollingPlaceLookupUrl: string | null }>();
    if (authorityIds.length > 0) {
      const found = await this.db.electionAuthority.findMany({
        where: { jurisdictionId: { in: authorityIds }, status: 'ACTIVE' },
        select: { jurisdictionId: true, name: true, url: true, phone: true, pollingPlaceLookupUrl: true, sourceUrl: true },
      });
      for (const row of found) authorities.set(row.jurisdictionId, row);
    }
    const followed = userId
      ? new Set(
          (
            await this.db.districtFollow.findMany({
              where: { userId, jurisdictionId: { in: rows.map((row) => row.id) } },
              select: { jurisdictionId: true },
            })
          ).map((row) => row.jurisdictionId),
        )
      : null;
    for (const row of rows) {
      const identity = {
        type: row.type,
        name: row.name,
        state: row.state,
        geoid: row.geoid,
        districtCode: row.district_code,
        parentName: row.parent_name,
        officialName: row.official_name,
        displayCode: row.display_code,
        kindLabel: row.kind_label,
      };
      // The town's own board runs town elections; county-run and state-run places use theirs.
      const authority =
        authorities.get(row.id) ??
        (COUNTY_RUN.has(row.type) && row.county_id ? authorities.get(row.county_id) : undefined) ??
        (STATE_RUN.has(row.type) && row.state_id ? authorities.get(row.state_id) : undefined) ??
        (COUNTY_RUN.has(row.type) && row.state_id ? authorities.get(row.state_id) : undefined) ??
        null;
      const stats =
        row.population !== null || row.area_sq_mi !== null
          ? {
              population: row.population,
              areaSqMi: row.area_sq_mi === null ? null : Math.round(row.area_sq_mi * 100) / 100,
              sourceName: row.population !== null ? row.population_source_name : row.area_source_name,
              sourceUrl: row.population !== null ? row.population_source_url : row.area_source_url,
              year: row.population !== null ? row.population_year : row.area_year,
              areaSourceName: row.area_source_name,
              areaSourceUrl: row.area_source_url,
              areaYear: row.area_year,
            }
          : null;
      out.set(row.id, {
        id: row.id,
        type: row.type,
        geoid: row.geoid,
        displayCode: displayCode(identity),
        officialName: officialName(identity),
        levelLabel: levelLabel(row.type),
        kindLabel: kindLabel(identity),
        boundaryAvailable: row.has_boundary,
        boundaryVersion: row.has_boundary ? row.vintage : null,
        effectiveStart: row.has_boundary ? row.effective_start : null,
        effectiveEnd: row.future_start ? new Date(row.future_start.getTime() - DAY_MS) : null,
        lastVerifiedAt: row.verified_at,
        source: boundarySource(row),
        officialUrl: row.website,
        legislativeDistrict: legislativeDistrict(identity),
        futureVersion:
          row.future_version && row.future_start
            ? {
                version: row.future_version,
                planName: row.future_plan,
                effectiveStart: row.future_start,
                electionsFrom: row.future_elections,
                adoptedOn: row.future_adopted,
                sourceUrl: row.future_source_url,
              }
            : null,
        electionAuthority: authority
          ? { name: authority.name, url: authority.url, phone: authority.phone, sourceUrl: authority.sourceUrl }
          : null,
        nextElection: row.next_election
          ? { date: row.next_election, type: row.next_election_type ?? 'GENERAL', sourceUrl: row.next_election_source_url }
          : null,
        pollingPlaceLookupUrl: authority?.pollingPlaceLookupUrl ?? null,
        stats,
        isFollowed: followed ? followed.has(row.id) : null,
      });
    }
    return out;
  }

  // Follows -------------------------------------------------------------------------------------

  async findActivePlace(placeId: string): Promise<{ id: string } | null> {
    return this.db.jurisdiction.findFirst({
      where: { id: placeId, status: 'ACTIVE', type: { notIn: ['ZCTA', 'NATION'] } },
      select: { id: true },
    });
  }

  async findFollow(userId: string, placeId: string, tx?: unknown): Promise<FollowedDistrict | null> {
    const db = (tx as Db | undefined) ?? this.db;
    const row = await db.districtFollow.findUnique({
      where: { userId_jurisdictionId: { userId, jurisdictionId: placeId } },
      select: followSelect,
    });
    return row ? mapFollow(row) : null;
  }

  async insertFollow(userId: string, placeId: string, tx?: unknown): Promise<FollowedDistrict> {
    const db = (tx as Db | undefined) ?? this.db;
    const row = await db.districtFollow.create({ data: { userId, jurisdictionId: placeId }, select: followSelect });
    return mapFollow(row);
  }

  async deleteFollow(userId: string, placeId: string): Promise<boolean> {
    const result = await this.db.districtFollow.deleteMany({ where: { userId, jurisdictionId: placeId } });
    return result.count > 0;
  }

  async listFollows(userId: string): Promise<FollowedDistrict[]> {
    const rows = await this.db.districtFollow.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
      select: followSelect,
    });
    return rows.map(mapFollow);
  }

  async countFollows(userId: string, tx?: unknown): Promise<number> {
    const db = (tx as Db | undefined) ?? this.db;
    return db.districtFollow.count({ where: { userId } });
  }

  /** Places whose boundary contains the point, for selecting a district by clicking the map. */
  async placesAtPoint(lng: number, lat: number): Promise<Array<{ id: string; name: string; type: JurisdictionType; state: string | null }>> {
    return this.db.$queryRaw<Array<{ id: string; name: string; type: JurisdictionType; state: string | null }>>`
      SELECT j.id::text AS id, j.name, j.type::text AS type, j.state
      FROM jurisdictions j
      WHERE j.status = 'ACTIVE'::"RecordStatus" AND j.boundary IS NOT NULL
        AND j.type NOT IN ('ZCTA', 'NATION')
        AND ST_Contains(j.boundary, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))
      ORDER BY j.level, j.type, j.name
      LIMIT 40`;
  }
}

const followSelect = {
  id: true,
  jurisdictionId: true,
  createdAt: true,
  jurisdiction: {
    select: {
      id: true,
      name: true,
      type: true,
      state: true,
      geoid: true,
      districtCode: true,
      officialName: true,
      displayCode: true,
      kindLabel: true,
      parent: { select: { name: true } },
    },
  },
} as const;

function mapFollow(row: {
  id: string;
  jurisdictionId: string;
  createdAt: Date;
  jurisdiction: {
    id: string;
    name: string;
    type: JurisdictionType;
    state: string | null;
    geoid: string | null;
    districtCode: string | null;
    officialName: string | null;
    displayCode: string | null;
    kindLabel: string | null;
    parent: { name: string } | null;
  };
}): FollowedDistrict {
  const j = row.jurisdiction;
  const identity = { ...j, parentName: j.parent?.name ?? null };
  return {
    id: row.id,
    placeId: row.jurisdictionId,
    createdAt: row.createdAt,
    place: { id: j.id, name: j.name, type: j.type, state: j.state, displayCode: displayCode(identity), officialName: officialName(identity) },
  };
}
