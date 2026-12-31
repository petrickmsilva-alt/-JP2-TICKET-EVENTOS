import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, inject } from 'vitest';
import { argon2id, hash } from 'argon2';
import { Client } from 'pg';
import { createDatabaseClient, type PrismaClient } from '../src/index';

/**
 * Security suite — the jp2_runtime role must never be able to fabricate,
 * reattribute, reactivate or consume a recovery credential, and must never
 * obtain a second authorization for the same MFA step. Every assertion below
 * runs through a dedicated jp2_runtime connection (no definer rights), proving
 * the migration's grants: the runtime has EXECUTE on the four narrow functions
 * (validate, issue, consume — the issue/consume pair in one atomic transaction
 * per call) and NOTHING on the credential tables.
 *
 * Coverage:
 *  table-level  — no SELECT/INSERT/UPDATE on either credential table
 *  issue        — no MFA-less issuance; no token for a stale step; no
 *                 replay for an already-consumed step (proof single-use);
 *                 no replay of the same step even under concurrency
 *  consume      — no fabricated-hash recovery; no other-user's credential;
 *                 expired token refused; consumed token refused; same-as-
 *                 current refusal leaves the credential usable; all sessions
 *                 revoked; concurrent consumption can never reuse a token
 *  positive     — a credential issued by legitimate MFA validation allows
 *                 recovery; a NEW legitimate MFA validation (fresh step)
 *                 allows a NEW credential; same user — not another
 */
let admin: PrismaClient;
let runtimeSql: Client;
let runtimeUrl: string;

const freshHash = () => randomBytes(32).toString('base64url');
const freshPasswordHash = () => hash('Correct-horse-battery-staple-2026!', { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
const now = () => new Date();
const inTenMinutes = () => new Date(Date.now() + 600_000);

let userSeq = 0;

async function makeUser(): Promise<{ id: string }> {
  userSeq += 1;
  const email = `pw-user-${userSeq}@recovery.fixture.local`;
  const user = await admin.user.create({
    data: {
      emailNormalized: email, email, fullName: `Recovery Fixture ${userSeq}`,
      passwordHash: await freshPasswordHash(), status: 'ACTIVE', mfaEnabled: true,
    },
  });
  return { id: user.id };
}

async function makeEnrollment(userId: string, step: bigint) {
  return admin.mfaEnrollment.create({
    data: {
      userId, method: 'TOTP', secretEncrypted: 'fixture-secret', status: 'ACTIVE',
      verifiedAt: now(), lastTotpStep: step,
    },
  });
}

async function issueCredential(enrollmentId: string, step: bigint, tokenHash: string) {
  return runtimeSql.query<{ expires_at: Date }>(
    'SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3, $4) AS expires_at',
    [enrollmentId, step.toString(), tokenHash, inTenMinutes()],
  );
}

async function recoverCredential(tokenHash: string, passwordHash: string, expectedUserId: string) {
  return runtimeSql.query<{ id: string }>(
    'SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id',
    [tokenHash, passwordHash, expectedUserId],
  );
}

async function validateCredential(tokenHash: string, expectedUserId: string) {
  return runtimeSql.query<{ user_id: string }>(
    'SELECT jp2_commerce.jp2_recovery_validate($1, $2) AS user_id',
    [tokenHash, expectedUserId],
  );
}

async function expectRuntimeDenied(statement: string, params?: unknown[]) {
  await expect(runtimeSql.query(statement, params)).rejects.toMatchObject({ code: '42501' });
}

beforeAll(async () => {
  const env = inject('databaseEnv');
  runtimeUrl = env.runtimeUrl;
  admin = createDatabaseClient(env.adminUrl);
  runtimeSql = new Client({ connectionString: env.runtimeUrl });
  await runtimeSql.connect();
});

afterAll(async () => {
  await runtimeSql?.end().catch(() => {});
  await Promise.all([admin?.$disconnect()]);
});

describe('jp2_runtime cannot fabricate, reattribute or reactivate recovery credentials', () => {
  it('cannot SELECT the credential tables at all', async () => {
    await expectRuntimeDenied('SELECT count(*) FROM password_recovery_tokens');
    await expectRuntimeDenied('SELECT count(*) FROM recovery_mfa_proofs');
  });

  it('cannot insert a valid authorization directly (no enrollment, no MFA, no step)', async () => {
    const victim = await makeUser();
    await expectRuntimeDenied(
      `INSERT INTO password_recovery_tokens (id, user_id, token_hash, status, expires_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'PENDING', $3, now(), now())`,
      [victim.id, freshHash(), inTenMinutes()],
    );
    await expectRuntimeDenied(
      `INSERT INTO recovery_mfa_proofs (id, user_id, enrollment_id, mfa_step, consumed_at, created_at)
       VALUES (gen_random_uuid(), $1, gen_random_uuid(), 1, now(), now())`,
      [victim.id],
    );
    const active = await admin.passwordRecoveryToken.findMany({ where: { userId: victim.id } });
    expect(active).toHaveLength(0);
    const fabricatedRows = await admin.recoveryMfaProof.findMany({ where: { userId: victim.id } });
    expect(fabricatedRows).toHaveLength(0);
  });

  it('cannot change the user a credential is bound to', async () => {
    const victim = await makeUser();
    const other = await makeUser();
    const step = BigInt(1_700_000_010);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await expectRuntimeDenied(
      "UPDATE password_recovery_tokens SET \"user_id\" = $1 WHERE \"token_hash\" = $2",
      [other.id, tokenHash],
    );
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.userId).toBe(victim.id);
  });

  it('cannot reactivate a consumed token', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_020);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await recoverCredential(tokenHash, await freshPasswordHash(), victim.id);
    await expectRuntimeDenied(
      "UPDATE password_recovery_tokens SET status = 'PENDING', \"consumed_at\" = NULL WHERE \"token_hash\" = $1",
      [tokenHash],
    );
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
  });

  it('cannot run recovery with a fabricated hash and no MFA-backed credential', async () => {
    const victim = await makeUser();
    const fabricated = freshHash();
    const passwordHash = await freshPasswordHash();
    await expect(recoverCredential(fabricated, passwordHash, victim.id)).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const rows = await admin.passwordRecoveryToken.findMany({ where: { tokenHash: fabricated } });
    expect(rows).toHaveLength(0);
    const after = await admin.user.findUnique({ where: { id: victim.id } });
    expect(after?.passwordHash).not.toBe(passwordHash);
  });

  it('cannot issue a credential without a consumed step (PENDING enrollment)', async () => {
    const victim = await makeUser();
    const pendingEnrollment = await admin.mfaEnrollment.create({
      data: { userId: victim.id, method: 'TOTP', secretEncrypted: 'pending-secret', status: 'PENDING' },
    });
    await expect(issueCredential(pendingEnrollment.id, BigInt(1_700_000_030), freshHash()))
      .rejects.toThrow(/MFA_ENROLLMENT_INVALID|MFA_STEP_NOT_CONSUMED|INVALID_STEP/);
  });

  it('cannot issue a credential for a step that is not the enrollment’s current step', async () => {
    const victim = await makeUser();
    const enrollment = await makeEnrollment(victim.id, BigInt(1_700_000_040));
    await expect(issueCredential(enrollment.id, BigInt(1_700_000_041), freshHash()))
      .rejects.toThrow(/MFA_STEP_NOT_CONSUMED/);
    const rows = await admin.passwordRecoveryToken.findMany({ where: { userId: victim.id } });
    expect(rows).toHaveLength(0);
  });
});

describe('MFA proof replay control — the same TOTP step can never yield two authorizations', () => {
  it('refuses a second issue for the same step, even after a consumed token', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_050);
    const enrollment = await makeEnrollment(victim.id, step);

    const firstHash = freshHash();
    await issueCredential(enrollment.id, step, firstHash);
    // the proof for this step is now consumed — a second issue must be refused
    await expect(issueCredential(enrollment.id, step, freshHash()))
      .rejects.toThrow(/MFA_PROOF_REPLAY/);

    // exactly one credential exists for the user, and it is the first one
    const rows = await admin.passwordRecoveryToken.findMany({ where: { userId: victim.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(firstHash);
    const proofs = await admin.recoveryMfaProof.findMany({ where: { userId: victim.id, mfaStep: step } });
    expect(proofs).toHaveLength(1);
  });

  it('refuses a second issue for a step consumed by another credential', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_060);
    const enrollment = await makeEnrollment(victim.id, step);
    const firstHash = freshHash();
    await issueCredential(enrollment.id, step, firstHash);
    // consume the token legitimately — replay must STILL be refused
    await recoverCredential(firstHash, await freshPasswordHash(), victim.id);
    await expect(issueCredential(enrollment.id, step, freshHash()))
      .rejects.toThrow(/MFA_PROOF_REPLAY/);
    const rows = await admin.recoveryMfaProof.findMany({ where: { userId: victim.id, mfaStep: step } });
    expect(rows).toHaveLength(1);
  });

  it('a new, legitimate MFA validation (fresh step) issues a NEW credential after the first was consumed', async () => {
    const victim = await makeUser();
    const step1 = BigInt(1_700_000_070);
    const enrollment = await makeEnrollment(victim.id, step1);
    const token1 = freshHash();
    await issueCredential(enrollment.id, step1, token1);
    await recoverCredential(token1, await freshPasswordHash(), victim.id);

    // the next MFA consumption (fresh step) is legitimate — a new credential is issued
    const step2 = BigInt(1_700_000_080);
    await admin.mfaEnrollment.update({ where: { id: enrollment.id }, data: { lastTotpStep: step2 } });
    const token2 = freshHash();
    await issueCredential(enrollment.id, step2, token2);
    const rows = await admin.passwordRecoveryToken.findMany({ where: { userId: victim.id, status: 'PENDING' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(token2);
    const proofs = await admin.recoveryMfaProof.findMany({ where: { userId: victim.id } });
    expect(proofs.map((p) => p.mfaStep.toString()).sort()).toEqual([step1.toString(), step2.toString()].sort());
  });

  it('concurrent issues for the same step produce at most one credential', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_090);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenA = freshHash();
    const tokenB = freshHash();

    const runtimeA = new Client({ connectionString: runtimeUrl });
    const runtimeB = new Client({ connectionString: runtimeUrl });
    await runtimeA.connect();
    await runtimeB.connect();
    const [result1, result2] = await Promise.all([
      runtimeA.query('SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3, $4) AS expires_at', [enrollment.id, step.toString(), tokenA, inTenMinutes()]).then(() => 'ok' as const, () => 'denied' as const),
      runtimeB.query('SELECT jp2_commerce.jp2_recovery_issue($1, $2, $3, $4) AS expires_at', [enrollment.id, step.toString(), tokenB, inTenMinutes()]).then(() => 'ok' as const, () => 'denied' as const),
    ]);
    await runtimeA.end().catch(() => {});
    await runtimeB.end().catch(() => {});
    const successes = [result1, result2].filter((r) => r === 'ok').length;
    expect(successes).toBe(1);
    const rows = await admin.passwordRecoveryToken.findMany({ where: { userId: victim.id } });
    expect(rows).toHaveLength(1);
    const proofs = await admin.recoveryMfaProof.findMany({ where: { userId: victim.id, mfaStep: step } });
    expect(proofs).toHaveLength(1);
  });
});

describe('legitimately issued credentials (positive contract)', () => {
  it('allows recovery and revokes every session atomically', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_100);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    const newPasswordHash = await freshPasswordHash();
    await admin.session.create({ data: {
      userId: victim.id,
      refreshTokenHash: randomBytes(32).toString('base64url').padEnd(64, 'x').slice(0, 64),
      csrfTokenHash: randomBytes(32).toString('base64url').padEnd(64, 'y').slice(0, 64),
      expiresAt: new Date(Date.now() + 86_400_000), ipAddress: '127.0.0.1', userAgent: 'test',
    } });
    const sessionsBefore = await admin.session.count({ where: { userId: victim.id, revokedAt: null } });
    expect(sessionsBefore).toBe(1);
    const recovered = await recoverCredential(tokenHash, newPasswordHash, victim.id);
    expect(recovered.rows[0]?.id).toBe(victim.id);
    const userAfter = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    expect(userAfter.passwordHash).toBe(newPasswordHash);
    const sessionsAfter = await admin.session.count({ where: { userId: victim.id, revokedAt: null } });
    expect(sessionsAfter).toBe(0);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
    expect(row?.consumedAt).not.toBeNull();
  });

  it('rejects someone else\'s credential and preserves its state', async () => {
    const victim = await makeUser();
    const other = await makeUser();
    const step = BigInt(1_700_000_110);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    const newPasswordHash = await freshPasswordHash();
    // user A issued; the caller claims to BE user B — the credential must not apply
    await expect(recoverCredential(tokenHash, newPasswordHash, other.id)).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('PENDING');
    const victimAfter = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    expect(victimAfter.passwordHash).not.toBe(newPasswordHash);
    const otherAfter = await admin.user.findUniqueOrThrow({ where: { id: other.id } });
    expect(otherAfter.passwordHash).not.toBe(newPasswordHash);
  });

  it('rejects an expired token — the credential is never accepted, nothing changes', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_120);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await admin.passwordRecoveryToken.update({ where: { tokenHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const passwordBefore = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    await expect(recoverCredential(tokenHash, await freshPasswordHash(), victim.id))
      .rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const userAfter = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    expect(userAfter.passwordHash).toBe(passwordBefore.passwordHash); // password unchanged
    // the stale credential is not silently usable; the next legitimate issuance
    // sweeps it to EXPIRED in the same atomic transition that mints the new token
    await admin.mfaEnrollment.update({ where: { id: enrollment.id }, data: { lastTotpStep: BigInt(1_700_000_125) } });
    const newStep = BigInt(1_700_000_125);
    const token2 = freshHash();
    await issueCredential(enrollment.id, newStep, token2);
    const staleRow = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(staleRow?.status).toBe('EXPIRED');
  });

  it('refuses a same-as-current password and leaves the credential usable for a retry', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_130);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    const current = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    await expect(recoverCredential(tokenHash, current.passwordHash as string, victim.id))
      .rejects.toThrow(/PASSWORD_SAME_AS_CURRENT/);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    // nothing was consumed — the credential stays usable for the corrected swap
    expect(row?.status).toBe('PENDING');
    await recoverCredential(tokenHash, await freshPasswordHash(), victim.id);
    const after = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(after?.status).toBe('USED');
  });

  it('cannot reuse a consumed credential, even when consumed concurrently', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_140);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    const passwordA = await freshPasswordHash();
    const passwordB = await freshPasswordHash();
    const runtimeA = new Client({ connectionString: runtimeUrl });
    const runtimeB = new Client({ connectionString: runtimeUrl });
    await runtimeA.connect();
    await runtimeB.connect();
    const [result1, result2] = await Promise.all([
      runtimeA.query('SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id', [tokenHash, passwordA, victim.id]).then(() => 'ok' as const, () => 'denied' as const),
      runtimeB.query('SELECT jp2_commerce.jp2_recover_password($1, $2, $3) AS id', [tokenHash, passwordB, victim.id]).then(() => 'ok' as const, () => 'denied' as const),
    ]);
    await runtimeA.end().catch(() => {});
    await runtimeB.end().catch(() => {});
    const successes = [result1, result2].filter((r) => r === 'ok').length;
    const denials = [result1, result2].filter((r) => r === 'denied').length;
    expect(successes).toBe(1);
    expect(denials).toBe(1);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
    const raceAfter = await admin.user.findUniqueOrThrow({ where: { id: victim.id } });
    expect([passwordA, passwordB]).toContain(raceAfter.passwordHash);
  });
});

describe('jp2_recovery_validate — the read-only authorization gate', () => {
  it('validates a healthy PENDING credential bound to the account', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_150);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    const result = await validateCredential(tokenHash, victim.id);
    expect(result.rows[0]?.user_id).toBe(victim.id);
    // the gate is read-only — the credential is still PENDING
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('PENDING');
  });

  it('refuses an expired credential and does not consume it', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_160);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await admin.passwordRecoveryToken.update({ where: { tokenHash }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(validateCredential(tokenHash, victim.id)).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('PENDING'); // the gate never changes state
  });

  it('refuses a consumed credential and does not resurrect it', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_170);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await recoverCredential(tokenHash, await freshPasswordHash(), victim.id);
    await expect(validateCredential(tokenHash, victim.id)).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
    const row = await admin.passwordRecoveryToken.findFirst({ where: { tokenHash } });
    expect(row?.status).toBe('USED');
  });

  it('refuses a credential bound to another account', async () => {
    const victim = await makeUser();
    const other = await makeUser();
    const step = BigInt(1_700_000_180);
    const enrollment = await makeEnrollment(victim.id, step);
    const tokenHash = freshHash();
    await issueCredential(enrollment.id, step, tokenHash);
    await expect(validateCredential(tokenHash, other.id)).rejects.toThrow(/RECOVERY_TOKEN_INVALID/);
  });
});

describe('mfa_enrollments boundary — the runtime never writes the MFA step or the verified state', () => {
  it('cannot write last_totp_step directly (the step is never caller-writable)', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_900);
    const enrollment = await makeEnrollment(victim.id, step);
    await expectRuntimeDenied(
      "UPDATE mfa_enrollments SET last_totp_step = $1 WHERE id = $2",
      [step + 1n, enrollment.id],
    );
    const row = await admin.mfaEnrollment.findUnique({ where: { id: enrollment.id } });
    expect(row?.lastTotpStep).toBe(step); // unchanged
  });

  it('cannot write verified_at or secret_encrypted directly', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_910);
    const enrollment = await makeEnrollment(victim.id, step);
    await expectRuntimeDenied(
      "UPDATE mfa_enrollments SET verified_at = now() WHERE id = $1",
      [enrollment.id],
    );
    await expectRuntimeDenied(
      "UPDATE mfa_enrollments SET secret_encrypted = 'forged' WHERE id = $1",
      [enrollment.id],
    );
  });

  it('cannot change the enrollment status past the lifecycle via the definer path (only status/revoked_at remain)', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_920);
    const enrollment = await makeEnrollment(victim.id, step);
    // status-only transitions remain runtime-writable (the enrollment revoke path)
    await runtimeSql.query(
      "UPDATE mfa_enrollments SET \"revoked_at\" = now() WHERE id = $1",
      [enrollment.id],
    );
    const row = await admin.mfaEnrollment.findUnique({ where: { id: enrollment.id } });
    expect(row?.revokedAt).not.toBeNull();
  });

  it('consumes a fresh step through the SECURITY DEFINER path — only through it', async () => {
    const victim = await makeUser();
    const enrollment = await makeEnrollment(victim.id, BigInt(1_700_000_930));
    const freshStep = BigInt(1_700_000_935);
    const result = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [enrollment.id, freshStep.toString(), 'ACTIVE'],
    );
    expect(result.rows[0]?.consumed).toBe(true);
    const row = await admin.mfaEnrollment.findUnique({ where: { id: enrollment.id } });
    expect(row?.lastTotpStep).toBe(freshStep);
  });

  it('refuses to consume a stale step through the SECURITY DEFINER path', async () => {
    const victim = await makeUser();
    const step = BigInt(1_700_000_940);
    const enrollment = await makeEnrollment(victim.id, step);
    // the supplied step is older than the stored one — never accepted
    const stale = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [enrollment.id, step.toString(), 'ACTIVE'],
    );
    expect(stale.rows[0]?.consumed).toBe(false);
    // an older step is likewise refused
    const older = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [enrollment.id, (step - 1n).toString(), 'ACTIVE'],
    );
    expect(older.rows[0]?.consumed).toBe(false);
  });

  it('flips PENDING → ACTIVE only through the definer path, with verified_at set atomically', async () => {
    const victim = await makeUser();
    const pending = await admin.mfaEnrollment.create({
      data: { userId: victim.id, method: 'TOTP', secretEncrypted: 'fixture-secret', status: 'PENDING' },
    });
    const step = BigInt(1_700_000_950);
    const result = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [pending.id, step.toString(), 'PENDING'],
    );
    expect(result.rows[0]?.consumed).toBe(true);
    const row = await admin.mfaEnrollment.findUnique({ where: { id: pending.id } });
    expect(row?.status).toBe('ACTIVE');
    expect(row?.verifiedAt).not.toBeNull();
    expect(row?.lastTotpStep).toBe(step);
  });

  it('refuses to consume a PENDING enrollment as ACTIVE, and an INACTIVE enrollment', async () => {
    const victim = await makeUser();
    const pending = await admin.mfaEnrollment.create({
      data: { userId: victim.id, method: 'TOTP', secretEncrypted: 'fixture-secret', status: 'PENDING' },
    });
    const step = BigInt(1_700_000_960);
    // wrong expected status — the row is PENDING, not ACTIVE
    const wrongStatus = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [pending.id, step.toString(), 'ACTIVE'],
    );
    expect(wrongStatus.rows[0]?.consumed).toBe(false);
    // revoked enrollment — never consumed
    await admin.mfaEnrollment.update({ where: { id: pending.id }, data: { revokedAt: now(), status: 'REVOKED' } });
    const revoked = await runtimeSql.query<{ consumed: boolean }>(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [pending.id, BigInt(1_700_000_965).toString(), 'ACTIVE'],
    );
    // the expected status is 'ACTIVE' for this fixture; the row is revoked, so it must not consume
    expect(revoked.rows[0]?.consumed).toBe(false);
  });

  it('rejects the malformed inputs', async () => {
    const victim = await makeUser();
    const enrollment = await makeEnrollment(victim.id, BigInt(1_700_000_970));
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [enrollment.id, '0', 'ACTIVE'],
    )).rejects.toThrow(/INVALID_STEP/);
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [enrollment.id, BigInt(1_700_000_975).toString(), 'BOGUS'],
    )).rejects.toThrow(/INVALID_ENROLLMENT_STATUS/);
    await expect(runtimeSql.query(
      'SELECT jp2_commerce.jp2_consume_mfa_step($1, $2, $3) AS consumed',
      [null, BigInt(1_700_000_976).toString(), 'ACTIVE'],
    )).rejects.toThrow(/INVALID_ENROLLMENT_ID/);
  });
});
