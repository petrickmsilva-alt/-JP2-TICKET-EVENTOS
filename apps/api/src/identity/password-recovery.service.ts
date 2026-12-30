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

/**
 * Password recovery — server-side authorization grounded in the ORIGINAL MFA
 * enrollment of the account. Nothing in this file is readable by or
 * identical to any other flow: the MFA code is the credential, the
 * single-use recovery token is its authorization and only the SECURITY
 * DEFINER function may apply the password change and revoke the sessions.
 *
 * Enumeration policy: the response for an unknown email is byte-identical
 * to the response for a known email whose MFA code does not verify (same
 * status, same code, same detail). Nothing is logged or audited about an
 * account that is not in ACTIVE status or simply does not exist.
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
   */
  async verifyMfa(input: PasswordRecoveryVerifyInput, metadata: RequestMetadata): Promise<RecoveryToken> {
    // Enumeration-safe rate limiting BEFORE any lookup — the same limits and the
    // same response shape for an email that does not exist as for one that does.
    await this.rateLimit.consume(`recovery:ip:${metadata.ip}`, 30, 15 * 60);
    await this.rateLimit.consume(`recovery:email:${input.email}`, 5, 15 * 60);

    return this.database.withAnonymous(async (tx) => {
      const user = await tx.user.findUnique({
        where: { emailNormalized: input.email },
        include: {
          mfaEnrollments: { where: { status: 'ACTIVE', revokedAt: null }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
      });
      // Known + ACTIVE + original MFA (verified, not pending, not already used)
      const enrollment = user?.status === 'ACTIVE' ? user.mfaEnrollments[0] : undefined;
      if (!user || !enrollment || !enrollment.verifiedAt || !user.passwordHash) {
        this.deny('Recovery verification failed');
      }

      // Set the RLS actor before any audit write inside the anonymous tx.
      await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;

      const step = matchTotp(this.crypto.decrypt(enrollment.secretEncrypted), input.code);
      const consumed = step !== null && await this.consumeTotpStep(tx, enrollment.id, 'ACTIVE', step);
      if (step === null || !consumed) {
        await this.recordDenial(tx, user.id, metadata, 'identity.recovery.mfa_denied');
        this.deny('Recovery verification failed');
      }

      // Stale credentials for the same user are superseded, never silently
      // kept beside a fresh one (the partial index only allows one PENDING row).
      await tx.passwordRecoveryToken.updateMany({
        where: { userId: user.id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + RECOVERY_TOKEN_TTL_SECONDS * 1000);
      await tx.passwordRecoveryToken.create({
        data: { userId: user.id, tokenHash: hashToken(token), status: 'PENDING', expiresAt },
      });
      await this.audit.record(tx, { id: user.id } as Principal, {
        action: 'identity.recovery.mfa_verified', entityType: 'user', entityId: user.id,
        after: { tokenExpiresAt: expiresAt.toISOString() }, correlationId: metadata.correlationId,
      }).catch(() => {});
      return { token, expiresAt };
    });
  }

  /**
   * Consume the recovery token: validate the new credentials, apply the
   * password change and revoke every session — atomically, inside the
   * SECURITY DEFINER function, the only writer of users.password_hash. The
   * credential is invalidated (marked USED) in the same transaction.
   */
  async complete(input: PasswordRecoveryCompleteInput, metadata: RequestMetadata): Promise<{ recoveryCompleted: true }> {
    await this.rateLimit.consume(`recovery:ip:${metadata.ip}`, 30, 15 * 60);
    const tokenHash = hashToken(input.token);
    await this.rateLimit.consume(`recovery:token:${tokenHash}`, 5, 15 * 60);

    return this.database.withAnonymous(async (tx) => {
      const row = await tx.passwordRecoveryToken.findFirst({
        where: { tokenHash, status: 'PENDING', expiresAt: { gt: new Date() } },
        select: { id: true, userId: true },
      });
      if (!row) {
        // Nothing distinguishable here (missing / used / expired) — generic 401.
        await tx.passwordRecoveryToken.updateMany({
          where: { tokenHash, status: 'PENDING' },
          data: { status: 'EXPIRED' },
        }).catch(() => {});
        this.deny('Recovery authorization is not valid');
      }

      const user = await tx.user.findUnique({
        where: { id: row.userId },
        select: { id: true, passwordHash: true, status: true, mfaEnabled: true },
      });
      if (!user || user.status !== 'ACTIVE' || !user.passwordHash) {
        this.deny('Recovery authorization is not valid');
      }

      // Set the RLS actor before any audit write inside the anonymous tx.
      await tx.$queryRaw`SELECT set_config('app.user_id', ${user.id}, true)`;

      // The new password must satisfy the same policy as every other change
      // and must not be the very password being replaced.
      const sameAsCurrent = await verify(user.passwordHash, input.newPassword).catch(() => false);
      if (sameAsCurrent) {
        throw new ApiException(
          HttpStatus.BAD_REQUEST,
          'PASSWORD_SAME_AS_CURRENT',
          'Choose a password different from the current one',
        );
      }
      const passwordHash = await hash(input.newPassword, {
        type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
      });

      try {
        await tx.$queryRaw`SELECT "jp2_commerce"."jp2_recover_password"(${tokenHash}, ${passwordHash}) AS id`;
      } catch (error) {
        // The function is the final authority on token status/expiry. Any
        // failure leaves the credential history intact and the caller sees
        // the same generic denial.
        this.logger.warn(JSON.stringify({
          event: 'auth.recovery.complete_failed', correlationId: metadata.correlationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }));
        this.deny('Recovery authorization is not valid');
      }

      await this.audit.record(tx, { id: user.id } as Principal, {
        action: 'identity.recovery.password_changed', entityType: 'user', entityId: user.id,
        after: { mustChangePassword: false }, correlationId: metadata.correlationId,
      }).catch(() => {});
      return { recoveryCompleted: true };
    });
  }

  private async consumeTotpStep(
    tx: Prisma.TransactionClient,
    enrollmentId: string,
    expectedStatus: 'PENDING' | 'ACTIVE',
    step: bigint,
  ): Promise<boolean> {
    const result = await tx.mfaEnrollment.updateMany({
      where: {
        id: enrollmentId, status: expectedStatus, revokedAt: null,
        OR: [{ lastTotpStep: null }, { lastTotpStep: { lt: step } }],
      },
      data: { lastTotpStep: step },
    });
    return result.count === 1;
  }

  /** Denial audit for a known, ACTIVE account — never for an unknown one. */
  private async recordDenial(tx: Prisma.TransactionClient, userId: string, metadata: RequestMetadata, action: string): Promise<void> {
    try {
      await this.audit.record(tx, { id: userId } as Principal, {
        action, entityType: 'user', entityId: userId, correlationId: metadata.correlationId,
      });
    } catch {
      // Audit failure must never mask a legitimate recovery denial.
    }
  }

  private deny(message: string): never {
    throw new ApiException(HttpStatus.UNAUTHORIZED, 'RECOVERY_DENIED', message);
  }
}
