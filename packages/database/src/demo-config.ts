/** Public, non-secret identifiers shared by demo preflight, seed and API guards. */
export const demoEmail = 'master@jp2.local';
export const demoEventSlug = 'festival-ficticio-jp2-2027';
export const demoMasterName = 'Master Demonstração Fictícia';
export const demoOrganizerName = 'JP2 Demonstração Fictícia Ltda.';
export const demoEventTitle = 'Festival Fictício JP2 2027';
export const demoSyntheticUsers = [
  { email: 'operator@jp2.local', fullName: 'Operador Sintético da Demo' },
  { email: 'approver@jp2.local', fullName: 'Aprovador Sintético da Demo' },
  { email: 'publisher@jp2.local', fullName: 'Publicador Sintético da Demo' },
] as const;
export const demoExpectedUsers = [
  { email: demoEmail, fullName: demoMasterName },
  ...demoSyntheticUsers,
] as const;
