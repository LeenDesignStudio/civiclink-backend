import { describe, expect, it } from 'vitest';
import { Authz, systemPrincipal } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { ForbiddenError, NotFoundError, UpstreamError } from '../../lib/errors.js';
import { QUEUES } from '../queues.js';
import type { Boss, BossJob } from '../boss.js';
import { authorizeJob, isPermanent, registerHandlers, type WorkerServices } from './index.js';

describe('isPermanent', () => {
  it('is true only for a non-retryable AppError', () => {
    expect(isPermanent(new NotFoundError())).toBe(true);
    expect(isPermanent(new UpstreamError())).toBe(false);
    expect(isPermanent(new Error('network'))).toBe(false);
  });
});

describe('job permissions', () => {
  it('rejects a job handler when the principal lacks that system permission', () => {
    const viewer = {
      kind: 'admin' as const,
      adminId: 'admin-1',
      role: 'ADMIN_STAFF' as const,
      sessionId: 'session-1',
    };
    const denied: ServiceContext = {
      requestId: 'job',
      principal: viewer,
      authz: new Authz(viewer),
      ipHash: 'system',
    };
    for (const name of Object.values(QUEUES)) {
      expect(() => authorizeJob(denied, name)).toThrow(ForbiddenError);
    }
    const principal = systemPrincipal('billing.syncPlans');
    const allowed: ServiceContext = {
      requestId: 'job',
      principal,
      authz: new Authz(principal),
      ipHash: 'system',
    };
    for (const name of Object.values(QUEUES)) {
      expect(() => authorizeJob(allowed, name)).not.toThrow();
    }
  });
});

describe('notify.fanout job', () => {
  it('sends record updates to recordUpdate and everything else to fanout', async () => {
    const handlers = new Map<string, (jobs: BossJob[]) => Promise<void>>();
    const boss: Boss = {
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      createQueue: () => Promise.resolve(),
      work: (name, handler) => {
        handlers.set(name, handler);
        return Promise.resolve(name);
      },
      send: () => Promise.resolve(null),
      schedule: () => Promise.resolve(),
      fail: () => Promise.resolve(),
      on: () => undefined,
    };
    const calls: { method: string; data: unknown }[] = [];
    const record = (method: string) => (_ctx: ServiceContext, data: unknown) => {
      calls.push({ method, data });
      return Promise.resolve({ notifications: [], deliveries: [] });
    };
    const services = {
      notifications: { fanout: record('fanout'), recordUpdate: record('recordUpdate') },
    } as unknown as WorkerServices;
    await registerHandlers(boss, services);
    const run = handlers.get(QUEUES.notifyFanout);
    expect(run).toBeDefined();
    const update = { type: 'RECORD_UPDATE', entityType: 'OFFICE', entityId: 'o', origin: 'EDIT', ref: 'abc' };
    await run?.([{ id: '1', data: update }]);
    await run?.([{ id: '2', data: { type: 'ALERT', title: 't' } }]);
    expect(calls).toEqual([
      { method: 'recordUpdate', data: update },
      { method: 'fanout', data: { type: 'ALERT', title: 't' } },
    ]);
  });
});

describe('offices.geocode job', () => {
  it('runs one geocoding batch as the System principal and is scheduled every 10 minutes', async () => {
    const handlers = new Map<string, (jobs: BossJob[]) => Promise<void>>();
    const boss: Boss = {
      start: () => Promise.resolve(),
      stop: () => Promise.resolve(),
      createQueue: () => Promise.resolve(),
      work: (name, handler) => {
        handlers.set(name, handler);
        return Promise.resolve(name);
      },
      send: () => Promise.resolve(null),
      schedule: () => Promise.resolve(),
      fail: () => Promise.resolve(),
      on: () => undefined,
    };
    const principals: string[] = [];
    const services = {
      officeGeocoding: {
        geocodePending: (ctx: ServiceContext) => {
          principals.push(ctx.principal.kind);
          ctx.authz.require('system.pipeline:run');
          return Promise.resolve({ checked: 0, located: 0, reused: 0, unmatched: 0, deferred: 0, requests: 0 });
        },
      },
    } as unknown as WorkerServices;
    await registerHandlers(boss, services);
    await handlers.get(QUEUES.officeGeocode)?.([{ id: '1', data: {} }]);
    expect(principals).toEqual(['system']);
    const { SCHEDULES } = await import('../schedules.js');
    expect(SCHEDULES).toContainEqual({ queue: QUEUES.officeGeocode, cron: '*/10 * * * *' });
  });
});
