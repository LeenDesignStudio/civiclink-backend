import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AppleOAuth } from '../../auth/oauth/apple.js';
import type { GoogleOAuth } from '../../auth/oauth/google.js';
import type { SessionService } from '../../auth/sessions.js';
import { InvalidCredentialsError } from '../../lib/errors.js';
import type { ResidentRecord } from '../../modules/residents/residents.dto.js';
import type { ResidentsService } from '../../modules/residents/residents.service.js';
import { registerAuthRoutes } from './auth.js';

const now = new Date('2026-04-01T12:00:00.000Z');

const user: ResidentRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ada@example.com',
  displayName: 'Ada',
  status: 'ACTIVE',
  termsVersion: null,
  privacyVersion: null,
  acceptedAt: null,
  marketingOptIn: false,
  provider: 'PASSWORD',
  lastLoginAt: now,
  createdAt: now,
};

describe('resident email signup and login', () => {
  it('sets a resident session and rejects a missing CSRF header', async () => {
    const registerWithPassword = vi.fn().mockResolvedValue(user);
    const authenticatePassword = vi.fn().mockRejectedValue(new InvalidCredentialsError());
    const create = vi.fn().mockResolvedValue({
      refreshToken: 'refresh-token-value',
      sessionId: '22222222-2222-4222-8222-222222222222',
      familyId: '33333333-3333-4333-8333-333333333333',
      userId: user.id,
      expiresAt: now,
    });
    const app = Fastify();
    await app.register(cookie);
    registerAuthRoutes(app, {
      google: { begin: vi.fn(), complete: vi.fn() } as unknown as GoogleOAuth,
      apple: { begin: vi.fn(), complete: vi.fn() } as unknown as AppleOAuth,
      residents: { registerWithPassword, authenticatePassword } as unknown as ResidentsService,
      sessions: { create, rotate: vi.fn() } as unknown as SessionService,
      webUrl: 'http://localhost:3000',
      clock: { now: () => now },
    });

    const missing = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      payload: { displayName: 'Ada', email: 'ada@example.com', password: 'correct-horse-battery' },
    });
    expect(missing.statusCode).toBe(403);
    expect(registerWithPassword).not.toHaveBeenCalled();

    const created = await app.inject({
      method: 'POST',
      url: '/auth/signup',
      headers: { 'x-civiclink-csrf': '1' },
      payload: { displayName: 'Ada', email: 'ada@example.com', password: 'correct-horse-battery' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ ok: true });
    expect(String(created.headers['set-cookie'])).toContain('__Host-cl_at');
    expect(String(created.headers['set-cookie'])).toContain('__Host-cl_rt');
    expect(JSON.stringify(created.json())).not.toContain('correct-horse');

    const denied = await app.inject({
      method: 'POST',
      url: '/auth/login',
      headers: { 'x-civiclink-csrf': '1' },
      payload: { email: 'ada@example.com', password: 'wrong-password-value' },
    });
    expect(denied.statusCode).toBe(401);
    expect(denied.json()).toMatchObject({ error: { code: 'INVALID_CREDENTIALS' } });
    expect(JSON.stringify(denied.json())).not.toContain('ada@example.com');

    await app.close();
  });
});
