/**
 * Team profiles — the explicit per-user permission sets a sócio can receive
 * via the Diretor's team module (Mission 7).
 *
 * Every profile is a SUBSET of the real @jp2/permissions catalog — no profile
 * grants master-admin semantics, and no profile is ever a superset of another
 * profile. The Diretor (MASTER_ADMIN) is intentionally NOT a team profile —
 * they keep the full master scope and are managed by the seed/homologação
 * provisioning, not by the team module.
 *
 * Kept in this package so the seed, the API and the database can all compose
 * exactly one canonical set.
 */
export const TEAM_PROFILES = [
  {
    code: 'OPERACIONAL',
    name: 'Administrador operacional',
    description: 'Eventos, organizadores e leitura operacional sem permissões de gestão financeira.',
    permissionCodes: [
      'events.read.internal', 'events.create', 'events.submit',
      'organizers.read', 'organizers.create',
      'catalog.read.internal',
      'reports.operational.read',
    ],
  },
  {
    code: 'FINANCEIRO',
    name: 'Financeiro',
    description: 'Leitura de conciliação, contas e histórico de repasse.',
    permissionCodes: [
      'finance.read.internal', 'finance.accounts.read',
      'finance.settlements.read', 'finance.ledger.read',
    ],
  },
  {
    code: 'EVENTOS',
    name: 'Eventos',
    description: 'Criação e submissão de eventos; sem aprovação/publicação (mantida para o Diretor).',
    permissionCodes: [
      'events.read.internal', 'events.create', 'events.submit',
      'events.update.configuration', 'catalog.read.internal',
    ],
  },
  {
    code: 'ORGANIZADORES',
    name: 'Organizadores',
    description: 'Cadastro e validação de organizadores — sem aprovação/contratos.',
    permissionCodes: [
      'organizers.read', 'organizers.create', 'organizers.validate',
      'organizers.onboarding.read', 'catalog.read.internal',
    ],
  },
  {
    code: 'MARKETING_CRM',
    name: 'Marketing e CRM',
    description: 'Campanhas e CRM — leitura e gestão de campanhas; sem permissões financeiras.',
    permissionCodes: [
      'marketing.campaigns.read', 'marketing.campaigns.manage',
      'crm.campaigns.read', 'crm.campaigns.manage', 'crm.buyers.read',
      'crm.segments.read', 'crm.analytics.read', 'crm.automations.read',
    ],
  },
  {
    code: 'CONSULTA',
    name: 'Consulta',
    description: 'Leitura somente — sem nenhuma escrita em qualquer módulo.',
    permissionCodes: [
      'events.read.internal', 'organizers.read', 'catalog.read.internal',
      'finance.read.internal', 'finance.settlements.read',
      'marketing.campaigns.read', 'crm.analytics.read',
      'audit.read', 'reports.operational.read',
    ],
  },
] as const;

export type TeamProfileCode = (typeof TEAM_PROFILES)[number]['code'];

const profilesByCode = new Map(TEAM_PROFILES.map((profile) => [profile.code, profile]));

export function teamProfileByCode(code: string): (typeof TEAM_PROFILES)[number] | undefined {
  return profilesByCode.get(code as TeamProfileCode);
}

export function teamProfileCodes(): string[] {
  return TEAM_PROFILES.map((profile) => profile.code);
}

/** Stable role code for an accepted sócio — used by revocation/suspension/listing. */
export function teamRoleCodeFor(profile: string): string {
  const profileDef = teamProfileByCode(profile);
  if (!profileDef) throw new Error(`Unknown team profile: ${profile}`);
  return `TEAM_${profileDef.code}`;
}
