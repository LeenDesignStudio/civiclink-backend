import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AppleOAuth } from '../../auth/oauth/apple.js';
import type { GoogleOAuth } from '../../auth/oauth/google.js';
import type { SessionService } from '../../auth/sessions.js';
import { DatabaseUnavailableError, SessionRevokedError } from '../../lib/errors.js';
import type { ResidentsService } from '../../modules/residents/residents.service.js';
import { registerAuthRoutes } from './auth.js';

const now = new Date('2026-04-01T12:00:00.000Z');

async function app(rotate: SessionService['rotate']) {
  const server = Fastify();
  await server.register(cookie);
  registerAuthRoutes(server, {
    google: { begin: vi.fn(), complete: vi.fn() } as unknown as GoogleOAuth,
    apple: { begin: vi.fn(), complete: vi.fn() } as unknown as AppleOAuth,
    residents: {} as unknown as ResidentsService,
    sessions: { create: vi.fn(), rotate } as unknown as SessionService,
    webUrl: 'http://localhost:3000',
    clock: { now: () => now },
  });
  return server;
}

function refresh(server: Awaited<ReturnType<typeof app>>) {
  return server.inject({
    method: 'POST',
    url: '/auth/refresh',
    headers: { 'x-civiclink-csrf': '1' },
    cookies: { '__Host-cl_rt': 'refresh-token-value' },
  });
}

function cookieHeader(response: { headers: Record<string, string | string[] | number | undefined> }): string[] {
  const value = response.headers['set-cookie'];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [String(value)];
}

describe('POST /auth/refresh', () => {
  it('sets a long-lived access cookie and a strict refresh cookie on success', async () => {
    const server = await app(
      vi.fn().mockResolvedValue({
        refreshToken: 'next-refresh-token',
        sessionId: '22222222-2222-4222-8222-222222222222',
        familyId: '33333333-3333-4333-8333-333333333333',
        userId: '11111111-1111-4111-8111-111111111111',
        expiresAt: now,
      }),
    );
    const response = await refresh(server);
    expect(response.statusCode).toBe(204);
    const cookies = cookieHeader(response);
    const access = cookies.find((value) => value.startsWith('__Host-cl_at='));
    const refreshCookie = cookies.find((value) => value.startsWith('__Host-cl_rt='));
    // The access cookie outlives the 15-minute token so an expired token still asks for a refresh.
    expect(access).toContain('Max-Age=2592000');
    expect(refreshCookie).toContain('Path=/');
    expect(refreshCookie).toContain('SameSite=Strict');
    expect(refreshCookie).toContain('Max-Age=2592000');
  });

  it('signs the resident out when the server rejects the refresh token', async () => {
    const server = await app(vi.fn().mockRejectedValue(new SessionRevokedError()));
    const response = await refresh(server);
    expect(response.statusCode).toBe(401);
    expect(cookieHeader(response).some((value) => value.startsWith('__Host-cl_rt=;'))).toBe(true);
  });

  it('keeps the cookies when the database is briefly unavailable', async () => {
    const server = await app(vi.fn().mockRejectedValue(new DatabaseUnavailableError()));
    const response = await refresh(server);
    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect(cookieHeader(response)).toEqual([]);
  });
});
