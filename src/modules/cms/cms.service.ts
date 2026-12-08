import type { Prisma } from '../../generated/prisma/client.js';
import type { RunTx, Tx } from '../../auth/tx.js';
import type { ServiceContext } from '../../graphql/context.js';
import { fromZod, ValidationError } from '../../lib/errors.js';
import type { AuditJson } from '../audit/audit.dto.js';
import type { AuditService } from '../audit/audit.service.js';
import type { CmsPublisher, DeployState } from './cms.publish.js';
import { defaultLanding, landingSchema, type LandingDocument } from './landing.document.js';

export const LANDING_PAGE_ID = '00000000-0000-4000-8000-0000000000c1';
const LANDING_KEY = 'landing';

export interface CmsStore {
  find(key: string): Promise<{ document: unknown } | null>;
  save(tx: Tx, input: { id: string; key: string; document: Prisma.InputJsonValue; updatedBy: string }): Promise<void>;
}

export interface CmsServiceDeps {
  store: CmsStore;
  audit: AuditService;
  runTx: RunTx;
  publisher: CmsPublisher;
}

function asAudit(value: LandingDocument): AuditJson {
  return JSON.parse(JSON.stringify(value)) as AuditJson;
}

export class CmsService {
  constructor(private readonly deps: CmsServiceDeps) {}

  async published(): Promise<LandingDocument> {
    const row = await this.deps.store.find(LANDING_KEY);
    if (!row) return defaultLanding;
    const parsed = landingSchema.safeParse(row.document);
    return parsed.success ? parsed.data : defaultLanding;
  }

  async save(ctx: ServiceContext, input: unknown): Promise<LandingDocument> {
    ctx.authz.require('admin.cms:write');
    const actor = ctx.authz.requireAdmin();
    const parsed = landingSchema.safeParse(input);
    if (!parsed.success) throw fromZod(parsed.error);
    const next = parsed.data;
    await this.deps.runTx(async (tx) => {
      const current = await this.deps.store.find(LANDING_KEY);
      const previous = current ? landingSchema.safeParse(current.document) : null;
      await this.deps.store.save(tx, {
        id: LANDING_PAGE_ID,
        key: LANDING_KEY,
        document: next,
        updatedBy: actor.adminId,
      });
      await this.deps.audit.record(tx, {
        actorType: 'ADMIN',
        actorId: actor.adminId,
        entityType: 'cms_page',
        entityId: LANDING_PAGE_ID,
        action: 'cms.landing_saved',
        before: previous?.success ? asAudit(previous.data) : null,
        after: asAudit(next),
        requestId: ctx.requestId,
      });
    });
    return next;
  }

  async saveImage(ctx: ServiceContext, dataUrl: unknown): Promise<string> {
    ctx.authz.require('admin.cms:write');
    ctx.authz.requireAdmin();
    if (typeof dataUrl !== 'string') throw new ValidationError('Upload an image.');
    return this.deps.publisher.saveImage(dataUrl);
  }

  deployStatus(ctx: ServiceContext): DeployState {
    ctx.authz.require('admin.cms:write');
    ctx.authz.requireAdmin();
    return this.deps.publisher.deployStatus();
  }

  deploy(ctx: ServiceContext): DeployState {
    ctx.authz.require('admin.cms:write');
    ctx.authz.requireAdmin();
    return this.deps.publisher.startDeploy();
  }
}
