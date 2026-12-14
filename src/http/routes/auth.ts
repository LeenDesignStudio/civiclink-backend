import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import '@fastify/cookie';
import { z } from 'zod';
import { hashIp } from '../../lib/crypto.js';
import { logger } from '../../lib/logger.js';
import {
  isAppError,
  SessionExpiredError,
  UnauthenticatedError,
  ValidationError,
} from '../../lib/errors.js';
import type { Clock } from '../../lib/clock.js';
import { systemClock } from '../../lib/clock.js';
import type { AppleOAuth } from '../../auth/oauth/apple.js';
import type { GoogleOAuth } from '../../auth/oauth/google.js';
import type { OAuthCompleteInput } from '../../auth/oauth/flow.js';
import {
  COOKIE_OAUTH,
  COOKIE_REFRESH,
  clearOAuthCookie,
  clearResidentAuthCookies,
  readOAuthCookie,
  setAccessCookie,
  setOAuthCookie,
  setRefreshCookie,
} from '../../auth/cookies.js';
import { authFailureCode, redirectAuthError, sendAuthError } from '../../auth/http-error.js';
import {
  callbackFailure,
  logResidentSignInFailure,
  requestHost,
  residentOauthFailure,
} from '../../auth/oauth/sign-in-failure.js';
import { assertReturnTo, parseIntent, residentReturnUrl } from '../../auth/return-to.js';
import { loopbackWebOrigin } from '../../auth/web-origin.js';
import type { SessionService } from '../../auth/sessions.js';
import { ACCESS_TOKEN_VERSION, signAccessToken } from '../../auth/tokens.js';
import { Authz } from '../../authz/authz.js';
import type { LocationsService } from '../../modules/locations/locations.service.js';
import type { LookupService } from '../../modules/lookup/lookup.service.js';
import type { ResidentRecord } from '../../modules/residents/residents.dto.js';
import type { ResidentsService } from '../../modules/residents/residents.service.js';

const callbackQuery = z.object({
  code: z.string().min(1).max(2048).optional(),
  state: z.string().min(1).max(200).optional(),
  error: z.string().max(100).optional(),
  error_description: z.string().max(300).optional(),
});

const appleBody = callbackQuery.extend({
  user: z.string().max(4000).optional(),
});

export interface AuthRouteDeps {
  google: GoogleOAuth;
  apple: AppleOAuth;
  residents: ResidentsService;
  sessions: SessionService;
  webUrl: string;
  clock?: Clock;
  /** When set, an address given at email signup is looked up and saved as the Home location. */
  signupHome?: {
    lookup: Pick<LookupService, 'resolveLocation'>;
    locations: Pick<LocationsService, 'saveSignupHome'>;
  };
}

export function registerAuthRoutes(app: FastifyInstance, deps: AuthRouteDeps): void {
  const clock = deps.clock ?? systemClock;

  app.get<{ Params: { provider: string }; Querystring: { intent?: string; returnTo?: string } }>(
    '/auth/:provider/start',
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      try {
        const provider = request.params.provider;
        if (provider !== 'google' && provider !== 'apple') {
          return await sendAuthError(reply, new ValidationError('Unknown provider.'), request.id);
        }
        const intent = parseIntent(request.query.intent);
        const returnTo = assertReturnTo(request.query.returnTo);
        const oauth = provider === 'google' ? deps.google : deps.apple;
        const siteUrl = requestWebOrigin(request) ?? deps.webUrl;
        const redirectUri = new URL(`/auth/${provider}/callback`, siteUrl).toString();
        const start = await oauth.begin(redirectUri);
        setOAuthCookie(
          reply,
          {
            provider,
            state: start.state,
            nonce: start.nonce,
            codeVerifier: start.codeVerifier,
            intent,
            returnTo,
            ...(siteUrl === deps.webUrl ? {} : { webOrigin: siteUrl }),
          },
          clock.now(),
        );
        return await reply.redirect(start.url.toString(), 302);
      } catch (err) {
        return sendAuthError(reply, err, request.id);
      }
    },
  );

  app.get('/auth/google/callback', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const query = callbackQuery.parse(request.query);
      await finishResident(deps, clock, 'google', query, undefined, request, reply);
    } catch (err) {
      const siteUrl = residentSiteUrl(request, clock.now(), deps.webUrl);
      clearOAuthCookie(reply, 'lax');
      clearOAuthCookie(reply, 'none');
      logResidentCallback(siteUrl, 'google', request, err);
      return redirectAuthError(reply, siteUrl, '/signin', authFailureCode(err));
    }
  });

  app.post('/auth/apple/callback', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const body = appleBody.parse(request.body ?? {});
      await finishResident(deps, clock, 'apple', body, body.user, request, reply);
    } catch (err) {
      const siteUrl = residentSiteUrl(request, clock.now(), deps.webUrl);
      clearOAuthCookie(reply, 'lax');
      clearOAuthCookie(reply, 'none');
      logResidentCallback(siteUrl, 'apple', request, err);
      return redirectAuthError(reply, siteUrl, '/signin', authFailureCode(err));
    }
  });

  app.post('/auth/signup', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireResidentCsrf(request, reply)) return;
    try {
      const user = await deps.residents.registerWithPassword(request.body ?? {});
      const sessionId = await issueResidentSession(deps, clock, user, request, reply);
      const query = signupAddressQuery(user);
      if (!query || !deps.signupHome) return await reply.send({ ok: true });
      const homeLocationSaved = await saveSignupHome(deps.signupHome, user, sessionId, query, request);
      return await reply.send({ ok: true, homeLocationSaved });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/auth/login', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!requireResidentCsrf(request, reply)) return;
    try {
      const user = await deps.residents.authenticatePassword(request.body ?? {});
      await issueResidentSession(deps, clock, user, request, reply);
      return await reply.send({ ok: true });
    } catch (err) {
      return sendAuthError(reply, err, request.id);
    }
  });

  app.post('/auth/refresh', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const csrf = request.headers['x-civiclink-csrf'];
    if (typeof csrf !== 'string' || csrf.length === 0) {
      return reply.status(403).send({
        error: { code: 'FORBIDDEN', message: 'Missing CSRF header.', requestId: request.id },
      });
    }
    try {
      const refreshToken = request.cookies[COOKIE_REFRESH];
      if (!refreshToken) {
        clearResidentAuthCookies(reply);
        return await sendAuthError(reply, new SessionExpiredError(), request.id);
      }
      const next = await deps.sessions.rotate(refreshToken);
      const access = await signAccessToken({
        sub: next.userId,
        typ: 'resident',
        sid: next.sessionId,
        ver: ACCESS_TOKEN_VERSION,
      });
      setAccessCookie(reply, access);
      setRefreshCookie(reply, next.refreshToken);
      return await reply.status(204).send();
    } catch (err) {
      // Only a refresh token the server rejected ends the session. A database or network failure
      // keeps the cookies, so the browser can try again instead of signing the resident out.
      if (err instanceof UnauthenticatedError) clearResidentAuthCookies(reply);
      return sendAuthError(reply, err, request.id);
    }
  });
}

async function finishResident(
  deps: AuthRouteDeps,
  clock: Clock,
  provider: 'google' | 'apple',
  query: {
    code?: string | undefined;
    state?: string | undefined;
    error?: string | undefined;
    error_description?: string | undefined;
  },
  appleUser: string | undefined,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const rawCookie = request.cookies[COOKIE_OAUTH];
  if (query.error || !query.code || !query.state) {
    throw callbackFailure({
      providerError: query.error,
      providerErrorDescription: query.error_description,
      hasCookie: Boolean(rawCookie),
      hasState: Boolean(query.state),
    });
  }
  const payload = readOAuthCookie(rawCookie, clock.now());
  if (!payload) throw residentOauthFailure('state_cookie_missing');
  if (payload.provider !== provider || payload.state !== query.state) {
    throw residentOauthFailure('state_mismatch');
  }
  if (payload.codeVerifier.length < 8) throw residentOauthFailure('pkce_missing');
  const siteUrl = loopbackWebOrigin(payload.webOrigin) ?? deps.webUrl;
  const redirectUri = new URL(`/auth/${provider}/callback`, siteUrl).toString();
  const currentUrl = new URL(request.url, siteUrl);
  const complete: OAuthCompleteInput = {
    code: query.code,
    redirectUri,
    codeVerifier: payload.codeVerifier,
    expectedState: payload.state,
    expectedNonce: payload.nonce,
    currentUrl,
    method: provider === 'apple' ? 'POST' : 'GET',
    queryState: query.state,
    ...(appleUser ? { appleUser } : {}),
  };
  const oauth = provider === 'google' ? deps.google : deps.apple;
  const identity = await oauth.complete(complete);
  let user;
  try {
    user = await deps.residents.upsertFromProvider({
      provider: identity.provider,
      providerSubject: identity.subject,
      email: identity.email,
      emailVerified: identity.emailVerified,
      ...(identity.name ? { displayName: identity.name } : {}),
    });
  } catch (err) {
    if (isAppError(err) && (err.code === 'ACCOUNT_DELETED' || err.code === 'ACCOUNT_PENDING_DELETION')) throw err;
    throw residentOauthFailure('user_upsert', { cause: err });
  }
  const ua = request.headers['user-agent'];
  let session;
  try {
    session = await deps.sessions.create({
      userId: user.id,
      userStatus: user.status,
      ...(typeof ua === 'string' ? { userAgent: ua.slice(0, 400) } : {}),
      ipHash: hashIp(request.ip || 'unknown'),
    });
  } catch (err) {
    throw residentOauthFailure('session_create', { cause: err });
  }
  let access;
  try {
    access = await signAccessToken(
      { sub: user.id, typ: 'resident', sid: session.sessionId, ver: ACCESS_TOKEN_VERSION },
      { now: clock.now() },
    );
  } catch (err) {
    throw residentOauthFailure('session_create', { cause: err });
  }
  clearOAuthCookie(reply, 'lax');
  clearOAuthCookie(reply, 'none');
  setAccessCookie(reply, access);
  setRefreshCookie(reply, session.refreshToken);
  const termsAccepted = await deps.residents.termsAreCurrent(user);
  const destination = residentReturnUrl(
    siteUrl,
    payload.returnTo,
    termsAccepted ? undefined : { intent: payload.intent },
  );
  reply.redirect(destination, 302);
}

function requireResidentCsrf(request: FastifyRequest, reply: FastifyReply): boolean {
  if (request.headers['x-civiclink-csrf'] === '1') return true;
  void reply.status(403).send({
    error: { code: 'FORBIDDEN', message: 'Missing CSRF header.', requestId: request.id },
  });
  return false;
}

async function issueResidentSession(
  deps: AuthRouteDeps,
  clock: Clock,
  user: ResidentRecord,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<string> {
  const ua = request.headers['user-agent'];
  const session = await deps.sessions.create({
    userId: user.id,
    userStatus: user.status,
    ...(typeof ua === 'string' ? { userAgent: ua.slice(0, 400) } : {}),
    ipHash: hashIp(request.ip || 'unknown'),
  });
  const access = await signAccessToken(
    { sub: user.id, typ: 'resident', sid: session.sessionId, ver: ACCESS_TOKEN_VERSION },
    { now: clock.now() },
  );
  setAccessCookie(reply, access);
  setRefreshCookie(reply, session.refreshToken);
  return session.sessionId;
}

/** One search line from the signup address, e.g. "1 Main St, Boise, ID 83702, US". */
export function signupAddressQuery(user: ResidentRecord): string | null {
  const stateZip = [user.state, user.zipCode].filter(Boolean).join(' ');
  const parts = [user.address, user.city, stateZip, user.country].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(', ').slice(0, 200) : null;
}

/**
 * Looks up the signup address and saves it as Home. Best effort: the account already exists, so a
 * failed or ambiguous lookup is logged and reported as not saved instead of failing the signup.
 */
async function saveSignupHome(
  signupHome: NonNullable<AuthRouteDeps['signupHome']>,
  user: ResidentRecord,
  sessionId: string,
  query: string,
  request: FastifyRequest,
): Promise<boolean> {
  const principal = {
    kind: 'resident' as const,
    userId: user.id,
    status: user.status,
    termsAccepted: false,
    sessionId,
  };
  const ctx = {
    requestId: request.id,
    principal,
    authz: new Authz(principal),
    ipHash: hashIp(request.ip || 'unknown'),
  };
  try {
    const result = await signupHome.lookup.resolveLocation(ctx, { query });
    if (result.status !== 'RESOLVED' || !result.token) {
      logger.info({ requestId: request.id, status: result.status }, 'signup address not saved as Home');
      return false;
    }
    return (await signupHome.locations.saveSignupHome(user.id, result.token)) !== null;
  } catch (err) {
    logger.warn({ requestId: request.id, code: isAppError(err) ? err.code : 'UNKNOWN' }, 'signup address not saved as Home');
    return false;
  }
}

function headerText(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function requestWebOrigin(request: FastifyRequest): string | undefined {
  return (
    loopbackWebOrigin(headerText(request.headers['x-civiclink-web-origin'])) ??
    loopbackWebOrigin(headerText(request.headers.origin)) ??
    loopbackWebOrigin(headerText(request.headers.referer))
  );
}

function residentSiteUrl(request: FastifyRequest, now: Date, fallback: string): string {
  const payload = readOAuthCookie(request.cookies[COOKIE_OAUTH], now);
  return loopbackWebOrigin(payload?.webOrigin) ?? requestWebOrigin(request) ?? fallback;
}

function logResidentCallback(
  webUrl: string,
  provider: 'google' | 'apple',
  request: FastifyRequest,
  err: unknown,
): void {
  logResidentSignInFailure({
    requestId: request.id,
    err,
    redirectUri: new URL(`/auth/${provider}/callback`, webUrl).toString(),
    host: requestHost(request.host),
  });
}
