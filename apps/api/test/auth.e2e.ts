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

describe('forced initial password change', () => {
  it('blocks admin access, validates the new password, re-authenticates, and audits the change', async () => {
    const before = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'operator@jp2.local' } });
    const tempPassword = 'JP2-Operator-Dev-2026!';
    await admin.user.update({
      where: { id: before.id }, data: { mustChangePassword: true },
    });

    const login = await client.request('POST', '/auth/login', {
      email: 'operator@jp2.local', password: tempPassword,
    });
    expect(login.status).toBe(200);
    expect(login.body.passwordChangeRequired).toBe(true);

    // Protected routes refuse all business access until the password is changed.
    const blocked = await client.request('GET', '/events?limit=10');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    // Only the forced-change allowlist is reachable while the flag is set.
    const session = await client.request('GET', '/auth/session');
    expect(session.status).toBe(200);

    // Wrong current password is rejected without changing anything.
    const wrongCurrent = await client.mutation('POST', '/auth/password', {
      currentPassword: 'Not-the-temp-password-2026', newPassword: 'Fresh-operator-password-2026',
    });
    expect(wrongCurrent.status).toBe(401);
    expect(wrongCurrent.body.code).toBe('INVALID_CURRENT_PASSWORD');

    // The new password must differ from the current one.
    const samePassword = await client.mutation('POST', '/auth/password', {
      currentPassword: tempPassword, newPassword: tempPassword,
    });
    expect(samePassword.status).toBe(400);
    expect(samePassword.body.code).toBe('NEW_PASSWORD_SAME_AS_CURRENT');

    // Real change: sessions are revoked and the flag is cleared.
    const changed = await client.mutation('POST', '/auth/password', {
      currentPassword: tempPassword, newPassword: 'Fresh-operator-password-2026',
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ passwordChanged: true });
    expect(client.cookie('jp2_session')).toBeUndefined();

    // The stale session is dead and the old password is no longer valid.
    const staleSession = await client.request('GET', '/auth/session');
    expect(staleSession.status).toBe(401);
    const oldLogin = await client.request('POST', '/auth/login', {
      email: 'operator@jp2.local', password: tempPassword,
    });
    expect(oldLogin.status).toBe(401);

    // Re-authenticate with the new password.
    const relogin = await client.request('POST', '/auth/login', {
      email: 'operator@jp2.local', password: 'Fresh-operator-password-2026',
    });
    expect(relogin.status).toBe(200);
    expect(relogin.body.passwordChangeRequired).toBe(false);

    // The change is audited as an identity event with no secret material.
    const audit = await admin.auditLog.findFirst({
      where: { action: 'identity.password.changed', actorUserId: before.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect(audit?.entityId).toBe(before.id);
    expect(audit?.after).toMatchObject({ mustChangePassword: false });
    expect(audit?.before).toMatchObject({ mustChangePassword: true });
    expect(JSON.stringify(audit ?? {})).not.toMatch(/Fresh-operator-password|JP2-Operator-Dev-2026/);

    // Leave the seeded developer persona exactly as it was found.
    const { argon2id, hash } = await import('argon2');
    const restored = await hash(tempPassword, {
      type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
    });
    await admin.user.update({
      where: { id: before.id },
      data: { passwordHash: restored, mustChangePassword: false },
    });
    // The re-authenticated session from this test is stale; leave the file clean.
    const sessions = await admin.session.findMany({ where: { userId: before.id, revokedAt: null } });
    await admin.session.updateMany({
      where: { id: { in: sessions.map((s) => s.id) } },
      data: { revokedAt: new Date() },
    });
  });
});
