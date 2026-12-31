import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { argon2id, hash, verify } from 'argon2';
import type { PasswordRecoveryCompleteInput, PasswordRecoveryVerifyInput } from '@jp2/contracts';
import { FieldCrypto, Prisma } from '@jp2/database';
import { AuditService } from '../audit/audit.service';
import { ApiException } from '../common/api-exception';
import { DatabaseService } from '../database/database.service';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import type { Principal } from './principal';
import { hashToken } from './token';
import { matchTotp } from './totp';

interface RequestMetadata {
  correlationId: string;
  ip: string;
  userAgent: string | null;
}

export interface RecoveryToken {
  token: string;
  expiresAt: Date;
}

const RECOVERY_TOKEN_TTL_SECONDS = 600; // 10 minutes — short-lived by design

type VerifyResult =
  | { denied: true; userId: string | null }
  | { denied: false; token: string; expiresAt: Date };

/** Function-level refusals on the token-issuance path — all anti-enumeration denials. */
const DENIAL_ON_ISSUE = new Set([
  'INVALID_STEP', 'INVALID_TOKEN_HASH', 'INVALID_EXPIRY', 'EXPIRY_TOO_LONG',
  'MFA_ENROLLMENT_INVALID', 'MFA_STEP_NOT_CONSUMED', 'USER_NOT_ACTIVE', 'MFA_PROOF_REPLAY',
]);

/** Function-level refusals on the read-only authorization gate. */
const DENIAL_ON_VALIDATE = new Set([
  'INVALID_TOKEN_HASH', 'RECOVERY_TOKEN_INVALID', 'INVALID_EXPECTED_USER',
]);

/** Function-level refusals on the consume path — the only one distinguished to the caller. */
const DENIAL_ON_CONSUME = new Set([
  'RECOVERY_TOKEN_INVALID', 'INVALID_TOKEN_HASH', 'INVALID_EXPECTED_USER',
  'INVALID_PASSWORD_HASH',
]);

/**
 * Password recovery — server-side authorization grounded in the ORIGINAL MFA
 * enrollment of the account. Nothing in this file is readable by or
 * identical to any other flow: the MFA code is the credential, the
 * single-use recovery token is its authorization and only the SECURITY
 * DEFINER function may apply the password change, revoke the sessions and
 * consume the credential.
 *
 * The recovery credential tables and the MFA proof table are deliberately
 * ABSENT from the runtime role's privileges — jp2_runtime cannot read,
 * insert or update them at all. The only paths to a PENDING row and to a
 * consumed single-use MFA proof are jp2_recovery_issue (called in the same
 * transaction that consumed an MFA step), the only read-only authorization
 * gate is jp2_recovery_validate, and the only path to a password change is
 * jp2_recover_password. The runtime role can only call these functions;
 * it cannot fabricate authorizations or reuse old proofs.
 *
 * Enumeration policy: the response for an unknown email is byte-identical
 * to the response for a known email whose MFA code does not verify (same
 * status, same code, same detail). Nothing is logged or audited about an
 * account that is not in ACTIVE status or simply does not exist.
 *
 * Recovery order (complete): 1. format validation (the contract) → 2. token
 * validation → 3. PENDING + unexpired + bound to the named account → 4. ONLY
 * THEN the new-vs-current password check → 5. password swap → 6. session
 * revocation → 7. credential consumption → 8. audit. An invalid credential
 * is denied before any password-comparison oracle runs, so a request
 * carrying a bad token can never learn whether a proposed password matches
 * the current one.
 */
@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger('PasswordRecoveryService');
  private readonly crypto: FieldCrypto;

  constructor(
    private readonly database: DatabaseService,
    private readonly rateLimit: RateLimitService,
    private readonly audit: AuditService,
  ) {
    const key = process.env.AUTH_ENCRYPTION_KEY;
    if (!key) throw new Error('AUTH_ENCRYPTION_KEY is required');
    this.crypto = new FieldCrypto(key);
  }

  /**
   * Verify the account's MFA code and, on success, issue the temporary,
   * single-use authorization token. The token is returned once and stored
   * only as a SHA-256 hash; the plaintext never touches the database or logs.
   *
   * Issuance is bound to the TOTP step this request just consumed: the
   * SECURITY DEFINER function consumes the proof for (user, step) atomically
   * with the token insert, so the same step can never authorize two
   * credentials — not by the service, not by a raw runtime caller, not by a
   * retry.
   */
  async verifyMfa(input: PasswordRecoveryVerifyInput, metadata: RequestMetadata): Promise<RecoveryToken> {
    // Enumeration-safe rate limiting BEFORE any lookup — the same limits and the
    // same response shape for an email that does not exist as for one that does.
    await this.rateLimit.consume(`recovery:ip:${metadata.ip}`, 30, 15 * 60);
    await this.rateLimit.consume(`recovery:email:${input.email}`, 5, 15 * 60);

    const result = await this.database.withAnonymous(async (tx): Promise<VerifyResult> => {
      const user = await tx.user.findUnique({
        where: { emailNormalized: input.email },
        include: {
          mfaEnrollments: { where: { status: 'ACTIVE', revokedAt: null }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
      });
      // Known + ACTIVE + original MFA (verified, not pending, not already used)
      const enrollment = user?.status === 'ACTIVE' ? user.mfaEnrollments[0] : undefined;
      if (!user || !enrollment || !enrollment.verifiedAt || !user.passwordHash) {
        // Unknown / non-ACTIVE: anti-enumeration — no audit, no record of what happened.
        return { denied: true, userId: null };
      }

      // Set the RLS actor before any audit write inside the anonymous tx.
      await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;

      const step = matchTotp(this.crypto.decrypt(enrollment.secretEncrypted), input.code);
      const consumed = step !== null && await this.consumeTotpStep(tx, enrollment.id, 'ACTIVE', step);
      if (step === null || !consumed) {
        // The MFA step is never rolled back into the table — the denial is
        // persisted by recordDenial, below, in a separate transaction.
        return { denied: true, userId: user.id };
      }

      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + RECOVERY_TOKEN_TTL_SECONDS * 1000);
      // Atomic issuance: proof consumption + stale-row expiry + insert. The
      // user is derived from the enrollment inside the function; the proof
      // for (user, step) can never be minted twice — the function re-checks
      // the step, consumes the proof atomically and the table carries a
      // unique index on (user_id, mfa_step).
      try {
        await tx.$queryRaw`
          SELECT "jp2_commerce"."jp2_recovery_issue"(${enrollment.id}, ${step}, ${hashToken(token)}, ${expiresAt}) AS expires_at
        `;
      } catch (error) {
        // A refused issuance is a denial: the proof for this step is already
        // consumed, the enrollment/step moved past this request or the user is
        // no longer ACTIVE. The denial audit is persisted below — never a
        // 500, never an unaudited success.
        const code = extractFunctionError(error);
        if (code === null || !DENIAL_ON_ISSUE.has(code)) throw error;
        return { denied: true, userId: user.id };
      }
      await this.audit.record(tx, { id: user.id } as Principal, {
        action: 'identity.recovery.mfa_verified', entityType: 'user', entityId: user.id,
        after: { tokenExpiresAt: expiresAt.toISOString() }, correlationId: metadata.correlationId,
      }).catch(() => {});
      return { denied: false, token, expiresAt };
    });

    if (result.denied) {
      // The denial audit must persist even though the request ends in 401.
      // It is written in a fresh transaction, so it survives regardless of the
      // exception that follows. It is only written for known, ACTIVE accounts —
      // unknown / non-ACTIVE accounts are never audited (anti-enumeration).
      if (result.userId) {
        await this.recordDenialOutside(result.userId, metadata);
      }
      this.deny('Recovery verification failed');
    }

    return { token: result.token, expiresAt: result.expiresAt };
  }

  /**
   * Consume the recovery token: validate the new credentials, apply the
   * password change and revoke every session — atomically, inside the
   * SECURITY DEFINER function, the only writer of users.password_hash.
   *
   * The email identifies the account (read-only); the credential — never the
   * email — is what authorizes the change. The credential is validated by the
   * read-only jp2_recovery_validate gate BEFORE any password-comparison oracle
   * runs, so no invalid-credential request can learn whether a proposed
   * password matches the current one.
   */
  async complete(input: PasswordRecoveryCompleteInput, metadata: RequestMetadata): Promise<{ recoveryCompleted: true }> {
    await this.rateLimit.consume(`recovery:ip:${metadata.ip}`, 30, 15 * 60);
    // Account-identity bucket: bounds completion attempts per account, not
    // just per IP or per token hash, so an arbitrary-token flood cannot mint
    // fresh rate-limit buckets.
    await this.rateLimit.consume(`recovery:email:${input.email}`, 5, 15 * 60);
    const tokenHash = hashToken(input.token);
    await this.rateLimit.consume(`recovery:token:${tokenHash}`, 5, 15 * 60);

    return this.database.withAnonymous(async (tx) => {
      // The email identifies the account for the same-as-current check; the
      // token — never the email — is what authorizes the change itself. The
      // email-to-user lookup is read-only (users SELECT is a runtime grant).
      const user = await tx.user.findUnique({
        where: { emailNormalized: input.email },
        select: { id: true, passwordHash: true, status: true },
      });
      if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
        this.deny('Recovery authorization is not valid');
      }

      // Set the RLS actor before any audit write inside the anonymous tx.
      await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;

      // 1. Token validation — the credential must exist, be PENDING, be fresh
      // and belong to this account BEFORE any password comparison, hashing or
      // swap. The gate is read-only and non-consuming.
      try {
        await tx.$queryRaw<Array<{ user_id: string }>>`
          SELECT "jp2_commerce"."jp2_recovery_validate"(${tokenHash}, ${user.id}) AS user_id
        `;
      } catch (error) {
        const code = extractFunctionError(error);
        if (code === null || !DENIAL_ON_VALIDATE.has(code)) throw error;
        await this.recordCredentialDenialOutside(user.id, metadata);
        this.deny('Recovery authorization is not valid');
      }

      // 2. AFTER the credential is authorized — and only then — the new-vs-current
      // password check. The real Argon2id verification, not a string comparison.
      // A same-as-current password does NOT consume the credential: the retry
      // path stays open.
      const sameAsCurrent = await verify(user.passwordHash, input.newPassword).catch(() => false);
      if (sameAsCurrent) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'PASSWORD_SAME_AS_CURRENT',
          'Choose a password different from the current one',
        );
      }

      // 3. Hash the new password, then apply the change in the ONLY writer of
      // users.password_hash — the SECURITY DEFINER function. The password
      // swap, the session revocation and the credential consumption happen in
      // the SAME transaction, so no intermediate state (password changed while
      // the credential stays PENDING) is possible.
      const passwordHash = await hash(input.newPassword, {
        type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
      });

      let returnedUserId: string;
      try {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "jp2_commerce"."jp2_recover_password"(${tokenHash}, ${passwordHash}, ${user.id}) AS id
        `;
        returnedUserId = rows[0]?.id ?? '';
      } catch (error) {
        // The function is the final authority on token status/expiry. Any
        // failure leaves the credential history intact and the caller sees
        // the same generic denial — except the corrigible password-policy
        // failure, which the caller keeps actionable (see complete()).
        const code = extractFunctionError(error);
        if (code === 'PASSWORD_SAME_AS_CURRENT') {
          throw new ApiException(
            HttpStatus.BAD_REQUEST,
            'PASSWORD_SAME_AS_CURRENT',
            'Choose a password different from the current one',
          );
        }
        if (code === null || !DENIAL_ON_CONSUME.has(code)) throw error;
        this.logger.warn(JSON.stringify({
          event: 'auth.recovery.complete_failed', correlationId: metadata.correlationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
        await this.recordCredentialDenialOutside(user.id, metadata);
        this.deny('Recovery authorization is not valid');
      }

      // The function must apply the change to the very user this request is
      // authorized for — a mismatch is a broken authorization, not a success.
      if (returnedUserId !== user.id) {
        this.logger.warn(JSON.stringify({
          event: 'auth.recovery.complete_mismatch', correlationId: metadata.correlationId,
        }));
        await this.recordCredentialDenialOutside(user.id, metadata);
        this.deny('Recovery authorization is not valid');
      }

      await this.audit.record(tx, { id: user.id } as Principal, {
        action: 'identity.recovery.password_changed', entityType: 'user', entityId: user.id,
        after: { mustChangePassword: false }, correlationId: metadata.correlationId,
      }).catch(() => {});
      return { recoveryCompleted: true };
    });
  }

  /**
   * Strictly-increasing TOTP step consumption — the runtime role never holds
   * a direct UPDATE on the step columns (the step is the MFA evidence the
   * recovery boundary checks), so the consumption goes through the narrow
   * SECURITY DEFINER function.
   */
  private async consumeTotpStep(
    tx: Prisma.TransactionClient,
    enrollmentId: string,
    expectedStatus: 'PENDING' | 'ACTIVE',
    step: bigint,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ consumed: boolean }>>`
      SELECT "jp2_commerce"."jp2_consume_mfa_step"(${enrollmentId}, ${step}, ${expectedStatus}) AS consumed
    `;
    return rows[0]?.consumed === true;
  }

  /**
   * Denial audit for a known, ACTIVE account — written in a transaction that
   * commits independently of the denial, so the security fact is permanent
   * even though the request ends in 401. Never called for unknown /
   * non-ACTIVE accounts (anti-enumeration).
   */
  private async recordDenialOutside(userId: string, metadata: RequestMetadata): Promise<void> {
    await this.persistDenial(userId, 'identity.recovery.mfa_denied', metadata);
  }

  private async recordCredentialDenialOutside(userId: string, metadata: RequestMetadata): Promise<void> {
    await this.persistDenial(userId, 'identity.recovery.credential_denied', metadata);
  }

  private async persistDenial(userId: string, action: string, metadata: RequestMetadata): Promise<void> {
    try {
      await this.database.withAnonymous(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.user_id', ${userId}, true)`;
        await this.audit.record(tx, { id: userId } as Principal, {
          action, entityType: 'user', entityId: userId,
          correlationId: metadata.correlationId,
        });
      });
    } catch {
      // Audit failure must never mask a legitimate recovery denial.
    }
  }

  private deny(message: string): never {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'RECOVERY_DENIED', message);
  }
}

/** Extract the SECURITY DEFINER function's error contract from a raw pg error. */
function extractFunctionError(error: unknown): string | null {
  const text = extractText(error).toUpperCase();
  if (/PASSWORD_SAME_AS_CURRENT/.test(text)) return 'PASSWORD_SAME_AS_CURRENT';
  if (/INVALID_STEP/.test(text)) return 'INVALID_STEP';
  if (/MFA_PROOF_REPLAY/.test(text)) return 'MFA_PROOF_REPLAY';
  if (/MFA_STEP_NOT_CONSUMED/.test(text)) return 'MFA_STEP_NOT_CONSUMED';
  if (/MFA_ENROLLMENT_INVALID/.test(text)) return 'MFA_ENROLLMENT_INVALID';
  if (/USER_NOT_ACTIVE/.test(text)) return 'USER_NOT_ACTIVE';
  if (/RECOVERY_TOKEN_INVALID/.test(text)) return 'RECOVERY_TOKEN_INVALID';
  if (/INVALID_TOKEN_HASH/.test(text)) return 'INVALID_TOKEN_HASH';
  if (/INVALID_EXPIRY/.test(text)) return 'INVALID_EXPIRY';
  if (/EXPIRY_TOO_LONG/.test(text)) return 'EXPIRY_TOO_LONG';
  if (/INVALID_PASSWORD_HASH/.test(text)) return 'INVALID_PASSWORD_HASH';
  if (/INVALID_EXPECTED_USER/.test(text)) return 'INVALID_EXPECTED_USER';
  return null;
}

function extractText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
