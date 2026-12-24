import type { AddressSuggester } from './clients/places.js';
import { describe, expect, it } from 'vitest';
import { Authz, anonymousPrincipal, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { FakeClock } from '../../lib/clock.js';
import {
  CandidateExpiredError,
  GeocoderUnavailableError,
  LocationNotFoundError,
  LocationOutsideUsError,
  LookupNotFoundError,
} from '../../lib/errors.js';
import { FakeRandom } from '../../lib/random.js';
import {
  county,
  districtA,
  districtB,
  municipality,
  pointInsideA,
  pointInsideB,
  pointNearBorder,
  pointOutside,
  zcta,
  type GeoJsonPolygon,
} from '../../../test/fixtures/geo/squares.js';
import { FakeGeocoder } from '../../../test/fakes/geocoder.js';
import type {
  GovLevel,
  JurisdictionType,
  OfficeRecord,
  ServiceRecord,
} from '../civic/civic.dto.js';
import type { CivicReadPort } from '../civic/civic.service.js';
import { GoogleGeocoder, type Candidate, type GeocoderHttpResponse } from './clients/geocoder.js';
import type { AnalyticsEventProps, SavedLookup } from './lookup.dto.js';
import type { InstitutionRecord } from '../institutions/institutions.dto.js';
import type { CreateLookupInput, LookupStore } from './lookup.repo.js';
import { LookupService, officeShown, placeShown, type CardOwner, type SpatialPort } from './lookup.service.js';
import { DEFAULT_CARD_SHARING_FLAGS } from '../resident-settings/resident-settings.dto.js';

type NoRawQuery = 'rawQuery' extends keyof CreateLookupInput ? never : true;
const noRawQuery: NoRawQuery = true;

const NOW = new Date('2026-06-01T00:00:00.000Z');
const SECRET = 'unit-test-link-signing-secret-32';
const METRES_PER_LAT = 111_320;

const IDS = {
  a: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  b: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  county: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  city: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  zcta: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  officeEarly: '11111111-1111-4111-8111-111111111111',
  officeLate: '22222222-2222-4222-8222-222222222222',
  senator: '33333333-3333-4333-8333-333333333333',
  stateSenator: '44444444-4444-4444-8444-444444444444',
  otherCounty: '55555555-5555-4555-8555-555555555555',
};

/** Overlaps the eastern half of the ZCTA and does not contain pointInsideA. */
const nextStateCounty: GeoJsonPolygon = {
  type: 'Polygon',
  coordinates: [
    [
      [-77.03, 38.885],
      [-77.015, 38.885],
      [-77.015, 38.905],
      [-77.03, 38.905],
      [-77.03, 38.885],
    ],
  ],
};

interface Feature {
  id: string;
  level: GovLevel;
  type: JurisdictionType;
  name: string;
  polygon: GeoJsonPolygon;
  zip?: string;
  state?: string;
}

const FEATURES: Feature[] = [
  {
    id: IDS.a,
    level: 'FEDERAL',
    type: 'CONGRESSIONAL_DISTRICT',
    name: 'District A',
    polygon: districtA,
  },
  {
    id: IDS.b,
    level: 'FEDERAL',
    type: 'CONGRESSIONAL_DISTRICT',
    name: 'District B',
    polygon: districtB,
  },
  {
    id: IDS.county,
    level: 'COUNTY',
    type: 'COUNTY',
    name: 'Sample County',
    polygon: county,
    state: 'DC',
  },
  {
    id: IDS.otherCounty,
    level: 'COUNTY',
    type: 'COUNTY',
    name: 'Next County',
    polygon: nextStateCounty,
    state: 'VA',
  },
  {
    id: IDS.city,
    level: 'MUNICIPAL',
    type: 'MUNICIPALITY',
    name: 'Sample City',
    polygon: municipality,
  },
  { id: IDS.zcta, level: 'SPECIAL', type: 'ZCTA', name: 'ZCTA 20001', polygon: zcta, zip: '20001' },
];

function bounds(polygon: GeoJsonPolygon) {
  const ring = polygon.coordinates[0] ?? [];
  const lngs = ring.map((point) => point[0] ?? 0);
  const lats = ring.map((point) => point[1] ?? 0);
  return {
    minLng: Math.min(...lngs),
    maxLng: Math.max(...lngs),
    minLat: Math.min(...lats),
    maxLat: Math.max(...lats),
  };
}

function contains(polygon: GeoJsonPolygon, lng: number, lat: number): boolean {
  const box = bounds(polygon);
  return lng >= box.minLng && lng <= box.maxLng && lat >= box.minLat && lat <= box.maxLat;
}

function intersectionArea(left: GeoJsonPolygon, right: GeoJsonPolygon): number {
  const a = bounds(left);
  const b = bounds(right);
  const width = Math.max(0, Math.min(a.maxLng, b.maxLng) - Math.max(a.minLng, b.minLng));
  const height = Math.max(0, Math.min(a.maxLat, b.maxLat) - Math.max(a.minLat, b.minLat));
  return width * height;
}

function area(polygon: GeoJsonPolygon): number {
  const box = bounds(polygon);
  return (box.maxLng - box.minLng) * (box.maxLat - box.minLat);
}

class MemorySpatial implements SpatialPort {
  readonly geoms: string[] = [];

  jurisdictionsContainingPoint(lng: number, lat: number) {
    return Promise.resolve(
      FEATURES.filter((feature) => contains(feature.polygon, lng, lat)).map((feature) => ({
        id: feature.id,
        level: feature.level,
        type: feature.type,
        name: feature.name,
      })),
    );
  }

  jurisdictionsIntersectingArea(areaJurisdictionId: string, minShare = 0.01) {
    const areaFeature = FEATURES.find((feature) => feature.id === areaJurisdictionId);
    if (!areaFeature) return Promise.resolve([]);
    const hits = FEATURES.filter((feature) => feature.id !== areaJurisdictionId)
      .map((feature) => ({
        id: feature.id,
        level: feature.level,
        type: feature.type,
        state: feature.state ?? null,
        share: intersectionArea(areaFeature.polygon, feature.polygon) / area(areaFeature.polygon),
      }))
      .filter((hit) => hit.share >= minShare);
    return Promise.resolve(hits);
  }

  nearBoundary(jurisdictionId: string, lng: number, lat: number, meters = 50) {
    const feature = FEATURES.find((item) => item.id === jurisdictionId);
    if (!feature) return Promise.resolve(false);
    const metresPerLng = METRES_PER_LAT * Math.cos((lat * Math.PI) / 180);
    const near = FEATURES.some((other) => {
      if (other.id === feature.id || other.type !== feature.type) return false;
      const box = bounds(other.polygon);
      const closestLng = Math.min(Math.max(lng, box.minLng), box.maxLng);
      const closestLat = Math.min(Math.max(lat, box.minLat), box.maxLat);
      const dx = (lng - closestLng) * metresPerLng;
      const dy = (lat - closestLat) * METRES_PER_LAT;
      return Math.hypot(dx, dy) <= meters;
    });
    return Promise.resolve(near);
  }

  zctaByZip(zip: string) {
    return Promise.resolve(FEATURES.find((feature) => feature.zip === zip)?.id);
  }

  readonly places: Array<{ id: string; name: string; state: string; subtype: string | null }> = [];

  placesByNameState(name: string, state: string) {
    return Promise.resolve(
      this.places
        .filter(
          (place) =>
            place.state.toUpperCase() === state.toUpperCase() &&
            place.name.toLowerCase() === name.toLowerCase(),
        )
        .slice(0, 5),
    );
  }

  setLookupGeom(_id: string, geojson: string) {
    this.geoms.push(geojson);
    return Promise.resolve(1);
  }
}

function office(id: string, name: string, displayOrder: number): OfficeRecord {
  return {
    id,
    slug: name.toLowerCase().replace(/ /g, '-'),
    name,
    seatLabel: null,
    selectionMethod: 'ELECTED',
    displayOrder,
    whyTemplate: null,
    phone: null,
    email: null,
    website: null,
    contactUrl: null,
    holderUnknown: false,
    status: 'ACTIVE',
    lastUpdatedAt: NOW,
    freshnessOverride: 'NONE',
    source: { name: 'Clerk', url: 'https://example.test/source', freshnessDays: 90 },
    jurisdiction: {
      id: IDS.a,
      name: 'District A',
      level: 'FEDERAL',
      type: 'CONGRESSIONAL_DISTRICT',
      districtCode: '1',
      state: 'DC',
      website: null,
    },
    addresses: [],
    currentTerm: null,
  };
}

function serviceRow(index: number): ServiceRecord {
  return {
    id: `service-${index}`,
    title: `Service ${index}`,
    description: 'Help',
    url: 'https://example.test/help',
    phoneContact: null,
    category: { id: 'cat-1', name: 'Help', sortOrder: 1 },
    createdAt: NOW,
    status: 'ACTIVE',
  };
}

class MemoryLookups implements LookupStore {
  readonly created: CreateLookupInput[] = [];
  readonly rows: SavedLookup[] = [];

  create(input: CreateLookupInput): Promise<SavedLookup> {
    this.created.push(input);
    const row: SavedLookup = {
      id: `lookup-${this.rows.length + 1}`,
      token: input.token,
      userId: input.userId,
      method: input.method,
      displayLabel: input.displayLabel,
      zip: input.zip,
      jurisdictionIds: input.jurisdictionIds,
      confidence: input.confidence,
      partialLevels: input.partialLevels,
      levelDetail: input.levelDetail,
      latencyMs: input.latencyMs,
      expiresAt: input.expiresAt,
    };
    this.rows.push(row);
    return Promise.resolve(row);
  }

  findByToken(token: string): Promise<SavedLookup | null> {
    return Promise.resolve(this.rows.find((row) => row.token === token) ?? null);
  }

  findById(id: string): Promise<SavedLookup | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }
}

function candidate(
  point: { coordinates: [number, number] },
  extras: Partial<Candidate> = {},
): Candidate {
  const [lng, lat] = point.coordinates;
  const row: Candidate = {
    displayLabel: extras.displayLabel ?? 'Geocoded place',
    lat,
    lng,
    country: extras.country ?? 'US',
    precision: extras.precision ?? 'ROOFTOP',
  };
  if (extras.zip) row.zip = extras.zip;
  if (extras.city) row.city = extras.city;
  if (extras.state) row.state = extras.state;
  return row;
}

function anonymous(): ServiceContext {
  return {
    requestId: 'req-1',
    principal: anonymousPrincipal,
    authz: new Authz(anonymousPrincipal),
    ipHash: 'hash',
  };
}

function resident(): ServiceContext {
  const principal: Principal = {
    kind: 'resident',
    userId: 'user-1',
    status: 'ACTIVE',
    termsAccepted: true,
    sessionId: 'session-1',
  };
  return { requestId: 'req-2', principal, authz: new Authz(principal), ipHash: 'hash' };
}

function briefsFor(ids: string[]) {
  return FEATURES.filter((feature) => ids.includes(feature.id)).map((feature) => ({
    id: feature.id,
    name: feature.name,
    level: feature.level,
    type: feature.type,
    state: feature.state ?? null,
  }));
}

function world(extra: { suggester?: AddressSuggester } = {}) {
  const repo = new MemoryLookups();
  const spatial = new MemorySpatial();
  const geocoder = new FakeGeocoder();
  const events: Array<{ name: string; props: AnalyticsEventProps }> = [];
  const offices = [
    office(IDS.officeLate, 'Later Office', 2),
    office(IDS.officeEarly, 'Earlier Office', 1),
  ];
  const civic: CivicReadPort = {
    jurisdictionBriefs: (ids) => Promise.resolve(briefsFor(ids)),
    officesForJurisdictions: (ids) =>
      Promise.resolve(offices.filter((row) => ids.includes(row.jurisdiction.id))),
    servicesForLinks: () => Promise.resolve([1, 2, 3, 4, 5, 6].map(serviceRow)),
  };
  const service = new LookupService({
    repo,
    spatial,
    geocoder,
    civic,
    follows: (_userId, officeId) => officeId === IDS.officeEarly,
    analytics: { track: (name, props) => events.push({ name, props }) },
    clock: new FakeClock(NOW),
    random: new FakeRandom(),
    signingSecret: SECRET,
    anonTtlDays: 30,
    ...extra,
  });
  return { service, repo, spatial, geocoder, events, offices, clock: new FakeClock(NOW) };
}

describe('LookupService', () => {
  it('suggests addresses for 3+ characters and shows none when the provider fails', async () => {
    const asked: string[] = [];
    const working = world({
      suggester: {
        suggest: (query) => {
          asked.push(query);
          return Promise.resolve(
            ['A', 'B', 'C', 'D', 'E', 'F'].map((letter) => ({
              placeId: letter,
              text: `${letter} Street`,
            })),
          );
        },
      },
    });
    await expect(working.service.addressSuggestions(anonymous(), 'ne')).resolves.toEqual([]);
    const five = await working.service.addressSuggestions(anonymous(), '  new york ');
    expect(five).toHaveLength(5);
    expect(asked).toEqual(['new york']);
    const failing = world({ suggester: { suggest: () => Promise.reject(new Error('down')) } });
    await expect(failing.service.addressSuggestions(anonymous(), 'new york')).resolves.toEqual([]);
  });

  it('resolves a rooftop point inside district A as EXACT and a point 20m from the border as LIKELY', async () => {
    expect(noRawQuery).toBe(true);
    const scene = world();
    const inside = candidate(pointInsideA, { displayLabel: 'Inside A', zip: '20001' });
    const near = candidate(pointNearBorder, { displayLabel: 'Near border', zip: '20001' });
    const approximate = candidate(pointInsideA, {
      displayLabel: 'Approximate',
      precision: 'APPROXIMATE',
      zip: '20001',
    });
    const geocoder = new FakeGeocoder([[inside], [near], [approximate]]);
    const rebuilt = rebuild(scene, geocoder);

    const exact = await rebuilt.service.resolveLocation(anonymous(), {
      query: '1600 Pennsylvania Avenue NW',
    });
    expect(exact).toMatchObject({ status: 'RESOLVED', confidence: 'EXACT' });
    expect(rebuilt.repo.created[0]?.displayLabel).toBe('Inside A');
    expect(rebuilt.repo.created[0]?.token).toHaveLength(22);
    expect(rebuilt.repo.created[0]?.userId).toBeNull();
    expect(rebuilt.repo.created[0]?.expiresAt?.toISOString()).toBe(
      new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    );
    expect(rebuilt.repo.created[0]).not.toHaveProperty('rawQuery');
    expect(rebuilt.repo.created[0]?.partialLevels).toContain('EDUCATION');
    expect(rebuilt.spatial.geoms[0]).toContain('"type":"Point"');

    const likely = await rebuilt.service.resolveLocation(anonymous(), { query: 'Near the line' });
    expect(likely.confidence).toBe('LIKELY');

    const coarse = await rebuilt.service.resolveLocation(anonymous(), { query: 'Rough place' });
    expect(coarse.confidence).toBe('LIKELY');
  });

  it('marks a ZIP that overlaps two districts of the same type as MULTIPLE and leaves an empty level partial', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([
      [
        candidate(pointInsideA, {
          displayLabel: 'Washington, DC 20001',
          zip: '20001',
          state: 'DC',
        }),
      ],
    ]);
    const rebuilt = rebuild(scene, geocoder);
    const result = await rebuilt.service.resolveLocation(anonymous(), { query: '20001' });
    expect(result.confidence).toBe('MULTIPLE');
    expect(rebuilt.repo.created[0]?.partialLevels).toContain('EDUCATION');
    expect(rebuilt.repo.created[0]?.displayLabel).toBe('Washington, DC 20001');
    expect(rebuilt.repo.created[0]?.jurisdictionIds).toContain(IDS.county);
    expect(rebuilt.repo.created[0]?.jurisdictionIds).not.toContain(IDS.otherCounty);
    expect(rebuilt.spatial.geoms).toHaveLength(0);
    const card = await rebuilt.service.civicCard(anonymous(), { token: result.token });
    const federal = card.levels.find((level) => level.level === 'FEDERAL');
    expect(federal?.notice).toBe('Your ZIP code overlaps District A and District B.');
  });

  it('builds a civic card in fixed level order with coverage, a five-service preview, and follow state', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([
      [candidate(pointInsideA, { displayLabel: 'Inside A', zip: '20001' })],
    ]);
    // The owner shows officials, so a visitor sees the offices (without follow state).
    const rebuilt = rebuild(scene, geocoder, new FakeClock(NOW), {
      'user-1': ownerWith({ showRepresentatives: true }),
    });
    const resolved = await rebuilt.service.resolveLocation(resident(), {
      query: '1600 Pennsylvania Avenue NW',
    });
    expect(rebuilt.repo.created[0]?.userId).toBe('user-1');
    expect(rebuilt.repo.created[0]?.expiresAt).toBeNull();

    const card = await rebuilt.service.civicCard(resident(), { token: resolved.token });
    expect(card.levels.map((level) => level.level)).toEqual([
      'FEDERAL',
      'STATE',
      'COUNTY',
      'MUNICIPAL',
      'EDUCATION',
      'SPECIAL',
    ]);
    expect(card.levels.find((level) => level.level === 'FEDERAL')).toMatchObject({
      coverage: 'COVERED',
    });
    expect(card.levels.find((level) => level.level === 'EDUCATION')).toMatchObject({
      coverage: 'NONE',
    });
    expect(card.levels.find((level) => level.level === 'COUNTY')).toMatchObject({
      coverage: 'PARTIAL',
      placeLabel: 'Sample County, District of Columbia',
      places: [{ id: IDS.county, name: 'Sample County', type: 'COUNTY', state: 'DC' }],
    });
    expect(card.levels.find((level) => level.level === 'FEDERAL')?.placeLabel).toBeNull();
    expect(
      card.levels.find((level) => level.level === 'FEDERAL')?.offices.map((row) => row.name),
    ).toEqual(['Earlier Office', 'Later Office']);
    const shown = card.levels.find((level) => level.level === 'FEDERAL')?.offices[0];
    expect(shown?.isFollowed).toBe(true);
    expect(shown?.whyItApplies?.length).toBeGreaterThan(0);
    expect(shown?.source.name).toBe('Clerk');
    expect(shown?.lastUpdatedAt).toBeInstanceOf(Date);
    expect(card.servicesPreview).toHaveLength(5);

    const anon = await rebuilt.service.civicCard(anonymous(), { token: resolved.token });
    expect(
      anon.levels.find((level) => level.level === 'FEDERAL')?.offices[0]?.isFollowed,
    ).toBeNull();
  });

  it('lists a United States Senator under Federal and leaves a state senator under State', async () => {
    const scene = world();
    scene.offices.push({
      ...office(IDS.senator, 'United States Senator, Class 1', 0),
      jurisdiction: {
        id: IDS.a,
        name: 'Maryland',
        level: 'STATE',
        type: 'STATE',
        districtCode: null,
        state: 'MD',
        website: null,
      },
    });
    scene.offices.push({
      ...office(IDS.stateSenator, 'State Senator, District 18', 3),
      jurisdiction: {
        id: IDS.a,
        name: 'Maryland',
        level: 'STATE',
        type: 'STATE_SENATE_DISTRICT',
        districtCode: '18',
        state: 'MD',
        website: null,
      },
    });
    const geocoder = new FakeGeocoder([
      [candidate(pointInsideA, { displayLabel: 'Inside A', zip: '20001' })],
    ]);
    const rebuilt = rebuild(scene, geocoder);
    const resolved = await rebuilt.service.resolveLocation(anonymous(), {
      query: '1600 Pennsylvania Avenue NW',
    });
    const card = await rebuilt.service.civicCard(anonymous(), { token: resolved.token });
    const federal =
      card.levels.find((level) => level.level === 'FEDERAL')?.offices.map((row) => row.name) ?? [];
    const state =
      card.levels.find((level) => level.level === 'STATE')?.offices.map((row) => row.name) ?? [];
    expect(federal).toContain('United States Senator, Class 1');
    expect(federal).not.toContain('State Senator, District 18');
    expect(state).toEqual(['State Senator, District 18']);
  });

  it('asks the resident to choose when one state has two places with the same name', async () => {
    const scene = world();
    scene.spatial.places.push(
      { id: IDS.city, name: 'Rockville', state: 'MD', subtype: null },
      { id: IDS.a, name: 'Rockville', state: 'MD', subtype: 'CDP' },
    );
    const geocoder = new FakeGeocoder([
      [candidate(pointInsideA, { displayLabel: 'Rockville', city: 'Rockville', state: 'MD' })],
    ]);
    const rebuilt = rebuild(scene, geocoder);
    const pending = await rebuilt.service.resolveLocation(anonymous(), { query: 'Rockville, MD' });
    expect(pending.status).toBe('NEEDS_CONFIRMATION');
    expect(pending.candidates.map((item) => item.displayLabel).sort()).toEqual([
      'Rockville (CDP), MD',
      'Rockville, MD',
    ]);
    expect(rebuilt.repo.created).toHaveLength(0);
    const chosen = pending.candidates.find((item) => item.displayLabel.includes('CDP'));
    const confirmed = await rebuilt.service.confirmLocationCandidate(anonymous(), {
      candidateToken: chosen?.candidateToken ?? '',
    });
    expect(confirmed.status).toBe('RESOLVED');
    expect(rebuilt.repo.created[0]?.displayLabel).toBe('Rockville (CDP), MD');
    expect(rebuilt.repo.created[0]?.jurisdictionIds).toContain(IDS.a);
  });

  it('uses the city point when the Census spells the city another way', async () => {
    const scene = world();
    scene.spatial.places.push({
      id: IDS.city,
      name: 'St. Clairsville',
      state: 'MD',
      subtype: null,
    });
    const geocoder = new FakeGeocoder([
      [
        candidate(pointInsideA, {
          displayLabel: 'Saint Clairsville',
          city: 'Saint Clairsville',
          state: 'MD',
        }),
      ],
    ]);
    const rebuilt = rebuild(scene, geocoder);
    const result = await rebuilt.service.resolveLocation(anonymous(), {
      query: 'Saint Clairsville, MD',
    });
    expect(result.status).toBe('RESOLVED');
    expect(rebuilt.repo.created[0]?.jurisdictionIds).toContain(IDS.a);
  });

  it('rejects missing places, places outside the US, timeouts, and unknown or expired cards', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([
      [candidate(pointOutside, { displayLabel: 'Outside' })],
      [],
      [candidate(pointInsideA, { displayLabel: 'Paris', country: 'FR' })],
      'timeout',
    ]);
    const rebuilt = rebuild(scene, geocoder);
    await expect(
      rebuilt.service.resolveLocation(anonymous(), { query: 'Nowhere Road' }),
    ).rejects.toBeInstanceOf(LocationNotFoundError);
    await expect(
      rebuilt.service.resolveLocation(anonymous(), { query: 'Empty Road' }),
    ).rejects.toBeInstanceOf(LocationNotFoundError);
    await expect(
      rebuilt.service.resolveLocation(anonymous(), { query: 'Paris France' }),
    ).rejects.toBeInstanceOf(LocationOutsideUsError);
    await expect(
      rebuilt.service.resolveLocation(anonymous(), { query: 'Slow Road' }),
    ).rejects.toBeInstanceOf(GeocoderUnavailableError);
    await expect(
      rebuilt.service.civicCard(anonymous(), { token: 'missing-token' }),
    ).rejects.toBeInstanceOf(LookupNotFoundError);

    const saved = await rebuilt.repo.create({
      token: 'expired-token-00000000',
      userId: null,
      method: 'ADDRESS',
      displayLabel: 'Old',
      zip: null,
      jurisdictionIds: [],
      confidence: 'EXACT',
      partialLevels: [],
      levelDetail: { levels: [] },
      latencyMs: 1,
      expiresAt: new Date(NOW.getTime() - 1000),
    });
    await expect(
      rebuilt.service.civicCard(anonymous(), { token: saved.token }),
    ).rejects.toBeInstanceOf(LookupNotFoundError);
  });

  it('asks the resident to confirm several candidates and rejects an expired candidate token', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([
      [
        candidate(pointInsideA, { displayLabel: 'First match', zip: '20001' }),
        candidate(pointInsideA, { displayLabel: 'Second match', zip: '20001' }),
      ],
    ]);
    const clock = new FakeClock(NOW);
    const rebuilt = rebuild(scene, geocoder, clock);
    const pending = await rebuilt.service.resolveLocation(anonymous(), { query: 'Ambiguous Ave' });
    expect(pending.status).toBe('NEEDS_CONFIRMATION');
    expect(pending.candidates).toHaveLength(2);
    expect(rebuilt.repo.created).toHaveLength(0);
    const token = pending.candidates[0]?.candidateToken ?? '';
    const confirmed = await rebuilt.service.confirmLocationCandidate(anonymous(), {
      candidateToken: token,
    });
    expect(confirmed).toMatchObject({ status: 'RESOLVED', confidence: 'EXACT' });
    clock.advance(11 * 60 * 1000);
    await expect(
      rebuilt.service.confirmLocationCandidate(anonymous(), { candidateToken: token }),
    ).rejects.toBeInstanceOf(CandidateExpiredError);
  });

  it('records lookup analytics without the address, email, token, or raw query', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([
      [candidate(pointInsideA, { displayLabel: 'Inside A', zip: '20001' })],
    ]);
    const rebuilt = rebuild(scene, geocoder);
    await rebuilt.service.resolveLocation(anonymous(), { query: '1600 Pennsylvania Avenue NW' });
    const names = rebuilt.events.map((event) => event.name);
    expect(names).toContain('lookup_started');
    expect(names).toContain('lookup_completed');
    const allowed = new Set(['method', 'confidence', 'latencyMs', 'zip', 'countyId']);
    for (const event of rebuilt.events) {
      for (const key of Object.keys(event.props)) expect(allowed.has(key)).toBe(true);
      const encoded = JSON.stringify(event.props);
      expect(encoded).not.toContain('1600 Pennsylvania');
      expect(encoded).not.toContain('@');
    }
    const completed = rebuilt.events.find((event) => event.name === 'lookup_completed');
    expect(completed?.props).toMatchObject({
      method: 'ADDRESS',
      confidence: 'EXACT',
      zip: '20001',
      countyId: IDS.county,
    });
  });
});

function rebuild(
  scene: ReturnType<typeof world>,
  geocoder: FakeGeocoder,
  clock: FakeClock = new FakeClock(NOW),
  owners?: Record<string, CardOwner>,
) {
  const service = new LookupService({
    ...(owners ? { cardOwners: (userId: string) => Promise.resolve(owners[userId] ?? null) } : {}),
    repo: scene.repo,
    spatial: scene.spatial,
    geocoder,
    civic: {
      jurisdictionBriefs: (ids) => Promise.resolve(briefsFor(ids)),
      officesForJurisdictions: (ids) =>
        Promise.resolve(scene.offices.filter((row) => ids.includes(row.jurisdiction.id))),
      servicesForLinks: () => Promise.resolve([1, 2, 3, 4, 5, 6].map(serviceRow)),
    },
    follows: (_userId, officeId) => officeId === IDS.officeEarly,
    analytics: { track: (name, props) => scene.events.push({ name, props }) },
    clock,
    random: new FakeRandom(),
    signingSecret: SECRET,
    anonTtlDays: 30,
  });
  return { ...scene, service, clock };
}

describe('GoogleGeocoder', () => {
  it('requests US results, maps rooftop precision, and opens the breaker after repeated failures', async () => {
    const urls: string[] = [];
    const ok = {
      status: 'OK',
      results: [
        {
          formatted_address: '1 Main St',
          geometry: { location: { lat: 38.895, lng: -77.035 }, location_type: 'ROOFTOP' },
          address_components: [
            { long_name: 'United States', short_name: 'US', types: ['country', 'political'] },
            { long_name: '20001', short_name: '20001', types: ['postal_code'] },
          ],
        },
      ],
    };
    const fetch = (url: string): Promise<GeocoderHttpResponse> => {
      urls.push(url);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(ok),
        headers: { get: () => null },
      });
    };
    const geocoder = new GoogleGeocoder({
      apiKey: 'test-key',
      fetch,
      clock: new FakeClock(NOW),
      random: new FakeRandom(),
      sleep: () => Promise.resolve(),
    });
    const [hit] = await geocoder.geocode('1 Main St');
    expect(hit).toMatchObject({ precision: 'ROOFTOP', country: 'US', zip: '20001' });
    const called = new URL(urls[0] ?? '');
    expect(called.searchParams.get('components')).toBe('country:US');

    let attempts = 0;
    const failing = new GoogleGeocoder({
      apiKey: 'test-key',
      fetch: () => {
        attempts += 1;
        return Promise.resolve({
          ok: false,
          status: 400,
          json: () => Promise.resolve({}),
          headers: { get: () => null },
        });
      },
      clock: new FakeClock(NOW),
      random: new FakeRandom(),
      sleep: () => Promise.resolve(),
    });
    for (let i = 0; i < 5; i += 1) {
      await expect(failing.geocode('bad')).rejects.toBeInstanceOf(GeocoderUnavailableError);
    }
    expect(attempts).toBe(5);
    await expect(failing.geocode('bad')).rejects.toBeInstanceOf(GeocoderUnavailableError);
    expect(attempts).toBe(5);
  });

  it('turns a geocoder timeout into GeocoderUnavailableError', async () => {
    let attempts = 0;
    const geocoder = new GoogleGeocoder({
      apiKey: 'test-key',
      fetch: () => {
        attempts += 1;
        const error = new Error('timed out');
        error.name = 'TimeoutError';
        return Promise.reject(error);
      },
      clock: new FakeClock(NOW),
      random: new FakeRandom(),
      sleep: () => Promise.resolve(),
    });
    await expect(geocoder.geocode('slow')).rejects.toBeInstanceOf(GeocoderUnavailableError);
    expect(attempts).toBe(3);
  });
});

function ownerWith(flags: Partial<CardOwner> = {}): CardOwner {
  return { ...DEFAULT_CARD_SHARING_FLAGS, displayName: 'Pat Resident', photoUrl: null, ...flags };
}

const OWNER_VIEW_SHARING = {
  shared: false,
  ownerName: null,
  ownerPhotoUrl: null,
  showsPlace: true,
  showsDistricts: true,
  showsPhoto: true,
  showsState: true,
  showsCounty: true,
  showsMunicipality: true,
  showsCongressionalDistrict: true,
  showsStateLegislativeDistrict: true,
  showsCountyCouncilDistrict: true,
  showsSchoolDistrict: true,
  showsRepresentatives: true,
};

describe('Civic Card districts and sharing', () => {
  const owner: CardOwner = ownerWith();

  async function addressCard(
    point: { coordinates: [number, number] },
    owners: Record<string, CardOwner> = { 'user-1': owner },
  ) {
    const scene = world();
    const geocoder = new FakeGeocoder([[candidate(point, { displayLabel: '12 Main St, Sample City', zip: '20001' })]]);
    const rebuilt = rebuild(scene, geocoder, new FakeClock(NOW), owners);
    const resolved = await rebuilt.service.resolveLocation(resident(), { query: '12 Main St' });
    return { ...rebuilt, token: resolved.token as string };
  }

  it('gives every district kind its own status, confirming a precise address', async () => {
    const { service, token } = await addressCard(pointInsideA);
    const card = await service.civicCard(resident(), { token });
    expect(card.districts.map((row) => row.kind)).toEqual([
      'CONGRESSIONAL',
      'STATE_SENATE',
      'STATE_HOUSE',
      'COUNTY_COUNCIL',
      'MUNICIPALITY',
      'SCHOOL',
      'SPECIAL',
    ]);
    const byKind = new Map(card.districts.map((row) => [row.kind, row]));
    expect(byKind.get('CONGRESSIONAL')).toMatchObject({
      matchStatus: 'CONFIRMED',
      places: [{ id: IDS.a, matchStatus: 'CONFIRMED' }],
    });
    expect(byKind.get('MUNICIPALITY')?.matchStatus).toBe('CONFIRMED');
    // No state on record for this place, so CivicLink cannot say whether the district exists.
    expect(byKind.get('STATE_SENATE')).toMatchObject({ kind: 'STATE_SENATE', matchStatus: 'DATA_UNAVAILABLE', places: [] });
    expect(byKind.get('STATE_SENATE')?.matchReason).toMatch(/does not have this boundary layer/);
    expect(card.sharing).toEqual(OWNER_VIEW_SHARING);
    expect(card.displayLabel).toBe('12 Main St, Sample City');
  });

  it('only estimates a district for a point near its edge', async () => {
    const { service, token } = await addressCard(pointNearBorder);
    const card = await service.civicCard(resident(), { token });
    expect(card.districts.find((row) => row.kind === 'CONGRESSIONAL')?.matchStatus).toBe('ESTIMATED');
  });

  it('never confirms a place from a ZIP code and asks to confirm a ZIP spanning two districts', async () => {
    const scene = world();
    const geocoder = new FakeGeocoder([[candidate(pointInsideA, { displayLabel: 'Washington, DC 20001', zip: '20001', state: 'DC' })]]);
    const rebuilt = rebuild(scene, geocoder);
    const resolved = await rebuilt.service.resolveLocation(anonymous(), { query: '20001' });
    const card = await rebuilt.service.civicCard(anonymous(), { token: resolved.token as string });
    const congressional = card.districts.find((row) => row.kind === 'CONGRESSIONAL');
    expect(congressional?.matchStatus).toBe('NEEDS_CONFIRMATION');
    expect(congressional?.places.map((place) => place.id).sort()).toEqual([IDS.a, IDS.b].sort());
    const statuses = card.levels.flatMap((level) => level.places.map((place) => place.matchStatus));
    expect(statuses).not.toContain('CONFIRMED');
    expect(card.levels.find((level) => level.level === 'COUNTY')?.places[0]?.matchStatus).toBe('ESTIMATED');
  });

  it('leaves ZIP code areas out of the card places', async () => {
    const { service, repo, token } = await addressCard(pointInsideA);
    const row = repo.rows.find((item) => item.token === token);
    // The lookup itself matched the ZIP code area at the SPECIAL level ...
    expect(JSON.stringify(row?.levelDetail)).toContain(IDS.zcta);
    const card = await service.civicCard(resident(), { token });
    // ... but the card does not list it as a special district.
    const places = card.levels.flatMap((level) => level.places);
    expect(places.map((place) => place.type)).not.toContain('ZCTA');
    expect(card.levels.find((level) => level.level === 'SPECIAL')).toMatchObject({
      places: [],
      coverage: 'NONE',
      confidence: 'UNRESOLVED',
    });
  });

  it('never shows the street address through a shared link', async () => {
    const { service, token } = await addressCard(pointInsideA);
    const shared = await service.civicCard(anonymous(), { token });
    expect(shared.displayLabel).toBe('Sample City, Sample County');
    expect(JSON.stringify(shared)).not.toContain('12 Main St');
    expect(shared.sharing).toMatchObject({ shared: true, ownerName: null, ownerPhotoUrl: null, showsPlace: true, showsDistricts: true });
    expect(shared.districts).toHaveLength(7);
    // Officials are off by default on a card someone owns.
    expect(shared.sharing.showsRepresentatives).toBe(false);
    expect(shared.levels.flatMap((level) => level.offices)).toEqual([]);
  });

  it("applies the owner's choices: name shown, place and districts hidden", async () => {
    const { service, token } = await addressCard(pointInsideA, {
      'user-1': ownerWith({
        showName: true,
        showRepresentatives: true,
        showState: false,
        showCounty: false,
        showMunicipality: false,
        showCongressionalDistrict: false,
        showStateLegislativeDistrict: false,
        showCountyCouncilDistrict: false,
        showSchoolDistrict: false,
      }),
    });
    const shared = await service.civicCard(anonymous(), { token });
    expect(shared.sharing).toMatchObject({ shared: true, ownerName: 'Pat Resident', showsPlace: false, showsDistricts: false });
    expect(shared.communityPoint).toBeNull();
    expect(shared.displayLabel).toBe('');
    expect(shared.districts).toEqual([]);
    const places = shared.levels.flatMap((level) => level.places.map((place) => place.type));
    expect(places).not.toContain('CONGRESSIONAL_DISTRICT');
    expect(places).not.toContain('COUNTY');
    expect(places).not.toContain('MUNICIPALITY');
    expect(shared.levels.every((level) => level.placeLabel === null)).toBe(true);
    // The test offices sit on a congressional district, so they are district offices.
    expect(shared.levels.flatMap((level) => level.offices)).toEqual([]);

    const own = await service.civicCard(resident(), { token });
    expect(own.displayLabel).toBe('12 Main St, Sample City');
    expect(own.sharing.shared).toBe(false);
  });

  it('reads lookups saved before precision was recorded from their level confidence', async () => {
    const { service, repo, token } = await addressCard(pointInsideA);
    const row = repo.rows.find((item) => item.token === token);
    const detail = row?.levelDetail as { levels: unknown[]; precise?: boolean };
    delete detail.precise;
    detail.levels = (detail.levels as Array<{ members: Array<{ near?: boolean }> }>).map((level) => ({
      ...level,
      members: level.members.map(({ near: _near, ...member }) => member),
    }));
    const card = await service.civicCard(resident(), { token });
    expect(card.districts.find((item) => item.kind === 'CONGRESSIONAL')?.matchStatus).toBe('CONFIRMED');
  });
});

describe('Civic Card granular sharing', () => {
  async function sharedCard(flags: Partial<CardOwner>, spatial: Partial<SpatialPort> = {}) {
    const scene = world();
    Object.assign(scene.spatial, spatial);
    const geocoder = new FakeGeocoder([[candidate(pointInsideA, { displayLabel: '12 Main St, Sample City', zip: '20001' })]]);
    const rebuilt = rebuild(scene, geocoder, new FakeClock(NOW), { 'user-1': ownerWith(flags) });
    const resolved = await rebuilt.service.resolveLocation(resident(), { query: '12 Main St' });
    const token = resolved.token as string;
    return {
      shared: await rebuilt.service.civicCard(anonymous(), { token }),
      own: await rebuilt.service.civicCard(resident(), { token }),
    };
  }

  it('hides each place on its own and rebuilds the label from what is shown', async () => {
    const { shared } = await sharedCard({ showCounty: false });
    expect(shared.displayLabel).toBe('Sample City');
    const types = shared.levels.flatMap((level) => level.places.map((place) => place.type));
    expect(types).not.toContain('COUNTY');
    expect(types).toContain('MUNICIPALITY');
    expect(shared.levels.find((level) => level.level === 'COUNTY')?.placeLabel).toBeNull();
    expect(shared.sharing).toMatchObject({ showsCounty: false, showsMunicipality: true, showsPlace: true });
  });

  it('leaves out only the district kinds the owner hides', async () => {
    const { shared } = await sharedCard({ showCongressionalDistrict: false });
    expect(shared.districts.map((row) => row.kind)).toEqual(['STATE_SENATE', 'STATE_HOUSE', 'COUNTY_COUNCIL', 'MUNICIPALITY', 'SCHOOL']);
  });

  it('shows the photo and name only when chosen, and never on the owner view', async () => {
    const hidden = await sharedCard({ photoUrl: '/media/profile-photos/abcdefghijklmnop' });
    expect(hidden.shared.sharing.ownerPhotoUrl).toBeNull();
    const shown = await sharedCard({ showPhoto: true, showName: true, photoUrl: '/media/profile-photos/abcdefghijklmnop' });
    expect(shown.shared.sharing).toMatchObject({ ownerPhotoUrl: '/media/profile-photos/abcdefghijklmnop', ownerName: 'Pat Resident' });
    expect(shown.own.sharing.ownerPhotoUrl).toBeNull();
  });

  it('gives an approximate map point, and drops it when any place is hidden', async () => {
    const spatial = {
      zipPoint: () => Promise.resolve({ lat: 38.912345, lng: -77.017891 }),
      lookupPoint: () => Promise.resolve({ lat: 38.9001234, lng: -77.0309876 }),
    };
    const { shared, own } = await sharedCard({}, spatial);
    expect(own.communityPoint).toEqual({ lat: 38.912, lng: -77.018 });
    expect(shared.communityPoint).toEqual({ lat: 38.912, lng: -77.018 });
    const hidden = await sharedCard({ showMunicipality: false }, spatial);
    expect(hidden.shared.communityPoint).toBeNull();
  });

  it('rounds the saved point to two decimals when no ZIP code or place centre is known', async () => {
    const { own } = await sharedCard({}, { lookupPoint: () => Promise.resolve({ lat: 38.9001234, lng: -77.0309876 }) });
    expect(own.communityPoint).toEqual({ lat: 38.9, lng: -77.03 });
  });

  it('ties each office to its place choice as well as the officials choice', () => {
    const flags = { ...DEFAULT_CARD_SHARING_FLAGS, showRepresentatives: true, showStateLegislativeDistrict: false };
    expect(officeShown('STATE_HOUSE_DISTRICT', flags)).toBe(false);
    expect(officeShown('STATE', flags)).toBe(true);
    expect(officeShown('NATION', { ...flags, showRepresentatives: false })).toBe(false);
    expect(placeShown('ZCTA', flags)).toBe(false);
    expect(placeShown('SPECIAL_DISTRICT', flags)).toBe(false);
    expect(placeShown('SPECIAL_DISTRICT', { ...flags, showStateLegislativeDistrict: true })).toBe(true);
  });
});

describe('Civic Card institutions and municipal coverage', () => {
  const council: InstitutionRecord = {
    id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    slug: 'sample-county-council',
    name: 'Sample County Council',
    shortName: 'County Council',
    level: 'COUNTY',
    jurisdiction: { id: IDS.county, name: 'Sample County', level: 'COUNTY', type: 'COUNTY', districtCode: null, state: 'DC', website: null },
    kind: 'Legislative Body',
    branch: 'LEGISLATIVE',
    description: null,
    representation: null,
    participation: null,
    partisan: true,
    website: null,
    phone: null,
    email: null,
    contactUrl: null,
    meetingsUrl: null,
    legislationUrl: null,
    publicCommentUrl: null,
    sourceUrl: null,
    displayOrder: 1,
    lastVerifiedAt: null,
  };

  function scene(point: { coordinates: [number, number] }) {
    const base = world();
    const spatial = base.spatial as MemorySpatial & { typesInState?: (state: string) => Promise<JurisdictionType[]> };
    spatial.typesInState = () => Promise.resolve(['COUNTY', 'MUNICIPALITY'] as JurisdictionType[]);
    const member = { ...office('99999999-9999-4999-8999-999999999999', 'Councilmember', 1) };
    member.jurisdiction = { ...member.jurisdiction, id: IDS.county, name: 'Sample County', level: 'COUNTY', type: 'COUNTY', state: 'DC' };
    member.institution = { id: council.id, slug: council.slug, name: council.name, shortName: council.shortName, partisan: true };
    base.offices.push(member);
    const forCard = (institutionIds: string[], jurisdictionIds: string[]) =>
      Promise.resolve(institutionIds.includes(council.id) || jurisdictionIds.includes(IDS.county) ? [council] : []);
    const service = new LookupService({
      repo: base.repo,
      spatial,
      geocoder: new FakeGeocoder([[candidate(point, { displayLabel: 'Somewhere', state: 'DC', zip: '20001' })]]),
      civic: {
        jurisdictionBriefs: (ids) => Promise.resolve(briefsFor(ids)),
        officesForJurisdictions: (ids) => Promise.resolve(base.offices.filter((row) => ids.includes(row.jurisdiction.id))),
        servicesForLinks: () => Promise.resolve([]),
      },
      follows: () => false,
      institutions: { forCard, followedBy: () => Promise.resolve(new Set([council.id])) },
      analytics: { track: () => undefined },
      clock: new FakeClock(NOW),
      random: new FakeRandom(),
      signingSecret: SECRET,
      anonTtlDays: 30,
    });
    return { service, member };
  }

  it('lists the institutions of each level with the member offices that serve the place', async () => {
    const { service, member } = scene(pointInsideA);
    const result = await service.resolveLocation(resident(), { query: '1 Main St' });
    const card = await service.civicCard(resident(), { token: result.token });
    const county = card.levels.find((level) => level.level === 'COUNTY');
    expect(county?.institutions).toHaveLength(1);
    expect(county?.institutions[0]).toMatchObject({ slug: 'sample-county-council', officeIds: [member.id], isFollowed: true });
    expect(card.levels.find((level) => level.level === 'FEDERAL')?.institutions).toEqual([]);
    const anonymousCard = await service.civicCard(anonymous(), { token: result.token });
    expect(anonymousCard.levels.find((level) => level.level === 'COUNTY')?.institutions[0]?.isFollowed).toBeNull();
  });

  it('returns no city offices and an unincorporated notice outside every municipality', async () => {
    const { service } = scene(pointInsideB);
    const result = await service.resolveLocation(anonymous(), { query: '2 Rural Rd' });
    const card = await service.civicCard(anonymous(), { token: result.token });
    const municipal = card.levels.find((level) => level.level === 'MUNICIPAL');
    expect(municipal?.offices).toEqual([]);
    expect(municipal?.institutions).toEqual([]);
    expect(municipal?.notice).toBe('This location is in an unincorporated area, so it has no city or town government.');
  });

  it('keeps the municipal level when the point is inside the city', async () => {
    const { service } = scene(pointInsideA);
    const result = await service.resolveLocation(anonymous(), { query: '1 Main St' });
    const card = await service.civicCard(anonymous(), { token: result.token });
    const municipal = card.levels.find((level) => level.level === 'MUNICIPAL');
    expect(municipal?.notice).not.toMatch(/unincorporated/);
    expect(municipal?.places.map((place) => place.name)).toEqual(['Sample City']);
  });
});

