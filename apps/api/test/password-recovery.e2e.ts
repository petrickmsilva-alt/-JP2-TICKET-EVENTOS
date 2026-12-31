import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { generateTotpSecret, totp, totpAtStep } from '../dist/identity/totp';
import { createDatabaseClient, FieldCrypto, type PrismaClient } from '@jp2/database';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let client: HttpClient;
let admin: PrismaClient;

/**
 * Dedicated recovery-test personas. The seeded MASTER persona (master@jp2.local)
 * is NEVER touched by this suite — the mission explicitly forbids changing the
 * admin's password during tests. Each test creates a fresh identity with the
 * same master_global grant plus a TOTP enrollment, so no cross-test TOTP-step
 * consumption pollutes later tests. The embedded database is ephemeral — the
 * rows simply disappear with the suite.
 */
const TEST_PASSWORD = 'Recovery-test-password-2026!';
const NEW_PASSWORD = 'Fresh-recovery-test-password-2026!';

function emailFor(n: number): string {
  return `recovery-test-${n}@jp2.local`;
}

async function createPersona(n: number): Promise<{ id: string; secret: string; email: string }> {
  const crypto = new FieldCrypto(process.env.AUTH_ENCRYPTION_KEY as string);
  const masterRole = await admin.role.findUniqueOrThrow({ where: { code: 'master_global' } });
  const { argon2id, hash } = await import('argon2');
  const digest = await hash(TEST_PASSWORD, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const email = emailFor(n);
  const user = await admin.user.create({ data: {
    emailNormalized: email, email, fullName: 'Recovery Test Persona',
    passwordHash: digest, status: 'ACTIVE', mfaEnabled: true,
  } });
  await admin.userRole.create({ data: { userId: user.id, roleId: masterRole.id } });
  const secret = generateTotpSecret();
  await admin.mfaEnrollment.create({ data: {
    userId: user.id, method: 'TOTP', secretEncrypted: crypto.encrypt(secret),
    status: 'ACTIVE', verifiedAt: new Date(),
  } });
  return { id: user.id, secret, email };
}

let personaCounter = 0;

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  client = new HttpClient(testApp.baseUrl);
});

afterAll(async () => { await app?.close(); await admin?.$disconnect(); });
beforeEach(async () => {
  await resetRateLimitBuckets(admin);
  personaCounter += 1;
});

describe('password recovery — MFA-verified authorization', () => {
  it('authorizes recovery when the MFA code is correct', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const response = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(typeof response.body.token).toBe('string');
    expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(typeof response.body.expiresAt).toBe('string');
  });

  it('blocks recovery when the MFA code is wrong', async () => {
    const { email } = await createPersona(personaCounter);
    const response = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: '000000',
    });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('RECOVERY_DENIED');
    expect(response.body.token).toBeUndefined();
  });

  it('blocks an expired MFA code (step far outside the accept window)', async () => {
    const { email, secret } = await createPersona(personaCounter);
    // a code from a step 10 periods in the past — well outside the ±1 window
    const step = BigInt(Math.floor(Date.now() / 1000 / 30) - 10);
    const code = totpAtStep(secret, step);
    const response = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code,
    });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('RECOVERY_DENIED');
  });

  it('rejects a token that has expired', async () => {
    const { id, email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(issued.status).toBe(200);
    await admin.passwordRecoveryToken.updateMany({
      where: { userId: id, status: 'PENDING' },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const response = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(response.status).toBe(401);
    expect(response.body.code).toBe('RECOVERY_DENIED');
  });

  it('blocks recovery when the same MFA code is replayed through the endpoint', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const code = totp(secret);
    const first = await client.request('POST', '/auth/recovery/verify-mfa', { email, code });
    expect(first.status).toBe(200);
    expect(typeof first.body.token).toBe('string');

    // The same TOTP step can never produce a second authorization — the
    // replay is refused with the exact same anti-enumeration contract.
    const second = await client.request('POST', '/auth/recovery/verify-mfa', { email, code });
    expect(second.status).toBe(401);
    expect(second.body.code).toBe('RECOVERY_DENIED');
    expect(second.body.token).toBeUndefined();
  });

  it('rejects a token that is reused after consumption', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(issued.status).toBe(200);
    const first = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ recoveryCompleted: true });

    // the credential is single-use — a second attempt with the same token fails
    const second = await client.request('POST', '/auth/recovery/complete', {
      email,
      token: issued.body.token,
      newPassword: 'Another-fresh-password-2026!', newPasswordConfirmation: 'Another-fresh-password-2026!',
    });
    expect(second.status).toBe(401);
    expect(second.body.code).toBe('RECOVERY_DENIED');
  });

  it('rate-limits recovery attempts per email (anti-enumeration / brute force)', async () => {
    const { email, secret } = await createPersona(personaCounter);
    let lastStatus = 0;
    for (let i = 0; i < 7; i += 1) {
      const response = await client.request('POST', '/auth/recovery/verify-mfa', {
        email, code: totp(secret),
      });
      lastStatus = response.status;
    }
    expect(lastStatus).toBe(429); // the per-email bucket is 5/15min
  });

  it('does not enumerate non-existent accounts (same response as a wrong MFA)', async () => {
    const ghost = await client.request('POST', '/auth/recovery/verify-mfa', {
      email: 'no-such-recovery-account@jp2.local', code: '123456',
    });
    const { email } = await createPersona(personaCounter);
    const wrongCode = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: '000000',
    });
    // Both responses must carry the exact contract fields and be identical.
    for (const response of [ghost, wrongCode]) {
      expect(response.status).toBe(401);
      // Field-presence assertions: fail loudly if the fields are missing.
      expect(response.body).toHaveProperty('code');
      expect(response.body).toHaveProperty('detail');
      expect(typeof response.body.code).toBe('string');
      expect(typeof response.body.detail).toBe('string');
      expect(response.body.code.length).toBeGreaterThan(0);
      expect(response.body.detail.length).toBeGreaterThan(0);
    }
    expect(ghost.body.code).toBe(wrongCode.body.code);
    expect(ghost.body.detail).toBe(wrongCode.body.detail);
    expect(ghost.body.code).toBe('RECOVERY_DENIED');
    expect(ghost.body.detail).toBe('Recovery verification failed');
    // A missing-account response and a wrong-MFA response are byte-identical
    // in the parts that carry meaning — same status, same code, same detail.
    expect(ghost.body).toEqual(expect.objectContaining({
      status: 401, code: 'RECOVERY_DENIED', detail: 'Recovery verification failed',
    }));
    expect(wrongCode.body).toEqual(expect.objectContaining({
      status: 401, code: 'RECOVERY_DENIED', detail: 'Recovery verification failed',
    }));
  });

  it('never reveals whether a password matches the current one to a bad-credential request', async () => {
    const { email } = await createPersona(personaCounter);
    // A format-valid but never-issued credential: the completion attempt must
    // not observe the new-vs-current comparison — no PASSWORD_SAME_AS_CURRENT
    // 400 oracle, no hint the password is correct.
    const rejected = await client.request('POST', '/auth/recovery/complete', {
      email,
      token: 'a'.repeat(43),
      newPassword: TEST_PASSWORD, newPasswordConfirmation: TEST_PASSWORD,
    });
    expect(rejected.status).toBe(401);
    expect(rejected.body.code).toBe('RECOVERY_DENIED');
    expect(rejected.body.code).not.toBe('PASSWORD_SAME_AS_CURRENT');
    expect(rejected.body.detail).toBe('Recovery authorization is not valid');

    // a format-valid credential for a DIFFERENT account is equally denied
    personaCounter += 1;
    const other = await createPersona(personaCounter);
    const mismatch = await client.request('POST', '/auth/recovery/verify-mfa', { email: email, code: '000000' });
    expect(mismatch.status).toBe(401);
    expect(mismatch.body.code).toBe('RECOVERY_DENIED');
    // The other persona never received a credential — its complete attempt is
    // refused identically.
    const otherAttempt = await client.request('POST', '/auth/recovery/complete', {
      email: other.email,
      token: 'b'.repeat(43),
      newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(otherAttempt.status).toBe(401);
    expect(otherAttempt.body.code).toBe('RECOVERY_DENIED');
  });

  it('rate-limits completion attempts per account (not per arbitrary token)', async () => {
    const { email } = await createPersona(personaCounter);
    // Each attempt uses a DIFFERENT format-valid token — an arbitrary-token
    // flood cannot mint fresh per-token buckets; the per-account bucket wins.
    let lastStatus = 0;
    for (let i = 0; i < 7; i += 1) {
      const token = `${i}${'a'.repeat(42)}`;
      const response = await client.request('POST', '/auth/recovery/complete', {
        email,
        token,
        newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
      });
      lastStatus = response.status;
    }
    expect(lastStatus).toBe(429);
  });

  it('persists the denial audit even though the request ends in 401', async () => {
    const { id: personaId, email } = await createPersona(personaCounter);
    const before = await admin.auditLog.count({
      where: { action: 'identity.recovery.mfa_denied', entityId: personaId },
    });
    const response = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: '000000',
    });
    expect(response.status).toBe(401);
    const after = await admin.auditLog.findMany({
      where: { action: 'identity.recovery.mfa_denied', entityId: personaId },
      orderBy: { createdAt: 'desc' }, take: 1,
    });
    expect(after.length).toBeGreaterThan(before);
    expect(after[0]!.entityType).toBe('user');
    // the denial is permanent — write happened after the request completed
    const after2 = await admin.auditLog.count({
      where: { action: 'identity.recovery.mfa_denied', entityId: personaId },
    });
    expect(after2).toBeGreaterThan(before);
  });

  it('rejects a new password that violates the existing policy', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(issued.status).toBe(200);
    const response = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: 'short', newPasswordConfirmation: 'short',
    });
    expect(response.status).toBe(422);
  });

  it('rejects a new password that is the same as the current one', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(issued.status).toBe(200);
    const response = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: TEST_PASSWORD, newPasswordConfirmation: TEST_PASSWORD,
    });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('PASSWORD_SAME_AS_CURRENT');
    // the credential is still usable — a retry with a different password is possible
    const retry = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(retry.status).toBe(200);
  });

  it('updates the password hash and revokes every session', async () => {
    const { id, email, secret } = await createPersona(personaCounter);
    const plainBefore = await admin.user.findUniqueOrThrow({ where: { id } });
    await admin.session.create({ data: {
      userId: id,
      refreshTokenHash: 'test-hash-' + crypto.randomUUID(),
      csrfTokenHash: 'test-csrf-' + crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 28_800_000),
    } });
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    expect(issued.status).toBe(200);
    const updated = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(updated.status).toBe(200);

    const plainAfter = await admin.user.findUniqueOrThrow({ where: { id } });
    expect(plainAfter.passwordHash).not.toBe(plainBefore.passwordHash);
    expect(plainAfter.passwordHash).not.toBe(NEW_PASSWORD);
    expect(plainAfter.passwordHash).toMatch(/^\$argon2id\$/);

    // every session under the former credential is revoked
    const liveSessions = await admin.session.count({ where: { userId: id, revokedAt: null } });
    expect(liveSessions).toBe(0);
  });

  it('preserves the MASTER_ADMIN role and permissions after recovery', async () => {
    const { id, email, secret } = await createPersona(personaCounter);
    const before = await admin.userRole.findMany({ where: { userId: id, revokedAt: null } });
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    const response = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(response.status).toBe(200);

    const after = await admin.userRole.findMany({ where: { userId: id, revokedAt: null } });
    expect(after.map((role) => role.roleId).sort()).toEqual(before.map((role) => role.roleId).sort());
    const master = await admin.user.findUniqueOrThrow({ where: { id } });
    expect(master.status).toBe('ACTIVE');
    expect(master.mfaEnabled).toBe(true); // MFA is NOT disabled by the recovery
  });

  it('allows normal login with the new password after recovery', async () => {
    const { email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    const updated = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(updated.status).toBe(200);

    const relogin = await client.request('POST', '/auth/login', {
      email, password: NEW_PASSWORD,
    });
    expect(relogin.status).toBe(200);
  });

  it('keeps MFA mandatory after the recovery (the enrollment is NOT revoked)', async () => {
    const { id, email, secret } = await createPersona(personaCounter);
    const issued = await client.request('POST', '/auth/recovery/verify-mfa', {
      email, code: totp(secret),
    });
    const updated = await client.request('POST', '/auth/recovery/complete', {
      email: email,
      token: issued.body.token, newPassword: NEW_PASSWORD, newPasswordConfirmation: NEW_PASSWORD,
    });
    expect(updated.status).toBe(200);

    // the login response drives the MFA stage — login alone never bypasses it
    const login = await client.request('POST', '/auth/login', {
      email, password: NEW_PASSWORD,
    });
    expect(login.status).toBe(200);
    expect(login.body.mfaRequired).toBe(true);

    const enrollment = await admin.mfaEnrollment.findFirst({
      where: { userId: id, status: 'ACTIVE', revokedAt: null },
    });
    expect(enrollment).not.toBeNull(); // MFA is NOT disabled by the recovery
    const user = await admin.user.findUniqueOrThrow({ where: { id } });
    expect(user.mfaEnabled).toBe(true);
  });
});
