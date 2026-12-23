/** Public, non-secret identifiers shared by homologação preflight, seed and API guards. */
export const homologacaoEmail = 'master@masterplay.local';
export const homologacaoEventSlug = 'festival-masterplay-2027';
export const homologacaoMasterName = 'Master da Homologação';
export const homologacaoOrganizerName = 'JP2 BUSINESS Holdings';
export const homologacaoEventTitle = 'Festival Masterplay 2027';
export const homologacaoSyntheticUsers = [
  { email: 'operator@masterplay.local', fullName: 'Operador da Homologação' },
  { email: 'approver@masterplay.local', fullName: 'Aprovador da Homologação' },
  { email: 'publisher@masterplay.local', fullName: 'Publicador da Homologação' },
] as const;
export const homologacaoExpectedUsers = [
  { email: homologacaoEmail, fullName: homologacaoMasterName },
  ...homologacaoSyntheticUsers,
] as const;
