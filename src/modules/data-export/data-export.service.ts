import type { ServiceContext } from '../../graphql/context.js';
import type { Clock } from '../../lib/clock.js';
import { signLink, verifyLink } from '../../lib/crypto.js';
import { ForbiddenError, NotFoundError, UnauthenticatedError } from '../../lib/errors.js';
import type { DataExportLink, ResidentDataExport } from './data-export.dto.js';
import type { DataExportStore } from './data-export.repo.js';

/** The download route. The link it gives works for this long, and only for the same signed-in resident. */
export const DATA_EXPORT_PATH = '/me/data-export';
export const DATA_EXPORT_TTL_MS = 10 * 60 * 1000;

export interface DataExportDeps {
  store: DataExportStore;
  clock: Clock;
  /** LINK_SIGNING_SECRET. */
  secret: string;
}

function fileNameFor(now: Date): string {
  return `civiclink-data-${now.toISOString().slice(0, 10)}.json`;
}

export class DataExportService {
  constructor(private readonly deps: DataExportDeps) {}

  /**
   * A short-lived download link for the resident's own data. A resident whose account is pending
   * deletion can still export, so they can keep a copy before the purge.
   */
  requestMyDataExport(ctx: ServiceContext): DataExportLink {
    ctx.authz.require('self.profile:read');
    const userId = ctx.authz.requireResident();
    const now = this.deps.clock.now();
    const expiresAt = new Date(now.getTime() + DATA_EXPORT_TTL_MS);
    const token = signLink(this.deps.secret, { k: 'export', u: userId }, expiresAt);
    return {
      downloadUrl: `${DATA_EXPORT_PATH}?token=${encodeURIComponent(token)}`,
      fileName: fileNameFor(now),
      expiresAt,
    };
  }

  /**
   * The export document for GET /me/data-export. The token must be valid and unexpired, and the
   * caller must be signed in as the resident it was issued to.
   */
  async download(
    ctx: ServiceContext,
    token: string,
  ): Promise<{ fileName: string; body: ResidentDataExport }> {
    ctx.authz.require('self.profile:read');
    const userId = ctx.authz.requireResident();
    const now = this.deps.clock.now();
    const claims = verifyLink(this.deps.secret, token, now);
    if (!claims || claims.k !== 'export' || typeof claims.u !== 'string') {
      throw new UnauthenticatedError('This download link has expired. Request a new export.');
    }
    if (claims.u !== userId) throw new ForbiddenError();
    const data = await this.deps.store.collect(userId);
    if (!data) throw new NotFoundError();
    return {
      fileName: fileNameFor(now),
      body: {
        format: 'civiclink.resident-export',
        version: 1,
        generatedAt: now.toISOString(),
        ...data,
      },
    };
  }
}
