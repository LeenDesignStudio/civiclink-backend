import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AppServices } from '../../app/services.js';
import { Authz, systemPrincipal, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { appDb, ownerDb, truncateAll } from '../../../test/setup/db.js';
import { gql } from '../../../test/gql.js';
import { createJurisdiction, createOffice, createSource } from '../../../test/factories/index.js';
import { AuditRepo } from '../audit/audit.repo.js';
import { CivicRepo } from '../civic/civic.repo.js';
import { CivicService, type AuditEntry } from '../civic/civic.service.js';
import type { Candidate } from '../lookup/clients/geocoder.js';
import { OfficeGeocodingRepo } from './office-geocoding.repo.js';
import { OfficeGeocodingService } from './office-geocoding.service.js';

const NOW = new Date('2026-12-30T12:00:00.000Z');
const SESSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ADMIN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const CITY_HALL = { street: '111 Maryland Ave', city: 'Rockville', state: 'MD', zip: '20850' };
const COUNTY = { street: '101 Monroe St', city: 'Rockville', state: 'MD', zip: '20850' };

function systemCtx(): ServiceContext {
  const principal = systemPrincipal('offices.geocode');
  return { requestId: 'int', principal, authz: new Authz(principal), ipHash: 'system' };
}

function adminCtx(): ServiceContext {
  const principal: Principal = { kind: 'admin', adminId: ADMIN_ID, role: 'SUPER_ADMIN', sessionId: SESSION_ID };
  return { requestId: 'int', principal, authz: new Authz(principal), ipHash: 'hash' };
}

describe('office address coordinates', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let sourceId: string;
  let jurisdictionId: string;
  let officeId: string;
  let officeSlug: string;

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
    jurisdictionId = (await createJurisdiction(owner, sourceId)).id;
    const office = await createOffice(owner, jurisdictionId, sourceId);
    officeId = office.id;
    officeSlug = office.slug;
  });

  function geocoding(answer: (query: string) => Candidate[]) {
    const queries: string[] = [];
    const service = new OfficeGeocodingService({
      store: new OfficeGeocodingRepo(app),
      geocoder: {
        geocode: (query) => {
          queries.push(query);
          return Promise.resolve(answer(query));
        },
      },
      clock: { now: () => NOW },
      pace: () => Promise.resolve(),
    });
    return { service, queries };
  }

  const point = (lat: number, lng: number): Candidate => ({
    displayLabel: 'x',
    lat,
    lng,
    country: 'US',
    precision: 'ROOFTOP',
    state: 'MD',
  });

  it('clears the point when the address moves, and keeps it on other edits', async () => {
    const row = await owner.officeAddress.create({
      data: { officeId, label: 'Main', ...COUNTY, lat: 39.08, lng: -77.15, geocodedAt: NOW },
    });
    await app.officeAddress.update({ where: { id: row.id }, data: { hours: '9-5', phone: '240-777-0000' } });
    expect(await app.officeAddress.findUnique({ where: { id: row.id } })).toMatchObject({ lat: 39.08, lng: -77.15 });
    await app.officeAddress.update({ where: { id: row.id }, data: { street: '100 Maryland Ave' } });
    expect(await app.officeAddress.findUnique({ where: { id: row.id } })).toMatchObject({
      lat: null,
      lng: null,
      geocodedAt: null,
    });
  });

  it('rejects half a point or one off the globe', async () => {
    await expect(
      owner.officeAddress.create({ data: { officeId, label: 'Main', ...COUNTY, lat: 39.08 } }),
    ).rejects.toThrow();
    await expect(
      owner.officeAddress.create({ data: { officeId, label: 'Main', ...COUNTY, lat: 139, lng: -77 } }),
    ).rejects.toThrow();
  });

  it('geocodes each building once, reuses it for other offices, and never overwrites a newer edit', async () => {
    const other = await createOffice(owner, (await createJurisdiction(owner, sourceId)).id, sourceId);
    const a = await owner.officeAddress.create({ data: { officeId, label: 'Main', ...COUNTY } });
    const b = await owner.officeAddress.create({ data: { officeId: other.id, label: 'Main', ...COUNTY, street: '101  MONROE ST' } });
    const c = await owner.officeAddress.create({ data: { officeId: other.id, label: 'Annex', ...CITY_HALL } });
    const { service, queries } = geocoding((query) => (query.startsWith('101') ? [point(39.084, -77.152)] : []));
    const result = await service.geocodePending(systemCtx());
    expect(queries).toEqual(['101 Monroe St, Rockville, MD 20850', '111 Maryland Ave, Rockville, MD 20850']);
    expect(result).toMatchObject({ checked: 3, located: 2, unmatched: 1, requests: 2 });
    const rows = await app.officeAddress.findMany({ where: { id: { in: [a.id, b.id, c.id] } }, orderBy: { label: 'asc' } });
    expect(rows.map((row) => [row.label, row.lat, row.lng, row.geocodedAt?.toISOString()])).toEqual([
      ['Annex', null, null, NOW.toISOString()],
      ['Main', 39.084, -77.152, NOW.toISOString()],
      ['Main', 39.084, -77.152, NOW.toISOString()],
    ]);

    // A later office in the same building gets the stored point without a call.
    await owner.officeAddress.create({ data: { officeId, label: 'Branch', ...COUNTY, zip: '20850-2540' } });
    const again = geocoding(() => [point(1, 1)]);
    expect(await again.service.geocodePending(systemCtx())).toMatchObject({ checked: 1, reused: 1, requests: 0 });

    // An address edited after it was read is left for the next run.
    const moved = await owner.officeAddress.create({ data: { officeId, label: 'Moved', ...CITY_HALL, street: '1 Old Rd' } });
    const repo = new OfficeGeocodingRepo(app);
    const [pending] = await repo.pending(10);
    expect(pending?.id).toBe(moved.id);
    await app.officeAddress.update({ where: { id: moved.id }, data: { street: '2 New Rd' } });
    expect(await repo.record(pending ? [pending] : [], { lat: 39, lng: -77 }, NOW)).toBe(0);
    expect(await app.officeAddress.findUnique({ where: { id: moved.id } })).toMatchObject({ lat: null, geocodedAt: null });
  });

  it('keeps the point of an unchanged address when an admin saves the office, and queues geocoding for a new one', async () => {
    await owner.officeAddress.create({
      data: { officeId, label: 'Main', ...COUNTY, lat: 39.084, lng: -77.152, geocodedAt: NOW },
    });
    const auditRepo = new AuditRepo(app);
    let queued = 0;
    const civic = new CivicService({
      repo: new CivicRepo(app, app),
      lookups: { findActive: () => Promise.resolve(null) },
      clock: { now: () => NOW },
      audit: { record: (tx: unknown, entry: AuditEntry) => auditRepo.insert(tx, entry) },
      enqueue: () => Promise.resolve(),
      geocodeAddresses: () => {
        queued += 1;
        return Promise.reject(new Error('queue down'));
      },
    });
    await owner.adminUser.create({
      data: { id: ADMIN_ID, email: 'geo-admin@example.com', name: 'Geo Admin', role: 'SUPER_ADMIN', status: 'ACTIVE' },
    });
    const saved = await civic.upsertOffice(adminCtx(), {
      id: officeId,
      name: 'Integration Clerk',
      selectionMethod: 'ELECTED',
      lastUpdatedAt: NOW.toISOString(),
      notifyFollowers: false,
      jurisdictionId,
      sourceId,
      addresses: [
        { label: 'Main', ...COUNTY },
        { label: 'Annex', ...CITY_HALL },
      ],
    });
    // The failing queue did not fail the save.
    expect(saved.addresses.map((address) => [address.label, address.lat, address.lng])).toEqual([
      ['Main', 39.084, -77.152],
      ['Annex', null, null],
    ]);
    expect(queued).toBe(1);
  });

  it('returns lat and lng on Office.addresses', async () => {
    await owner.officeAddress.create({
      data: { officeId, label: 'Main', ...COUNTY, lat: 39.084, lng: -77.152, geocodedAt: NOW },
    });
    await owner.officeAddress.create({ data: { officeId, label: 'Annex', ...CITY_HALL, sortOrder: 1 } });
    const civic = new CivicService({
      repo: new CivicRepo(app, app),
      lookups: { findActive: () => Promise.resolve(null) },
      clock: { now: () => NOW },
    });
    const result = await gql({ kind: 'anonymous' }, { civic } as unknown as AppServices).execute(
      'query($slug: String!) { office(slug: $slug) { addresses { label street lat lng } } }',
      { slug: officeSlug },
    );
    expect(result.body.errors).toBeUndefined();
    expect(result.body.data).toEqual({
      office: {
        addresses: [
          { label: 'Main', street: COUNTY.street, lat: 39.084, lng: -77.152 },
          { label: 'Annex', street: CITY_HALL.street, lat: null, lng: null },
        ],
      },
    });
  });
});
