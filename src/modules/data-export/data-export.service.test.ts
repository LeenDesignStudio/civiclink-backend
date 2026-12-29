import { describe, expect, it } from 'vitest';
import { anonymousPrincipal, Authz, type Principal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { FakeClock } from '../../lib/clock.js';
import { signLink } from '../../lib/crypto.js';
import { ForbiddenError, NotFoundError, UnauthenticatedError } from '../../lib/errors.js';
import type { ResidentExportData } from './data-export.dto.js';
import type { DataExportStore } from './data-export.repo.js';
import { DATA_EXPORT_TTL_MS, DataExportService } from './data-export.service.js';

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SECRET = 'x'.repeat(48);
const NOW = new Date('2026-12-29T10:00:00Z');

function data(userId: string): ResidentExportData {
  return {
    profile: { id: userId, email: 'ada@example.com' },
    privacy: { showAddressOnCard: true },
    cardSharing: { showName: false },
    savedLocations: [],
    follows: { offices: [], institutions: [], districts: [] },
    savedServices: [{ serviceId: 's1', title: 'Permits' }],
    notifications: [],
    notificationPreferences: [],
    communityAlertPreferences: [],
    corrections: [],
    subscriptions: [],
    deletionRequests: [],
  };
}

class MemoryExport implements DataExportStore {
  readonly users = new Set([USER, OTHER]);
  collected: string[] = [];
  collect(userId: string) {
    this.collected.push(userId);
    return Promise.resolve(this.users.has(userId) ? data(userId) : null);
  }
}

function context(principal: Principal): ServiceContext {
  return { requestId: 'r', principal, authz: new Authz(principal), ipHash: 'h' };
}

function resident(userId = USER, status: 'ACTIVE' | 'PENDING_DELETION' = 'ACTIVE'): ServiceContext {
  return context({ kind: 'resident', userId, status, termsAccepted: true, sessionId: 's' });
}

function harness() {
  const store = new MemoryExport();
  const clock = new FakeClock(NOW);
  return { store, clock, svc: new DataExportService({ store, clock, secret: SECRET }) };
}

function tokenOf(downloadUrl: string): string {
  return new URL(downloadUrl, 'http://api.local').searchParams.get('token') ?? '';
}

describe('DataExportService', () => {
  it("issues a 10-minute link that downloads the caller's own data", async () => {
    const { svc, store } = harness();
    const link = svc.requestMyDataExport(resident());
    expect(link.downloadUrl.startsWith('/me/data-export?token=')).toBe(true);
    expect(link.fileName).toBe('civiclink-data-2026-12-29.json');
    expect(link.expiresAt.getTime() - NOW.getTime()).toBe(DATA_EXPORT_TTL_MS);
    const result = await svc.download(resident(), tokenOf(link.downloadUrl));
    expect(result.fileName).toBe('civiclink-data-2026-12-29.json');
    expect(result.body).toMatchObject({
      format: 'civiclink.resident-export',
      version: 1,
      generatedAt: NOW.toISOString(),
      profile: { id: USER },
      savedServices: [{ serviceId: 's1' }],
    });
    expect(store.collected).toEqual([USER]);
  });

  it('lets an account pending deletion export its data', async () => {
    const { svc } = harness();
    const ctx = resident(USER, 'PENDING_DELETION');
    const link = svc.requestMyDataExport(ctx);
    await expect(svc.download(ctx, tokenOf(link.downloadUrl))).resolves.toMatchObject({
      body: { profile: { id: USER } },
    });
  });

  it("refuses another resident's link, an expired or forged token, and anonymous callers", async () => {
    const { svc, clock, store } = harness();
    const link = svc.requestMyDataExport(resident());
    const token = tokenOf(link.downloadUrl);
    await expect(svc.download(resident(OTHER), token)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(svc.download(resident(), `${token}x`)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    await expect(svc.download(resident(), '')).rejects.toBeInstanceOf(UnauthenticatedError);
    const otherKind = signLink(SECRET, { k: 'unsub', u: USER }, new Date(NOW.getTime() + 60_000));
    await expect(svc.download(resident(), otherKind)).rejects.toBeInstanceOf(UnauthenticatedError);
    await expect(svc.download(context(anonymousPrincipal), token)).rejects.toBeInstanceOf(
      UnauthenticatedError,
    );
    expect(() => svc.requestMyDataExport(context(anonymousPrincipal))).toThrow(
      UnauthenticatedError,
    );
    clock.advance(DATA_EXPORT_TTL_MS + 1);
    await expect(svc.download(resident(), token)).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(store.collected).toEqual([]);
  });

  it('refuses admins and reports a vanished account as NOT_FOUND', async () => {
    const { svc, store } = harness();
    const admin = context({ kind: 'admin', adminId: OTHER, role: 'SUPER_ADMIN', sessionId: 's' });
    expect(() => svc.requestMyDataExport(admin)).toThrow(ForbiddenError);
    const link = svc.requestMyDataExport(resident());
    store.users.delete(USER);
    await expect(svc.download(resident(), tokenOf(link.downloadUrl))).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
