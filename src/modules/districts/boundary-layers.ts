import { z } from 'zod';
import type { Db } from '../../db/prisma.js';

/**
 * Boundary layers that replace a place's shape with a better one from the body that keeps it
 * (the Maryland Department of Planning maps every municipal annexation; TIGER/Line lags a year).
 * The place must already exist (TIGER gives it its GEOID); the layer only refreshes its shape,
 * vintage, effective date and source. A higher boundary_priority on the source keeps a later
 * TIGER re-run from putting the older shape back.
 */
export const boundaryLayerSchema = z
  .object({
    kind: z.literal('MUNICIPALITIES_BY_NAME'),
    state: z.string().regex(/^[A-Z]{2}$/),
    source: z
      .object({
        name: z.string().min(3).max(150),
        publisher: z.string().min(2).max(150),
        url: z.url({ protocol: /^https$/ }),
        termsUrl: z.url({ protocol: /^https$/ }),
        boundaryPriority: z.number().int().min(1).max(100),
      })
      .strict(),
    layerUrl: z.url({ protocol: /^https$/ }),
    nameField: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    dateField: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    vintagePrefix: z.string().regex(/^[A-Z]{2,8}$/),
    allowedHosts: z.array(z.string()).min(1),
    /**
     * The layer's "on or before" date: MDP dates every boundary piece older than its records
     * 1997-01-01. A place whose latest piece carries it has no known start date.
     */
    undatedOnOrBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })
  .strict();
export type BoundaryLayer = z.infer<typeof boundaryLayerSchema>;

export interface LayerFeature {
  name: string;
  /** Epoch milliseconds of the annexation (or of the original boundary). */
  date: number | null;
  geometry: unknown;
}

export interface MunicipalShape {
  key: string;
  name: string;
  /** Latest annexation: the day the place took its current shape. */
  effectiveStart: string | null;
  geometry: { type: 'GeometryCollection'; geometries: unknown[] };
}

/** "St. Michaels", "SAINT MICHAELS" and "Saint Michael's" compare equal. */
export function placeKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[’'.]/g, '')
    .replace(/\bsaint\b/g, 'st')
    .replace(/\b(city|town|village) of\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const NUMBER_WORDS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };

/**
 * A looser key for names left over after the exact match: "Frederick city" (TIGER adds the kind
 * when two places share a name), "Baltimore (2404000)", "Chevy Chase Section Five" vs "SECTION 5".
 * Used only when exactly one place on each side has it, so "Chevy Chase Village" and the Town of
 * Chevy Chase never merge.
 */
export function looseKey(name: string): string {
  return placeKey(name.replace(/\([^)]*\)/g, ' '))
    .split(' ')
    .map((word) => NUMBER_WORDS[word] ?? word)
    .join(' ')
    .replace(/ (city|town|village)$/, '')
    .trim();
}

/** One shape per municipality from its annexation pieces. */
export function groupMunicipalities(features: LayerFeature[], undatedOnOrBefore?: string): MunicipalShape[] {
  const floor = undatedOnOrBefore ? Date.parse(`${undatedOnOrBefore}T23:59:59.999Z`) : null;
  const groups = new Map<string, { name: string; date: number | null; geometries: unknown[] }>();
  for (const feature of features) {
    const key = placeKey(feature.name);
    if (!key || !feature.geometry) continue;
    const group = groups.get(key) ?? { name: feature.name, date: null, geometries: [] };
    group.geometries.push(feature.geometry);
    if (feature.date !== null && (group.date === null || feature.date > group.date)) group.date = feature.date;
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({
      key,
      name: group.name,
      effectiveStart:
        group.date === null || (floor !== null && group.date <= floor) ? null : new Date(group.date).toISOString().slice(0, 10),
      geometry: { type: 'GeometryCollection' as const, geometries: group.geometries },
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export interface LayerFetch {
  (url: string): Promise<unknown>;
}

/** Reads every feature of an ArcGIS layer as GeoJSON, page by page. */
export async function readLayer(layer: BoundaryLayer, get: LayerFetch): Promise<LayerFeature[]> {
  const host = new URL(layer.layerUrl).hostname;
  if (!layer.allowedHosts.includes(host)) throw new Error(`${host} is not in allowedHosts.`);
  const features: LayerFeature[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < 50_000; offset += pageSize) {
    const params = new URLSearchParams({
      where: '1=1',
      outFields: `${layer.nameField},${layer.dateField}`,
      outSR: '4326',
      returnGeometry: 'true',
      orderByFields: 'OBJECTID',
      resultOffset: String(offset),
      resultRecordCount: String(pageSize),
      f: 'geojson',
    });
    const body = (await get(`${layer.layerUrl.replace(/\/+$/, '')}/query?${params.toString()}`)) as {
      features?: Array<{ properties?: Record<string, unknown>; geometry?: unknown }>;
      error?: unknown;
      properties?: { exceededTransferLimit?: boolean };
      exceededTransferLimit?: boolean;
    };
    if (body.error) throw new Error('The boundary layer returned an error.');
    const page = body.features ?? [];
    for (const item of page) {
      const name = item.properties?.[layer.nameField];
      const date = item.properties?.[layer.dateField];
      if (typeof name !== 'string' || !item.geometry) continue;
      features.push({ name: name.trim(), date: typeof date === 'number' ? date : null, geometry: item.geometry });
    }
    if (page.length < pageSize) break;
  }
  if (features.length === 0) throw new Error('The boundary layer had no features.');
  return features;
}

export interface LayerReport {
  layer: string;
  shapes: number;
  updated: number;
  unchanged: number;
  unmatched: string[];
  /** Loaded places of the type in the state that the layer does not cover. */
  notInLayer: string[];
}

export class BoundaryLayerStore {
  constructor(private readonly db: Db) {}

  async ensureSource(layer: BoundaryLayer, now: Date): Promise<string> {
    const row = await this.db.source.upsert({
      where: { name: layer.source.name },
      create: {
        name: layer.source.name,
        publisher: layer.source.publisher,
        url: layer.source.url,
        termsUrl: layer.source.termsUrl,
        method: 'BULK',
        kind: 'BULK_EXPORT',
        schedule: 'MONTHLY',
        freshnessDays: 60,
        levels: ['MUNICIPAL'],
        boundaryPriority: layer.source.boundaryPriority,
        notes: 'Boundary layer (data/boundary-layers, pnpm boundaries:load).',
        lastSuccessAt: now,
      },
      update: { boundaryPriority: layer.source.boundaryPriority, url: layer.source.url, lastSuccessAt: now },
      select: { id: true },
    });
    return row.id;
  }

  async applyMunicipalities(layer: BoundaryLayer, shapes: MunicipalShape[], now: Date): Promise<LayerReport> {
    const sourceId = await this.ensureSource(layer, now);
    const places = await this.db.jurisdiction.findMany({
      where: { type: 'MUNICIPALITY', state: layer.state, status: 'ACTIVE' },
      select: { id: true, name: true },
    });
    const byKey = new Map<string, Array<{ id: string; name: string }>>();
    for (const place of places) {
      const key = placeKey(place.name);
      byKey.set(key, [...(byKey.get(key) ?? []), place]);
    }
    const report: LayerReport = { layer: layer.source.name, shapes: shapes.length, updated: 0, unchanged: 0, unmatched: [], notInLayer: [] };
    const matched = new Set<string>();
    const pairs: Array<{ shape: MunicipalShape; place: { id: string; name: string } }> = [];
    const leftover: MunicipalShape[] = [];
    for (const shape of shapes) {
      const candidates = byKey.get(shape.key) ?? [];
      const place = candidates.length === 1 ? candidates[0] : undefined;
      if (place) {
        pairs.push({ shape, place });
        matched.add(place.id);
      } else leftover.push(shape);
    }
    const loosePlaces = new Map<string, Array<{ id: string; name: string }>>();
    for (const place of places.filter((row) => !matched.has(row.id))) {
      const key = looseKey(place.name);
      loosePlaces.set(key, [...(loosePlaces.get(key) ?? []), place]);
    }
    const looseShapes = new Map<string, number>();
    for (const shape of leftover) looseShapes.set(looseKey(shape.name), (looseShapes.get(looseKey(shape.name)) ?? 0) + 1);
    for (const shape of leftover) {
      const key = looseKey(shape.name);
      const candidates = loosePlaces.get(key) ?? [];
      const place = candidates.length === 1 && looseShapes.get(key) === 1 ? candidates[0] : undefined;
      if (!place) {
        report.unmatched.push(shape.name);
        continue;
      }
      pairs.push({ shape, place });
      matched.add(place.id);
    }
    for (const { shape, place } of pairs) {
      // An undated shape gets no year in its vintage, so nothing reads a start date into it.
      const vintage = `${layer.vintagePrefix}-${shape.effectiveStart ?? 'BASE'}`.slice(0, 20);
      const changed = await this.db.$executeRaw`
        UPDATE jurisdictions j
        SET boundary = shaped.g,
            boundary_vintage = ${vintage},
            boundary_effective_start = ${shape.effectiveStart}::date,
            boundary_source_id = ${sourceId}::uuid,
            boundary_source_url = ${layer.layerUrl},
            boundary_verified_at = ${now},
            updated_at = ${now}
        FROM (
          SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_UnaryUnion(
                   ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(shape.geometry)}), 4326)), 3)
                 )), 3)) AS g
        ) shaped
        WHERE j.id = ${place.id}::uuid AND shaped.g IS NOT NULL AND NOT ST_IsEmpty(shaped.g)
          AND (j.boundary IS NULL OR NOT ST_Equals(j.boundary, shaped.g)
               OR j.boundary_vintage IS DISTINCT FROM ${vintage})`;
      if (changed > 0) report.updated += 1;
      else {
        await this.db.jurisdiction.update({ where: { id: place.id }, data: { boundaryVerifiedAt: now } });
        report.unchanged += 1;
      }
    }
    report.notInLayer = places.filter((place) => !matched.has(place.id)).map((place) => place.name).sort();
    return report;
  }
}
