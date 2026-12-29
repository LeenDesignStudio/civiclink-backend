import type { FastifyInstance } from 'fastify';
import { anonymousPrincipal, Authz, type Principal } from '../../authz/authz.js';
import type { AppServices } from '../../app/services.js';
import type { ServiceContext } from '../../graphql/context.js';
import { isAppError } from '../../lib/errors.js';
import { DATA_EXPORT_PATH } from '../../modules/data-export/data-export.service.js';

interface Deps {
  services: AppServices;
  resolvePrincipal?: (request: {
    headers: Record<string, unknown>;
    cookies: Record<string, string | undefined>;
  }) => Promise<Principal>;
}

/**
 * GET /me/data-export?token=...  -> the resident's data as a JSON attachment.
 *
 * Opened as a plain link, so there is no CSRF header: the signed token from requestMyDataExport is
 * the proof of intent, and the resident cookie must belong to the resident the token names.
 */
export function registerDataExportRoute(app: FastifyInstance, deps: Deps): void {
  app.get<{ Querystring: { token?: string } }>(DATA_EXPORT_PATH, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const principal = deps.resolvePrincipal
        ? await deps.resolvePrincipal({ headers: { ...request.headers }, cookies: request.cookies })
        : anonymousPrincipal;
      const ctx: ServiceContext = {
        requestId: request.id,
        principal,
        authz: new Authz(principal),
        ipHash: 'export',
      };
      const token = typeof request.query.token === 'string' ? request.query.token : '';
      const result = await deps.services.dataExport.download(ctx, token);
      return await reply
        .header('content-type', 'application/json; charset=utf-8')
        .header('content-disposition', `attachment; filename="${result.fileName}"`)
        .header('x-content-type-options', 'nosniff')
        .send(JSON.stringify(result.body, null, 2));
    } catch (err) {
      if (!isAppError(err)) throw err;
      return reply.code(err.httpStatus).send({
        error: { code: err.code, message: err.clientMessage(), requestId: request.id },
      });
    }
  });
}
