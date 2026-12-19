import { argon2id, hash, verify } from 'argon2';
import { createDatabaseClient } from './client';
import type { Prisma, PrismaClient } from './generated/prisma/client';
import {
  demoEmail, demoEventSlug, demoEventTitle, demoExpectedUsers, demoMasterName,
  demoOrganizerName, demoSyntheticUsers,
} from './demo-config';
import { FieldCrypto } from './field-crypto';

const expectedUsers = new Map<string, string>(
  demoExpectedUsers.map((user) => [user.email, user.fullName]),
);

const syntheticDate = new Date('2026-12-01T12:00:00.000Z');
const eventStartsAt = new Date('2027-06-19T20:00:00.000Z');
const eventEndsAt = new Date('2027-06-19T23:00:00.000Z');

async function passwordHash(value: string): Promise<string> {
  return hash(value, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}

async function assertDemoUserCollisions(admin: PrismaClient): Promise<void> {
  const users = await admin.user.findMany({ select: { emailNormalized: true, fullName: true } });
  const unexpected = users.filter((user) => !expectedUsers.has(user.emailNormalized));
  if (unexpected.length > 0) {
    throw new Error(
      `Demo seed requires a dedicated database; found ${unexpected.length} unexpected user(s). `
      + 'No identity was changed. Use a new Render PostgreSQL instance, not a shared/development database.',
    );
  }
  for (const user of users) {
    if (user.fullName !== expectedUsers.get(user.emailNormalized)) {
      throw new Error(`Demo seed identity collision for ${user.emailNormalized}; no identity was changed`);
    }
  }
}

async function assertDemoTenantCollisionsTx(tx: Prisma.TransactionClient): Promise<void> {
  const organizers = await tx.organizer.findMany({ select: { legalName: true, isFictitious: true } });
  if (organizers.some((organizer) => organizer.legalName !== demoOrganizerName || !organizer.isFictitious)
    || organizers.length > 1) {
    throw new Error('Demo seed found a missing, duplicate or non-fictitious organizer collision; no tenant data was changed');
  }
  const events = await tx.event.findMany({ select: { slug: true, isFictitious: true } });
  if (events.some((event) => event.slug !== demoEventSlug || !event.isFictitious) || events.length > 1) {
    throw new Error('Demo seed found a missing, duplicate or non-fictitious event collision; no tenant data was changed');
  }
}

async function assertDemoTenantCollisions(runtime: PrismaClient): Promise<void> {
  await runtime.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.user_id', '', true)`;
    await tx.$queryRaw`SELECT set_config('app.is_internal', 'true', true)`;
    await tx.$queryRaw`SELECT set_config('app.organizer_ids', '', true)`;
    await assertDemoTenantCollisionsTx(tx);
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
    await assertDemoTenantCollisionsTx(tx);

    const category = await tx.eventCategory.findUniqueOrThrow({ where: { code: 'GENERAL' } });
    const existingOrganizer = await tx.organizer.findFirst({ where: { legalName: demoOrganizerName } });
    const organizerData = {
      legalName: demoOrganizerName, tradeName: 'JP2 Demo Fictícia',
      taxIdEncrypted: input.taxIdEncrypted, taxIdHash: input.taxIdHash, status: 'APPROVED',
      validationNotes: 'Registro sintético para a demonstração privada; sem efeito jurídico',
      validatedBy: input.approverId, validatedAt: syntheticDate,
      approvedBy: input.approverId, approvedAt: syntheticDate,
      createdBy: input.operatorId, isFictitious: true,
    };
    // The natural fictitious name survives encryption-key rotation; the keyed
    // tax hash alone would not. Re-encrypt this non-sensitive synthetic value.
    const organizer = existingOrganizer
      ? await tx.organizer.update({ where: { id: existingOrganizer.id }, data: organizerData })
      : await tx.organizer.create({ data: organizerData });

    const contractNumber = 'FICT-DEMO-001';
    const existingContract = await tx.organizerContract.findFirst({
      where: { organizerId: organizer.id, contractNumber, version: 1 },
    });
    if (existingContract && !existingContract.isFictitious) {
      throw new Error('Demo seed refused to reuse a non-fictitious contract');
    }
    if (!existingContract) {
      await tx.organizerContract.create({ data: {
        organizerId: organizer.id, contractNumber, version: 1, status: 'ACTIVE', commercialModel: 'INTERMEDIATION',
        termsSnapshot: { synthetic: true, description: 'Contrato fictício sem efeito jurídico' },
        contractDocumentKey: 'fictitious://demo/organizer-contract', validFrom: syntheticDate,
        signedAt: syntheticDate, createdBy: input.approverId, isFictitious: true,
      } });
    }

    const venueName = 'Espaço Fictício JP2';
    const venue = await tx.venue.findFirst({ where: { organizerId: organizer.id, name: venueName } }) ?? await tx.venue.create({
      data: {
        organizerId: organizer.id, name: venueName,
        addressSnapshot: { synthetic: true, street: 'Avenida Fictícia, 100' },
        city: 'Goiânia', state: 'GO', countryCode: 'BR', capacityTotal: 500,
        timezone: 'America/Sao_Paulo', active: true, createdBy: input.operatorId,
      },
    });

    const existingEvent = await tx.event.findUnique({ where: { slug: demoEventSlug } });
    if (existingEvent && (!existingEvent.isFictitious || existingEvent.organizerId !== organizer.id
      || existingEvent.title !== demoEventTitle)) {
      throw new Error('Demo seed refused to reuse a conflicting event slug');
    }
    const event = existingEvent ?? await tx.event.create({
      data: {
        organizerId: organizer.id, categoryId: category.id, venueId: venue.id,
        currencyCode: 'BRL', title: demoEventTitle, slug: demoEventSlug,
        description: 'Evento inteiramente fictício para avaliar leitura, RBAC, RLS e MFA. Não há vendas reais.',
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
      throw new Error('Demo seed refused to reuse a non-synthetic event revision');
    }
    if (!existingRevision) {
      await tx.eventRevision.create({ data: {
        eventId: event.id, organizerId: organizer.id, revision: 1,
        snapshot: {
          synthetic: true, title: demoEventTitle, slug: demoEventSlug,
          status: 'PUBLISHED', startsAt: eventStartsAt.toISOString(),
        },
        createdBy: input.operatorId,
      } });
    }
    return { organizerId: organizer.id, eventId: event.id };
  });
}

/** Explicit demo seed for a new, dedicated database. It never enables real work. */
export async function seedDemoDatabase(): Promise<{ email: string; slug: string; organizerId: string; eventId: string }> {
  if (process.env.DEMO_MODE !== 'true' || process.env.DEMO_SEED !== 'true') {
    throw new Error('Demo seed requires DEMO_MODE=true and DEMO_SEED=true');
  }
  if (process.env.SEED_DEV_USERS === 'true') throw new Error('SEED_DEV_USERS and DEMO_SEED are mutually exclusive');
  if (process.env.ENABLE_REAL_APPROVALS === 'true') throw new Error('Demo seed cannot run with ENABLE_REAL_APPROVALS=true');
  const adminUrl = process.env.DATABASE_URL;
  const runtimeUrl = process.env.RUNTIME_DATABASE_URL;
  const encryptionKey = process.env.AUTH_ENCRYPTION_KEY;
  const password = process.env.DEMO_MASTER_PASSWORD;
  if (!adminUrl || !runtimeUrl || !encryptionKey) {
    throw new Error('DATABASE_URL, RUNTIME_DATABASE_URL and AUTH_ENCRYPTION_KEY are required');
  }
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('DEMO_MASTER_PASSWORD must contain between 12 and 128 characters');
  }
  if (password === 'JP2-Master-Dev-2026!') throw new Error('Do not reuse the local development password in the demo');

  const admin = createDatabaseClient(adminUrl);
  const runtime = createDatabaseClient(runtimeUrl);
  try {
    // Refuse shared databases and identifier collisions before changing auth.
    await assertDemoUserCollisions(admin);
    await assertDemoTenantCollisions(runtime);
    const existing = await admin.user.findUnique({ where: { emailNormalized: demoEmail } });
    const passwordMatches = existing?.passwordHash
      ? await verify(existing.passwordHash, password).catch(() => false)
      : false;
    const passwordChanged = Boolean(existing && !passwordMatches);
    const reactivated = Boolean(existing && existing.status !== 'ACTIVE');
    const digest = passwordMatches && existing?.passwordHash ? existing.passwordHash : await passwordHash(password);
    const master = await admin.user.upsert({
      where: { emailNormalized: demoEmail },
      create: {
        emailNormalized: demoEmail, email: demoEmail, fullName: demoMasterName,
        passwordHash: digest, status: 'ACTIVE', mfaEnabled: false,
      },
      update: {
        email: demoEmail, fullName: demoMasterName, passwordHash: digest, status: 'ACTIVE',
        ...(passwordChanged ? { mfaEnabled: false } : {}),
      },
    });
    if (existing && (passwordChanged || reactivated)) await revokeAuthentication(admin, master.id);

    const role = await admin.role.findUniqueOrThrow({ where: { code: 'master_global' } });
    const grant = await admin.userRole.findFirst({
      where: { userId: master.id, roleId: role.id, organizerId: null, revokedAt: null },
    });
    if (!grant) {
      await admin.userRole.create({ data: { userId: master.id, roleId: role.id, grantedBy: master.id } });
    }

    const operator = await syntheticUser(admin, demoSyntheticUsers[0].email, demoSyntheticUsers[0].fullName);
    const approver = await syntheticUser(admin, demoSyntheticUsers[1].email, demoSyntheticUsers[1].fullName);
    const publisher = await syntheticUser(admin, demoSyntheticUsers[2].email, demoSyntheticUsers[2].fullName);
    const crypto = new FieldCrypto(encryptionKey);
    const taxId = 'FICTICIO-DEMO-0001';
    const result = await seedTenantData(runtime, {
      operatorId: operator.id, approverId: approver.id, publisherId: publisher.id,
      taxIdEncrypted: crypto.encrypt(taxId), taxIdHash: crypto.hash(taxId),
    });
    return { email: demoEmail, slug: demoEventSlug, ...result };
  } finally {
    await Promise.all([admin.$disconnect(), runtime.$disconnect()]);
  }
}

if (require.main === module) {
  seedDemoDatabase().then((result) => {
    console.log(`Demo seed applied: ${result.email}, ${result.slug}`);
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Demo seed failed');
    process.exitCode = 1;
  });
}
