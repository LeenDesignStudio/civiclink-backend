import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { anonymousPrincipal, Authz, type Principal } from '../../authz/authz.js';
import { isAppError, ValidationError } from '../../lib/errors.js';
import type { AppServices } from '../../app/services.js';

const bodySchema = z.object({ dataUrl: z.string().min(30).max(2_200_000) }).strict();

export function registerCmsMediaRoute(
  app: FastifyInstance,
  deps: {
    services: AppServices;
    resolvePrincipal?: (request: {
      headers: Record<string, unknown>;
      cookies: Record<string, string | undefined>;
    }) => Promise<Principal>;
  },
): void {
  app.post('/cms-media', { bodyLimit: 2_500_000 }, async (request, reply) => {
    if (request.headers['x-civiclink-csrf'] !== '1') {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN', message: 'Missing CSRF header.', requestId: request.id },
      });
    }
    try {
      const principal = deps.resolvePrincipal
        ? await deps.resolvePrincipal({
            headers: { ...request.headers },
            cookies: request.cookies,
          })
        : anonymousPrincipal;
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) throw new ValidationError('Upload an image.');
      const url = await deps.services.cms.saveImage(
        { requestId: request.id, principal, authz: new Authz(principal), ipHash: 'media' },
        parsed.data.dataUrl,
      );
      return { url };
    } catch (err) {
      if (!isAppError(err)) throw err;
      return reply.code(err.httpStatus).send({
        error: { code: err.code, message: err.clientMessage(), requestId: request.id },
      });
    }
  });
}
