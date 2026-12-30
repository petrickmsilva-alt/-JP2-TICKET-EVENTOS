import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthGuard, classifyHomologacaoRoute } from './auth.guard';
import type { AuthService } from './auth.service';
import type { Principal } from './principal';

const originalHomologacaoMode = process.env.HOMOLOGACAO_MODE;
afterEach(() => {
  if (originalHomologacaoMode === undefined) delete process.env.HOMOLOGACAO_MODE;
  else process.env.HOMOLOGACAO_MODE = originalHomologacaoMode;
  vi.restoreAllMocks();
});

function context(method: string, path: string, token?: string): ExecutionContext {
  const request = { method, path, cookies: token ? { jp2_session: token } : {} };
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function guard(isPublic: boolean, principal?: Principal) {
  const auth = { resolvePrincipal: vi.fn().mockResolvedValue(principal) } as unknown as AuthService;
  const reflector = { getAllAndOverride: () => isPublic } as unknown as Reflector;
  return { instance: new AuthGuard(auth, reflector), auth };
}

const masterRole = { code: 'master_global', profileType: 'MASTER_ADMIN', scope: 'GLOBAL', organizerId: null };
const principal = (verified: boolean, email = 'master@masterplay.local', roles: unknown[] = [masterRole]) => ({
  email, mfaVerifiedAt: verified ? new Date() : null,
  roles,
}) as unknown as Principal;

const privilegedPrincipal = (verified: boolean, overrides: Record<string, unknown> = {}) => ({
  email: 'socio@jp2.local', mfaVerifiedAt: verified ? new Date() : null, mustChangePassword: false,
  profileTypes: ['INTERNAL_OPERATOR'], roles: [], ...overrides,
}) as unknown as Principal;

describe('homologação access guard', () => {
  it('classifies health and login as public but homologação data as protected', () => {
    expect(classifyHomologacaoRoute('GET', '/api/v1/health')).toBe('public');
    expect(classifyHomologacaoRoute('POST', '/api/v1/auth/login')).toBe('public');
    expect(classifyHomologacaoRoute('GET', '/api/v1/auth/session')).toBe('auth');
    expect(classifyHomologacaoRoute('GET', '/api/v1/public/events/evento-homologacao')).toBe('public');
    expect(classifyHomologacaoRoute('POST', '/api/v1/public/marketing/visits')).toBe('public');
  });

  it('keeps existing public routes unchanged outside homologação mode', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance, auth } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events/evento-homologacao'))).resolves.toBe(true);
    expect(auth.resolvePrincipal).not.toHaveBeenCalled();
  });

  it('leaves health and login public in homologação mode', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/health'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/login'))).resolves.toBe(true);
  });

  it('keeps public storefront reads public in homologação mode', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance, auth } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events/evento-homologacao'))).resolves.toBe(true);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events'))).resolves.toBe(true);
    expect(auth.resolvePrincipal).not.toHaveBeenCalled();
  });

  it('requires verified MFA for homologação data but not for auth flows', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const pending = guard(false, principal(false));
    await expect(pending.instance.canActivate(context('GET', '/api/v1/events', 'token'))).rejects.toMatchObject({
      code: 'MFA_REQUIRED',
    });
    const authFlow = guard(false, principal(false));
    await expect(authFlow.instance.canActivate(context('GET', '/api/v1/auth/session', 'token'))).resolves.toBe(true);
  });

  it('allows protected homologação reads after verified MFA', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, principal(true));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).resolves.toBe(true);
  });

  it('rejects a pre-existing session for any non-MASTER identity', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, principal(true, 'docs-master@jp2.local', [
      { code: 'operator_global', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null },
    ]));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_INVALID',
    });
  });

  it('rejects every data mutation in homologação mode, including audited document downloads', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, principal(true));
    for (const [method, path] of [
      ['POST', '/api/v1/organizers'],
      ['PATCH', '/api/v1/events/00000000-0000-0000-0000-000000000000'],
      ['POST', '/api/v1/organizer-documents/00000000-0000-0000-0000-000000000000/review'],
      ['POST', '/api/v1/document-requirements'],
      ['GET', '/api/v1/event-documents/00000000-0000-0000-0000-000000000000/download'],
    ] as const) {
      await expect(instance.canActivate(context(method, path, 'token'))).rejects.toMatchObject({
        status: 503,
        code: 'REAL_WORKFLOW_LOCKED',
      });
    }
  });

  it('keeps MFA enrollment and session rotation available in homologação mode', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, principal(false));
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/enroll', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/session/refresh', 'token'))).resolves.toBe(true);
  });
});

describe('forced initial password change', () => {
  const forcedPrincipal = (verified = false) => ({
    email: 'master@masterplay.local', mfaVerifiedAt: verified ? new Date() : null, mustChangePassword: true,
    roles: [masterRole],
  }) as unknown as Principal;
  const unlockedPrincipal = (verified = true) => ({
    email: 'master@masterplay.local', mfaVerifiedAt: verified ? new Date() : null, mustChangePassword: false,
    roles: [masterRole],
  }) as unknown as Principal;

  it('blocks every protected route until the initial password is changed', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance } = guard(false, forcedPrincipal(false));
    for (const [method, path] of [
      ['GET', '/api/v1/events'],
      ['GET', '/api/v1/organizers'],
      ['POST', '/api/v1/events'],
      ['GET', '/api/v1/audit'],
      ['POST', '/api/v1/coupons'],
      ['GET', '/api/v1/public/marketplace'], // auth-class, but still blocked by the forced gate
    ] as const) {
      await expect(instance.canActivate(context(method, path, 'token'))).rejects.toMatchObject({
        status: 403, code: 'PASSWORD_CHANGE_REQUIRED',
      });
    }
  });

  it('allows only the forced-change allowlist while mustChangePassword is set', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance } = guard(false, forcedPrincipal(false));
    await expect(instance.canActivate(context('GET', '/api/v1/auth/session', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/password', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/logout', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/session/refresh', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/enroll', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/confirm', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/verify', 'token'))).resolves.toBe(true);
  });

  it('blocks protected routes in homologação mode while mustChangePassword is set', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, forcedPrincipal(true));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).rejects.toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await expect(instance.canActivate(context('GET', '/api/v1/auth/session', 'token'))).resolves.toBe(true);
  });

  it('does not impose the forced gate once the password has been changed', async () => {
    process.env.HOMOLOGACAO_MODE = 'false';
    const { instance } = guard(false, unlockedPrincipal(true));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).resolves.toBe(true);
  });
});


describe('server-side MFA gate for privileged profiles', () => {
  it('blocks admin routes for a privileged principal without verified MFA', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance, auth } = guard(false, privilegedPrincipal(false));
    for (const [method, path] of [
      ['GET', '/api/v1/events'],
      ['GET', '/api/v1/team/invites'],
      ['POST', '/api/v1/team/invites'],
      ['GET', '/api/v1/team/members'],
      ['GET', '/api/v1/organizers'],
      ['POST', '/api/v1/coupons'],
    ] as const) {
      await expect(instance.canActivate(context(method, path, 'token'))).rejects.toMatchObject({
        status: 403, code: 'MFA_REQUIRED',
      });
    }
    expect(auth.resolvePrincipal).toHaveBeenCalled();
  });

  it('allows only the session bootstrap and MFA flow while verification is pending', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance } = guard(false, privilegedPrincipal(false));
    await expect(instance.canActivate(context('GET', '/api/v1/auth/session', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/session/refresh', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/logout', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/enroll', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/confirm', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/verify', 'token'))).resolves.toBe(true);
  });

  it('activates admin routes after MFA verification', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const { instance } = guard(false, privilegedPrincipal(true));
    await expect(instance.canActivate(context('GET', '/api/v1/team/members', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).resolves.toBe(true);
  });

  it('does not impose the MFA gate on non-privileged profiles', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const buyer = { email: 'buyer@jp2.local', mfaVerifiedAt: null, mustChangePassword: false, profileTypes: ['BUYER'] } as Principal;
    const { instance } = guard(false, buyer);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events', 'token'))).resolves.toBe(true);
  });

  it('never exempts the Diretor (MASTER_ADMIN) from the gate', async () => {
    delete process.env.HOMOLOGACAO_MODE;
    const director = {
      email: 'director@jp2.local', mfaVerifiedAt: null, mustChangePassword: false,
      profileTypes: ['MASTER_ADMIN'],
    } as Principal;
    const { instance } = guard(false, director);
    await expect(instance.canActivate(context('GET', '/api/v1/team/members', 'token'))).rejects.toMatchObject({
      status: 403, code: 'MFA_REQUIRED',
    });
  });

  it('still blocks protected routes in homologação mode without verified MFA (unchanged)', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, privilegedPrincipal(false, {
      email: 'master@masterplay.local', profileTypes: ['MASTER_ADMIN'], roles: [masterRole],
    }));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).rejects.toMatchObject({
      status: 403, code: 'MFA_REQUIRED',
    });
  });
});

describe('team accept route in homologação mode', () => {
  it('classifies POST /team/accept as public in homologação mode', () => {
    expect(classifyHomologacaoRoute('POST', '/api/v1/team/accept')).toBe('public');
  });

  it('keeps every other team route protected in homologação mode', () => {
    expect(classifyHomologacaoRoute('GET', '/api/v1/team/invites')).toBe('protected');
    expect(classifyHomologacaoRoute('POST', '/api/v1/team/invites')).toBe('protected');
    expect(classifyHomologacaoRoute('GET', '/api/v1/team/members')).toBe('protected');
    expect(classifyHomologacaoRoute('POST', '/api/v1/team/members/00000000-0000-0000-0000-000000000000/suspend')).toBe('protected');
  });

  it('lets an unauthenticated sócio reach the accept endpoint in homologação mode', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance, auth } = guard(true);
    await expect(instance.canActivate(context('POST', '/api/v1/team/accept'))).resolves.toBe(true);
    expect(auth.resolvePrincipal).not.toHaveBeenCalled();
  });

  it('still blocks the public accept route when it is not public-decorated', async () => {
    process.env.HOMOLOGACAO_MODE = 'true';
    const { instance } = guard(false, { email: 'nobody@jp2.local', mfaVerifiedAt: null, profileTypes: ['INTERNAL_OPERATOR'], roles: [] } as unknown as Principal);
    await expect(instance.canActivate(context('POST', '/api/v1/team/accept', 'token'))).rejects.toMatchObject({
      status: 401, code: 'SESSION_INVALID',
    });
  });
});
