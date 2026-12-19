import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthGuard, classifyDemoRoute } from './auth.guard';
import type { AuthService } from './auth.service';
import type { Principal } from './principal';

const originalDemoMode = process.env.DEMO_MODE;
afterEach(() => {
  if (originalDemoMode === undefined) delete process.env.DEMO_MODE;
  else process.env.DEMO_MODE = originalDemoMode;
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

const principal = (verified: boolean, email = 'master@jp2.local') => ({
  email, mfaVerifiedAt: verified ? new Date() : null,
}) as Principal;

describe('demo access guard', () => {
  it('classifies health and login as public but demo data as protected', () => {
    expect(classifyDemoRoute('GET', '/api/v1/health')).toBe('public');
    expect(classifyDemoRoute('POST', '/api/v1/auth/login')).toBe('public');
    expect(classifyDemoRoute('GET', '/api/v1/auth/session')).toBe('auth');
    expect(classifyDemoRoute('GET', '/api/v1/public/events/demo')).toBe('protected');
  });

  it('keeps existing public routes unchanged outside demo mode', async () => {
    delete process.env.DEMO_MODE;
    const { instance, auth } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events/demo'))).resolves.toBe(true);
    expect(auth.resolvePrincipal).not.toHaveBeenCalled();
  });

  it('leaves health and login public in demo mode', async () => {
    process.env.DEMO_MODE = 'true';
    const { instance } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/health'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/login'))).resolves.toBe(true);
  });

  it('requires a session for a normally public event in demo mode', async () => {
    process.env.DEMO_MODE = 'true';
    const { instance } = guard(true);
    await expect(instance.canActivate(context('GET', '/api/v1/public/events/demo'))).rejects.toMatchObject({
      code: 'SESSION_REQUIRED',
    });
  });

  it('requires verified MFA for demo data but not for auth flows', async () => {
    process.env.DEMO_MODE = 'true';
    const pending = guard(true, principal(false));
    await expect(pending.instance.canActivate(context('GET', '/api/v1/public/events/demo', 'token'))).rejects.toMatchObject({
      code: 'MFA_REQUIRED',
    });
    const authFlow = guard(false, principal(false));
    await expect(authFlow.instance.canActivate(context('GET', '/api/v1/auth/session', 'token'))).resolves.toBe(true);
  });

  it('allows protected demo reads after verified MFA', async () => {
    process.env.DEMO_MODE = 'true';
    const { instance } = guard(true, principal(true));
    await expect(instance.canActivate(context('GET', '/api/v1/public/events/demo', 'token'))).resolves.toBe(true);
  });

  it('rejects a pre-existing session for any non-demo identity', async () => {
    process.env.DEMO_MODE = 'true';
    const { instance } = guard(false, principal(true, 'docs-master@jp2.local'));
    await expect(instance.canActivate(context('GET', '/api/v1/events', 'token'))).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_INVALID',
    });
  });

  it('rejects every data mutation in demo mode, including audited document downloads', async () => {
    process.env.DEMO_MODE = 'true';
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

  it('keeps MFA enrollment and session rotation available in demo mode', async () => {
    process.env.DEMO_MODE = 'true';
    const { instance } = guard(false, principal(false));
    await expect(instance.canActivate(context('POST', '/api/v1/auth/mfa/enroll', 'token'))).resolves.toBe(true);
    await expect(instance.canActivate(context('POST', '/api/v1/auth/session/refresh', 'token'))).resolves.toBe(true);
  });
});
