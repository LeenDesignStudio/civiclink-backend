import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AppServices } from '../../app/services.js';
import { appDb, ownerDb, truncateAll } from '../../../test/setup/db.js';
import { gql } from '../../../test/gql.js';
import { createSource } from '../../../test/factories/index.js';
import { CivicRepo, MUNICIPAL_GEOJSON_MAX } from './civic.repo.js';
import { CivicService } from './civic.service.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');

describe('municipalities query', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let sourceId: string;

  beforeAll(() => {
    app = appDb();
    owner = ownerDb();
  });

  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  beforeEach(async () => {
    await truncateAll(owner);
    sourceId = (await createSource(owner)).id;
  });

  async function place(name: string, input: { state?: string; type?: 'MUNICIPALITY' | 'COUNTY'; retired?: boolean } = {}) {
    const row = await owner.jurisdiction.create({
      data: {
        name,
        level: input.type === 'COUNTY' ? 'COUNTY' : 'MUNICIPAL',
        type: input.type ?? 'MUNICIPALITY',
        state: input.state ?? 'MD',
        sourceId,
        lastUpdatedAt: NOW,
        status: input.retired ? 'RETIRED' : 'ACTIVE',
      },
    });
    return row.id;
  }

  /** A square about 2 km across, near Rockville. */
  async function square(id: string): Promise<void> {
    await owner.$executeRaw`
      UPDATE jurisdictions
      SET boundary = ST_Multi(ST_GeomFromText('POLYGON((-77.17 39.07, -77.15 39.07, -77.15 39.09, -77.17 39.09, -77.17 39.07))', 4326))
      WHERE id = ${id}::uuid`;
  }

  /** A ragged coastline: 6,000 vertices with small notches, far over 50 KB until simplified hard. */
  async function ragged(id: string): Promise<void> {
    await owner.$executeRaw`
      UPDATE jurisdictions
      SET boundary = ST_Multi(ST_MakePolygon(ST_AddPoint(line, ST_StartPoint(line))))
      FROM (
        SELECT ST_MakeLine(ST_SetSRID(ST_MakePoint(
                 -79.93 + (0.1 + 0.0005 * (i % 2)) * cos(2 * pi() * i / 6000),
                  32.78 + (0.1 + 0.0005 * (i % 2)) * sin(2 * pi() * i / 6000)), 4326) ORDER BY i) AS line
        FROM generate_series(0, 5999) AS i
      ) shape
      WHERE id = ${id}::uuid`;
  }

  /** A main island and 800 islets, the way coastal cities are drawn: many rings, each small. */
  async function islands(id: string): Promise<void> {
    await owner.$executeRaw`
      UPDATE jurisdictions
      SET boundary = ST_Multi(ST_CollectionExtract(ST_Collect(ARRAY[
        ST_MakeEnvelope(-79.95, 32.70, -79.85, 32.80, 4326),
        (SELECT ST_Collect(ST_MakeEnvelope(x, y, x + 0.0004, y + 0.0004, 4326))
         FROM (SELECT -79.84 + (i % 40) * 0.003 AS x, 32.70 + (i / 40) * 0.003 AS y FROM generate_series(0, 799) AS i) cells)
      ]), 3))
      WHERE id = ${id}::uuid`;
  }

  function api() {
    const civic = new CivicService({
      repo: new CivicRepo(app, app),
      lookups: { findActive: () => Promise.resolve(null) },
      clock: { now: () => NOW },
    });
    return gql({ kind: 'anonymous' }, { civic } as unknown as AppServices);
  }

  it('lists every active municipality of the state by name, with or without a boundary, and placeIds that districtBoundary draws', async () => {
    const rockville = await place('Rockville');
    const baltimore = await place('Baltimore (2404000)');
    const somerset = await place('Somerset town');
    await place('Annapolis');
    await place('Baltimore', { type: 'COUNTY' });
    await place('Silver Spring', { retired: true });
    await place('Alexandria', { state: 'VA' });
    await square(rockville);
    await square(somerset);

    const list = await api().execute('query { municipalities(state: "MD") { placeId name boundaryAvailable } }');
    expect(list.body.errors).toBeUndefined();
    const options = (list.body.data as { municipalities: { placeId: string; name: string; boundaryAvailable: boolean }[] })
      .municipalities;
    expect(options.map((option) => [option.name, option.boundaryAvailable])).toEqual([
      ['Annapolis', false],
      ['Baltimore', false],
      ['Rockville', true],
      ['Somerset', true],
    ]);
    expect(options.find((option) => option.name === 'Baltimore')?.placeId).toBe(baltimore);

    const placeId = options.find((option) => option.name === 'Rockville')?.placeId;
    expect(placeId).toBe(rockville);
    const outline = await api().execute(
      'query($id: ID!) { districtBoundary(placeId: $id) { placeId type bbox geojson } }',
      { id: placeId },
    );
    expect(outline.body.errors).toBeUndefined();
    const boundary = (outline.body.data as { districtBoundary: { type: string; bbox: number[]; geojson: { type: string } } })
      .districtBoundary;
    expect(boundary.type).toBe('MUNICIPALITY');
    expect(['Polygon', 'MultiPolygon']).toContain(boundary.geojson.type);
    expect(boundary.bbox).toEqual([-77.17, 39.07, -77.15, 39.09]);

    const none = await api().execute('query($id: ID!) { districtBoundary(placeId: $id) { placeId } }', { id: baltimore });
    expect(none.body.data).toEqual({ districtBoundary: null });
  });

  it('gives an empty list for an unknown state and accepts a state name', async () => {
    await place('Rockville');
    expect((await api().execute('query { municipalities(state: "ZZ") { name } }')).body.data).toEqual({ municipalities: [] });
    expect((await api().execute('query { municipalities(state: "maryland") { name } }')).body.data).toEqual({
      municipalities: [{ name: 'Rockville' }],
    });
  });

  it('keeps a city of many islets under the size limit, keeping the main island', async () => {
    const islandCity = await place('Island city', { state: 'SC' });
    await islands(islandCity);
    const result = await api().execute('query($id: ID!) { districtBoundary(placeId: $id) { bbox geojson } }', { id: islandCity });
    expect(result.body.errors).toBeUndefined();
    const boundary = (result.body.data as { districtBoundary: { bbox: number[]; geojson: unknown } }).districtBoundary;
    expect(JSON.stringify(boundary.geojson).length).toBeLessThanOrEqual(MUNICIPAL_GEOJSON_MAX);
    expect(JSON.stringify(boundary.geojson)).toContain('-79.95');
    // The bbox still covers the whole place.
    expect(boundary.bbox[0]).toBeCloseTo(-79.95, 5);
  });

  it('keeps a ragged city outline under the size limit at every detail level', async () => {
    const charleston = await place('Charleston city', { state: 'SC' });
    await ragged(charleston);
    // Without the cap, the default (MEDIUM) simplification would be far over the limit.
    const [plain] = await owner.$queryRaw<Array<{ bytes: number }>>`
      SELECT length(ST_AsGeoJSON(ST_SimplifyPreserveTopology(boundary,
               GREATEST(ST_XMax(boundary) - ST_XMin(boundary), ST_YMax(boundary) - ST_YMin(boundary)) / 2000), 5))::int AS bytes
      FROM jurisdictions WHERE id = ${charleston}::uuid`;
    expect(plain?.bytes).toBeGreaterThan(MUNICIPAL_GEOJSON_MAX);
    for (const detail of ['LOW', 'MEDIUM', 'HIGH']) {
      const result = await api().execute(
        'query($id: ID!, $detail: BoundaryDetail) { districtBoundary(placeId: $id, detail: $detail) { geojson } }',
        { id: charleston, detail },
      );
      expect(result.body.errors).toBeUndefined();
      const geojson = (result.body.data as { districtBoundary: { geojson: unknown } }).districtBoundary.geojson;
      expect(JSON.stringify(geojson).length).toBeLessThanOrEqual(MUNICIPAL_GEOJSON_MAX);
    }
  });
});
