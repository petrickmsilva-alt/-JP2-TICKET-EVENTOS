/**
 * Public, non-secret identifiers shared by homologação preflight, seed and API guards.
 *
 * The director identity — the only identity the homologação allows — is
 * configured exclusively through environment variables
 * (HOMOLOGACAO_MASTER_EMAIL / HOMOLOGACAO_MASTER_NAME). The repository
 * deliberately carries only the non-real JP2 development placeholder below;
 * the real, official identity is never committed, logged or documented here.
 */
export const homologacaoEventSlug = 'festival-masterplay-2027';
export const homologacaoOrganizerName = 'JP2 BUSINESS Holdings';
export const homologacaoEventTitle = 'Festival Masterplay 2027';

/** Development/test fallback identity. Never a real person — retired on first deploy. */
export const legacyHomologacaoMasterEmail = 'master@masterplay.local';
export const legacyHomologacaoMasterName = 'Master da Homologação';

export const homologacaoSyntheticUsers = [
  { email: 'operator@masterplay.local', fullName: 'Operador da Homologação' },
  { email: 'approver@masterplay.local', fullName: 'Aprovador da Homologação' },
  { email: 'publisher@masterplay.local', fullName: 'Publicador da Homologação' },
] as const;

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function homologacaoMasterEmail(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_EMAIL?.trim().toLowerCase();
  if (!raw) return legacyHomologacaoMasterEmail;
  if (raw.length > 254 || !emailPattern.test(raw)) {
    throw new Error('HOMOLOGACAO_MASTER_EMAIL must be a valid email address');
  }
  return raw;
}

export function homologacaoMasterName(): string {
  const raw = process.env.HOMOLOGACAO_MASTER_NAME?.trim();
  if (!raw) return legacyHomologacaoMasterName;
  if (raw.length > 200) {
    throw new Error('HOMOLOGACAO_MASTER_NAME must contain at most 200 characters');
  }
  return raw;
}

export function homologacaoExpectedUsers(): Array<{ email: string; fullName: string }> {
  return [
    { email: homologacaoMasterEmail(), fullName: homologacaoMasterName() },
    ...homologacaoSyntheticUsers,
  ];
}
