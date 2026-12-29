import { describe, expect, it } from 'vitest';
import { anonymousPrincipal, Authz, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import {
  ForbiddenError,
  NotFoundError,
  SavedServiceLimitError,
  UnauthenticatedError,
  ValidationError,
} from '../../lib/errors.js';
import type { ServiceDto } from '../civic/civic.dto.js';
import type { SavedServicesStore, TxRunner } from './saved-services.ports.js';
import { MAX_SAVED_SERVICES, SavedServicesService } from './saved-services.service.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PERMITS = '11111111-1111-4111-8111-111111111111';
const TRASH = '22222222-2222-4222-8222-222222222222';
const RETIRED = '33333333-3333-4333-8333-333333333333';
const MISSING = '44444444-4444-4444-8444-444444444444';

function serviceRow(id: string, title: string): ServiceDto {
  return {
    id,
    title,
    description: `${title} description`,
    url: `https://county.example.gov/${id}`,
    phoneContact: null,
    category: { id: 'cat', name: 'Permits', sortOrder: 1 },
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
}

class MemorySaved implements SavedServicesStore {
  readonly active = new Map<string, ServiceDto>([
    [PERMITS, serviceRow(PERMITS, 'Building permits')],
    [TRASH, serviceRow(TRASH, 'Trash pickup')],
  ]);
  readonly retired = new Map<string, ServiceDto>([[RETIRED, serviceRow(RETIRED, 'Old service')]]);
  rows: { userId: string; serviceId: string; at: number }[] = [];
  private tick = 0;

  findActiveService(serviceId: string) {
    return Promise.resolve(this.active.get(serviceId) ?? null);
  }

  isSaved(userId: string, serviceId: string) {
    return Promise.resolve(
      this.rows.some((row) => row.userId === userId && row.serviceId === serviceId),
    );
  }

  countOwned(userId: string) {
    return Promise.resolve(this.rows.filter((row) => row.userId === userId).length);
  }

  insert(userId: string, serviceId: string) {
    this.tick += 1;
    this.rows.push({ userId, serviceId, at: this.tick });
    return Promise.resolve();
  }

  delete(userId: string, serviceId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !(row.userId === userId && row.serviceId === serviceId));
    return Promise.resolve(this.rows.length < before);
  }

  listOwned(userId: string, limit: number) {
    return Promise.resolve(
      this.rows
        .filter((row) => row.userId === userId)
        .sort((a, b) => b.at - a.at)
        .map((row) => this.active.get(row.serviceId))
        .filter((row): row is ServiceDto => row !== undefined)
        .slice(0, limit),
    );
  }
}

const passthrough: TxRunner = (fn) => fn(undefined);

function context(principal: Principal): ServiceContext {
  return { requestId: 'r', principal, authz: new Authz(principal), ipHash: 'h' };
}

function resident(userId = USER, status: 'ACTIVE' | 'PENDING_DELETION' = 'ACTIVE'): ServiceContext {
  return context({ kind: 'resident', userId, status, termsAccepted: true, sessionId: 's' });
}

function harness() {
  const repo = new MemorySaved();
  return { repo, svc: new SavedServicesService({ repo, withTx: passthrough }) };
}

describe('SavedServicesService', () => {
  it('saves an active service idempotently and lists newest first, per resident', async () => {
    const { svc, repo } = harness();
    const saved = await svc.saveService(resident(), { serviceId: PERMITS });
    expect(saved.service.title).toBe('Building permits');
    await svc.saveService(resident(), { serviceId: PERMITS });
    await svc.saveService(resident(), { serviceId: TRASH });
    expect(repo.rows).toHaveLength(2);
    const mine = await svc.mySavedServices(resident());
    expect(mine.map((row) => row.id)).toEqual([TRASH, PERMITS]);
    expect(await svc.mySavedServices(resident(OTHER))).toEqual([]);
  });

  it("removes idempotently and only the caller's own row", async () => {
    const { svc, repo } = harness();
    await svc.saveService(resident(), { serviceId: PERMITS });
    await svc.saveService(resident(OTHER), { serviceId: PERMITS });
    await expect(svc.unsaveService(resident(), { serviceId: PERMITS })).resolves.toEqual({
      serviceId: PERMITS,
    });
    await expect(svc.unsaveService(resident(), { serviceId: PERMITS })).resolves.toEqual({
      serviceId: PERMITS,
    });
    expect(repo.rows).toEqual([expect.objectContaining({ userId: OTHER, serviceId: PERMITS })]);
  });

  it('refuses a retired or unknown service with NOT_FOUND and a malformed id with VALIDATION', async () => {
    const { svc } = harness();
    await expect(svc.saveService(resident(), { serviceId: RETIRED })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(svc.saveService(resident(), { serviceId: MISSING })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(svc.saveService(resident(), { serviceId: 'nope' })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(svc.unsaveService(resident(), {})).rejects.toBeInstanceOf(ValidationError);
  });

  it(`stops at ${MAX_SAVED_SERVICES} saved services`, async () => {
    const { svc, repo } = harness();
    for (let i = 0; i < MAX_SAVED_SERVICES; i += 1) {
      repo.rows.push({ userId: USER, serviceId: `filler-${i}`, at: i });
    }
    await expect(svc.saveService(resident(), { serviceId: PERMITS })).rejects.toBeInstanceOf(
      SavedServiceLimitError,
    );
    repo.rows.push({ userId: USER, serviceId: TRASH, at: 1000 });
    // Already saved: idempotent even at the limit.
    await expect(svc.saveService(resident(), { serviceId: TRASH })).resolves.toMatchObject({
      service: { id: TRASH },
    });
  });

  it('denies anonymous callers, admins, and accounts pending deletion', async () => {
    const { svc } = harness();
    const anonymous = context(anonymousPrincipal);
    await expect(svc.mySavedServices(anonymous)).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(svc.saveService(anonymous, { serviceId: PERMITS })).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    const admin = context({ kind: 'admin', adminId: OTHER, role: 'SUPER_ADMIN', sessionId: 's' });
    await expect(svc.saveService(admin, { serviceId: PERMITS })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      svc.saveService(resident(USER, 'PENDING_DELETION'), { serviceId: PERMITS }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
