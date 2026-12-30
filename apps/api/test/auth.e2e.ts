import type { INestApplication } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { totp } from '../dist/identity/totp';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let baseUrl: string;
let client: HttpClient;
let admin: PrismaClient;

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  baseUrl = testApp.baseUrl;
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


describe('homologação MASTER authorization (DB-grant grounded)', () => {
  // These scenarios exercise the full login → MFA flow against the seeded dev
  // MASTER (master@jp2.local, master_global grant) with HOMOLOGACAO_MODE=true.
  // The gate must be grounded in the live, active, GLOBAL MASTER_ADMIN grant
  // in the database — never in HOMOLOGACAO_MASTER_EMAIL.
  //
  // Suites that run before this file (e.g. workflow) leave master@jp2.local with
  // an ACTIVE MFA enrollment, so start each test — and restore the state after —
  // with a clean slate so the MFA-stage assertions below are deterministic.

  let hClient: HttpClient;

  /**
   * Leave the seeded MASTER persona clean: no MFA, no ACTIVE enrollment, and no
   * live sessions — the same state the suite found it in and the state the
   * other suites expect.
   */
  async function resetMasterMfa(): Promise<void> {
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const now = new Date();
    await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: master.id, status: 'ACTIVE', revokedAt: null },
      data: { status: 'REVOKED', revokedAt: now },
    });
    await admin.session.updateMany({
      where: { userId: master.id, revokedAt: null },
      data: { revokedAt: now },
    });
  }

  beforeEach(async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    await resetMasterMfa();
    hClient = new HttpClient(baseUrl);
  });

  afterEach(async () => {
    delete process.env.HOMOLOGACAO_MODE;
    await resetMasterMfa();
  });

  it('lets a valid MASTER pass password validation and reach the MFA stage', async () => {
    const staged = await hClient.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
    });
    expect(staged.status).toBe(200);
    expect(staged.body.user.profileTypes).toContain('MASTER_ADMIN');
    expect(staged.body.user.mfaEnabled).toBe(false);
    // Reached the MFA stage: MFA required, not yet verified
    expect(staged.body.mfaRequired).toBe(true);
    expect(staged.body.user.mfaVerified).toBe(false);
    expect(staged.body.passwordChangeRequired).toBe(false);
    // The MFA gate allows the session bootstrap while verification is pending
    const bootstrap = await hClient.request('GET', '/auth/session');
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.body.mfaRequired).toBe(true);
  });

  it('rejects a common user with valid credentials (no global MASTER_ADMIN grant)', async () => {
    const { argon2id, hash } = await import('argon2');
    const passwordDigest = await hash('JP2-Common-Dev-2026!', {
      type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
    });
    const common = await admin.user.create({
      data: {
        emailNormalized: 'common@jp2.local', email: 'common@jp2.local', fullName: 'Common Dev',
        passwordHash: passwordDigest, status: 'ACTIVE',
      },
    });
    try {
      const denied = await hClient.request('POST', '/auth/login', {
        email: 'common@jp2.local', password: 'JP2-Common-Dev-2026!',
      });
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe('INVALID_CREDENTIALS');
      expect(hClient.cookie('jp2_session')).toBeUndefined();
    } finally {
      await admin.user.delete({ where: { id: common.id } }).catch(() => {});
    }
  });

  it('rejects a MASTER whose global grant has been revoked', async () => {
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const grant = await admin.userRole.findFirstOrThrow({
      where: { userId: master.id, revokedAt: null, role: { code: 'master_global' } },
    });
    await admin.userRole.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: master.id } });
    try {
      const denied = await hClient.request('POST', '/auth/login', {
        email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
      });
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe('INVALID_CREDENTIALS');
      expect(hClient.cookie('jp2_session')).toBeUndefined();
    } finally {
      await admin.userRole.update({ where: { id: grant.id }, data: { revokedAt: null, revokedBy: null } });
    }
  });

  it('rejects a session whose grant was revoked mid-flight (live DB re-check)', async () => {
    const login = await hClient.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
    });
    expect(login.status).toBe(200);
    expect((await hClient.request('GET', '/auth/session')).status).toBe(200);

    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const grant = await admin.userRole.findFirstOrThrow({
      where: { userId: master.id, revokedAt: null, role: { code: 'master_global' } },
    });
    await admin.userRole.update({ where: { id: grant.id }, data: { revokedAt: new Date(), revokedBy: master.id } });
    try {
      const after = await hClient.request('GET', '/auth/session');
      expect(after.status).toBe(401);
      expect(after.body.code).toBe('SESSION_INVALID');
    } finally {
      await admin.userRole.update({ where: { id: grant.id }, data: { revokedAt: null, revokedBy: null } });
    }
  });

  it('rejects an organizer-scoped user who is NOT a global MASTER_ADMIN', async () => {
    const denied = await hClient.request('POST', '/auth/login', {
      email: 'organizer-a@jp2.local', password: 'JP2-Organizer-Dev-2026!',
    });
    expect(denied.status).toBe(401);
    expect(denied.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects a wrong password even for the MASTER identity', async () => {
    const denied = await hClient.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Wrong-Password-2026!',
    });
    expect(denied.status).toBe(401);
    expect(denied.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects an inactive MASTER identity', async () => {
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    await admin.user.update({ where: { id: master.id }, data: { status: 'PENDING_VERIFICATION' } });
    try {
      const denied = await hClient.request('POST', '/auth/login', {
        email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
      });
      expect(denied.status).toBe(401);
      expect(denied.body.code).toBe('INVALID_CREDENTIALS');
    } finally {
      await admin.user.update({ where: { id: master.id }, data: { status: 'ACTIVE' } });
    }
  });

  it('rejects a wrong MFA code in homologação mode and accepts the correct code', async () => {
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const secret = 'JBSWY3DPEHPK3PXP';
    const { FieldCrypto } = await import('@jp2/database');
    const crypto = new FieldCrypto(process.env.AUTH_ENCRYPTION_KEY ?? 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=');
    const enrollment = await admin.mfaEnrollment.create({
      data: {
        userId: master.id, method: 'TOTP', status: 'ACTIVE',
        secretEncrypted: crypto.encrypt(secret), verifiedAt: new Date(),
      },
    });
    await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: true } });
    try {
      const correctCode = totp(secret);
      const wrongCode = String((Number(correctCode) + 1) % 1_000_000).padStart(6, '0');

      // A wrong code supplied at login is rejected
      const wrongLogin = await hClient.request('POST', '/auth/login', {
        email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!', mfaCode: wrongCode,
      });
      expect(wrongLogin.status).toBe(401);
      expect(wrongLogin.body.code).toBe('MFA_INVALID');

      // Login reaches the MFA stage, and the verify step rejects a wrong code
      const staged = await hClient.request('POST', '/auth/login', {
        email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
      });
      expect(staged.status).toBe(200);
      expect(staged.body.mfaRequired).toBe(true);
      const badVerify = await hClient.mutation('POST', '/auth/mfa/verify', { code: wrongCode });
      expect(badVerify.status).toBe(401);
      expect(badVerify.body.code).toBe('MFA_INVALID');

      // The correct code establishes an MFA-verified session
      const goodVerify = await hClient.mutation('POST', '/auth/mfa/verify', { code: correctCode });
      expect(goodVerify.status).toBe(201);
      expect(goodVerify.body.user.mfaVerified).toBe(true);
    } finally {
      // Leave the seeded developer persona exactly as it was found
      await admin.mfaEnrollment.delete({ where: { id: enrollment.id } }).catch(() => {});
      await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: false } });
    }
  });

  it('keeps rate limiting active in homologação mode', async () => {
    for (let i = 0; i < 5; i += 1) {
      // Any request with the same account consumes the account bucket
      const attempt = await hClient.request('POST', '/auth/login', {
        email: 'master@jp2.local', password: 'JP2-Wrong-Password-2026!',
      });
      expect(attempt.status).toBe(401);
    }
    const sixth = await hClient.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Wrong-Password-2026!',
    });
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe('RATE_LIMITED');
  });

  it('keeps normal (non-homologação) login behavior outside homologação mode', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    hClient = new HttpClient(baseUrl);
    const login = await hClient.request('POST', '/auth/login', {
      email: 'operator@jp2.local', password: 'JP2-Operator-Dev-2026!',
    });
    expect(login.status).toBe(200);
    expect(login.body.user.email).toBe('operator@jp2.local');
    expect(login.body.mfaRequired).toBe(true);
  });
});
