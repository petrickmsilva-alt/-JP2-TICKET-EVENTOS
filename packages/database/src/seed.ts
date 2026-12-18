import { argon2id, hash } from 'argon2';
import { initialPermissionCodes, permissionCatalog, profileTypes, type ProfileType, type RoleScope } from '@jp2/permissions';
import { createDatabaseClient } from './client';
import { FieldCrypto } from './field-crypto';

interface RoleDefinition {
  code: string;
  name: string;
  profileType: ProfileType;
  scope: RoleScope;
  /** Explicit grants for a technical role. Undefined uses the profile's A/S baseline. */
  permissionCodes?: string[];
}

const roleDefinitions: RoleDefinition[] = [
  { code: 'master_global', name: 'Administrador master', profileType: 'MASTER_ADMIN', scope: 'GLOBAL' },
  { code: 'operator_global', name: 'Operador interno', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL' },
  { code: 'organizer_scope', name: 'Organizador contratante', profileType: 'ORGANIZER', scope: 'ORGANIZER' },
  { code: 'buyer_global', name: 'Comprador', profileType: 'BUYER', scope: 'GLOBAL' },
  {
    code: 'event_approver', name: 'Aprovador técnico de eventos', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['events.read.internal', 'events.approve'],
  },
  {
    code: 'event_publisher', name: 'Publicador técnico de eventos', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['events.read.internal', 'events.publish'],
  },
  {
    code: 'organizer_validator', name: 'Validador de organizadores', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['organizers.read', 'organizers.validate', 'documents.read'],
  },
  {
    code: 'organizer_approver', name: 'Aprovador de organizadores', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['organizers.read', 'organizers.approve', 'documents.read'],
  },
  {
    code: 'contract_manager', name: 'Gestor de contratos fictícios', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['organizers.read', 'organizers.contracts.read', 'organizers.contracts.manage'],
  },
  {
    code: 'document_reviewer', name: 'Revisor independente de documentos', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['organizers.read', 'events.read.internal', 'documents.read', 'documents.review'],
  },
  {
    code: 'audit_reader', name: 'Leitor operacional de auditoria', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
    permissionCodes: ['audit.read'],
  },
];

const devUsers = [
  { key: 'MASTER', email: 'master@jp2.local', name: 'Master Fictício', password: 'JP2-Master-Dev-2026!', roles: ['master_global'] },
  { key: 'OPERATOR', email: 'operator@jp2.local', name: 'Operador Criador Fictício', password: 'JP2-Operator-Dev-2026!', roles: ['operator_global', 'event_approver'] },
  { key: 'APPROVER', email: 'approver@jp2.local', name: 'Aprovador Independente Fictício', password: 'JP2-Approver-Dev-2026!', roles: ['operator_global', 'event_approver', 'organizer_validator', 'organizer_approver', 'contract_manager', 'document_reviewer', 'audit_reader'] },
  { key: 'PUBLISHER', email: 'publisher@jp2.local', name: 'Publicador Independente Fictício', password: 'JP2-Publisher-Dev-2026!', roles: ['operator_global', 'event_publisher', 'event_approver'] },
  { key: 'DOC_MASTER', email: 'docs-master@jp2.local', name: 'Master de Documentos Fictício', password: 'JP2-Docs-Master-Dev-2026!', roles: ['master_global'] },
  { key: 'DOC_REVIEWER', email: 'docs-reviewer@jp2.local', name: 'Revisor de Documentos Fictício', password: 'JP2-Docs-Reviewer-Dev-2026!', roles: ['document_reviewer', 'organizer_validator', 'organizer_approver', 'contract_manager', 'event_approver'] },
  { key: 'DOC_PUBLISHER', email: 'docs-publisher@jp2.local', name: 'Publicador de Documentos Fictício', password: 'JP2-Docs-Publisher-Dev-2026!', roles: ['event_publisher'] },
] as const;

async function passwordHash(value: string): Promise<string> {
  return hash(value, { type: argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 });
}

export async function seedDatabase(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  const encryptionKey = process.env.AUTH_ENCRYPTION_KEY;
  if (!connectionString || !encryptionKey) throw new Error('DATABASE_URL and AUTH_ENCRYPTION_KEY are required');
  const prisma = createDatabaseClient(connectionString);
  const crypto = new FieldCrypto(encryptionKey);

  try {
    for (const permission of permissionCatalog) {
      await prisma.permission.upsert({
        where: { code: permission.code },
        create: { code: permission.code, description: permission.description, isSystem: true },
        update: { description: permission.description, isSystem: true },
      });
    }

    for (const definition of roleDefinitions) {
      const role = await prisma.role.upsert({
        where: { code: definition.code },
        create: {
          code: definition.code, name: definition.name, profileType: definition.profileType,
          scope: definition.scope, isSystem: true,
        },
        update: { name: definition.name, profileType: definition.profileType, scope: definition.scope, isSystem: true },
      });
      // Seed is additive: it never removes an explicit grant or a custom role grant.
      const codes = definition.permissionCodes ?? initialPermissionCodes(definition.profileType);
      const permissions = await prisma.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
      if (permissions.length !== new Set(codes).size) throw new Error(`Permission seed incomplete for ${definition.code}`);
      await prisma.rolePermission.createMany({
        data: permissions.map((permission) => ({ roleId: role.id, permissionId: permission.id })),
        skipDuplicates: true,
      });
    }

    const categories = [
      ['GENERAL', 'Eventos em geral', null],
      ['ESPORTES', 'Esportes e corridas', 'sport'],
      ['SHOWS', 'Shows e festivais', 'show'],
      ['CONGRESSOS', 'Congressos e cursos', 'congress'],
      ['EXPERIENCIAS', 'Feiras e experiências', 'experience'],
    ] as const;
    for (const [code, name, moduleCode] of categories) {
      await prisma.eventCategory.upsert({
        where: { code },
        create: { code, name, moduleCode, active: true },
        update: { name, moduleCode, active: true },
      });
    }

    if (process.env.SEED_DEV_USERS === 'true') {
      if (process.env.NODE_ENV === 'production') throw new Error('Development users are forbidden in production');
      const users = new Map<string, { id: string }>();
      for (const definition of devUsers) {
        const envName = `DEV_${definition.key}_PASSWORD`;
        const password = process.env[envName] ?? definition.password;
        const passwordDigest = await passwordHash(password);
        const user = await prisma.user.upsert({
          where: { emailNormalized: definition.email },
          create: {
            emailNormalized: definition.email, email: definition.email, fullName: definition.name,
            passwordHash: passwordDigest, status: 'ACTIVE',
          },
          update: { passwordHash: passwordDigest, status: 'ACTIVE', fullName: definition.name },
        });
        users.set(definition.key, user);
      }

      const organizerUsers = [];
      const organizerPassword = await passwordHash(process.env.DEV_ORGANIZER_PASSWORD ?? 'JP2-Organizer-Dev-2026!');
      for (const suffix of ['a', 'b']) {
        const email = `organizer-${suffix}@jp2.local`;
        organizerUsers.push(await prisma.user.upsert({
          where: { emailNormalized: email },
          create: {
            emailNormalized: email, email, fullName: `Organizador ${suffix.toUpperCase()} Fictício`,
            passwordHash: organizerPassword, status: 'ACTIVE',
          },
          update: { passwordHash: organizerPassword, status: 'ACTIVE' },
        }));
      }

      const roles = await prisma.role.findMany({ where: { code: { in: roleDefinitions.map((role) => role.code) } } });
      const roleId = (code: string) => {
        const id = roles.find((role) => role.code === code)?.id;
        if (!id) throw new Error(`Role not seeded: ${code}`);
        return id;
      };
      const masterId = users.get('MASTER')!.id;
      const grant = async (userId: string, roleCode: string, organizerId: string | null = null) => {
        const existing = await prisma.userRole.findFirst({
          where: { userId, roleId: roleId(roleCode), organizerId, revokedAt: null },
        });
        if (!existing) {
          await prisma.userRole.create({ data: { userId, roleId: roleId(roleCode), organizerId, grantedBy: masterId } });
        }
      };
      for (const definition of devUsers) {
        for (const role of definition.roles) await grant(users.get(definition.key)!.id, role);
      }

      const operatorId = users.get('OPERATOR')!.id;
      const approverId = users.get('APPROVER')!.id;
      for (const [index, suffix] of ['a', 'b'].entries()) {
        const user = organizerUsers[index]!;
        const taxId = `FICTICIO-${suffix.toUpperCase()}-0001`;
        const taxIdHash = crypto.hash(taxId);
        const organizer = await prisma.organizer.upsert({
          where: { taxIdHash },
          create: {
            legalName: `Organizador ${suffix.toUpperCase()} Fictício Ltda.`, tradeName: `Org ${suffix.toUpperCase()} Fictício`,
            taxIdEncrypted: crypto.encrypt(taxId), taxIdHash, status: 'APPROVED', primaryContactUserId: user.id,
            validationNotes: 'Registro sintético para desenvolvimento', validatedBy: approverId, validatedAt: new Date(),
            approvedBy: approverId, approvedAt: new Date(), createdBy: operatorId, isFictitious: true,
          },
          update: { primaryContactUserId: user.id, taxIdEncrypted: crypto.encrypt(taxId), isFictitious: true },
        });
        await grant(user.id, 'organizer_scope', organizer.id);
        const contractNumber = `FICT-${suffix.toUpperCase()}-001`;
        const contract = await prisma.organizerContract.findFirst({ where: { organizerId: organizer.id, contractNumber, version: 1 } });
        if (!contract) {
          await prisma.organizerContract.create({ data: {
            organizerId: organizer.id, contractNumber, version: 1, status: 'ACTIVE', commercialModel: 'INTERMEDIATION',
            termsSnapshot: { synthetic: true, description: 'Contrato fictício sem efeito jurídico' },
            contractDocumentKey: `fictitious://seed/organizer-${suffix}`, validFrom: new Date('2026-01-01T00:00:00Z'),
            signedAt: new Date('2026-01-01T00:00:00Z'), createdBy: approverId, isFictitious: true,
          } });
        }
      }
    }
    console.log(`Seed applied: ${permissionCatalog.length} permissions, ${roleDefinitions.length} roles, ${profileTypes.length} profiles.`);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  seedDatabase().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
