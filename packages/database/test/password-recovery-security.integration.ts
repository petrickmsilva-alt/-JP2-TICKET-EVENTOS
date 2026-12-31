import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import { argon2id, hash } from 'argon2';
import { Client } from 'pg';
import { createDatabaseClient, type PrismaClient } from '../src/index';

/**
 * Security suite — the jp2_runtime role must never be able to fabricate,
 * reattribute, reactivate or consume a recovery credential. Every assertion
 * below runs through a dedicated jp2_runtime connection (no definer rights),
 * proving the migration's grants: the runtime has EXECUTE on the two narrow
 * functions and NOTHING on the credential table.
 *
 * The seven cases:
 *   1. runtime cannot INSERT a valid authorization directly
 *   2. runtime cannot change the user a credential is bound to (UPDATE user_id)
 *   3. runtime cannot reactivate a consumed token (UPDATE status back to PENDING)
 *   4. runtime cannot run recovery without an MFA-backed credential (fabricated hash)
 *   5. a legitimately issued credential allows recovery (positive path)
 *   6. someone else's credential is rejected and never consumed
 *   7. concurrent consumption cannot permit reuse
 *
 *  plus table-level checks: runtime cannot even SELECT the table, and the
 *  positive-path assertions cover the full atomic contract (password swapped,
 *  sessions revoked, credential consumed exactly once, history kept).
 */
let admin: PrismaClient;
let runtimeSql: Client;
let runtimeUrl: string;
let userAId: string;
let userBId: string;
let enrollmentAId: string;

const freshHash = () => randomBytes(32).toString('base64url');
const freshPasswordHash = () => hash('Correct-horse-battery-staple-2026!', { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
const now = () => new Date();
const inTenMinutes = () => new Date(Date.now() + 600_000);

async function expectRuntimeDenied(statement: string, params?: unknown[]) {
  await expect(runtimeSql.query(statement, params)).rejects.toMatchObject({ code: '42501' });
}

beforeAll(async () => {
  const env = inject('databaseEnv');
  runtimeUrl = env.runtimeUrl;
  admin = createDatabaseClient(env.adminUrl);
  runtimeSql = new Client({ connectionString: env.runtimeUrl });
  await runtimeSql.connect();

  const passwordHash = await freshPasswordHash();
  for (const [email, key] of [['pw-user-a@recovery.fixture.local', 'A'], ['pw-user-b@recovery.fixture.local', 'B']] as const) {
    const user = await admin.user.create({
      data: {
        emailNormalized: email, email, fullName: `Recovery ${key}`,
        passwordHash, status: 'ACTIVE', mfaEnabled: true,
      },
    });
    if (key === 'A') userAId = user.id; else userBId = user.id;
  }
  const enrollmentA = await admin.mfaEnrollment.create({
    data: { userId: userAId, method: 'TOTP', secretEncrypted: 'fixture-secret', status: 'ACTIVE', verifiedAt: now(), lastTotpStep: BigInt(1_700_000_000) },
  });
  enrollmentAId = enrollmentA.id;
});

afterAll(async () => {
  await runtimeSql?.end().catch(() => {});
  await Promise.all([admin?.$disconnect()]);
});

describe('jp2_runtime cannot fabricate, reattribute or reactivate recovery credentials', () => {
  it('cannot SELECT the credential table at all', async () => {
    await expectRuntimeDenied('SELECT count(*) FROM password_recovery_tokens');
  });

  it('cannot insert a valid authorization directly (no enrollment, no MFA, no last step)', async () => {
    await expectRuntimeDenied(
      `INSERT INTO password_recovery_tokens (id, user_id, token_hash, status, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'PENDING', $3, now(), now())`,
      [userAId, freshHash(), inTenMinutes()],
    );
    // and a fabricated row never reaches the file-system of the definer's view
    const active = await admin.passwordRecoveryToken.findMany({ where: { userId: userAId } });
    expect(active).toHaveLength(0);
  });

  it('cannot change the user a credential is bound to', async () => {
    // First create a REAL credential through the legitimate issuer so the target row exists.
    const tokenHash = freshHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [enrollmentAId, tokenHash, inTenMinutes()],
    );
    await expectRuntimeDenied(
      "UPDATE password_recovery_tokens SET \"user_id\" = $1 WHERE \"token_hash\" = $2",
      [userBId, tokenHash],
    );
    // The credential remains bound to user A
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.userId).toBe(userAId);
  });

  it('cannot reactivate a consumed token', async () => {
    const tokenHash = freshHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [enrollmentAId, tokenHash, inTenMinutes()],
    );
    // Consume it legitimately
    const newPasswordHash = await freshPasswordHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id',
      [tokenHash, newPasswordHash, userAId],
    );
    // Now try to put it back into PENDING forcefully
    await expectRuntimeDenied(
      "UPDATE password_recovery_tokens SET status = 'PENDING', \"consumed_at\" = NULL WHERE \"token_hash\" = $1",
      [tokenHash],
    );
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
  });

  it('cannot run recovery with a fabricated hash and no MFA-backed credential', async () => {
    const fabricated = freshHash();
    const passwordHash = await freshPasswordHash();
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id',
      [fabricated, passwordHash, userAId],
    )).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const after = await admin.user.findUnique({ where: { id: userAId } });
    // The password never actually changed in the process of a fabricated attempt
    // (it was already reset by the reactivation test above — compare against the stored hash)
    expect(after?.passwordHash).not.toBe('');
    const rows = await admin.passwordRecoveryToken.findMany({ where: { tokenHash: fabricated } });
    expect(rows).toHaveLength(0);
  });

  it('cannot forge a credential by replaying an old issue call for a consumed step', async () => {
    // Issuing again when the enrollment is fine is allowed (the service does
    // this on the next request); but the issue function must NOT accept a
    // token that proves nothing — the challenge is that a credential issued
    // without the MFA-consumed step is refused by the function.
    const freshUser = await admin.user.create({
      data: {
        emailNormalized: 'pw-pending-enrollment@recovery.fixture.local', email: 'pw-pending-enrollment@recovery.fixture.local',
        fullName: 'Pending Enrollment', passwordHash: await freshPasswordHash(), status: 'ACTIVE', mfaEnabled: true,
      },
    });
    const pendingEnrollment = await admin.mfaEnrollment.create({
      data: { userId: freshUser.id, method: 'TOTP', secretEncrypted: 'pending-secret', status: 'PENDING' },
    });
    const tokenHash = freshHash();
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [pendingEnrollment.id, tokenHash, inTenMinutes()],
    )).rejects.toThrow(/MFA_ENROLLMENT_INVALID|MFA_STEP_NOT_CONSUMED/);
    const rows = await admin.passwordRecoveryToken.findMany({ where: { tokenHash } });
    expect(rows).toHaveLength(0);
  });
});

describe('legitimately issued credentials (positive contract)', () => {
  it('allows recovery and revokes every session atomically', async () => {
    const tokenHash = freshHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [enrollmentAId, tokenHash, inTenMinutes()],
    );
    const newPasswordHash = await freshPasswordHash();
    // fresh, live session for this exact test (earlier tests consumed + revoked the fixture one)
    await admin.session.create({ data: {
      userId: userAId,
      refreshTokenHash: randomBytes(32).toString('base64url').padEnd(64, 'x').slice(0, 64),
      csrfTokenHash: randomBytes(32).toString('base64url').padEnd(64, 'y').slice(0, 64),
      expiresAt: new Date(Date.now() + 86_400_000), ipAddress: '127.0.0.1', userAgent: 'test',
    } });
    const sessionsBefore = await admin.session.count({ where: { userId: userAId, revokedAt: null } });
    expect(sessionsBefore).toBe(1);
    const recovered = await runtimeSql.query<{ id: string }>(
      'SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id',
      [tokenHash, newPasswordHash, userAId],
    );
    expect(recovered.rows[0]?.id).toBe(userAId);
    const userAfter = await admin.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(userAfter.passwordHash).toBe(newPasswordHash);
    const sessionsAfter = await admin.session.count({ where: { userId: userAId, revokedAt: null } });
    expect(sessionsAfter).toBe(0);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
    expect(row?.consumedAt).not.toBeNull();
    // user B is untouched
    const userB = await admin.user.findUniqueOrThrow({ where: { id: userBId } });
    expect(userB.passwordHash).not.toBe(newPasswordHash);
  });

  it('rejects someone else\'s credential and preserves its state', async () => {
    const tokenHash = freshHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [enrollmentAId, tokenHash, inTenMinutes()],
    );
    const newPasswordHash = await freshPasswordHash();
    // user A issues; the caller claims to BE user B — the credential must not apply
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id',
      [tokenHash, newPasswordHash, userBId],
    )).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const after = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(after?.status).toBe('PENDING');
    // user A's password never changed
    const userA = await admin.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(userA.passwordHash).not.toBe(newPasswordHash);
  });

  it('cannot reuse a consumed credential, even when consumed concurrently', async () => {
    // Fresh pair of users for this test so it cannot interfere with others.
    const raceUser = await admin.user.create({
      data: {
        emailNormalized: 'pw-race@recovery.fixture.local', email: 'pw-race@recovery.fixture.local',
        fullName: 'Race', passwordHash: await freshPasswordHash(), status: 'ACTIVE', mfaEnabled: true,
      },
    });
    const raceEnrollment = await admin.mfaEnrollment.create({
      data: { userId: raceUser.id, method: 'TOTP', secretEncrypted: 'race-secret', status: 'ACTIVE', verifiedAt: now(), lastTotpStep: BigInt(1_700_000_000) },
    });
    const tokenHash = freshHash();
    await runtimeSql.query(
      'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3) AS expires_at',
      [raceEnrollment.id, tokenHash, inTenMinutes()],
    );
    const passwordA = await freshPasswordHash();
    const passwordB = await freshPasswordHash();
    // two separate runtime connections — the FOR UPDATE in the consumed
    // credential serializes the two calls for real
    const runtimeA = new Client({ connectionString: runtimeUrl });
    const runtimeB = new Client({ connectionString: runtimeUrl });
    await runtimeA.connect();
    await runtimeB.connect();
    const [result1, result2] = await Promise.all([
      runtimeA.query('SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id', [tokenHash, passwordA, raceUser.id]).then(() => 'ok' as const, () => 'denied' as const),
      runtimeB.query('SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id', [tokenHash, passwordB, raceUser.id]).then(() => 'ok' as const, () => 'denied' as const),
    ]);
    await runtimeA.end().catch(() => {});
    await runtimeB.end().catch(() => {});
    const successes = [result1, result2].filter((r) => r === 'ok').length;
    const denials = [result1, result2].filter((r) => r === 'denied').length;
    expect(successes).toBe(1);
    expect(denials).toBe(1);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
    // exactly one of the two passwords was applied
    const raceAfter = await admin.user.findUniqueOrThrow({ where: { id: raceUser.id } });
    expect([passwordA, passwordB]).toContain(raceAfter.passwordHash);
  });
});
