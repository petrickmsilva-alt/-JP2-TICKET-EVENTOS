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
  return { correlationId: 'corr-test', principal: p, ip: '127.0.0.1', userAgent: null };
}

describe('TeamService', () => {
  const tx = {
    teamInvite: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    role: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    rolePermission: { create: vi.fn() },
    userRole: { create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    permission: { findMany: vi.fn() },
    session: { updateMany: vi.fn() },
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
    vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid-0000-0000-0000-000000000000' });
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
    tx.teamInvite.findUnique.mockResolvedValue(null);
    tx.teamInvite.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: data.id, email: data.email, profile: data.profile, status: data.status,
      expiresAt: data.expiresAt, createdAt: new Date(), acceptedAt: null, revokedAt: null, invitedById: data.invitedById,
    }));
    const result = await service.createInvite(context(), { email: 'socio@test.local', profile: 'CONSULTA' });
    expect(typeof result.token).toBe('string');
    expect(result.token).toMatch(/^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    expect(result.invite).not.toHaveProperty('token');
    expect(result.invite).not.toHaveProperty('tokenHash');
  });

  it('blocks acceptance with wrong or absent token', async () => {
    tx.teamInvite.findFirst.mockResolvedValue(null);
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `${'test-uuid-0000-0000-0000-000000000000'}.${'A'.repeat(43)}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('The invite is invalid or no longer exists');
  });

  it('rejects reusing an already-accepted invite', async () => {
    const invite = {
      id: 'test-uuid-0000-0000-0000-000000000000', email: 'socio@test.local', emailNormalized: 'socio@test.local',
      profile: 'CONSULTA', tokenHash: hashToken('A'.repeat(43)), status: 'ACCEPTED',
      expiresAt: new Date(Date.now() + 3600_000), invitedById: 'director-a', acceptedById: 'socio-a',
      acceptedAt: new Date(), revokedAt: null, createdAt: new Date(),
    };
    tx.teamInvite.findFirst.mockResolvedValue(invite);
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `${'test-uuid-0000-0000-0000-000000000000'}.${'A'.repeat(43)}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('already been accepted or revoked');
  });

  it('marks an expired pending invite as EXPIRED and refuses the token', async () => {
    const invite = {
      id: 'test-uuid-0000-0000-0000-000000000000', email: 'socio@test.local', emailNormalized: 'socio@test.local',
      profile: 'CONSULTA', tokenHash: hashToken('A'.repeat(43)), status: 'PENDING',
      expiresAt: new Date(Date.now() - 1000), invitedById: 'director-a', acceptedById: null,
      acceptedAt: null, revokedAt: null, createdAt: new Date(),
    };
    tx.teamInvite.findFirst.mockResolvedValue(invite);
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `${'test-uuid-0000-0000-0000-000000000000'}.${'A'.repeat(43)}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('This invite has expired');
    expect(tx.teamInvite.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: invite.id }, data: { status: 'EXPIRED' },
    }));
  });

  it('never grants access to an existing account', async () => {
    const invite = {
      id: 'test-uuid-0000-0000-0000-000000000000', email: 'socio@test.local', emailNormalized: 'socio@test.local',
      profile: 'CONSULTA', tokenHash: hashToken('A'.repeat(43)), status: 'PENDING',
      expiresAt: new Date(Date.now() + 3600_000), invitedById: 'director-a', acceptedById: null,
      acceptedAt: null, revokedAt: null, createdAt: new Date(),
    };
    tx.teamInvite.findFirst.mockResolvedValue(invite);
    tx.user.findUnique.mockResolvedValue({ id: 'existing-user' });
    await expect(service.acceptInvite(
      { ip: '127.0.0.1', correlationId: 'corr-accept' },
      { token: `${'test-uuid-0000-0000-0000-000000000000'}.${'A'.repeat(43)}`, fullName: 'Sócio', password: 'password-very-long-12345' },
    )).rejects.toThrow('account already exists');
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
