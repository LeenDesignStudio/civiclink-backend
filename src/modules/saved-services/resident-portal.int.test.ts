import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { AppServices } from '../../app/services.js';
import { anonymousPrincipal, Authz, systemPrincipal, type Principal } from '../../authz/authz.js';
import { withTx } from '../../db/prisma.js';
import { buildServer } from '../../http/server.js';
import { FakeClock } from '../../lib/clock.js';
import { MemoryRateGate } from '../../lib/rate-limit.js';
import { DataExportRepo } from '../data-export/data-export.repo.js';
import { DataExportService } from '../data-export/data-export.service.js';
import { FollowsRepo } from '../follows/follows.repo.js';
import { FollowsService } from '../follows/follows.service.js';
import { NotificationsRepo } from '../notifications/notifications.repo.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ResidentSettingsRepo } from '../resident-settings/resident-settings.repo.js';
import { ResidentSettingsService } from '../resident-settings/resident-settings.service.js';
import { SavedServicesRepo } from './saved-services.repo.js';
import { SavedServicesService } from './saved-services.service.js';
import { appDb, ownerDb, truncateAll } from '../../../test/setup/db.js';
import { expectCode, type GraphQLResult } from '../../../test/gql.js';
import { FakeEmail } from '../../../test/fakes/email.js';
import { FakePush } from '../../../test/fakes/push.js';
import {
  createAdminUser,
  createJurisdiction,
  createOffice,
  createOfficeTerm,
  createOfficial,
  createService,
  createServiceCategory,
  createSource,
  createUser,
} from '../../../test/factories/index.js';

const SESSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SECRET = 'l'.repeat(48);

interface Fixture {
  userId: string;
  otherUserId: string;
  adminId: string;
  serviceId: string;
  retiredServiceId: string;
  officeId: string;
  jurisdictionId: string;
}

describe('resident portal: saved services, followed photos, privacy, notices, data export (GraphQL)', () => {
  let app: PrismaClient;
  let owner: PrismaClient;
  let server: FastifyInstance;
  let current: Principal = anonymousPrincipal;
  let notifications: NotificationsService;
  let fx: Fixture;

  const resident = (
    userId: string,
    status: 'ACTIVE' | 'PENDING_DELETION' = 'ACTIVE',
  ): Principal => ({
    kind: 'resident',
    userId,
    status,
    termsAccepted: true,
    sessionId: SESSION_ID,
  });

  beforeAll(async () => {
    app = appDb();
    owner = ownerDb();
    const runTx = <T>(fn: (tx: unknown) => Promise<T>) => withTx((tx) => fn(tx), { client: app });
    const services = {
      savedServices: new SavedServicesService({ repo: new SavedServicesRepo(app), withTx: runTx }),
      follows: new FollowsService({
        repo: new FollowsRepo(app),
        entitlements: { limits: () => Promise.resolve({ maxSavedLocations: 5, maxFollows: 50 }) },
        withTx: runTx,
      }),
      residentSettings: new ResidentSettingsService({ store: new ResidentSettingsRepo(app) }),
      notifications: (notifications = new NotificationsService({
        repo: new NotificationsRepo(app),
        email: new FakeEmail(),
        push: new FakePush(),
        clock: new FakeClock(new Date('2026-12-29T10:00:00Z')),
        links: { secret: SECRET, webUrl: 'http://localhost:3000' },
      })),
      dataExport: new DataExportService({
        store: new DataExportRepo(app),
        clock: { now: () => new Date() },
        secret: SECRET,
      }),
    } as unknown as AppServices;
    server = await buildServer({
      services,
      rateGate: new MemoryRateGate(),
      readiness: { isShuttingDown: () => false, pingDb: () => Promise.resolve(true) },
      resolvePrincipal: () => Promise.resolve(current),
    });
  });

  beforeEach(async () => {
    await truncateAll(owner);
    const user = await createUser(owner);
    const other = await createUser(owner);
    const admin = await createAdminUser(owner);
    const source = await createSource(owner);
    const jurisdiction = await createJurisdiction(owner, source.id, {
      name: 'Seed County',
      type: 'COUNTY',
      level: 'COUNTY',
    });
    const office = await createOffice(owner, jurisdiction.id, source.id);
    const official = await createOfficial(owner, source.id);
    await owner.official.update({
      where: { id: official.id },
      data: { photoUrl: 'https://county.example.gov/alex.jpg' },
    });
    await createOfficeTerm(owner, office.id, official.id);
    const category = await createServiceCategory(owner);
    const service = await createService(owner, category.id, source.id);
    const retired = await createService(owner, category.id, source.id);
    await owner.service.update({ where: { id: retired.id }, data: { status: 'INACTIVE' } });
    fx = {
      userId: user.id,
      otherUserId: other.id,
      adminId: admin.id,
      serviceId: service.id,
      retiredServiceId: retired.id,
      officeId: office.id,
      jurisdictionId: jurisdiction.id,
    };
  });

  afterAll(async () => {
    await server.close();
    await app.$disconnect();
    await owner.$disconnect();
  });

  async function execute(
    who: Principal,
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<GraphQLResult> {
    current = who;
    const response = await server.inject({
      method: 'POST',
      url: '/graphql',
      headers: {
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        'x-civiclink-csrf': '1',
      },
      payload: variables ? { query, variables } : { query },
    });
    return { status: response.statusCode, body: response.json<GraphQLResult['body']>() };
  }

  function data(result: GraphQLResult, field: string): unknown {
    expect(result.body.errors).toBeUndefined();
    return result.body.data?.[field];
  }

  const SAVE =
    'mutation ($id: UUID!) { saveService(serviceId: $id) { service { id title category { name } } } }';
  const UNSAVE = 'mutation ($id: UUID!) { unsaveService(input: { serviceId: $id }) { serviceId } }';
  const MINE = '{ mySavedServices { id title } }';

  it('saves, lists and removes services per resident, idempotently', async () => {
    const me = resident(fx.userId);
    const saved = data(await execute(me, SAVE, { id: fx.serviceId }), 'saveService') as {
      service: { id: string };
    };
    expect(saved.service.id).toBe(fx.serviceId);
    data(await execute(me, SAVE, { id: fx.serviceId }), 'saveService');
    expect(await owner.savedService.count({ where: { userId: fx.userId } })).toBe(1);
    expect(
      (data(await execute(me, MINE), 'mySavedServices') as { id: string }[]).map((row) => row.id),
    ).toEqual([fx.serviceId]);
    expect(
      data(await execute(resident(fx.otherUserId), MINE), 'mySavedServices') as unknown[],
    ).toEqual([]);

    // Retiring the service hides it from the list without deleting the save.
    await owner.service.update({ where: { id: fx.serviceId }, data: { status: 'INACTIVE' } });
    expect(data(await execute(me, MINE), 'mySavedServices') as unknown[]).toEqual([]);
    await owner.service.update({ where: { id: fx.serviceId }, data: { status: 'ACTIVE' } });

    expect(
      data(await execute(me, UNSAVE, { id: fx.serviceId }), 'unsaveService') as {
        serviceId: string;
      },
    ).toEqual({
      serviceId: fx.serviceId,
    });
    data(await execute(me, UNSAVE, { id: fx.serviceId }), 'unsaveService');
    expect(await owner.savedService.count()).toBe(0);
  });

  it('refuses saved services to the wrong callers and for bad input', async () => {
    expectCode(await execute(anonymousPrincipal, MINE), 'UNAUTHENTICATED');
    expectCode(await execute(anonymousPrincipal, SAVE, { id: fx.serviceId }), 'UNAUTHENTICATED');
    const admin: Principal = {
      kind: 'admin',
      adminId: fx.adminId,
      role: 'SUPER_ADMIN',
      sessionId: SESSION_ID,
    };
    expectCode(await execute(admin, SAVE, { id: fx.serviceId }), 'FORBIDDEN');
    expectCode(
      await execute(resident(fx.userId, 'PENDING_DELETION'), SAVE, { id: fx.serviceId }),
      'ACCOUNT_PENDING_DELETION',
    );
    // Bad variables are the caller's mistake: 400 VALIDATION naming the field, never 500 INTERNAL.
    const BY_VARIABLE = 'mutation ($id: UUID!) { saveService(serviceId: $id) { service { id } } }';
    for (const [variables, path, code] of [
      [{}, 'id', 'required'],
      [{ id: null }, 'id', 'required'],
      [{ id: '' }, 'id', 'invalid'],
      [{ id: 'not-a-uuid' }, 'id', 'invalid'],
    ] as const) {
      const result = await execute(resident(fx.userId), BY_VARIABLE, variables);
      expect(result.status).toBe(400);
      expectCode(result, 'VALIDATION');
      expect(result.body.errors?.[0]?.extensions).toMatchObject({ fieldErrors: [{ path, code }] });
    }
    const byInput = await execute(
      resident(fx.userId),
      'mutation ($input: SavedServiceInput) { saveService(input: $input) { service { id } } }',
      { input: {} },
    );
    expect(byInput.status).toBe(400);
    expect(byInput.body.errors?.[0]?.extensions).toMatchObject({
      code: 'VALIDATION',
      fieldErrors: [{ path: 'input.serviceId', code: 'required' }],
    });
    expectCode(await execute(resident(fx.userId), SAVE, { id: fx.retiredServiceId }), 'NOT_FOUND');
    expectCode(
      await execute(resident(fx.userId), 'mutation { saveService { service { id } } }'),
      'VALIDATION',
    );
  });

  it("returns the followed official's photo", async () => {
    const me = resident(fx.userId);
    data(
      await execute(
        me,
        'mutation ($id: UUID!) { follow(input: { officeId: $id }) { follow { id } } }',
        { id: fx.officeId },
      ),
      'follow',
    );
    const follows = data(
      await execute(
        me,
        '{ follows { edges { node { office { name } holder { fullName photoUrl } } } } }',
      ),
      'follows',
    ) as {
      edges: {
        node: { office: { name: string }; holder: { fullName: string; photoUrl: string } };
      }[];
    };
    expect(follows.edges[0]?.node.holder).toEqual({
      fullName: 'Alex Example',
      photoUrl: 'https://county.example.gov/alex.jpg',
    });
  });

  it('reads and updates the show-address privacy choice', async () => {
    const me = resident(fx.userId);
    expect(
      data(await execute(me, '{ privacySettings { showAddressOnCard } }'), 'privacySettings'),
    ).toEqual({
      showAddressOnCard: true,
    });
    const UPDATE =
      'mutation ($v: Boolean) { updatePrivacySettings(input: { showAddressOnCard: $v }) { privacy { showAddressOnCard } } }';
    expect(data(await execute(me, UPDATE, { v: false }), 'updatePrivacySettings')).toEqual({
      privacy: { showAddressOnCard: false },
    });
    expect(
      (await owner.user.findUniqueOrThrow({ where: { id: fx.userId } })).privacyShowAddressOnCard,
    ).toBe(false);
    expect(
      (await owner.user.findUniqueOrThrow({ where: { id: fx.otherUserId } }))
        .privacyShowAddressOnCard,
    ).toBe(true);
    expectCode(await execute(anonymousPrincipal, UPDATE, { v: true }), 'UNAUTHENTICATED');
    expectCode(
      await execute(resident(fx.userId, 'PENDING_DELETION'), UPDATE, { v: true }),
      'ACCOUNT_PENDING_DELETION',
    );
  });

  it('labels notices and counts unread, source-based and reviewed', async () => {
    const base = { userId: fx.userId, type: 'ALERT' as const, title: 'Notice', body: 'Body' };
    const labelled = await owner.notification.create({
      data: {
        ...base,
        sourceRef: 'alert:1',
        topic: 'SAFETY',
        priority: 'ACTION',
        sourceUrl: 'https://county.example.gov/notice',
        jurisdictionId: fx.jurisdictionId,
      },
    });
    await owner.notification.create({
      data: { ...base, sourceRef: 'alert:2', readAt: new Date() },
    });
    await owner.notification.create({
      data: {
        ...base,
        sourceRef: 'alert:3',
        sourceUrl: 'https://x.example.gov',
        deletedAt: new Date(),
      },
    });
    await owner.notification.create({
      data: { ...base, userId: fx.otherUserId, sourceRef: 'alert:4' },
    });
    const me = resident(fx.userId);
    const page = data(
      await execute(
        me,
        '{ notifications(first: 3) { edges { node { id topic priority sourceUrl jurisdictionId } } } }',
      ),
      'notifications',
    ) as { edges: { node: Record<string, unknown> }[] };
    expect(page.edges).toHaveLength(2);
    expect(page.edges.find((edge) => edge.node.id === labelled.id)?.node).toEqual({
      id: labelled.id,
      topic: 'SAFETY',
      priority: 'ACTION',
      sourceUrl: 'https://county.example.gov/notice',
      jurisdictionId: fx.jurisdictionId,
    });
    const COUNTS = '{ notificationCounts { unread sourceBased reviewed } }';
    expect(data(await execute(me, COUNTS), 'notificationCounts')).toEqual({
      unread: 1,
      sourceBased: 1,
      reviewed: 1,
    });
    data(
      await execute(
        me,
        'mutation { markNotificationsRead(input: { all: true }) { updatedCount } }',
      ),
      'markNotificationsRead',
    );
    expect(data(await execute(me, COUNTS), 'notificationCounts')).toEqual({
      unread: 0,
      sourceBased: 1,
      reviewed: 2,
    });
    expectCode(await execute(anonymousPrincipal, COUNTS), 'UNAUTHENTICATED');
  });

  it("exports the resident's own data through a signed link bound to their session", async () => {
    const me = resident(fx.userId);
    data(await execute(me, SAVE, { id: fx.serviceId }), 'saveService');
    const link = data(
      await execute(me, 'mutation { requestMyDataExport { downloadUrl fileName expiresAt } }'),
      'requestMyDataExport',
    ) as { downloadUrl: string; fileName: string; expiresAt: string };
    expect(link.downloadUrl).toMatch(/^\/me\/data-export\?token=/);
    expect(link.fileName).toMatch(/^civiclink-data-\d{4}-\d{2}-\d{2}\.json$/);

    current = me;
    const ok = await server.inject({ method: 'GET', url: link.downloadUrl });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-disposition']).toBe(`attachment; filename="${link.fileName}"`);
    expect(ok.headers['cache-control']).toBe('no-store');
    const body = ok.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      format: 'civiclink.resident-export',
      version: 1,
      profile: { id: fx.userId },
      privacy: { showAddressOnCard: true },
      savedServices: [{ serviceId: fx.serviceId, title: 'Permit desk' }],
    });
    expect(JSON.stringify(body)).not.toContain('passwordHash');

    current = resident(fx.otherUserId);
    expect((await server.inject({ method: 'GET', url: link.downloadUrl })).statusCode).toBe(403);
    current = anonymousPrincipal;
    expect((await server.inject({ method: 'GET', url: link.downloadUrl })).statusCode).toBe(401);
    current = me;
    expect(
      (await server.inject({ method: 'GET', url: '/me/data-export?token=forged.abc' })).statusCode,
    ).toBe(401);
    expectCode(
      await execute(anonymousPrincipal, 'mutation { requestMyDataExport { downloadUrl } }'),
      'UNAUTHENTICATED',
    );
    const pending = await execute(
      resident(fx.userId, 'PENDING_DELETION'),
      'mutation { requestMyDataExport { downloadUrl } }',
    );
    expect(pending.body.errors).toBeUndefined();
  });

  it('turns a queued record update into a labelled notice for the office followers', async () => {
    await owner.follow.create({ data: { userId: fx.userId, officeId: fx.officeId } });
    await owner.office.update({
      where: { id: fx.officeId },
      data: { sourceRecordUrl: 'https://county.example.gov/office' },
    });
    const principal = systemPrincipal('notify.fanout');
    const ctx = { requestId: 'job', principal, authz: new Authz(principal), ipHash: 'system' };
    const job = {
      type: 'RECORD_UPDATE',
      entityType: 'OFFICE',
      entityId: fx.officeId,
      officeId: fx.officeId,
      origin: 'EDIT',
      ref: 'abc1',
    };
    await notifications.recordUpdate(ctx, job);
    await notifications.recordUpdate(ctx, job);
    const rows = await owner.notification.findMany({ where: { userId: fx.userId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'RECORD_UPDATE',
      topic: 'GOVERNMENT',
      priority: 'INFO',
      sourceUrl: 'https://county.example.gov/office',
      jurisdictionId: fx.jurisdictionId,
      sourceRef: `update:${fx.officeId}:abc1`,
    });
    expect(await owner.notification.count({ where: { userId: fx.otherUserId } })).toBe(0);
  });
});
