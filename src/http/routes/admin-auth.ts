import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/cookie';
import { z } from 'zod';
import type { AdminPasswordMail } from '../../auth/admin-auth.js';
import { AdminAuthService } from '../../auth/admin-auth.js';
import {
  clearAccessCookie,
  clearAdminCookie,
  clearImpersonatingFlag,
  clearRefreshCookie,
  clearReturnCookie,
  COOKIE_ADMIN,
  COOKIE_RETURN,
  setAccessCookie,
  setAdminCookie,
  setImpersonatingFlag,
  setRefreshCookie,
  setReturnCookie,
} from '../../auth/cookies.js';
import { sendAuthError } from '../../auth/http-error.js';
import { ACCESS_TOKEN_VERSION, signAccessToken } from '../../auth/tokens.js';
import type { SessionService } from '../../auth/sessions.js';
import type { Db } from '../../db/prisma.js';
import { decryptJson, encryptJson, hashIp } from '../../lib/crypto.js';
import { ForbiddenError, fromZod, isAppError, NotFoundError, UnauthenticatedError, ValidationError } from '../../lib/errors.js';
import type { AuditService } from '../../modules/audit/audit.service.js';
import { listCivicCardResidents } from '../../modules/admin-read/admin-read.residents.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

const loginBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()),
    password: z.string().min(1).max(10_000),
  })
  .strict();

const forgotBody = z
  .object({
    email: z.string().trim().toLowerCase().pipe(z.email()),
  })
  .strict();

const resetBody = z
  .object({
    token: z.string().min(20).max(200),
    password: z.string().min(1).max(10_000),
  })
  .strict();

const impersonateBody = z
  .object({
    userId: z.uuid(),
    cardId: z.uuid(),
  })
  .strict();

const returnPayload = z
  .object({
    adminToken: z.string().min(20).max(4000),
    sessionId: z.uuid(),
    userId: z.uuid(),
  })
  .strict();

export interface AdminAuthRouteDeps {
  adminAuth: AdminAuthService;
  enqueuePasswordMail: (job: AdminPasswordMail) => Promise<void>;
  sessions: SessionService;
  audit: AuditService;
  db: Db;
}

function requireCsrf(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.headers['x-civiclink-csrf'] === '1') return true;
  void reply.status(403).send({
    error: { code: 'FORBIDDEN', message: 'Missing CSRF header.', requestId: request.id },
  });
  return false;
}

export function registerAdminAuthRoutes(app: FastifyInstance, deps: AdminAuthRouteDeps): void {
  app.post('/admin-auth/login', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireCsrf(request, reply)) return;
    try {
      const parsed = loginBody.safeParse(request.body ?? {});
      if (!parsed.success) throw fromZod(parsed.error);
      const ua = request.headers['user-agent'];
      const session = await deps.adminAuth.login(parsed.data, {
        requestId: request.id,
        ipHash: hashIp(request.ip || 'unknown'),
        ...(typeof ua === 'string' ? { userAgent: ua.slice(0, 400) } : {}),
      });
      setAdminCookie(reply, session.token);
      return await reply.send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/admin-auth/forgot-password', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireCsrf(request, reply)) return;
    try {
      const parsed = forgotBody.safeParse(request.body ?? {});
      if (!parsed.success) throw fromZod(parsed.error);
      const mail = await deps.adminAuth.requestPasswordReset(parsed.data.email);
      if (mail) {
        try {
          await deps.enqueuePasswordMail(mail);
        } catch (err) {
          logger.error(
            { requestId: request.id, principalId: mail.adminUserId, err: isAppError(err) ? err.code : 'queue' },
            'admin password email was not queued',
          );
        }
      }
      return await reply.status(202).send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/admin-auth/reset-password', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireCsrf(request, reply)) return;
    try {
      const parsed = resetBody.safeParse(request.body ?? {});
      if (!parsed.success) throw fromZod(parsed.error);
      await deps.adminAuth.resetPassword(parsed.data.token, parsed.data.password);
      return await reply.send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/admin-auth/impersonate', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireCsrf(request, reply)) return;
    try {
      const adminToken = request.cookies[COOKIE_ADMIN];
      const admin = adminToken
        ? await deps.adminAuth.resolveAdminPrincipal(adminToken, new Date())
        : null;
      if (!admin) throw new UnauthenticatedError();
      if (admin.role !== 'SUPER_ADMIN') throw new ForbiddenError();
      const parsed = impersonateBody.safeParse(request.body ?? {});
      if (!parsed.success) throw fromZod(parsed.error);
      const residents = await listCivicCardResidents(deps.db, parsed.data.cardId);
      if (!residents) throw new NotFoundError('That civic card could not be found.');
      const resident = residents.find((row) => row.id === parsed.data.userId);
      if (!resident) throw new NotFoundError('That resident is not on this civic card.');
      if (resident.status !== 'ACTIVE') {
        throw new ValidationError('That resident account cannot be opened.');
      }
      const ua = request.headers['user-agent'];
      const session = await deps.sessions.create({
        userId: resident.id,
        userStatus: 'ACTIVE',
        ...(typeof ua === 'string' ? { userAgent: ua.slice(0, 400) } : {}),
        ipHash: hashIp(request.ip || 'unknown'),
      });
      const access = await signAccessToken(
        { sub: resident.id, typ: 'resident', sid: session.sessionId, ver: ACCESS_TOKEN_VERSION },
        { now: new Date() },
      );
      await deps.audit.record(undefined, {
        actorType: 'ADMIN',
        actorId: admin.adminId,
        entityType: 'USER',
        entityId: resident.id,
        action: 'resident.impersonate_start',
        before: null,
        after: { cardId: parsed.data.cardId },
        requestId: request.id,
      });
      const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
      setReturnCookie(
        reply,
        encryptJson(
          env.cookieEncKey,
          { adminToken, sessionId: session.sessionId, userId: resident.id },
          expiresAt,
        ),
      );
      setAccessCookie(reply, access);
      setRefreshCookie(reply, session.refreshToken);
      setImpersonatingFlag(reply);
      clearAdminCookie(reply);
      logger.info({ requestId: request.id, principalId: admin.adminId }, 'resident impersonation started');
      return await reply.send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/admin-auth/impersonate/end', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireCsrf(request, reply)) return;
    try {
      const raw = request.cookies[COOKIE_RETURN];
      let saved = null as ReturnType<typeof returnPayload.safeParse> | null;
      if (raw) {
        try {
          saved = returnPayload.safeParse(decryptJson(env.cookieEncKey, raw, new Date()));
        } catch {
          saved = null;
        }
      }
      if (!saved?.success) throw new UnauthenticatedError();
      await deps.sessions.revoke(saved.data.sessionId);
      const admin = await deps.adminAuth.resolveAdminPrincipal(saved.data.adminToken, new Date());
      if (admin) {
        await deps.audit.record(undefined, {
          actorType: 'ADMIN',
          actorId: admin.adminId,
          entityType: 'USER',
          entityId: saved.data.userId,
          action: 'resident.impersonate_end',
          before: null,
          after: null,
          requestId: request.id,
        });
        setAdminCookie(reply, saved.data.adminToken);
      }
      clearAccessCookie(reply);
      clearRefreshCookie(reply);
      clearReturnCookie(reply);
      clearImpersonatingFlag(reply);
      return await reply.send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });
}
