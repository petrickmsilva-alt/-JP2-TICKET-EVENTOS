import { TEAM_PROFILES, type ProfileType, type RoleScope } from '@jp2/permissions';

export interface RoleDefinition {
  code: string;
  name: string;
  profileType: ProfileType;
  scope: RoleScope;
  /** Explicit grants for a technical role. Undefined uses the profile's A/S baseline. */
  permissionCodes?: readonly string[];
}

const baseRoleDefinitions: readonly RoleDefinition[] = [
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
    code: 'contract_manager', name: 'Gestor de contratos', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL',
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

/**
 * Pre-provisioned roles for every sócio accepted through the team module.
 * The role list is derived from the SAME catalog the API and contracts use —
 * no hand-maintained copies — so an invite can never grant a profile whose
 * role does not exist before acceptance.
 */
export const teamRoleDefinitions: readonly RoleDefinition[] = TEAM_PROFILES.map((profile) => ({
  code: `TEAM_${profile.code}`,
  name: profile.name,
  profileType: 'INTERNAL_OPERATOR',
  scope: 'GLOBAL',
  permissionCodes: profile.permissionCodes,
}));

export const roleDefinitions: readonly RoleDefinition[] = [...baseRoleDefinitions, ...teamRoleDefinitions];

export const seedCategories = [
  ['GENERAL', 'Eventos em geral', null],
  ['ESPORTES', 'Esportes e corridas', 'sport'],
  ['SHOWS', 'Shows e festivais', 'show'],
  ['CONGRESSOS', 'Congressos e cursos', 'congress'],
  ['EXPERIENCIAS', 'Feiras e experiências', 'experience'],
] as const;
