import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { anonymousPrincipal, Authz, type Principal } from '../../authz/authz.js';
import { isAppError, ValidationError } from '../../lib/errors.js';
import type { AppServices } from '../../app/services.js';
import type { ServiceContext } from '../../graphql/context.js';
import { PROFILE_PHOTO_PATH } from '../../modules/residents/profile-photo.js';

const bodySchema = z.object({ dataUrl: z.string().min(30).max(2_200_000) }).strict();

interface Deps {
  services: AppServices;
  resolvePrincipal?: (request: {
    headers: Record<string, unknown>;
    cookies: Record<string, string | undefined>;
  }) => Promise<Principal>;
}

/**
 * POST /profile-photo   { dataUrl }  -> { photoUrl }   (signed-in resident)
 * DELETE /profile-photo              -> { photoUrl: null }
 * GET /media/profile-photos/{key}    -> the image (public; the key is random per upload)
 */
export function registerProfilePhotoRoutes(app: FastifyInstance, deps: Deps): void {
  const context = async (request: FastifyRequest): Promise<ServiceContext> => {
    const principal = deps.resolvePrincipal
      ? await deps.resolvePrincipal({ headers: { ...request.headers }, cookies: request.cookies })
      : anonymousPrincipal;
    return { requestId: request.id, principal, authz: new Authz(principal), ipHash: 'media' };
  };

  const guarded = async (
    request: FastifyRequest,
    reply: FastifyReply,
    run: (ctx: ServiceContext) => Promise<unknown>,
  ): Promise<unknown> => {
    if (request.headers['x-civiclink-csrf'] !== '1') {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN', message: 'Missing CSRF header.', requestId: request.id },
      });
    }
    try {
      reply.header('cache-control', 'no-store');
      return await run(await context(request));
    } catch (err) {
      if (!isAppError(err)) throw err;
      return reply.code(err.httpStatus).send({
        error: { code: err.code, message: err.clientMessage(), requestId: request.id },
      });
    }
  };

  app.post('/profile-photo', { bodyLimit: 2_500_000 }, (request, reply) =>
    guarded(request, reply, (ctx) => {
      const parsed = bodySchema.safeParse(request.body);
      if (!parsed.success) throw new ValidationError('Upload an image.');
      return deps.services.profilePhotos.upload(ctx, parsed.data.dataUrl);
    }),
  );

  app.delete('/profile-photo', (request, reply) =>
    guarded(request, reply, (ctx) => deps.services.profilePhotos.remove(ctx)),
  );

  app.get<{ Params: { key: string } }>(`${PROFILE_PHOTO_PATH}/:key`, async (request, reply) => {
    const photo = await deps.services.profilePhotos.read(request.params.key);
    if (!photo) {
      return reply.code(404).send({
        error: { code: 'NOT_FOUND', message: 'Not found.', requestId: request.id },
      });
    }
    return reply
      .header('content-type', photo.contentType)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'")
      // A new upload gets a new key, so a URL's image never changes. Deleting stops it at once
      // for new requests; caches may keep it up to an hour.
      .header('cache-control', 'public, max-age=3600')
      .send(Buffer.from(photo.bytes));
  });
}
