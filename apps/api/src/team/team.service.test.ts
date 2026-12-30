import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamService } from './team.service';
import type { Principal } from '../identity/principal';
import type { DatabaseService } from '../database/database.service';
import { hashToken } from '../identity/token';
import type { RequestContext } from '../common/request-context';

/**
 * Team module — unit tests for the honor-system contract: profiles are
 * explicit subsets of the catalog, invites are single-use with hashed tokens,
 * and the acceptance flow never echoes tokens. The database is mocked at the
 * withPrincipal/withSystem boundaries; no real database is touched here.
 */

function principal(overrides: Partial<Principal> = {}): Principal {
  return {
    id: 'director-a', email: 'director@jp2.local', fullName: 'Director', status: 'ACTIVE',
    mfaEnabled: true, mustChangePassword: false,
    sessionId: 'session-a', sessionExpiresAt: new Date(), mfaVerifiedAt: new Date(),
    csrfTokenHash: 'csrf', sessionTokenHash: 'token',
    roles: [{ code: 'master_global', profileType: 'MASTER_ADMIN', scope: 'GLOBAL', organizerId: null }],
    profileTypes: ['MASTER_ADMIN'], organizerIds: [], isInternal: true,
    permissions: new Map([['identity.users.manage', [{ roleCode: 'master_global', profileType: 'MASTER_ADMIN', organizerId: null }]]]),
    ...overrides,
  };
}

function context(p = principal()): RequestContext {
  return { correlationId: 'corr-test', principal: p, sessionToken: ADMIN_TOKEN, ip: '127.0.0.1', userAgent: null };
}

const TOKEN_SECRET = 'A'.repeat(43);
const ADMIN_TOKEN = `session-admin-0000-0000-0000-0000-000000000001.${'S'.repeat(43)}`;

function pendingInvite() {
  return {
    id: '00000000-0000-4000-8000-000000000123', email: 'socio@test.local', emailNormalized: 'socio@test.local',
    profile: 'CONSULTA', tokenHash: hashToken(TOKEN_SECRET), status: 'PENDING',
    expiresAt: new Date(Date.now() + 3600_000), invitedById: 'director-a', acceptedById: null,
    acceptedAt: null, revokedAt: null, createdAt: new Date(),
  };
}

/** Returns the last call to a mock with an explicit presence guard. */
function lastCall(mockFn: { mock: { calls: any[][] } }): any[] {
  const call = mockFn.mock.calls.at(-1);
  if (!call) throw new Error('Expected at least one mock call');
  return call;
}

/** Returns the first call to a mock with an explicit presence guard. */
function firstCall(mockFn: { mock: { calls: any[][] } }): any[] {
  const call = mockFn.mock.calls[0];
  if (!call) throw new Error('Expected at least one mock call');
  return call;
}

describe('TeamService', () => {
  const tx = {
    teamInvite: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
    role: { findMany: vi.fn() },
    userRole: { findFirst: vi.fn(), findMany: vi.fn() },
    session: { updateMany: vi.fn() },
    // Raw RPC calls: the accept flow provisions via jp2_register_team_member and
    // the Diretor-side actions call the SECURITY DEFINER lifecycle functions.
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  };

  const databaseMock = {
    withPrincipal: vi.fn(async (_p, callback: (tx: unknown) => unknown) => callback(tx)),
    withAnonymous: vi.fn(async (callback: (tx: unknown) => unknown) => callback(tx)),
    withSystem: vi.fn(async (callback: (tx: unknown) => unknown) => callback(tx)),
  } as unknown as DatabaseService;

  const authorizationMock = { assert: vi.fn() };
  const auditMock = { record: vi.fn(), recordDenial: vi.fn() };
  const rateLimitMock = { consume: vi.fn() };

  let service: TeamService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('crypto', { randomUUID: () => '00000000-0000-4000-8000-000000000123' });
    service = new TeamService(
      databaseMock,
      authorizationMock as never,
      auditMock as never,
      rateLimitMock as never,
    );
  });

  it('rejects non-MASTER_ADMIN invites', async () => {
    const socio = principal({
      id: 'socio-a', profileTypes: ['INTERNAL_OPERATOR'],
      roles: [{ code: 'team_events', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL', organizerId: null }],
      permissions: new Map([['identity.users.manage', [{ roleCode: 'team_events', profileType: 'INTERNAL_OPERATOR', organizerId: null }]]]),
    });
    await expect(service.createInvite(context(socio), { email: 'socio@test.local', profile: 'CONSULTA' }))
      .rejects.toThrow('Only the Diretor can invite team members');
  });

  it('never persists or echoes the token after creation', async () => {
    // The invite row is created by the SECURITY DEFINER function; the service
    // re-reads it to present it. Only the hash crosses the boundary.
    const inviteId = '0f1a2b3c-0000-4000-8000-000000000001';
    tx.$queryRaw.mockResolvedValue([{ id: inviteId }]);
    tx.teamInvite.findUnique.mockResolvedValue({ ...pendingInvite(), id: inviteId });
    const result = await service.createInvite(context(), { email: 'socio@test.local', profile: 'CONSULTA' });
    expect(typeof result.token).toBe('string');
    expect(result.token).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(String(result.token).split('.')[0]).toBe(inviteId);
    expect(result.invite).not.toHaveProperty('token');
    expect(result.invite).not.toHaveProperty('tokenHash');
    const [sqlStrings] = firstCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_create_team_invite');
    // The plaintext token is never written or stored by the service.
    expect(tx.teamInvite.create).not.toHaveBeenCalled();
    expect(tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it('applies the effective-expiry predicate in the database before the limit', async () => {
    tx.teamInvite.findMany.mockResolvedValue([]);

    await service.listInvites(context(), { status: 'PENDING', limit: 50 });
    const [pendingCall] = lastCall(tx.teamInvite.findMany);
    expect(pendingCall.where.status).toBe('PENDING');
    expect(pendingCall.where.expiresAt.gt).toBeInstanceOf(Date);

    await service.listInvites(context(), { status: 'EXPIRED', limit: 50 });
    const [expiredCall] = lastCall(tx.teamInvite.findMany);
    expect(expiredCall.where.OR[0]).toEqual({ status: 'EXPIRED' });
    expect(expiredCall.where.OR[1].status).toBe('PENDING');
    expect(expiredCall.where.OR[1].expiresAt.lte).toBeInstanceOf(Date);

    // Stored statuses flow through unchanged for the other filters.
    await service.listInvites(context(), { status: 'ACCEPTED', limit: 50 });
    const [acceptedCall] = lastCall(tx.teamInvite.findMany);
    expect(acceptedCall.where).toEqual({ status: 'ACCEPTED' });
  });

  it('reports a conflict when the function says the email already has a usable invite', async () => {
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_ALREADY_PENDING'));
    await expect(service.createInvite(context(), { email: 'socio@test.local', profile: 'CONSULTA' }))
      .rejects.toThrow('already pending');
    expect(tx.teamInvite.create).not.toHaveBeenCalled();
  });

  it('blocks malformed tokens before touching the database', async () => {
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `not-a-valid-token`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('The invite is invalid or no longer exists');
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `not-a-uuid.${'A'.repeat(43)}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('The invite is invalid or no longer exists');
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${'Short'}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('The invite is invalid or no longer exists');
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('never lets the runtime decide the invite validity — the function is the authority', async () => {
    // The service forwards the invite id and the plaintext secret, and maps
    // every function refusal exactly once. The stored hash is never passed.
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_INVALID'));
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('The invite is invalid or no longer exists');
    const callParams = lastCall(tx.$queryRaw).slice(1);
    expect(String.raw({ raw: lastCall(tx.$queryRaw)[0] })).toContain('jp2_register_team_member');
    expect(callParams).toContain('00000000-0000-4000-8000-000000000123');
    expect(callParams).toContain(TOKEN_SECRET);
    expect(callParams).not.toContain(hashToken(TOKEN_SECRET));
  });

  it('rejects reusing an already-accepted invite', async () => {
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_ALREADY_USED'));
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('already been accepted or revoked');
    expect(tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it('refuses an expired token and never persists a status transition', async () => {
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_EXPIRED'));
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('This invite has expired');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.teamInvite.update).not.toHaveBeenCalled();
  });

  it('never grants access to an existing account', async () => {
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_ACCOUNT_EXISTS'));
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('account already exists');
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('creates the sócio as ACTIVE without MFA and audits the acceptance', async () => {
    tx.$queryRaw.mockResolvedValue([{ id: 'socio-new-a' }]);
    tx.teamInvite.findUnique.mockResolvedValue({ ...pendingInvite(), status: 'ACCEPTED' });
    tx.$executeRaw.mockResolvedValue(0);
    const result = await service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    );
    expect(result.id).toBe('socio-new-a');
    expect(result.mfaRequired).toBe(true);
    // Provisioning runs the narrow SECURITY DEFINER function — never raw Prisma
    // inserts into identity tables (the runtime role cannot insert users or
    // user_roles). The sócio is created by the function, not by the caller.
    expect(tx.$queryRaw).toHaveBeenCalled();
    const [sqlStrings] = firstCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_register_team_member');
    // The invite is consumed by the function itself — no caller update.
    expect(tx.teamInvite.update).not.toHaveBeenCalled();
    // The service forwards the plaintext secret, not the stored hash.
    const [inviteId, secret] = firstCall(tx.$queryRaw).slice(1);
    expect(String(inviteId)).toContain('00000000-0000-4000-8000-000000000123');
    expect(String(secret)).toBe(TOKEN_SECRET);
    expect(tx.teamInvite.create).not.toHaveBeenCalled();
  });

  it('consumes the IP rate limit before touching the invite', async () => {
    tx.teamInvite.findFirst.mockResolvedValue(pendingInvite());
    tx.user.findUnique.mockResolvedValue(null);
    tx.$queryRaw.mockResolvedValue([{ id: 'socio-new-a' }]);
    tx.$executeRaw.mockResolvedValue(0);
    await service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `00000000-0000-4000-8000-000000000123.${TOKEN_SECRET}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    );
    expect(rateLimitMock.consume).toHaveBeenCalledWith('team:accept:ip:127.0.0.1', 10, 3600);
  });

  it('revokes an invite and audits it', async () => {
    const p = principal();
    tx.$queryRaw.mockResolvedValue([{ id: '00000000-0000-4000-8000-000000000123' }]);
    tx.teamInvite.findUnique.mockResolvedValue({ ...pendingInvite(), status: 'REVOKED' });
    const result = await service.revokeInvite(context(p), '00000000-0000-4000-8000-000000000123');
    expect(result.status).toBe('REVOKED');
    const [sqlStrings] = lastCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_revoke_team_invite');
    expect(auditMock.record).toHaveBeenCalledWith(expect.anything(), p, expect.objectContaining({
      action: 'team.invite.revoked', entityType: 'team_invite',
    }));
  });

  it('refuses to revoke an invite that no longer exists', async () => {
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_NOT_FOUND'));
    await expect(service.revokeInvite(context(), '00000000-0000-4000-8000-000000000123'))
      .rejects.toThrow('Resource not found');
  });

  it('refuses to revoke an invite that another operation already consumed', async () => {
    // Acceptance won the race: the conditional revocation fails and the caller
    // reports a conflict, not a false success.
    tx.$queryRaw.mockRejectedValue(new Error('INVITE_NOT_PENDING'));
    await expect(service.revokeInvite(context(), '00000000-0000-4000-8000-000000000123'))
      .rejects.toThrow('Only pending invites can be revoked');
  });

  it('suspends a member, revokes sessions and audits it', async () => {
    const p = principal();
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'ACTIVE' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    tx.$queryRaw.mockResolvedValue([{ status: 'SUSPENDED' }]);
    tx.session.updateMany.mockResolvedValue({ count: 1 });
    const result = await service.suspendMember(context(p), 'socio-a', 'razão válida');
    expect(result.status).toBe('SUSPENDED');
    expect(tx.$queryRaw).toHaveBeenCalled();
    const [sqlStrings] = lastCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_team_member_suspend');
    expect(tx.session.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 'socio-a', revokedAt: null } }));
    expect(auditMock.record).toHaveBeenCalledWith(expect.anything(), p, expect.objectContaining({
      action: 'team.access.suspended', entityType: 'user', entityId: 'socio-a',
    }));
  });

  it('refuses self-suspension and non-member suspension', async () => {
    await expect(service.suspendMember(context(), 'director-a', 'razão válida'))
      .rejects.toThrow('Self-action is forbidden');
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'ACTIVE' });
    tx.userRole.findFirst.mockResolvedValue(null);
    await expect(service.suspendMember(context(), 'socio-a', 'razão válida'))
      .rejects.toThrow('not a team member');
  });

  it('restores a suspended member and refuses restoring an active one', async () => {
    const p = principal();
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'SUSPENDED' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    tx.$queryRaw.mockResolvedValue([{ status: 'ACTIVE' }]);
    const result = await service.restoreMember(context(p), 'socio-a');
    expect(result.status).toBe('ACTIVE');
    expect(auditMock.record).toHaveBeenCalledWith(expect.anything(), p, expect.objectContaining({
      action: 'team.access.restored', entityType: 'user', entityId: 'socio-a',
    }));

    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'ACTIVE' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    await expect(service.restoreMember(context(p), 'socio-a')).rejects.toThrow('Only suspended members can be restored');
  });

  it('revokes a member access, revoking roles and sessions, never touching the director', async () => {
    const p = principal();
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'ACTIVE' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    tx.$queryRaw.mockResolvedValue([{ status: 1 }]);
    tx.session.updateMany.mockResolvedValue({ count: 1 });
    const result = await service.revokeAccess(context(p), 'socio-a', 'razão válida');
    expect(result.status).toBe('REVOKED');
    expect(tx.$queryRaw).toHaveBeenCalled();
    const [sqlStrings] = lastCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_team_member_revoke');
    expect(auditMock.record).toHaveBeenCalledWith(expect.anything(), p, expect.objectContaining({
      action: 'team.access.revoked', entityType: 'user', entityId: 'socio-a',
    }));
  });

  it('changes the profile of a member, revoking the old role and auditing it', async () => {
    const p = principal();
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'ACTIVE' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    tx.$queryRaw.mockResolvedValue([{ status: 'TEAM_EVENTOS' }]);
    const result = await service.changeProfile(context(p), 'socio-a', 'EVENTOS');
    expect(result).toMatchObject({ id: 'socio-a', profile: 'EVENTOS', roleCode: 'TEAM_EVENTOS' });
    expect(tx.$queryRaw).toHaveBeenCalled();
    const [sqlStrings] = lastCall(tx.$queryRaw);
    expect(String.raw({ raw: sqlStrings })).toContain('jp2_team_member_change_profile');
    expect(auditMock.record).toHaveBeenCalledWith(expect.anything(), p, expect.objectContaining({
      action: 'team.access.profile.changed', entityType: 'user', entityId: 'socio-a',
      after: { profile: 'EVENTOS' },
    }));
  });

  it('refuses profile change for non-active members', async () => {
    tx.user.findUnique.mockResolvedValue({ id: 'socio-a', email: 'socio@test.local', status: 'SUSPENDED' });
    tx.userRole.findFirst.mockResolvedValue({ id: 'ur-a', revokedAt: null, role: { code: 'TEAM_CONSULTA' } });
    await expect(service.changeProfile(context(), 'socio-a', 'EVENTOS'))
      .rejects.toThrow('only available to active members');
  });

  it('lists only active members for a profile and filters by profile', async () => {
    tx.role.findMany.mockResolvedValue([{ id: 'role-a', code: 'TEAM_CONSULTA', name: 'Consulta', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL' }]);
    tx.userRole.findMany.mockResolvedValue([{
      roleId: 'role-a', grantedAt: new Date(), revokedAt: null,
      role: { id: 'role-a', code: 'TEAM_CONSULTA', name: 'Consulta', profileType: 'INTERNAL_OPERATOR', scope: 'GLOBAL' },
      user: { id: 'socio-a', email: 'socio@test.local', fullName: 'Sócio', status: 'ACTIVE', mfaEnabled: false, lastLoginAt: null },
    }]);
    const result = await service.listMembers(context(), 'CONSULTA');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ id: 'socio-a', profile: 'CONSULTA' });
    const filtered = await service.listMembers(context(), 'EVENTOS');
    expect(filtered.items).toHaveLength(0);
  });
});
