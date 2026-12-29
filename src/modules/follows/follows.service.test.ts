import { describe, expect, it } from 'vitest';
import { Authz } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { FollowLimitError, NotFoundError } from '../../lib/errors.js';
import type { FollowDto, FollowedInstitution, FollowHolder, FollowOffice } from './follows.dto.js';
import type { FollowPage, FollowsRepo, NewFollow, TxRunner } from './follows.ports.js';
import { FollowsService, type DistrictFollowPort } from './follows.service.js';
import type { FollowedDistrict } from '../districts/districts.dto.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OFFICE_A = '11111111-1111-4111-8111-111111111111';
const OFFICE_B = '22222222-2222-4222-8222-222222222222';
const OFFICE_RETIRED = '33333333-3333-4333-8333-333333333333';
const OFFICIAL = '44444444-4444-4444-8444-444444444444';
const STRANGER = '55555555-5555-4555-8555-555555555555';
const COUNCIL = '66666666-6666-4666-8666-666666666666';
const RETIRED_BODY = '77777777-7777-4777-8777-777777777777';

const passthrough: TxRunner = (fn) => fn(undefined);

class MemoryFollows implements FollowsRepo {
  offices = new Map<string, FollowOffice & { status: 'ACTIVE' | 'RETIRED' }>();
  terms = new Set<string>();
  holders = new Map<string, FollowHolder>();
  rows: (FollowDto & { userId: string })[] = [];
  institutions = new Map<string, FollowedInstitution['institution'] & { active: boolean }>();
  institutionRows: (FollowedInstitution & { userId: string })[] = [];
  private n = 0;

  findActiveInstitution(institutionId: string): Promise<FollowedInstitution['institution'] | null> {
    const found = this.institutions.get(institutionId);
    if (!found?.active) return Promise.resolve(null);
    const { active: _active, ...institution } = found;
    return Promise.resolve(institution);
  }

  findByUserInstitution(userId: string, institutionId: string): Promise<FollowedInstitution | null> {
    return Promise.resolve(
      this.institutionRows.find((row) => row.userId === userId && row.institutionId === institutionId) ?? null,
    );
  }

  async insertInstitution(userId: string, institutionId: string): Promise<FollowedInstitution> {
    const institution = await this.findActiveInstitution(institutionId);
    if (!institution) throw new NotFoundError();
    this.n += 1;
    const row = { id: `i-${this.n}`, userId, institutionId, createdAt: new Date(Date.UTC(2026, 1, this.n)), institution };
    this.institutionRows.push(row);
    return row;
  }

  deleteByUserInstitution(userId: string, institutionId: string): Promise<boolean> {
    const before = this.institutionRows.length;
    this.institutionRows = this.institutionRows.filter((row) => !(row.userId === userId && row.institutionId === institutionId));
    return Promise.resolve(this.institutionRows.length !== before);
  }

  listInstitutions(userId: string): Promise<FollowedInstitution[]> {
    return Promise.resolve(
      this.institutionRows.filter((row) => row.userId === userId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );
  }

  findActiveOffice(officeId: string): Promise<FollowOffice | null> {
    const office = this.offices.get(officeId);
    if (!office || office.status !== 'ACTIVE') return Promise.resolve(null);
    return Promise.resolve({
      id: office.id,
      name: office.name,
      level: office.level,
      lastUpdatedAt: office.lastUpdatedAt,
    });
  }

  officialHasTerm(officialId: string, officeId: string): Promise<boolean> {
    return Promise.resolve(this.terms.has(`${officialId}:${officeId}`));
  }

  findByUserOffice(userId: string, officeId: string): Promise<FollowDto | null> {
    const row = this.rows.find((item) => item.userId === userId && item.officeId === officeId);
    return Promise.resolve(row ? this.decorate(row) : null);
  }

  async countOwned(userId: string): Promise<number> {
    await Promise.resolve();
    return (
      this.rows.filter((row) => row.userId === userId).length +
      this.institutionRows.filter((row) => row.userId === userId).length
    );
  }

  async insert(row: NewFollow): Promise<FollowDto> {
    await Promise.resolve();
    this.n += 1;
    const office = this.offices.get(row.officeId);
    const saved = {
      id: `00000000-0000-4000-8000-${this.n.toString(16).padStart(12, '0')}`,
      userId: row.userId,
      officeId: row.officeId,
      officialId: row.officialId,
      createdAt: new Date(Date.UTC(2026, 0, this.n)),
      office: {
        id: row.officeId,
        name: office?.name ?? '',
        level: office?.level ?? 'MUNICIPAL',
        lastUpdatedAt: office?.lastUpdatedAt ?? new Date(0),
      },
      holder: this.holders.get(row.officeId) ?? null,
    };
    this.rows.push(saved);
    return this.decorate(saved);
  }

  deleteByUserOffice(userId: string, officeId: string): Promise<boolean> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !(row.userId === userId && row.officeId === officeId));
    return Promise.resolve(this.rows.length !== before);
  }

  listOwned(userId: string, page: FollowPage): Promise<FollowDto[]> {
    const owned = this.rows
      .filter((row) => row.userId === userId)
      .filter((row) => {
        if (!page.after) return true;
        const time = row.createdAt.getTime() - page.after.createdAt.getTime();
        if (time < 0) return true;
        if (time > 0) return false;
        return row.id < page.after.id;
      })
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
    return Promise.resolve(owned.slice(0, page.limit).map((row) => this.decorate(row)));
  }

  private decorate(row: FollowDto): FollowDto {
    return {
      id: row.id,
      officeId: row.officeId,
      officialId: row.officialId,
      createdAt: row.createdAt,
      office: row.office,
      holder: this.holders.get(row.officeId) ?? row.holder,
    };
  }
}

function resident(): ServiceContext {
  const principal = {
    kind: 'resident' as const,
    userId: USER,
    status: 'ACTIVE' as const,
    termsAccepted: true,
    sessionId: 'sess-1',
  };
  return { requestId: 'req-1', principal, authz: new Authz(principal), ipHash: 'ip-hash' };
}

function harness(maxFollows = 50) {
  const repo = new MemoryFollows();
  const updated = new Date('2026-03-01T00:00:00.000Z');
  repo.offices.set(OFFICE_A, { id: OFFICE_A, name: 'Mayor', level: 'MUNICIPAL', lastUpdatedAt: updated, status: 'ACTIVE' });
  repo.offices.set(OFFICE_B, { id: OFFICE_B, name: 'Council', level: 'MUNICIPAL', lastUpdatedAt: updated, status: 'ACTIVE' });
  repo.offices.set(OFFICE_RETIRED, {
    id: OFFICE_RETIRED,
    name: 'Old',
    level: 'COUNTY',
    lastUpdatedAt: updated,
    status: 'RETIRED',
  });
  repo.institutions.set(COUNCIL, { id: COUNCIL, slug: 'md-montgomery-county-council', name: 'Montgomery County Council', shortName: 'County Council', level: 'COUNTY', kind: 'Legislative Body', active: true });
  repo.institutions.set(RETIRED_BODY, { id: RETIRED_BODY, slug: 'old-board', name: 'Old Board', shortName: null, level: 'COUNTY', kind: 'Board', active: false });
  repo.terms.add(`${OFFICIAL}:${OFFICE_A}`);
  repo.holders.set(OFFICE_A, {
    id: OFFICIAL,
    fullName: 'Ada Lovelace',
    displayName: 'Ada',
    photoUrl: 'https://example.gov/ada.jpg',
  });
  const svc = new FollowsService({
    repo,
    entitlements: { limits: () => Promise.resolve({ maxSavedLocations: 5, maxFollows }) },
    withTx: passthrough,
  });
  return { svc, repo };
}

describe('FollowsService', () => {
  it('follows an active office idempotently and rejects a missing office or official', async () => {
    const { svc, repo } = harness();
    const first = await svc.follow(resident(), { officeId: OFFICE_A, officialId: OFFICIAL });
    const second = await svc.follow(resident(), { officeId: OFFICE_A, officialId: OFFICIAL });
    expect(second.follow.id).toBe(first.follow.id);
    expect(repo.rows).toHaveLength(1);
    expect(first.follow.office.level).toBe('MUNICIPAL');
    expect(first.follow.holder?.displayName).toBe('Ada');
    expect(first.follow.holder?.photoUrl).toBe('https://example.gov/ada.jpg');
    await expect(svc.follow(resident(), { officeId: OFFICE_RETIRED })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.follow(resident(), { officeId: OFFICE_B, officialId: STRANGER })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(repo.rows).toHaveLength(1);
  });

  it('enforces the follow limit and unfollows idempotently', async () => {
    const { svc } = harness(1);
    await svc.follow(resident(), { officeId: OFFICE_A });
    await expect(svc.follow(resident(), { officeId: OFFICE_B })).rejects.toBeInstanceOf(FollowLimitError);
    await svc.unfollow(resident(), { officeId: OFFICE_A });
    await expect(svc.unfollow(resident(), { officeId: OFFICE_A })).resolves.toEqual({ officeId: OFFICE_A });
  });

  it('follows an institution idempotently, lists it, and unfollows it', async () => {
    const { svc, repo } = harness();
    const first = await svc.followInstitution(resident(), { institutionId: COUNCIL });
    const again = await svc.followInstitution(resident(), { institutionId: COUNCIL });
    expect(again.follow.id).toBe(first.follow.id);
    expect(repo.institutionRows).toHaveLength(1);
    expect(first.follow.institution).toMatchObject({ slug: 'md-montgomery-county-council', kind: 'Legislative Body' });
    expect((await svc.followedInstitutions(resident())).map((row) => row.institutionId)).toEqual([COUNCIL]);
    await expect(svc.unfollowInstitution(resident(), { institutionId: COUNCIL })).resolves.toEqual({ institutionId: COUNCIL });
    await expect(svc.unfollowInstitution(resident(), { institutionId: COUNCIL })).resolves.toEqual({ institutionId: COUNCIL });
    expect(await svc.followedInstitutions(resident())).toEqual([]);
  });

  it('rejects a retired or unknown institution and a malformed id', async () => {
    const { svc } = harness();
    await expect(svc.followInstitution(resident(), { institutionId: RETIRED_BODY })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.followInstitution(resident(), { institutionId: STRANGER })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.followInstitution(resident(), { institutionId: 'not-a-uuid' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(svc.followInstitution(resident(), { institutionId: COUNCIL, conflicting: true })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('counts office and institution follows against one limit', async () => {
    const { svc } = harness(1);
    await svc.follow(resident(), { officeId: OFFICE_A });
    await expect(svc.followInstitution(resident(), { institutionId: COUNCIL })).rejects.toBeInstanceOf(FollowLimitError);
  });
});

const DISTRICT = '88888888-8888-4888-8888-888888888888';

class MemoryDistricts implements DistrictFollowPort {
  rows: (FollowedDistrict & { userId: string })[] = [];
  places = new Set([DISTRICT]);
  findActivePlace(placeId: string) {
    return Promise.resolve(this.places.has(placeId) ? { id: placeId } : null);
  }
  findFollow(userId: string, placeId: string) {
    return Promise.resolve(this.rows.find((row) => row.userId === userId && row.placeId === placeId) ?? null);
  }
  insertFollow(userId: string, placeId: string) {
    const row = {
      id: `df-${this.rows.length + 1}`,
      userId,
      placeId,
      createdAt: new Date('2026-12-24T00:00:00.000Z'),
      place: { id: placeId, name: 'Congressional District 8', type: 'CONGRESSIONAL_DISTRICT' as const, state: 'MD', displayCode: 'MD-08', officialName: "Maryland's 8th Congressional District" },
    };
    this.rows.push(row);
    return Promise.resolve(row);
  }
  deleteFollow(userId: string, placeId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !(row.userId === userId && row.placeId === placeId));
    return Promise.resolve(this.rows.length !== before);
  }
  listFollows(userId: string) {
    return Promise.resolve(this.rows.filter((row) => row.userId === userId));
  }
}

function districtHarness(maxFollows = 50) {
  const base = harness(maxFollows);
  const districts = new MemoryDistricts();
  const counted = base.repo.countOwned.bind(base.repo);
  base.repo.countOwned = async (userId: string) =>
    (await counted(userId)) + districts.rows.filter((row) => row.userId === userId).length;
  const svc = new FollowsService({
    repo: base.repo,
    entitlements: { limits: () => Promise.resolve({ maxSavedLocations: 5, maxFollows }) },
    withTx: passthrough,
    districts,
  });
  return { svc, districts };
}

describe('FollowsService district follows', () => {
  it('follows a district idempotently, lists it, and unfollows it', async () => {
    const { svc, districts } = districtHarness();
    const first = await svc.followDistrict(resident(), { placeId: DISTRICT });
    const again = await svc.followDistrict(resident(), { placeId: DISTRICT });
    expect(again.follow.id).toBe(first.follow.id);
    expect(districts.rows).toHaveLength(1);
    expect((await svc.followedDistricts(resident())).map((row) => row.place.displayCode)).toEqual(['MD-08']);
    await expect(svc.unfollowDistrict(resident(), { placeId: DISTRICT })).resolves.toEqual({ placeId: DISTRICT });
    await expect(svc.unfollowDistrict(resident(), { placeId: DISTRICT })).resolves.toEqual({ placeId: DISTRICT });
    expect(await svc.followedDistricts(resident())).toEqual([]);
  });

  it('rejects an unknown place and a malformed id', async () => {
    const { svc } = districtHarness();
    await expect(svc.followDistrict(resident(), { placeId: STRANGER })).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.followDistrict(resident(), { placeId: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(svc.followDistrict(resident(), { placeId: DISTRICT, conflicting: true })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('shares the follow limit with offices and institutions', async () => {
    const { svc } = districtHarness(2);
    await svc.follow(resident(), { officeId: OFFICE_A });
    await svc.followInstitution(resident(), { institutionId: COUNCIL });
    await expect(svc.followDistrict(resident(), { placeId: DISTRICT })).rejects.toBeInstanceOf(FollowLimitError);
  });
});
