import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { totp } from '../dist/identity/totp';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let client: HttpClient;
let admin: PrismaClient;

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  client = new HttpClient(testApp.baseUrl);
});

beforeEach(async () => { await resetRateLimitBuckets(admin); });

afterAll(async () => { await app?.close(); await admin?.$disconnect(); });

describe('identity HTTP controls', () => {
  it('serves public health without a session', async () => {
    const response = await client.request('GET', '/health');
    expect(response.status).toBe(200);
    expect(response.body.database).toBe('up');
    expect(response.body.mode).toBe('homologacao-only');
    expect(response.headers.get('x-correlation-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns a correlated RFC 7807 problem for an unknown route', async () => {
    const response = await client.request('GET', '/api/v1/not-a-route');
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('NOT_FOUND');
    expect(response.headers.get('x-correlation-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.body.correlationId).toBe(response.headers.get('x-correlation-id'));
  });

  it('rejects invalid credentials without creating a session', async () => {
    const response = await client.request('POST', '/auth/login', {
      email: 'nobody@jp2.local', password: 'not-the-password-2026',
    });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('INVALID_CREDENTIALS');
    expect(client.cookie('jp2_session')).toBeUndefined();
  });

  it('requires CSRF and completes MFA enrollment with replay protection', async () => {
    const login = await client.request('POST', '/auth/login', {
      email: 'operator@jp2.local', password: 'JP2-Operator-Dev-2026!',
    });
    expect(login.status).toBe(200);
    expect(login.body.mfaEnrollmentRequired).toBe(true);
    expect(login.body.mfaVerified).toBeUndefined();
    expect(login.body.user.mfaVerified).toBe(false);

    const withoutCsrf = await client.request('POST', '/auth/mfa/enroll', {});
    expect(withoutCsrf.status).toBe(403);
    expect(withoutCsrf.body.code).toBe('CSRF_INVALID');

    const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
    expect(enrollment.status).toBe(201);
    const uri = new URL(enrollment.body.provisioningUri);
    const secret = uri.searchParams.get('secret')!;
    const code = totp(secret);
    const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.user.mfaVerified).toBe(true);
    expect(confirmed.body.user.mfaEnabled).toBe(true);

    const replay = await client.mutation('POST', '/auth/mfa/verify', { code });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('MFA_INVALID');
  });

  it('rotates the opaque session token and rejects the old one', async () => {
    const before = client.snapshot();
    const oldToken = client.cookie('jp2_session')!;
    const refreshed = await client.mutation('POST', '/auth/session/refresh', {});
    expect(refreshed.status).toBe(201);
    const newToken = client.cookie('jp2_session')!;
    expect(newToken).not.toBe(oldToken);
    const current = client.snapshot();

    client.setCookie('jp2_session', oldToken);
    const oldSession = await client.request('GET', '/auth/session');
    expect(oldSession.status).toBe(401);
    client.restore(current);
    expect((await client.request('GET', '/auth/session')).status).toBe(200);
    client.restore(before);
    client.restore(current);
  });

  it('revokes the session on logout', async () => {
    const logout = await client.mutation('POST', '/auth/logout', {});
    expect(logout.status).toBe(204);
    expect(client.cookie('jp2_session')).toBeUndefined();
    const session = await client.request('GET', '/auth/session');
    expect(session.status).toBe(401);
  });
});
