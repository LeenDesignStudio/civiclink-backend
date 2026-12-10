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
  address: null,
  city: null,
  state: null,
  country: null,
  zipCode: null,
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

  it('saves the signup address as Home without failing the signup when the lookup fails', async () => {
    const withAddress: ResidentRecord = {
      ...user,
      address: '1 Main St',
      city: 'Boise',
      state: 'ID',
      zipCode: '83702',
    };
    const registerWithPassword = vi.fn().mockResolvedValue(withAddress);
    const create = vi.fn().mockResolvedValue({
      refreshToken: 'refresh-token-value',
      sessionId: '22222222-2222-4222-8222-222222222222',
      familyId: '33333333-3333-4333-8333-333333333333',
      userId: user.id,
      expiresAt: now,
    });
    const resolveLocation = vi
      .fn()
      .mockResolvedValue({
        status: 'RESOLVED',
        token: 'lookup-token',
        confidence: 'EXACT',
        candidates: [],
      });
    const saveSignupHome = vi.fn().mockResolvedValue({ id: 'home-1' });
    const app = Fastify();
    await app.register(cookie);
    registerAuthRoutes(app, {
      google: { begin: vi.fn(), complete: vi.fn() } as unknown as GoogleOAuth,
      apple: { begin: vi.fn(), complete: vi.fn() } as unknown as AppleOAuth,
      residents: { registerWithPassword } as unknown as ResidentsService,
      sessions: { create, rotate: vi.fn() } as unknown as SessionService,
      webUrl: 'http://localhost:3000',
      clock: { now: () => now },
      signupHome: { lookup: { resolveLocation }, locations: { saveSignupHome } },
    });
    const signup = () =>
      app.inject({
        method: 'POST',
        url: '/auth/signup',
        headers: { 'x-civiclink-csrf': '1' },
        payload: {
          displayName: 'Ada',
          email: 'ada@example.com',
          password: 'correct-horse-battery',
        },
      });

    const saved = await signup();
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ ok: true, homeLocationSaved: true });
    expect(resolveLocation.mock.calls[0]?.[1]).toEqual({ query: '1 Main St, Boise, ID 83702' });
    expect(saveSignupHome).toHaveBeenCalledWith(user.id, 'lookup-token');

    resolveLocation.mockRejectedValueOnce(new Error('geocoder down'));
    const failed = await signup();
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toEqual({ ok: true, homeLocationSaved: false });

    registerWithPassword.mockResolvedValueOnce(user);
    resolveLocation.mockClear();
    const noAddress = await signup();
    expect(noAddress.json()).toEqual({ ok: true });
    expect(resolveLocation).not.toHaveBeenCalled();
  });
});
