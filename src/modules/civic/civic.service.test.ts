import { describe, expect, it } from 'vitest';
import { Authz, anonymousPrincipal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { FakeClock } from '../../lib/clock.js';
import { ForbiddenError, NotFoundError, OfficeHasActiveOfficialError, UnauthenticatedError, UpstreamError } from '../../lib/errors.js';
import type { AdminJurisdictionNode, AdminOfficeRecord, AdminOfficialRecord, AdminServiceRecord } from './civic.dto.js';
import type { LookupContext } from '../lookup/lookup.dto.js';
import type { OfficeRecord, OfficialRecord, OfficialTermLink } from './civic.dto.js';
import type { AdminCursor, CivicStore, OfficeAdminQuery, OfficialAdminQuery, ServiceAdminQuery } from './civic.repo.js';
import { CivicService, renderWhyItApplies, toPublicOffice, type LookupReader } from './civic.service.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-06-01T00:00:00.000Z');
const JURISDICTION_ID = '11111111-1111-4111-8111-111111111111';

function residentContext(): ServiceContext {
  const principal = {
    kind: 'resident' as const,
    userId: 'user-1',
    status: 'ACTIVE' as const,
    termsAccepted: true,
    sessionId: 'session-1',
  };
  return { requestId: 'req-1', principal, authz: new Authz(principal), ipHash: 'hash' };
}

function viewerContext(): ServiceContext {
  const principal = { kind: 'admin' as const, adminId: 'admin-1', role: 'ADMIN_STAFF' as const, sessionId: 'session-1' };
  return { requestId: 'req-1', principal, authz: new Authz(principal), ipHash: 'hash' };
}

function context(): ServiceContext {
  return {
    requestId: 'req-1',
    principal: anonymousPrincipal,
    authz: new Authz(anonymousPrincipal),
    ipHash: 'hash',
  };
}

function office(overrides: Partial<OfficeRecord> = {}): OfficeRecord {
  const base: OfficeRecord = {
    id: 'office-1',
    slug: 'district-a',
    name: 'Representative',
    seatLabel: null,
    selectionMethod: 'ELECTED',
    displayOrder: 1,
    whyTemplate: null,
    phone: null,
    email: null,
    website: null,
    contactUrl: null,
    holderUnknown: false,
    status: 'ACTIVE',
    lastUpdatedAt: new Date(NOW.getTime() - 90 * DAY),
    freshnessOverride: 'NONE',
    source: { name: 'Clerk', url: 'https://example.test/source', freshnessDays: 90 },
    jurisdiction: {
      id: JURISDICTION_ID,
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
  return { ...base, ...overrides };
}

function term(link: Partial<OfficialTermLink> = {}): OfficialTermLink {
  return {
    isCurrent: true,
    termStart: null,
    termEnd: null,
    electedYear: null,
    office: {
      id: 'office-1',
      slug: 'district-a',
      name: 'Representative',
      status: 'ACTIVE',
      whyTemplate: null,
      jurisdiction: {
        id: JURISDICTION_ID,
        name: 'District A',
        level: 'FEDERAL',
        type: 'CONGRESSIONAL_DISTRICT',
        districtCode: '1',
        state: 'DC',
        website: null,
      },
    },
    ...link,
  };
}

function official(overrides: Partial<OfficialRecord> = {}): OfficialRecord {
  const base: OfficialRecord = {
    id: 'official-1',
    slug: 'ada-example',
    fullName: 'Ada Example',
    displayName: null,
    party: null,
    photoUrl: null,
    website: null,
    bio: null, education: null, birthState: null, phone: null, email: null, positions: null,
    status: 'ACTIVE',
    lastUpdatedAt: NOW,
    freshnessOverride: 'NONE',
    source: { name: 'Clerk', url: 'https://example.test/source', freshnessDays: 90 },
    terms: [term()],
  };
  return { ...base, ...overrides };
}

function lookup(overrides: Partial<LookupContext> = {}): LookupContext {
  return {
    token: 'lookup-exact-0000000000',
    method: 'ZIP',
    displayLabel: '20001',
    zip: '20001',
    confidence: 'EXACT',
    jurisdictionIds: [JURISDICTION_ID],
    partialLevels: ['EDUCATION'],
    levels: [
      {
        level: 'FEDERAL',
        confidence: 'EXACT',
        members: [{ id: JURISDICTION_ID, name: 'District A', type: 'CONGRESSIONAL_DISTRICT' }],
      },
    ],
    expiresAt: null,
    ...overrides,
  };
}

function harness(rows: { offices?: OfficeRecord[]; officials?: OfficialRecord[]; lookups?: LookupContext[] }) {
  const lookups = new Map((rows.lookups ?? []).map((row) => [row.token, row]));
  const reader: LookupReader = {
    findActive: (token) => Promise.resolve(lookups.get(token) ?? null),
  };
  const repo = {
    findOfficeBySlug: (slug: string) => Promise.resolve(rows.offices?.find((row) => row.slug === slug) ?? null),
    findOfficialBySlug: (slug: string) => Promise.resolve(rows.officials?.find((row) => row.slug === slug) ?? null),
  } as CivicStore;
  return new CivicService({ repo, lookups: reader, clock: new FakeClock(NOW) });
}

describe('CivicService public reads', () => {
  it('marks freshness CURRENT through the source window and outdated one millisecond later', async () => {
    const service = harness({
      offices: [
        office({ slug: 'on-time' }),
        office({ slug: 'late', lastUpdatedAt: new Date(NOW.getTime() - 90 * DAY - 1) }),
        office({
          slug: 'forced-current',
          freshnessOverride: 'FORCE_CURRENT',
          lastUpdatedAt: new Date(NOW.getTime() - 400 * DAY),
        }),
        office({ slug: 'forced-outdated', freshnessOverride: 'FORCE_OUTDATED', lastUpdatedAt: NOW }),
      ],
    });
    const ctx = context();
    await expect(service.getOffice(ctx, { slug: 'on-time' })).resolves.toMatchObject({ freshness: 'CURRENT' });
    await expect(service.getOffice(ctx, { slug: 'late' })).resolves.toMatchObject({ freshness: 'MAY_BE_OUTDATED' });
    await expect(service.getOffice(ctx, { slug: 'forced-current' })).resolves.toMatchObject({ freshness: 'CURRENT' });
    await expect(service.getOffice(ctx, { slug: 'forced-outdated' })).resolves.toMatchObject({
      freshness: 'MAY_BE_OUTDATED',
    });
  });

  it('distinguishes a vacant office from an unknown holder and a current holder', async () => {
    const service = harness({
      offices: [
        office({ slug: 'vacant' }),
        office({ slug: 'unknown', holderUnknown: true }),
        office({
          slug: 'held',
          holderUnknown: true,
          currentTerm: {
            status: 'ELECTED',
            termStart: null,
            termEnd: null,
            electedYear: null,
            official: {
              id: 'official-1',
              slug: 'ada-example',
              fullName: 'Ada Example',
              displayName: 'Ada',
              party: 'Independent',
              photoUrl: null,
              status: 'ACTIVE',
              bio: null, education: null, birthState: null, phone: null, email: null, positions: null,
            },
          },
        }),
      ],
    });
    const ctx = context();
    const vacant = await service.getOffice(ctx, { slug: 'vacant' });
    expect(vacant.vacant).toBe(true);
    expect(vacant.holderUnknown).toBe(false);
    expect(vacant.currentHolder).toBeNull();

    const unknown = await service.getOffice(ctx, { slug: 'unknown' });
    expect(unknown.vacant).toBe(false);
    expect(unknown.holderUnknown).toBe(true);
    expect(unknown.currentHolder).toBeNull();

    const held = await service.getOffice(ctx, { slug: 'held' });
    expect(held.vacant).toBe(false);
    expect(held.holderUnknown).toBe(false);
    expect(held.currentHolder).toMatchObject({ fullName: 'Ada Example' });
    expect(held).not.toHaveProperty('sourceRecordUrl');
    expect(held).not.toHaveProperty('freshnessNote');
  });

  it('hides retired offices from the public read', async () => {
    const service = harness({ offices: [office({ status: 'RETIRED' })] });
    await expect(service.getOffice(context(), { slug: 'district-a' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('hides a retired official and an official with no current term', async () => {
    const service = harness({
      officials: [
        official({ slug: 'retired', status: 'RETIRED' }),
        official({ slug: 'former', terms: [term({ isCurrent: false })] }),
        official({ slug: 'unseated', terms: [] }),
        official({ slug: 'current' }),
      ],
    });
    const ctx = context();
    await expect(service.getOfficial(ctx, { slug: 'retired' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getOfficial(ctx, { slug: 'former' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getOfficial(ctx, { slug: 'unseated' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.getOfficial(ctx, { slug: 'current' })).resolves.toMatchObject({
      redirectOfficeSlug: null,
    });
  });

  it('renders whyItApplies from the office template, the default template, and a MULTIPLE overlap', async () => {
    const saved = lookup();
    const multiple = lookup({
      token: 'lookup-multi-0000000000',
      confidence: 'MULTIPLE',
      jurisdictionIds: [JURISDICTION_ID, '22222222-2222-4222-8222-222222222222'],
      levels: [
        {
          level: 'FEDERAL',
          confidence: 'MULTIPLE',
          members: [
            { id: JURISDICTION_ID, name: 'District A', type: 'CONGRESSIONAL_DISTRICT' },
            { id: '22222222-2222-4222-8222-222222222222', name: 'District B', type: 'CONGRESSIONAL_DISTRICT' },
          ],
        },
      ],
    });
    const service = harness({
      offices: [
        office({ slug: 'custom', whyTemplate: 'This {office} covers {jurisdiction} in district {district}.' }),
        office({ slug: 'default' }),
        office({ slug: 'overlap' }),
        office({ slug: 'elsewhere', jurisdiction: { ...office().jurisdiction, id: '33333333-3333-4333-8333-333333333333' } }),
      ],
      lookups: [saved, multiple],
    });
    const ctx = context();
    const custom = await service.getOffice(ctx, { slug: 'custom', lookupToken: saved.token });
    expect(custom.whyItApplies).toBe('This Representative covers District A in district 1.');

    const fallback = await service.getOffice(ctx, { slug: 'default', lookupToken: saved.token });
    expect(fallback.whyItApplies).toBe('Representative represents District A, district 1.');
    expect(fallback.source.name).toBe('Clerk');
    expect(fallback.lastUpdatedAt).toEqual(office().lastUpdatedAt);

    const overlap = await service.getOffice(ctx, { slug: 'overlap', lookupToken: multiple.token });
    expect(overlap.whyItApplies).toBe('Your ZIP code overlaps District A and District B.');

    const withoutToken = await service.getOffice(ctx, { slug: 'default' });
    expect(withoutToken.whyItApplies).toBeNull();

    const missing = await service.getOffice(ctx, { slug: 'elsewhere', lookupToken: saved.token });
    expect(missing.whyItApplies).toBeNull();
  });

  it('explains a congressional seat with the district number, not the census geoid', () => {
    const text = renderWhyItApplies({
      officeName: 'United States Representative',
      whyTemplate: null,
      jurisdictionId: JURISDICTION_ID,
      jurisdictionName: 'Congressional District 4',
      jurisdictionType: 'CONGRESSIONAL_DISTRICT',
      jurisdictionLevel: 'FEDERAL',
      districtCode: '3404',
      lookup: lookup(),
    });
    expect(text).toBe('United States Representative represents Congressional District 4, district 4.');
  });

  it('lists admin jurisdictions for a viewer and rejects an anonymous caller', async () => {
    const node: AdminJurisdictionNode = {
      id: JURISDICTION_ID,
      name: 'Dallas',
      level: 'MUNICIPAL',
      type: 'MUNICIPALITY',
      subtype: null,
      parentId: null,
      districtCode: null,
      geoid: null,
      state: 'TX',
      boundaryVintage: null,
      website: null,
      sourceId: '22222222-2222-4222-8222-222222222222',
      sourceRecordUrl: null,
      lastUpdatedAt: NOW,
      freshnessOverride: 'NONE',
      freshnessNote: null,
      status: 'ACTIVE',
      createdAt: NOW,
      hasBoundary: false,
    };
    const store = {
      listAdminJurisdictions: () => Promise.resolve({ rows: [{ ...node, sourceRecordUrl: 'https://example.test/dallas' }], totalCount: 4 }),
      findJurisdiction: () => Promise.resolve({ ...node, sourceRecordUrl: 'https://example.test/dallas' }),
    } as unknown as CivicStore;
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    expect(() => service.adminJurisdictions(context(), {})).toThrow(UnauthenticatedError);
    expect(() => service.adminJurisdictions(residentContext(), {})).toThrow(ForbiddenError);
    await expect(service.adminJurisdiction(residentContext(), JURISDICTION_ID)).rejects.toBeInstanceOf(ForbiddenError);
    const page = await service.adminJurisdictions(viewerContext(), { filter: { q: 'Dallas' }, sort: 'NAME' });
    expect(page.totalCount).toBe(4);
    expect(page.edges[0]?.node.name).toBe('Dallas');
    expect(page.edges[0]?.node.hasBoundary).toBe(false);
    expect(page.edges[0]?.node.sourceRecordUrl).toBe('https://example.test/dallas');
    const one = await service.adminJurisdiction(viewerContext(), JURISDICTION_ID);
    expect(one.sourceRecordUrl).toBe('https://example.test/dallas');
  });

  it('returns jurisdiction and service tiles to an admin and refuses a resident', async () => {
    const tiles = { active: 3, missingBoundary: 1, noOffices: 2, outdated: 1 };
    const services = { total: 5, active: 4, inactive: 1, needsValidation: 2 };
    const store = {
      jurisdictionTiles: () => Promise.resolve(tiles),
      serviceTiles: () => Promise.resolve(services),
    } as unknown as CivicStore;
    const civic = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    await expect(civic.adminJurisdictionTiles(viewerContext())).resolves.toEqual(tiles);
    await expect(civic.adminServiceTiles(viewerContext())).resolves.toEqual(services);
    await expect(civic.adminJurisdictionTiles(residentContext())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(civic.adminServiceTiles(context())).rejects.toBeInstanceOf(UnauthenticatedError);
  });

  it('lists admin offices with a name cursor and rejects a resident', async () => {
    const calls: OfficeAdminQuery[] = [];
    const row: AdminOfficeRecord & { createdAt: Date } = {
      id: 'office-1',
      slug: 'clerk',
      jurisdictionId: JURISDICTION_ID,
      name: 'Clerk',
      seatLabel: null,
      selectionMethod: 'ELECTED',
      displayOrder: 0,
      whyTemplate: null,
      phone: null,
      email: null,
      website: null,
      contactUrl: null,
      holderUnknown: false,
      sourceId: '22222222-2222-4222-8222-222222222222',
      sourceRecordUrl: null,
      lastUpdatedAt: NOW,
      freshnessOverride: 'NONE',
      freshnessNote: null,
      status: 'ACTIVE',
      followerCount: 2,
      addresses: [],
      createdAt: NOW,
    };
    const store = {
      listAdminOffices: (query: OfficeAdminQuery) => {
        calls.push(query);
        return Promise.resolve({ rows: [row], totalCount: 3 });
      },
    } as unknown as CivicStore;
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    expect(() => service.adminOffices(residentContext(), {})).toThrow(ForbiddenError);
    const page = await service.adminOffices(viewerContext(), { filter: { q: 'Clerk' }, sort: 'NAME' });
    expect(page.totalCount).toBe(3);
    expect(page.edges[0]?.node.followerCount).toBe(2);
    await service.adminOffices(viewerContext(), { sort: 'NAME', after: page.pageInfo.endCursor ?? '' });
    expect(calls[0]?.q).toBe('Clerk');
    expect(calls[1]?.after).toEqual({ kind: 'name', name: 'Clerk', id: 'office-1' } satisfies AdminCursor);
  });

  it('returns official terms and rejects a resident', async () => {
    const calls: OfficialAdminQuery[] = [];
    const official: AdminOfficialRecord & { createdAt: Date } = {
      id: 'official-1',
      slug: 'ada',
      fullName: 'Ada Lovelace',
      bio: null, education: null, birthState: null, phone: null, email: null, positions: null,
      displayName: null,
      party: null,
      photoUrl: null,
      firstElectedYear: null,
      website: null,
      sourceId: '22222222-2222-4222-8222-222222222222',
      sourceRecordUrl: null,
      lastUpdatedAt: NOW,
      freshnessOverride: 'NONE',
      freshnessNote: null,
      status: 'ACTIVE',
      createdAt: NOW,
      terms: [
        {
          id: 'term-1',
          officeId: 'office-1',
          status: 'ELECTED',
          termStart: NOW,
          termEnd: null,
          electedYear: null,
          isCurrent: true,
          office: { id: 'office-1', slug: 'mayor', name: 'Mayor', status: 'ACTIVE' },
        },
      ],
    };
    const store = {
      listAdminOfficials: (query: OfficialAdminQuery) => {
        calls.push(query);
        return Promise.resolve({ rows: [official], totalCount: 1 });
      },
      findAdminOfficial: () => Promise.resolve(official),
    } as unknown as CivicStore;
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    expect(() => service.adminOfficials(residentContext(), {})).toThrow(ForbiddenError);
    await expect(service.adminOfficial(residentContext(), official.id)).rejects.toBeInstanceOf(ForbiddenError);
    const page = await service.adminOfficials(viewerContext(), { filter: { q: 'Ada' }, sort: 'NAME' });
    expect(page.totalCount).toBe(1);
    expect(page.edges[0]?.node.terms[0]?.office.name).toBe('Mayor');
    const one = await service.adminOfficial(viewerContext(), official.id);
    expect(one.terms[0]?.isCurrent).toBe(true);
    expect(calls[0]?.q).toBe('Ada');
    expect(calls[0]?.sort).toBe('NAME');
    await service.adminOfficials(viewerContext(), { filter: { noCurrentOffice: true } });
    expect(calls.at(-1)?.noCurrentOffice).toBe(true);
  });

  it('returns service links and rejects a resident', async () => {
    const calls: ServiceAdminQuery[] = [];
    const serviceRow: AdminServiceRecord & { createdAt: Date } = {
      id: 'service-1',
      title: 'Trash pickup',
      categoryId: '33333333-3333-4333-8333-333333333333',
      description: 'Weekly collection for households in the city.',
      url: null,
      phoneContact: null,
      email: null,
      lastValidatedAt: NOW,
      sourceId: '22222222-2222-4222-8222-222222222222',
      status: 'ACTIVE',
      createdAt: NOW,
      links: [{ id: 'link-1', jurisdictionId: JURISDICTION_ID, officeId: null }],
      jurisdictionIds: [JURISDICTION_ID],
      officeIds: [],
    };
    const store = {
      listAdminServices: (query: ServiceAdminQuery) => {
        calls.push(query);
        return Promise.resolve({ rows: [serviceRow], totalCount: 2 });
      },
      findAdminService: () => Promise.resolve(serviceRow),
    } as unknown as CivicStore;
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    expect(() => service.adminServices(residentContext(), {})).toThrow(ForbiddenError);
    await expect(service.adminService(residentContext(), serviceRow.id)).rejects.toBeInstanceOf(ForbiddenError);
    const page = await service.adminServices(viewerContext(), { filter: { linkBroken: false }, sort: 'NEWEST' });
    expect(page.totalCount).toBe(2);
    expect(page.edges[0]?.node.links[0]?.jurisdictionId).toBe(JURISDICTION_ID);
    const one = await service.adminService(viewerContext(), serviceRow.id);
    expect(one.links).toHaveLength(1);
    expect(calls[0]?.linkBroken).toBe(false);
  });

  it('returns the office with the term and rolls back when fan-out cannot be queued', async () => {
    const officeId = '11111111-1111-4111-8111-111111111111';
    const officialId = '22222222-2222-4222-8222-222222222222';
    const office = { id: officeId, name: 'Mayor' };
    const official = { id: officialId, fullName: 'Ada Lovelace', displayName: null };
    const term = {
      id: '33333333-3333-4333-8333-333333333333',
      officeId,
      officialId,
      status: 'ELECTED' as const,
      termStart: null,
      termEnd: null,
      isCurrent: true,
    };
    const jobs: Array<{ name: string; key?: string }> = [];
    let committed = false;
    const store = {
      transaction: async (fn: (inner: CivicStore, tx: unknown) => Promise<unknown>) => {
        const result = await fn(store, {});
        committed = true;
        return result;
      },
      findAdminOffice: () => Promise.resolve(office),
      findAdminOfficial: () => Promise.resolve(official),
      currentOfficialId: () => Promise.resolve(null),
      endCurrentTerm: () => Promise.resolve(null),
      setHolderUnknown: () => Promise.resolve(),
      createTerm: () => Promise.resolve(term),
    } as unknown as CivicStore;
    const input = {
      officeId,
      officialId,
      status: 'ELECTED',
      makeCurrent: true,
      notifyFollowers: true,
    };
    const editor = new Authz({ kind: 'admin', adminId: 'admin-1', role: 'ADMIN_STAFF', sessionId: 'session-1' });
    const editorCtx = {
      requestId: 'req-1',
      principal: { kind: 'admin' as const, adminId: 'admin-1', role: 'ADMIN_STAFF' as const, sessionId: 'session-1' },
      authz: editor,
      ipHash: 'hash',
    };
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
      enqueue: (name, _payload, key) => {
        jobs.push({ name, ...(key ? { key } : {}) });
        return Promise.resolve();
      },
    });
    await expect(service.setOfficeTerm(residentContext(), input)).rejects.toBeInstanceOf(ForbiddenError);
    const result = await service.setOfficeTerm(editorCtx, input);
    expect(result.term.id).toBe(term.id);
    expect(result.office.name).toBe('Mayor');
    expect(jobs).toEqual([{ name: 'notify.fanout', key: `${officeId}:${NOW.getTime().toString(36)}` }]);
    expect(committed).toBe(true);

    committed = false;
    const failing = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
      enqueue: () => Promise.reject(new Error('queue down')),
    });
    await expect(failing.setOfficeTerm(editorCtx, input)).rejects.toBeInstanceOf(UpstreamError);
    expect(committed).toBe(false);
  });

  it('blocks admin staff from retiring or restoring a jurisdiction', async () => {
    const service = new CivicService({
      repo: { transaction: () => Promise.reject(new Error('should not run')) } as unknown as CivicStore,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    await expect(service.retireJurisdiction(viewerContext(), { id: JURISDICTION_ID })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.restoreJurisdiction(viewerContext(), { id: JURISDICTION_ID })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('refuses a second active official on the same office', async () => {
    const officeId = '22222222-2222-4222-8222-222222222222';
    const officialId = '33333333-3333-4333-8333-333333333333';
    const store = {
      transaction: async (fn: (inner: CivicStore, tx: unknown) => Promise<unknown>) => fn(store, {}),
      findAdminOffice: () => Promise.resolve({ id: officeId, name: 'Mayor' }),
      findAdminOfficial: () => Promise.resolve({ id: officialId, fullName: 'Ada' }),
      currentOfficialId: () => Promise.resolve('44444444-4444-4444-8444-444444444444'),
    } as unknown as CivicStore;
    const service = new CivicService({
      repo: store,
      lookups: { findActive: () => Promise.resolve(null) },
      clock: new FakeClock(NOW),
    });
    const editor = new Authz({ kind: 'admin', adminId: 'admin-1', role: 'ADMIN_STAFF', sessionId: 'session-1' });
    await expect(
      service.setOfficeTerm(
        { requestId: 'req-1', principal: { kind: 'admin', adminId: 'admin-1', role: 'ADMIN_STAFF', sessionId: 'session-1' }, authz: editor, ipHash: 'hash' },
        { officeId, officialId, status: 'ELECTED', makeCurrent: true },
      ),
    ).rejects.toBeInstanceOf(OfficeHasActiveOfficialError);
  });
});

describe('CivicService.usaAtAGlance', () => {
  const counts = {
    states: 50,
    territories: 0,
    federalDistrict: 1,
    tribalNations: 0,
    governors: 49,
    senateSeats: 100,
    houseSeats: 435,
    stateSenateDistricts: 1955,
    stateHouseDistricts: 4838,
    counties: 3144,
    municipalities: 19489,
    schoolDistricts: 13311,
    offices: 4400,
    electedOffices: 4300,
    officials: 4200,
  };

  function glanceService(calls: { counts: number }) {
    const store = {
      nationalElectedOffices: () =>
        Promise.resolve([office({ id: 'pres', slug: 'president', name: 'President of the United States' })]),
      congressLeaderOffices: () =>
        Promise.resolve([
          { roles: ['House Democratic Caucus Chair'], office: office({ id: 'caucus', slug: 'caucus' }) },
          { roles: ['Senate Majority Leader'], office: office({ id: 'senate-leader', slug: 'senate-leader' }) },
          { roles: ['Speaker of the House'], office: office({ id: 'speaker', slug: 'speaker' }) },
        ]),
      governmentCounts: () => {
        calls.counts += 1;
        return Promise.resolve(counts);
      },
    } as unknown as CivicStore;
    return new CivicService({ repo: store, lookups: { findActive: () => Promise.resolve(null) }, clock: new FakeClock(NOW) });
  }

  it('orders congressional leaders by rank and leaves out caucus titles', async () => {
    const glance = await glanceService({ counts: 0 }).usaAtAGlance(context());
    expect(glance.executive.map((row) => row.slug)).toEqual(['president']);
    expect(glance.congressLeaders.map((row) => [row.role, row.chamber, row.office.slug])).toEqual([
      ['Speaker of the House', 'HOUSE', 'speaker'],
      ['Senate Majority Leader', 'SENATE', 'senate-leader'],
    ]);
    expect(glance.counts).toEqual(counts);
    expect(glance.generatedAt).toEqual(NOW);
  });

  it('reuses the coverage counts between calls', async () => {
    const calls = { counts: 0 };
    const service = glanceService(calls);
    await service.usaAtAGlance(context());
    await service.usaAtAGlance(residentContext());
    expect(calls.counts).toBe(1);
  });
});

describe('toPublicOffice classification and seat fields', () => {
  it('derives branch and representation, reports a vacant seat, and falls back to the source home page', () => {
    const profile = toPublicOffice(office({ sourceRecordUrl: 'seat:president' }), NOW, null);
    expect(profile).toMatchObject({
      branch: 'LEGISLATIVE',
      representation: 'DIRECT',
      seatStatus: 'VACANT',
      termStart: null,
      termEnd: null,
      nextElection: null,
      sourceUrl: 'https://example.test/source',
      lastVerifiedAt: office().lastUpdatedAt,
    });
  });

  it('keeps stored values and reads the holder-elect term', () => {
    const verified = new Date(NOW.getTime() - DAY);
    const election = new Date('2028-11-07T00:00:00.000Z');
    const start = new Date(NOW.getTime() + 20 * DAY);
    const profile = toPublicOffice(
      office({
        branch: 'EXECUTIVE',
        representation: 'STATEWIDE',
        nextElection: election,
        lastVerifiedAt: verified,
        sourceRecordUrl: 'https://example.test/record/1',
        currentTerm: {
          status: 'ELECTED',
          termStart: start,
          termEnd: null,
          electedYear: 2026,
          official: {
            id: 'official-1',
            slug: 'pat',
            fullName: 'Pat Example',
            displayName: null,
            party: null,
            photoUrl: null,
            status: 'ACTIVE',
            bio: null,
            education: null,
            birthState: null,
            phone: null,
            email: null,
            positions: null,
          },
        },
      }),
      NOW,
      null,
    );
    expect(profile).toMatchObject({
      branch: 'EXECUTIVE',
      representation: 'STATEWIDE',
      seatStatus: 'ELECT',
      termStart: start,
      nextElection: election,
      lastVerifiedAt: verified,
      sourceUrl: 'https://example.test/record/1',
    });
  });
});
