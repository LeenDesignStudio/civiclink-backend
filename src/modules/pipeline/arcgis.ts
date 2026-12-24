import { UpstreamError, ValidationError } from '../../lib/errors.js';
import {
  snapshotFrom,
  USER_AGENT,
  type Collector,
  type CollectorContext,
  type NormalisedRecord,
  type RawSnapshot,
} from './types.js';

/**
 * District boundaries from an ArcGIS feature layer (a county's council districts, a school board's
 * member districts). TIGER/Line has no such layers, so each comes from the body that draws them.
 *
 * Source config: urls[0] is the layer (".../FeatureServer/0"); state; jurisdictionGeoid is the
 * parent county's GEOID; jurisdictionType is the district type; districtField names the attribute
 * holding the district number; namePrefix gives "Council District" + " 4"; boundaryVintage the year.
 *
 * Each district's geoid is "{parent}-{code}{number}" ("24031-CC4"), unique per type.
 */
export const ARCGIS_DISTRICT_TYPES = {
  COUNTY_COUNCIL_DISTRICT: { level: 'COUNTY', code: 'CC' },
  SCHOOL_BOARD_DISTRICT: { level: 'EDUCATION', code: 'SB' },
  SPECIAL_DISTRICT: { level: 'SPECIAL', code: 'SD' },
} as const;
export type ArcgisDistrictType = keyof typeof ARCGIS_DISTRICT_TYPES;

const decoder = new TextDecoder();
const DISTRICT_VALUE = /^[A-Za-z0-9 -]{1,12}$/;

export function arcgisQueryUrl(layerUrl: string, field: string): string {
  const base = layerUrl.replace(/\/+$/, '').replace(/\/query$/, '');
  const params = new URLSearchParams({
    where: '1=1',
    outFields: field,
    outSR: '4326',
    returnGeometry: 'true',
    f: 'geojson',
  });
  return `${base}/query?${params.toString()}`;
}

function districtConfig(ctx: { source: { config: CollectorContext['source']['config'] } }) {
  const config = ctx.source.config;
  const layerUrl = config.urls?.[0];
  const type = config.jurisdictionType as ArcgisDistrictType | undefined;
  if (
    !layerUrl ||
    !config.state ||
    !config.jurisdictionGeoid ||
    !config.districtField ||
    !config.namePrefix ||
    !type ||
    !(type in ARCGIS_DISTRICT_TYPES)
  ) {
    throw new ValidationError(
      'An ArcGIS boundary source needs urls[0], state, jurisdictionGeoid, jurisdictionType, districtField and namePrefix.',
    );
  }
  return {
    layerUrl,
    state: config.state.toUpperCase(),
    parentGeoid: config.jurisdictionGeoid,
    type,
    field: config.districtField,
    namePrefix: config.namePrefix,
    vintage: config.boundaryVintage ?? null,
  };
}

/** Prepared records, kept beside the snapshot so normalise does not need the source config. */
const prepared = new WeakMap<RawSnapshot, NormalisedRecord[]>();

export const arcgisBoundaryCollector: Collector = {
  key: 'arcgis.boundaries',
  async fetch(ctx) {
    const config = districtConfig(ctx);
    const url = arcgisQueryUrl(config.layerUrl, config.field);
    const allowed = ctx.source.config.allowedHosts;
    if (allowed && !allowed.includes(new URL(url).hostname)) {
      throw new ValidationError('The layer host is not in allowedHosts.');
    }
    const response = await ctx.fetch.get(url, {
      maxBytes: ctx.maxBytes,
      timeoutMs: 60_000,
      headers: { 'user-agent': ctx.userAgent ?? USER_AGENT, accept: 'application/geo+json,application/json' },
    });
    if (response.status !== 200) throw new UpstreamError(`Boundary layer returned HTTP ${response.status}.`);
    const snap = snapshotFrom(response.body, response.contentType || 'application/geo+json');
    prepared.set(snap, arcgisDistrictRecords(parseCollection(response.body), config));
    return snap;
  },
  normalise(raw) {
    const records = prepared.get(raw);
    if (!records) throw new ValidationError('Run the ArcGIS boundary source again to read it.');
    return records;
  },
};

function parseCollection(body: Uint8Array): unknown {
  try {
    return JSON.parse(decoder.decode(body)) as unknown;
  } catch {
    throw new ValidationError('Boundary layer did not return GeoJSON.');
  }
}

export function arcgisDistrictRecords(
  collection: unknown,
  config: {
    state: string;
    parentGeoid: string;
    type: ArcgisDistrictType;
    field: string;
    namePrefix: string;
    vintage: string | null;
  },
): NormalisedRecord[] {
  const root = collection && typeof collection === 'object' ? (collection as Record<string, unknown>) : {};
  if ('error' in root) throw new UpstreamError('Boundary layer returned an error.');
  const features = Array.isArray(root.features) ? root.features : [];
  const meta = ARCGIS_DISTRICT_TYPES[config.type];
  const byGeoid = new Map<string, NormalisedRecord>();
  for (const item of features) {
    if (!item || typeof item !== 'object') continue;
    const feature = item as { properties?: unknown; geometry?: unknown };
    const props = (feature.properties ?? {}) as Record<string, unknown>;
    const raw = props[config.field];
    const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!DISTRICT_VALUE.test(value) || !feature.geometry || typeof feature.geometry !== 'object') continue;
    const geoid = `${config.parentGeoid}-${meta.code}${value.replace(/\s+/g, '')}`.slice(0, 40);
    if (byGeoid.has(geoid)) throw new ValidationError(`District ${value} appears twice in the layer.`);
    byGeoid.set(geoid, {
      matchKey: `arcgis:${geoid}`,
      entityType: 'JURISDICTION',
      fields: {
        name: `${config.namePrefix} ${value}`,
        geoid,
        state: config.state,
        type: config.type,
        level: meta.level,
        parentType: 'COUNTY',
        parentGeoid: config.parentGeoid,
        districtCode: value,
        boundaryVintage: config.vintage,
        geometry: JSON.stringify(feature.geometry),
      },
    });
  }
  if (byGeoid.size === 0) throw new ValidationError('The boundary layer had no districts.');
  return [...byGeoid.values()].sort((a, b) =>
    (a.fields.districtCode ?? '').localeCompare(b.fields.districtCode ?? '', 'en', { numeric: true }),
  );
}

/**
 * The district jurisdiction a district seat belongs on, once that district's boundary is loaded:
 * "Councilmember, District 3" of Montgomery County (24031) sits on council district 24031-CC3, so a
 * card lists only the resident's own district member (plus the at-large members on the county).
 * School board seats follow the same convention (24031-SB2) once a verified board-district layer
 * is loaded under the county. Null when the seat is not a district seat.
 */
export function districtSeatTarget(
  parent: { type: string; geoid: string | null },
  officeName: string,
  countyGeoid: string | null = parent.type === 'COUNTY' ? parent.geoid : null,
): { type: ArcgisDistrictType; geoid: string } | null {
  if (!countyGeoid) return null;
  const district = /\bDistrict\s+([0-9]{1,2})\b/.exec(officeName)?.[1];
  if (!district) return null;
  if (parent.type === 'COUNTY' && /^Councilmember\b/i.test(officeName)) {
    return { type: 'COUNTY_COUNCIL_DISTRICT', geoid: `${countyGeoid}-CC${district}` };
  }
  if (parent.type === 'SCHOOL_DISTRICT' && /^Board of Education Member\b/i.test(officeName)) {
    return { type: 'SCHOOL_BOARD_DISTRICT', geoid: `${countyGeoid}-SB${district}` };
  }
  return null;
}
