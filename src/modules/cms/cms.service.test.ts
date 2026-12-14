import { describe, expect, it } from 'vitest';
import { directTx } from '../../auth/tx.js';
import type { Tx } from '../../auth/tx.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { Authz } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { ForbiddenError, ValidationError } from '../../lib/errors.js';
import type { AuditJson, ChangeLogEntry } from '../audit/audit.dto.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuditStore } from '../audit/audit.store.js';
import { CmsPublisher } from './cms.publish.js';
import { CmsService, LANDING_PAGE_ID, type CmsStore } from './cms.service.js';
import { defaultLanding } from './landing.document.js';

class MemoryCms implements CmsStore {
  document: unknown = null;

  find(): Promise<{ document: unknown } | null> {
    return Promise.resolve(this.document === null ? null : { document: this.document });
  }

  save(_tx: Tx, input: { document: Prisma.InputJsonValue }): Promise<void> {
    this.document = input.document;
    return Promise.resolve();
  }
}

class MemoryAudit implements AuditStore {
  entries: ChangeLogEntry[] = [];

  insert(_tx: Tx, entry: ChangeLogEntry): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }

  list(): Promise<{ rows: []; total: number }> {
    return Promise.resolve({ rows: [], total: 0 });
  }
}

function ctx(role: 'ADMIN_STAFF' | 'SUPER_ADMIN'): ServiceContext {
  const principal = { kind: 'admin' as const, adminId: 'admin-1', role, sessionId: 'session-1' };
  return { requestId: 'req-1', principal, authz: new Authz(principal), ipHash: 'ip' };
}

describe('CmsService', () => {
  function setup() {
    const store = new MemoryCms();
    const auditStore = new MemoryAudit();
    const service = new CmsService({
      store,
      audit: new AuditService(auditStore),
      runTx: directTx,
      publisher: new CmsPublisher({
        webDir: () => null,
        processName: () => 'civic',
        run: () => Promise.resolve(),
      }),
    });
    return { store, auditStore, service };
  }

  it('returns the built-in landing page until a Super Admin saves one', async () => {
    const { service } = setup();
    await expect(service.published()).resolves.toEqual(defaultLanding);
  });

  it('saves a landing page for a Super Admin and refuses Admin Staff', async () => {
    const { store, auditStore, service } = setup();
    const next = {
      ...defaultLanding,
      hero: { ...defaultLanding.hero, title: 'Know your district.' },
    };
    await expect(service.save(ctx('ADMIN_STAFF'), next)).rejects.toBeInstanceOf(ForbiddenError);
    const saved = await service.save(ctx('SUPER_ADMIN'), next);
    expect(saved.hero.title).toBe('Know your district.');
    await expect(service.published()).resolves.toMatchObject({ hero: { title: 'Know your district.' } });
    expect(store.document).toMatchObject({ hero: { title: 'Know your district.' } });
    expect(auditStore.entries[0]).toMatchObject({
      action: 'cms.landing_saved',
      entityType: 'cms_page',
      entityId: LANDING_PAGE_ID,
      actorId: 'admin-1',
    });
    const after = auditStore.entries[0]?.after as AuditJson;
    expect(after.hero).toMatchObject({ title: 'Know your district.' });
  });

  it('saves and reads back the At a Glance section, the about tagline and the pricing card', async () => {
    const { store, service } = setup();
    const about = defaultLanding.about;
    if (!about) throw new Error('missing about');
    const next = {
      ...defaultLanding,
      tiers: [{ code: 'COUNTY', title: 'Samuel Okafor', detail: 'County Executive' }],
      glance: {
        eyebrow: 'USA at a Glance',
        title: 'Every level, one view',
        subtitle: 'One Nation. Every Level of Government.',
        note: 'How government is organized, not a chain of command.',
        button: 'Explore',
      },
      about: { ...about, tagline: 'Informed People. Connected Communities.' },
      pricing: {
        ...defaultLanding.pricing,
        price: '$0',
        priceNote: 'Free for every resident',
        button: 'Create My Free Civic Card',
      },
    };
    await service.save(ctx('SUPER_ADMIN'), next);
    const read = await service.published();
    expect(read.tiers[0]?.code).toBe('COUNTY');
    expect(read.glance).toEqual(next.glance);
    expect(read.about?.tagline).toBe('Informed People. Connected Communities.');
    expect(read.pricing).toMatchObject({
      price: '$0',
      priceNote: 'Free for every resident',
      button: 'Create My Free Civic Card',
    });
    expect(store.document).toMatchObject({ glance: { title: 'Every level, one view' } });
  });

  it('still reads a page saved before the new fields existed', async () => {
    const { store, service } = setup();
    const { glance: _glance, about, pricing, ...rest } = defaultLanding;
    if (!about) throw new Error('missing about');
    const { tagline: _tagline, ...oldAbout } = about;
    const { price: _price, priceNote: _priceNote, button: _button, ...oldPricing } = pricing;
    const saved = {
      ...rest,
      about: oldAbout,
      pricing: oldPricing,
      hero: { ...rest.hero, title: 'Saved before the update' },
    };
    store.document = saved;
    const read = await service.published();
    expect(read.hero.title).toBe('Saved before the update');
    expect(read.glance).toBeUndefined();
    expect(read.about?.tagline).toBeUndefined();
  });

  it('rejects a script link', async () => {
    const { service } = setup();
    const item = defaultLanding.tools.items[0];
    if (!item) throw new Error('missing tool');
    const next = {
      ...defaultLanding,
      tools: {
        ...defaultLanding.tools,
        items: [{ ...item, href: 'javascript:alert(1)' }],
      },
    };
    await expect(service.save(ctx('SUPER_ADMIN'), next)).rejects.toBeInstanceOf(ValidationError);
  });
});
