import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { startTestDatabase, type TestDatabase } from '../../../packages/database/test/support';
import { seedHomologacaoDatabase } from '../../../packages/database/src/homologacao-seed';
import { seedDatabase } from '../../../packages/database/src/seed';
import { legacyHomologacaoMasterEmail, homologacaoSyntheticUsers } from '../../../packages/database/src/homologacao-config';

const directorEmail = 'director@masterplayx.test';
const directorName = 'Diretor da Homologação';
const tempPassword = 'Temp-provisioning-password-123!';

let db: TestDatabase;
let admin: PrismaClient;
const envBackup: Record<string, string | undefined> = {};
function setEnv(name: string, value: string): void {
  if (!(name in envBackup)) envBackup[name] = process.env[name];
  process.env[name] = value;
}

beforeAll(async () => {
  db = await startTestDatabase(false);
  setEnv('DATABASE_URL', db.adminUrl);
  setEnv('RUNTIME_DATABASE_URL', db.runtimeUrl);
  setEnv('AUTH_ENCRYPTION_KEY', 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=');
  setEnv('HOMOLOGACAO_MODE', 'true');
  setEnv('HOMOLOGACAO_SEED', 'true');
  setEnv('SEED_DEV_USERS', 'false');
  setEnv('ENABLE_REAL_APPROVALS', 'false');
  setEnv('HOMOLOGACAO_MASTER_EMAIL', directorEmail);
  setEnv('HOMOLOGACAO_MASTER_NAME', directorName);
  setEnv('HOMOLOGACAO_MASTER_PASSWORD', tempPassword);
  admin = createDatabaseClient(db.adminUrl);
  await seedDatabase(); // base catalog (roles/permissions/categories) only — no dev users
}, 300_000);

afterAll(async () => {
  await admin?.$disconnect();
  for (const [name, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await db?.stop();
});

describe('homologação director provisioning', () => {
  it('creates the director as ACTIVE MASTER_ADMIN with a forced first-change password', async () => {
    const result = await seedHomologacaoDatabase();
    expect(result.slug).toBe('festival-masterplay-2027');
    const director = await admin.user.findUniqueOrThrow({ where: { emailNormalized: directorEmail } });
    expect(director.fullName).toBe(directorName);
    expect(director.status).toBe('ACTIVE');
    expect(director.mustChangePassword).toBe(true);
    expect(director.mfaEnabled).toBe(false);
    expect(director.passwordHash).toBeTruthy();
    expect(director.passwordHash).not.toContain(tempPassword);

    const grant = await admin.userRole.findFirst({
      where: { userId: director.id, organizerId: null, revokedAt: null },
      include: { role: true },
    });
    expect(grant?.role.code).toBe('master_global');

    const audit = await admin.auditLog.findFirst({
      where: { action: 'identity.admin.provisioned', actorUserId: director.id },
    });
    expect(audit?.entityType).toBe('user');
    expect(audit?.organizerId).toBeNull();

    // Synthetic data owners exist but hold no credentials and no roles.
    for (const synthetic of homologacaoSyntheticUsers) {
      const user = await admin.user.findUniqueOrThrow({ where: { emailNormalized: synthetic.email } });
      expect(user.status).toBe('PENDING_VERIFICATION');
      expect(user.passwordHash).toBeNull();
      expect(user.mfaEnabled).toBe(false);
    }
  });

  it('is idempotent: re-running does not duplicate audits nor wipe the flag', async () => {
    const auditsBefore = await admin.auditLog.count({ where: { action: 'identity.admin.provisioned' } });
    await seedHomologacaoDatabase();
    const auditsAfter = await admin.auditLog.count({ where: { action: 'identity.admin.provisioned' } });
    expect(auditsAfter).toBe(auditsBefore);
    const director = await admin.user.findUniqueOrThrow({ where: { emailNormalized: directorEmail } });
    expect(director.mustChangePassword).toBe(true);
    const grants = await admin.userRole.count({ where: { userId: director.id, revokedAt: null } });
    expect(grants).toBe(1);
  });

  it('retires the JP2 placeholder identity when the master is env-configured', async () => {
    const placeholder = await admin.user.create({
      data: {
        emailNormalized: legacyHomologacaoMasterEmail,
        email: legacyHomologacaoMasterEmail,
        fullName: 'Master da Homologação',
        passwordHash: '$argon2id$placeholder',
        status: 'ACTIVE',
        mfaEnabled: false,
      },
    });
    const role = await admin.role.findUniqueOrThrow({ where: { code: 'master_global' } });
    await admin.userRole.create({ data: { userId: placeholder.id, roleId: role.id, grantedBy: placeholder.id } });
    await admin.session.create({
      data: { userId: placeholder.id, refreshTokenHash: 'x'.repeat(64), csrfTokenHash: 'y'.repeat(64), expiresAt: new Date(Date.now() + 3_600_000) },
    });

    await seedHomologacaoDatabase();

    const retired = await admin.user.findUniqueOrThrow({ where: { emailNormalized: legacyHomologacaoMasterEmail } });
    expect(retired.status).toBe('PENDING_VERIFICATION');
    expect(retired.passwordHash).toBeNull();
    expect(retired.mfaEnabled).toBe(false);
    const grants = await admin.userRole.findMany({ where: { userId: retired.id } });
    expect(grants.every((grant) => grant.revokedAt !== null)).toBe(true);
    const sessions = await admin.session.findMany({ where: { userId: retired.id } });
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
    const audit = await admin.auditLog.findFirst({
      where: { action: 'identity.admin.legacy_placeholder_retired' },
    });
    expect(audit?.entityId).toBe(retired.id);
  });
});
