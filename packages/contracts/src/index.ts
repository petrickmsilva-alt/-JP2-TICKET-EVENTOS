export * from './auth';
export * from './organizers';
export * from './events';
export * from './documents';
export * from './commerce';
export * from './checkin';
export * from './coupons';
export * from './finance';
export * from './marketplace';
export * from './marketing';
export * from './onboarding';
export * from './kyc';
export * from './crm';
export * from './team';

export interface ApiProblem {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  correlationId: string;
  issues?: Array<{ path: string; message: string }>;
}

export interface SessionUser {
  id: string;
  email: string;
  fullName: string;
  profileTypes: string[];
  organizerIds: string[];
  mfaEnabled: boolean;
  mfaVerified: boolean;
}
