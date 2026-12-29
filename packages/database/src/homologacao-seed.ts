import { randomUUID } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import { createDatabaseClient } from './client';
import { Prisma, type PrismaClient } from './generated/prisma/client';
import {
  legacyHomologacaoMasterEmail, legacyHomologacaoMasterName, homologacaoEventSlug, homologacaoEventTitle,
  homologacaoExpectedUsers, homologacaoMasterEmail, homologacaoMasterName,
  homologacaoOrganizerName, homologacaoSyntheticUsers,
} from './homologacao-config';
import { FieldCrypto } from './field-crypto';

const legacyMasterEmail = legacyHomologacaoMasterEmail;

function expectedUsers(): Map<string, string> {
  const map = new Map<string, string>(homologacaoExpectedUsers().map((user) => [user.email, user.fullName]));
  const masterEmail = homologacaoMasterEmail();
  if (masterEmail !== legacyMasterEmail) {
    // The pre-externalization JP2 placeholder master may still exist in a
    // previously-deployed homologação database: it is tolerated by the
    // residual checks only so it can be retired before it is ever provisioned.
    map.set(legacyMasterEmail, legacyHomologacaoMasterName);
  }
  return map;
}

const syntheticDate = new Date('2026-12-01T12:00:00.000Z');
const eventStartsAt = new Date('2027-06-19T20:00:00.000Z');
const eventEndsAt = new Date('2027-06-19T23:00:00.000Z');

async function passwordHash(value: string): Promise<string> {
  return hash(value, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}

async function assertHomologacaoUserCollisions(admin: PrismaClient): Promise<void> {
  const expected = expectedUsers();
  const users = await admin.user.findMany({ select: { emailNormalized: true, fullName: true } });
  const unexpected = users.filter((user) => !expected.has(user.emailNormalized));
  if (unexpected.length > 0) {
    throw new Error(
      `Homologação seed requires a dedicated database; found ${unexpected.length} unexpected user(s). `
      + 'No identity was changed. Use a new Render PostgreSQL instance, not a shared/development database.',
    );
  }
  for (const user of users) {
    if (user.fullName !== expected.get(user.emailNormalized)) {
      throw new Error(`Homologação seed identity collision for ${user.emailNormalized}; no identity was changed`);
    }
  }
}

async function assertHomologacaoTenantCollisionsTx(tx: Prisma.TransactionClient): Promise<void> {
  const organizers = await tx.organizer.findMany({ select: { legalName: true, isFictitious: true } });
  if (organizers.some((organizer) => organizer.legalName !== homologacaoOrganizerName || !organizer.isFictitious)
    || organizers.length > 1) {
    throw new Error('Homologação seed found a missing, duplicate or non-synthetic organizer collision; no tenant data was changed');
  }
  const events = await tx.event.findMany({ select: { slug: true, isFictitious: true } });
  if (events.some((event) => event.slug !== homologacaoEventSlug || !event.isFictitious) || events.length > 1) {
    throw new Error('Homologação seed found a missing, duplicate or non-synthetic event collision; no tenant data was changed');
  }
}

async function assertHomologacaoTenantCollisions(runtime: PrismaClient): Promise<void> {
  await runtime.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
    await tx.$queryRaw`SELECT set_config('app.is_internal', 'true', true)`;
    await tx.$queryRaw`SELECT set_config('app.organizer_ids', '', true)`;
    await assertHomologacaoTenantCollisionsTx(tx);
  });
}

async function recordIdentityAudit(
  admin: PrismaClient,
  actorId: string,
  input: { action: string; entityId?: string | null; before?: Prisma.InputJsonValue; after?: Prisma.InputJsonValue },
): Promise<void> {
  await admin.auditLog.create({
    data: {
      actorUserId: actorId,
      organizerId: null,
      action: input.action,
      entityType: 'user',
      entityId: input.entityId ?? actorId,
      before: input.before ?? Prisma.DbNull,
      after: input.after ?? Prisma.DbNull,
      correlationId: randomUUID(),
    },
  });
}

/**
 * The pre-externalization JP2 placeholder master must never coexist with the
 * official director identity. It is retired — never deleted, never reactivated:
 * its sessions/MFA/roles are revoked, it can never authenticate again, while the
 * row, its history and every audit fact stay intact.
 */
async function retireLegacyPlaceholder(admin: PrismaClient, masterEmail: string): Promise<void> {
  if (masterEmail === legacyMasterEmail) return;
  const legacy = await admin.user.findUnique({ where: { emailNormalized: legacyMasterEmail } });
  if (!legacy) return;
  const now = new Date();
  await revokeAuthentication(admin, legacy.id);
  await admin.userRole.updateMany({
    where: { userId: legacy.id, revokedAt: null },
    data: { revokedAt: now, revokedBy: legacy.id },
  });
  await admin.user.update({
    where: { id: legacy.id },
    data: { status: 'PENDING_VERIFICATION', passwordHash: null, mfaEnabled: false, lastLoginAt: null },
  });
  await recordIdentityAudit(admin, legacy.id, {
    action: 'identity.admin.legacy_placeholder_retired',
    entityId: legacy.id,
    before: { status: legacy.status },
    after: { status: 'PENDING_VERIFICATION', retired: true, reason: 'placeholder retired; director is env-configured' },
  });
}

async function revokeAuthentication(admin: PrismaClient, userId: string): Promise<void> {
  const now = new Date();
  await admin.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: now, mfaVerifiedAt: null },
  });
  await admin.mfaEnrollment.updateMany({
    where: { userId, revokedAt: null },
    data: { status: 'REVOKED', revokedAt: now, lastTotpStep: null },
  });
}

async function syntheticUser(admin: PrismaClient, email: string, fullName: string) {
  // These identities only preserve segregation of duties in synthetic audit
  // fields. They can never log in and retain no active role or credential.
  const user = await admin.user.upsert({
    where: { emailNormalized: email },
    create: {
      emailNormalized: email, email, fullName, passwordHash: null, status: 'PENDING_VERIFICATION', mfaEnabled: false,
    },
    update: {
      fullName, passwordHash: null, status: 'PENDING_VERIFICATION', mfaEnabled: false, lastLoginAt: null,
    },
  });
  await revokeAuthentication(admin, user.id);
  await admin.userRole.updateMany({
    where: { userId: user.id, revokedAt: null },
    data: { revokedAt: new Date(), revokedBy: user.id },
  });
  return user;
}

function isSyntheticSnapshot(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (value as Record<string, unknown>).synthetic === true;
}

async function seedTenantData(runtime: PrismaClient, input: {
  operatorId: string;
  approverId: string;
  publisherId: string;
  taxIdEncrypted: string;
  taxIdHash: string;
}) {
  return runtime.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', ${input.operatorId}, true)`;
    await tx.$queryRaw`SELECT set_config('app.is_internal', 'true', true)`;
    await tx.$queryRaw`SELECT set_config('app.organizer_ids', '', true)`;
    await assertHomologacaoTenantCollisionsTx(tx);

    const category = await tx.eventCategory.findUniqueOrThrow({ where: { code: 'GENERAL' } });
    const existingOrganizer = await tx.organizer.findFirst({ where: { legalName: homologacaoOrganizerName } });
    const organizerData = {
      legalName: homologacaoOrganizerName, tradeName: 'JP2 BUSINESS Holdings',
      taxIdEncrypted: input.taxIdEncrypted, taxIdHash: input.taxIdHash, status: 'APPROVED',
      validationNotes: 'Registro sintético da homologação privada; sem efeito jurídico',
      validatedBy: input.approverId, validatedAt: syntheticDate,
      approvedBy: input.approverId, approvedAt: syntheticDate,
      createdBy: input.operatorId, isFictitious: true,
    };
    // The natural synthetic name survives encryption-key rotation; the keyed
    // tax hash alone would not. Re-encrypt this non-sensitive synthetic value.
    const organizer = existingOrganizer
      ? await tx.organizer.update({ where: { id: existingOrganizer.id }, data: organizerData })
      : await tx.organizer.create({ data: organizerData });

    const contractNumber = 'HOMOLOGACAO-JP2-001';
    const existingContract = await tx.organizerContract.findFirst({
      where: { organizerId: organizer.id, contractNumber, version: 1 },
    });
    if (existingContract && !existingContract.isFictitious) {
      throw new Error('Homologação seed refused to reuse a non-synthetic contract');
    }
    if (!existingContract) {
      await tx.organizerContract.create({ data: {
        organizerId: organizer.id, contractNumber, version: 1, status: 'ACTIVE', commercialModel: 'INTERMEDIATION',
        termsSnapshot: { synthetic: true, description: 'Contrato sintético sem efeito jurídico' },
        contractDocumentKey: 'synthetic://homologacao/organizer-contract', validFrom: syntheticDate,
        signedAt: syntheticDate, createdBy: input.approverId, isFictitious: true,
      } });
    }

    const venueName = 'Espaço da Homologação Masterplay';
    const venue = await tx.venue.findFirst({ where: { organizerId: organizer.id, name: venueName } }) ?? await tx.venue.create({
      data: {
        organizerId: organizer.id, name: venueName,
        addressSnapshot: { synthetic: true, street: 'Avenida da Homologação, 100' },
        city: 'Goiânia', state: 'GO', countryCode: 'BR', capacityTotal: 500,
        timezone: 'America/Sao_Paulo', active: true, createdBy: input.operatorId,
      },
    });

    const existingEvent = await tx.event.findUnique({ where: { slug: homologacaoEventSlug } });
    if (existingEvent && (!existingEvent.isFictitious || existingEvent.organizerId !== organizer.id
      || existingEvent.title !== homologacaoEventTitle)) {
      throw new Error('Homologação seed refused to reuse a conflicting event slug');
    }
    const event = existingEvent ?? await tx.event.create({
      data: {
        organizerId: organizer.id, categoryId: category.id, venueId: venue.id,
        currencyCode: 'BRL', title: homologacaoEventTitle, slug: homologacaoEventSlug,
        description: 'Evento sintético da homologação; leitura, RBAC, RLS e MFA. Não há vendas reais.',
        ageRating: 'Livre', startsAt: eventStartsAt, endsAt: eventEndsAt,
        salesStartsAt: syntheticDate, salesEndsAt: eventStartsAt, timezone: 'America/Sao_Paulo',
        status: 'PUBLISHED', revision: 1, approvedRevision: 1,
        createdBy: input.operatorId, lastModifiedBy: input.operatorId, submittedBy: input.operatorId,
        approvedBy: input.approverId, approvedAt: syntheticDate,
        publishedBy: input.publisherId, publishedAt: syntheticDate, isFictitious: true,
      },
    });

    const existingRevision = await tx.eventRevision.findUnique({
      where: { eventId_revision: { eventId: event.id, revision: 1 } },
    });
    if (existingRevision && !isSyntheticSnapshot(existingRevision.snapshot)) {
      throw new Error('Homologação seed refused to reuse a non-synthetic event revision');
    }
    if (!existingRevision) {
      await tx.eventRevision.create({ data: {
        eventId: event.id, organizerId: organizer.id, revision: 1,
        snapshot: {
          synthetic: true, title: homologacaoEventTitle, slug: homologacaoEventSlug,
          status: 'PUBLISHED', startsAt: eventStartsAt.toISOString(),
        },
        createdBy: input.operatorId,
      } });
    }
    return { organizerId: organizer.id, eventId: event.id };
  });
}

/** Explicit homologação seed for a new, dedicated database. It never enables real work. */
export async function seedHomologacaoDatabase(): Promise<{ slug: string; organizerId: string; eventId: string }> {
  if (process.env.HOMOLOGACAO_MODE !== 'true' || process.env.HOMOLOGACAO_SEED !== 'true') {
    throw new Error('Homologação seed requires HOMOLOGACAO_MODE=true and HOMOLOGACAO_SEED=true');
  }
  if (process.env.SEED_DEV_USERS === 'true') throw new Error('SEED_DEV_USERS and HOMOLOGACAO_SEED are mutually exclusive');
  if (process.env.ENABLE_REAL_APPROVALS === 'true') throw new Error('Homologação seed cannot run with ENABLE_REAL_APPROVALS=true');
  const adminUrl = process.env.DATABASE_URL;
  const runtimeUrl = process.env.RUNTIME_DATABASE_URL;
  const encryptionKey = process.env.AUTH_ENCRYPTION_KEY;
  const password = process.env.HOMOLOGACAO_MASTER_PASSWORD;
  if (!adminUrl || !runtimeUrl || !encryptionKey) {
    throw new Error('DATABASE_URL, RUNTIME_DATABASE_URL and AUTH_ENCRYPTION_KEY are required');
  }
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('HOMOLOGACAO_MASTER_PASSWORD must contain between 12 and 128 characters');
  }
  if (password === 'JP2-Master-Dev-2026!') throw new Error('Do not reuse the local development password in a homologação');

  const masterEmail = homologacaoMasterEmail();
  const masterName = homologacaoMasterName();

  const admin = createDatabaseClient(adminUrl);
  const runtime = createDatabaseClient(runtimeUrl);
  try {
    // Retire the JP2 placeholder before doing anything else that touches auth.
    await retireLegacyPlaceholder(admin, masterEmail);
    // Refuse shared databases and identifier collisions before changing auth.
    await assertHomologacaoUserCollisions(admin);
    await assertHomologacaoTenantCollisions(runtime);
    const existing = await admin.user.findUnique({ where: { emailNormalized: masterEmail } });
    const passwordMatches = existing?.passwordHash
      ? await verify(existing.passwordHash, password).catch(() => false)
      : false;
    const passwordChanged = Boolean(existing && !passwordMatches);
    const reactivated = Boolean(existing && existing.status !== 'ACTIVE');
    const authenticationChanged = passwordChanged || reactivated;
    const digest = passwordMatches && existing?.passwordHash ? existing.passwordHash : await passwordHash(password);
    const master = await admin.user.upsert({
      where: { emailNormalized: masterEmail },
      create: {
        emailNormalized: masterEmail, email: masterEmail, fullName: masterName,
        passwordHash: digest, status: 'ACTIVE', mfaEnabled: false, mustChangePassword: true,
      },
      update: {
        email: masterEmail, fullName: masterName, passwordHash: digest, status: 'ACTIVE',
        ...(authenticationChanged ? { mfaEnabled: false, mustChangePassword: true } : {}),
      },
    });
    if (authenticationChanged) await revokeAuthentication(admin, master.id);
    if (!existing || passwordChanged) {
      await recordIdentityAudit(admin, master.id, {
        action: 'identity.admin.provisioned',
        entityId: master.id,
        before: existing ? { status: existing.status } : { status: 'PENDING_VERIFICATION' },
        after: { status: 'ACTIVE', mustChangePassword: true, role: 'master_global', source: 'homologacao-seed' },
      });
    }

    const role = await admin.role.findUniqueOrThrow({ where: { code: 'master_global' } });
    const grant = await admin.userRole.findFirst({
      where: { userId: master.id, roleId: role.id, organizerId: null, revokedAt: null },
    });
    if (!grant) {
      await admin.userRole.create({ data: { userId: master.id, roleId: role.id, grantedBy: master.id } });
    }

    const operator = await syntheticUser(admin, homologacaoSyntheticUsers[0].email, homologacaoSyntheticUsers[0].fullName);
    const approver = await syntheticUser(admin, homologacaoSyntheticUsers[1].email, homologacaoSyntheticUsers[1].fullName);
    const publisher = await syntheticUser(admin, homologacaoSyntheticUsers[2].email, homologacaoSyntheticUsers[2].fullName);
    const crypto = new FieldCrypto(encryptionKey);
    const taxId = 'HOMOLOGACAO-JP2-0001';
    const result = await seedTenantData(runtime, {
      operatorId: operator.id, approverId: approver.id, publisherId: publisher.id,
      taxIdEncrypted: crypto.encrypt(taxId), taxIdHash: crypto.hash(taxId),
    });
    return { slug: homologacaoEventSlug, ...result };
  } finally {
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
}

if (require.main === module) {
  seedHomologacaoDatabase().then((result) => {
    console.log(`Homologação seed applied: ${result.slug}`);
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Homologação seed failed');
    process.exitCode = 1;
  });
}
