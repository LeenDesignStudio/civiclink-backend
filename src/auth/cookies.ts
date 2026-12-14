import type { FastifyReply } from 'fastify';
import '@fastify/cookie';
import { z } from 'zod';
import { env } from '../config/env.js';
import { decryptJson, encryptJson } from '../lib/crypto.js';
import { AUTH_INTENTS, type AuthIntent } from './return-to.js';

export const COOKIE_OAUTH = '__Host-cl_oauth';
export const COOKIE_ACCESS = '__Host-cl_at';
export const COOKIE_REFRESH = '__Host-cl_rt';
export const COOKIE_ADMIN = '__Host-cl_admin';
export const COOKIE_RETURN = '__Host-cl_return';
export const COOKIE_IMPERSONATING = 'cl_as_resident';

const OAUTH_MAX_AGE_SEC = 10 * 60;
/**
 * The access token itself expires after 15 minutes. The cookie outlives it on purpose: an expired
 * token still reaches the API, which answers SESSION_EXPIRED so the browser refreshes. A cookie that
 * vanished with the token made the request look signed out, and the resident was logged out.
 */
const ACCESS_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const REFRESH_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const ADMIN_MAX_AGE_SEC = 12 * 60 * 60;

export interface OAuthCookiePayload {
  provider: 'google' | 'apple';
  state: string;
  nonce: string;
  codeVerifier: string;
  intent: AuthIntent;
  returnTo: string;
  /** Development only. Local browser origin so Google returns to localhost, not PUBLIC_WEB_URL. */
  webOrigin?: string | undefined;
}

const oauthSchema = z
  .object({
    provider: z.enum(['google', 'apple']),
    state: z.string().min(8).max(200),
    nonce: z.string().min(8).max(200),
    codeVerifier: z.string().min(8).max(200),
    intent: z.enum(AUTH_INTENTS),
    returnTo: z.string().min(1).max(2048),
    webOrigin: z.url().optional(),
  })
  .strict();

type SameSite = 'lax' | 'strict' | 'none';

function cookieOptions(sameSite: SameSite, maxAge?: number) {
  return {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite,
    ...(maxAge !== undefined ? { maxAge } : {}),
  };
}

function encKey(key?: Buffer): Buffer {
  return key ?? env.cookieEncKey;
}

export function setOAuthCookie(
  reply: FastifyReply,
  payload: OAuthCookiePayload,
  now: Date,
  key?: Buffer,
): void {
  const sameSite: SameSite = payload.provider === 'apple' ? 'none' : 'lax';
  const expiresAt = new Date(now.getTime() + OAUTH_MAX_AGE_SEC * 1000);
  const value = encryptJson(encKey(key), payload, expiresAt);
  reply.setCookie(COOKIE_OAUTH, value, cookieOptions(sameSite, OAUTH_MAX_AGE_SEC));
}

export function readOAuthCookie(
  raw: string | undefined,
  now: Date,
  key?: Buffer,
): OAuthCookiePayload | undefined {
  if (!raw) return undefined;
  try {
    const parsed = oauthSchema.safeParse(decryptJson(encKey(key), raw, now));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function clearOAuthCookie(reply: FastifyReply, sameSite: SameSite = 'lax'): void {
  reply.clearCookie(COOKIE_OAUTH, cookieOptions(sameSite));
}

export function setAccessCookie(reply: FastifyReply, jwt: string): void {
  reply.setCookie(COOKIE_ACCESS, jwt, cookieOptions('lax', ACCESS_MAX_AGE_SEC));
}

export function clearAccessCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_ACCESS, cookieOptions('lax'));
}

export function setRefreshCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE_REFRESH, token, cookieOptions('strict', REFRESH_MAX_AGE_SEC));
}

export function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_REFRESH, cookieOptions('strict'));
}

export function setAdminCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE_ADMIN, token, cookieOptions('strict', ADMIN_MAX_AGE_SEC));
}

export function clearAdminCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_ADMIN, cookieOptions('strict'));
}

export function setReturnCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(COOKIE_RETURN, token, cookieOptions('strict', ADMIN_MAX_AGE_SEC));
}

export function clearReturnCookie(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_RETURN, cookieOptions('strict'));
}

export function setImpersonatingFlag(reply: FastifyReply): void {
  reply.setCookie(COOKIE_IMPERSONATING, '1', {
    path: '/',
    httpOnly: false,
    secure: true,
    sameSite: 'lax',
    maxAge: ADMIN_MAX_AGE_SEC,
  });
}

export function clearImpersonatingFlag(reply: FastifyReply): void {
  reply.clearCookie(COOKIE_IMPERSONATING, { path: '/', secure: true, sameSite: 'lax' });
}

export function clearResidentAuthCookies(reply: FastifyReply): void {
  clearOAuthCookie(reply, 'lax');
  clearOAuthCookie(reply, 'none');
  clearAccessCookie(reply);
  clearRefreshCookie(reply);
}
