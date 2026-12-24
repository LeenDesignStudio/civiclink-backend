import { inflateRawSync } from 'node:zlib';
import type { Db } from '../../db/prisma.js';
import type { JurisdictionType } from '../civic/civic.dto.js';

/**
 * Census figures for the District Information Card: land area from the Census Gazetteer files (no
 * key needed) and total population from the American Community Survey 5-year estimates (needs a
 * free Census API key). A place keeps a null figure when Census has none for its GEOID.
 */

export const GAZETTEER_YEAR = 2025;
const GAZETTEER_BASE = `https://www2.census.gov/geo/docs/maps-data/data/gazetteer/${GAZETTEER_YEAR}_Gazetteer`;
export const GAZETTEER_PAGE = 'https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html';

export interface GazetteerLayer {
  file: string;
  types: JurisdictionType[];
}

/** The 119th Congress districts file matches TIGER2025's CD layer. */
export const GAZETTEER_LAYERS: readonly GazetteerLayer[] = [
  { file: `${GAZETTEER_YEAR}_Gaz_119CDs_national`, types: ['CONGRESSIONAL_DISTRICT'] },
  { file: `${GAZETTEER_YEAR}_Gaz_sldu_national`, types: ['STATE_SENATE_DISTRICT'] },
  { file: `${GAZETTEER_YEAR}_Gaz_sldl_national`, types: ['STATE_HOUSE_DISTRICT'] },
  { file: `${GAZETTEER_YEAR}_Gaz_counties_national`, types: ['COUNTY'] },
  { file: `${GAZETTEER_YEAR}_Gaz_place_national`, types: ['MUNICIPALITY'] },
  { file: `${GAZETTEER_YEAR}_Gaz_unsd_national`, types: ['SCHOOL_DISTRICT'] },
];

export function gazetteerUrl(layer: GazetteerLayer): string {
  return `${GAZETTEER_BASE}/${layer.file}.zip`;
}

/** The single file inside a zip archive (the Gazetteer zips hold one text file). */
export function unzipSingle(buffer: Buffer): Buffer {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('Not a zip archive.');
  const central = buffer.readUInt32LE(end + 16);
  if (buffer.readUInt32LE(central) !== 0x02014b50) throw new Error('Zip directory is damaged.');
  const method = buffer.readUInt16LE(central + 10);
  const size = buffer.readUInt32LE(central + 20);
  const local = buffer.readUInt32LE(central + 42);
  if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error('Zip entry is damaged.');
  const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
  const data = buffer.subarray(start, start + size);
  if (method === 0) return data;
  if (method === 8) return inflateRawSync(data);
  throw new Error(`Zip compression method ${method} is not supported.`);
}

/** GEOID → land area in square miles, from a pipe-delimited Gazetteer file. */
export function parseGazetteer(text: string): Map<string, number> {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const header = (lines.shift() ?? '').split('|').map((cell) => cell.trim());
  const geoid = header.indexOf('GEOID');
  const area = header.indexOf('ALAND_SQMI');
  if (geoid < 0 || area < 0) throw new Error('Gazetteer file has no GEOID or ALAND_SQMI column.');
  const out = new Map<string, number>();
  for (const line of lines) {
    const cells = line.split('|');
    const id = cells[geoid]?.trim();
    const value = Number(cells[area]);
    if (id && Number.isFinite(value)) out.set(id, value);
  }
  return out;
}

/** ACS 5-year geographies, with how each row's GEOID is built from the API's columns. */
export const ACS_YEAR = 2024;
export interface AcsLayer {
  types: JurisdictionType[];
  forClause: string;
  geoid: (row: Record<string, string>) => string;
}
export const ACS_LAYERS: readonly AcsLayer[] = [
  { types: ['CONGRESSIONAL_DISTRICT'], forClause: 'congressional district:*', geoid: (r) => `${r.state}${r['congressional district']}` },
  { types: ['STATE_SENATE_DISTRICT'], forClause: 'state legislative district (upper chamber):*', geoid: (r) => `${r.state}${r['state legislative district (upper chamber)']}` },
  { types: ['STATE_HOUSE_DISTRICT'], forClause: 'state legislative district (lower chamber):*', geoid: (r) => `${r.state}${r['state legislative district (lower chamber)']}` },
  { types: ['COUNTY'], forClause: 'county:*', geoid: (r) => `${r.state}${r.county}` },
  { types: ['MUNICIPALITY'], forClause: 'place:*', geoid: (r) => `${r.state}${r.place}` },
  { types: ['SCHOOL_DISTRICT'], forClause: 'school district (unified):*', geoid: (r) => `${r.state}${r['school district (unified)']}` },
];

export function acsUrl(layer: AcsLayer, stateFips: string, key: string): string {
  const params = new URLSearchParams({ get: 'B01003_001E', for: layer.forClause, in: `state:${stateFips}`, key });
  return `https://api.census.gov/data/${ACS_YEAR}/acs/acs5?${params.toString()}`;
}

/** GEOID → population from an ACS API response (a header row, then data rows). */
export function parseAcs(rows: unknown, layer: AcsLayer): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(rows) || rows.length < 2) return out;
  const header = rows[0] as string[];
  for (const raw of rows.slice(1) as string[][]) {
    const row = Object.fromEntries(header.map((name, i) => [name, raw[i] ?? '']));
    const value = Number(row.B01003_001E);
    // The ACS marks missing estimates with large negative sentinels.
    if (Number.isFinite(value) && value >= 0) out.set(layer.geoid(row), value);
  }
  return out;
}

export class CensusStatsStore {
  constructor(private readonly db: Db) {}

  /** Writes areas for places of the given types whose GEOID is in the file. Returns how many matched. */
  async writeAreas(types: JurisdictionType[], areas: Map<string, number>, sourceUrl: string, year: number, now: Date): Promise<number> {
    const places = await this.db.jurisdiction.findMany({
      where: { type: { in: types }, status: 'ACTIVE', geoid: { in: [...areas.keys()] } },
      select: { id: true, geoid: true },
    });
    for (const place of places) {
      const area = place.geoid ? areas.get(place.geoid) : undefined;
      if (area === undefined) continue;
      const data = {
        areaSqMi: area,
        areaSourceName: `U.S. Census Bureau, ${year} Gazetteer Files`,
        areaSourceUrl: sourceUrl,
        areaYear: year,
        updatedAt: now,
      };
      await this.db.placeStats.upsert({ where: { jurisdictionId: place.id }, create: { jurisdictionId: place.id, ...data }, update: data });
    }
    return places.length;
  }

  async writePopulation(types: JurisdictionType[], population: Map<string, number>, sourceUrl: string, now: Date): Promise<number> {
    const places = await this.db.jurisdiction.findMany({
      where: { type: { in: types }, status: 'ACTIVE', geoid: { in: [...population.keys()] } },
      select: { id: true, geoid: true },
    });
    for (const place of places) {
      const value = place.geoid ? population.get(place.geoid) : undefined;
      if (value === undefined) continue;
      const data = {
        population: value,
        populationSourceName: `U.S. Census Bureau, American Community Survey ${ACS_YEAR - 4}–${ACS_YEAR} 5-year estimates (B01003)`,
        populationSourceUrl: sourceUrl,
        populationYear: ACS_YEAR,
        updatedAt: now,
      };
      await this.db.placeStats.upsert({ where: { jurisdictionId: place.id }, create: { jurisdictionId: place.id, ...data }, update: data });
    }
    return places.length;
  }

  async statesWithPlaces(): Promise<string[]> {
    const rows = await this.db.jurisdiction.findMany({
      where: { type: 'STATE', status: 'ACTIVE', state: { not: null } },
      select: { state: true },
    });
    return rows.map((row) => row.state).filter((state): state is string => Boolean(state));
  }
}
