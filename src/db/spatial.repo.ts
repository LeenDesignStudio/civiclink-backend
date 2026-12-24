import type { GovLevel, JurisdictionType } from '../generated/prisma/enums.js';
import { dbCall, type Db } from './prisma.js';

export interface ContainingJurisdiction {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  name: string;
}

export interface IntersectingJurisdiction {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  state: string | null;
  share: number;
}

export interface PlaceMatch {
  id: string;
  name: string;
  state: string;
  subtype: string | null;
}

export class SpatialRepo {
  constructor(private readonly db: Db) {}

  jurisdictionsContainingPoint(lng: number, lat: number): Promise<ContainingJurisdiction[]> {
    return dbCall(() =>
      this.db.$queryRaw<ContainingJurisdiction[]>`
        SELECT j.id, j.level::text AS level, j.type::text AS type, j.name
        FROM jurisdictions j
        WHERE j.status = 'ACTIVE'
          AND (
            j.type = 'NATION'
            OR (j.boundary IS NOT NULL AND ST_Contains(j.boundary, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)))
          )
      `,
    );
  }

  jurisdictionsIntersectingArea(
    areaJurisdictionId: string,
    minShare = 0.01,
  ): Promise<IntersectingJurisdiction[]> {
    return dbCall(() =>
      this.db.$queryRaw<IntersectingJurisdiction[]>`
        WITH area AS (
          SELECT boundary FROM jurisdictions WHERE id = ${areaJurisdictionId}::uuid
        )
        SELECT j.id,
               j.level::text AS level,
               j.type::text AS type,
               j.state,
               (ST_Area(ST_Intersection(j.boundary, area.boundary)::geography)
                 / NULLIF(ST_Area(area.boundary::geography), 0))::float8 AS share
        FROM jurisdictions j
        CROSS JOIN area
        WHERE j.status = 'ACTIVE'
          AND j.id <> ${areaJurisdictionId}::uuid
          AND j.boundary IS NOT NULL
          AND area.boundary IS NOT NULL
          AND ST_Intersects(j.boundary, area.boundary)
          AND (ST_Area(ST_Intersection(j.boundary, area.boundary)::geography)
                / NULLIF(ST_Area(area.boundary::geography), 0)) >= ${minShare}
        UNION ALL
        SELECT j.id, j.level::text AS level, j.type::text AS type, j.state, 1::float8 AS share
        FROM jurisdictions j
        WHERE j.status = 'ACTIVE'
          AND j.type = 'NATION'
          AND j.id <> ${areaJurisdictionId}::uuid
      `,
    );
  }

  async nearBoundary(jurisdictionId: string, lng: number, lat: number, meters = 50): Promise<boolean> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<{ near: boolean }[]>`
        SELECT EXISTS (
          SELECT 1
          FROM jurisdictions other
          JOIN jurisdictions origin ON origin.id = ${jurisdictionId}::uuid
          WHERE other.id <> origin.id
            AND other.type = origin.type
            AND other.status = 'ACTIVE'
            AND other.boundary IS NOT NULL
            -- Served by jurisdictions_boundary_geog_gist: keep the boundary::geography expression
            -- and the status = 'ACTIVE' filter exactly as written, or the planner falls back to
            -- measuring every boundary of the type.
            AND ST_DWithin(
              other.boundary::geography,
              ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography,
              ${meters}
            )
        ) AS near
      `,
    );
    return rows[0]?.near ?? false;
  }

  /** The United States row, when the executive roster has created it. It has no polygon. */
  async nation(): Promise<ContainingJurisdiction | null> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<ContainingJurisdiction[]>`
        SELECT j.id, j.level::text AS level, j.type::text AS type, j.name
        FROM jurisdictions j
        WHERE j.status = 'ACTIVE'
          AND j.type = 'NATION'
        ORDER BY j.name
        LIMIT 1
      `,
    );
    return rows[0] ?? null;
  }

  /** Jurisdiction types with at least one active, mapped record in the state. */
  async typesInState(state: string): Promise<JurisdictionType[]> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<Array<{ type: JurisdictionType }>>`
        SELECT DISTINCT j.type::text AS type
        FROM jurisdictions j
        WHERE j.status = 'ACTIVE' AND j.state = ${state} AND j.boundary IS NOT NULL
      `,
    );
    return rows.map((row) => row.type);
  }

  /** A point inside the ZIP code area: ST_PointOnSurface stays inside oddly shaped ZCTAs. */
  async zipPoint(zip: string): Promise<{ lat: number; lng: number } | null> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<Array<{ lat: number; lng: number }>>`
        SELECT ST_Y(p)::float8 AS lat, ST_X(p)::float8 AS lng
        FROM (
          SELECT ST_PointOnSurface(boundary) AS p FROM jurisdictions
          WHERE type = 'ZCTA' AND status = 'ACTIVE' AND geoid = ${zip} AND boundary IS NOT NULL
          LIMIT 1
        ) x
      `,
    );
    return rows[0] ?? null;
  }

  async jurisdictionPoint(id: string): Promise<{ lat: number; lng: number } | null> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<Array<{ lat: number; lng: number }>>`
        SELECT ST_Y(p)::float8 AS lat, ST_X(p)::float8 AS lng
        FROM (
          SELECT ST_PointOnSurface(boundary) AS p FROM jurisdictions
          WHERE id = ${id}::uuid AND boundary IS NOT NULL
        ) x
      `,
    );
    return rows[0] ?? null;
  }

  /** The exact point saved with a lookup. Callers round it before it leaves the server. */
  async lookupPoint(lookupId: string): Promise<{ lat: number; lng: number } | null> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<Array<{ lat: number; lng: number }>>`
        SELECT ST_Y(p)::float8 AS lat, ST_X(p)::float8 AS lng
        FROM (SELECT ST_PointOnSurface(geom) AS p FROM lookups WHERE id = ${lookupId}::uuid AND geom IS NOT NULL) x
      `,
    );
    return rows[0] ?? null;
  }

  setSavedLocationPoint(id: string, lng: number, lat: number): Promise<number> {
    return dbCall(() =>
      this.db.$executeRaw`
        UPDATE saved_locations
        SET point = ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326),
            updated_at = now()
        WHERE id = ${id}::uuid
      `,
    );
  }

  setLookupGeom(id: string, geojson: string): Promise<number> {
    return dbCall(() =>
      this.db.$executeRaw`
        UPDATE lookups
        SET geom = ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326),
            updated_at = now()
        WHERE id = ${id}::uuid
      `,
    );
  }

  upsertBoundary(id: string, geojson: string, vintage?: string): Promise<number> {
    return dbCall(() =>
      this.db.$executeRaw`
        UPDATE jurisdictions
        SET boundary = ST_Multi(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))),
            boundary_vintage = COALESCE(${vintage ?? null}, boundary_vintage),
            updated_at = now()
        WHERE id = ${id}::uuid
      `,
    );
  }

  async zctaByZip(zip: string): Promise<string | undefined> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<{ id: string }[]>`
        SELECT id FROM jurisdictions
        WHERE type = 'ZCTA' AND status = 'ACTIVE' AND geoid = ${zip}
        LIMIT 1
      `,
    );
    return rows[0]?.id;
  }

  async placesByNameState(name: string, state: string): Promise<PlaceMatch[]> {
    const rows = await dbCall(() =>
      this.db.$queryRaw<Array<{ id: string; name: string; state: string | null; subtype: string | null }>>`
        SELECT id, name, state, subtype
        FROM jurisdictions
        WHERE type = 'MUNICIPALITY'
          AND status = 'ACTIVE'
          AND state = ${state}
          -- Ignore the Census suffix ("Montgomery city", "Anchorage municipality", "Juneau city and
          -- borough") and the GEOID kept for a name used twice ("Baltimore (2404000)").
          AND regexp_replace(
            lower(name),
            '( (city and borough|city|town|village|borough|municipality|township|plantation))?( \\(\\d+\\))?$',
            ''
          ) = lower(${name})
        ORDER BY name ASC, id ASC
        LIMIT 5
      `,
    );
    return rows.flatMap((row) =>
      row.state ? [{ id: row.id, name: row.name, state: row.state, subtype: row.subtype }] : [],
    );
  }
}
