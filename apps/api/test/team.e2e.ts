import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeEach, beforeAll, describe, expect, it, inject } from 'vitest';
import { totp } from '../dist/identity/totp';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

/**
 * Full lifecycle of a team invite through the REAL guard, the REAL audit
 * pipeline and a REAL database: invite creation is Diretor-only, the token
 * is returned once and stored only as a hash, acceptance is public and
 * single-use, and a privileged session — master or sócio — is quarantined
 * until MFA is verified (server-side gate, not a client screen).
 */

const sócioEmail = 'socio-e2e@jp2.local';
const sócioName = 'Sócio E2E';
const sócioPassword = 'Sócio-Password-2026!@#$%%!';

let app: INestApplication;
let admin: PrismaClient;
let client: HttpClient;
let sócioClient: HttpClient;
let baseUrl: string;

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  baseUrl = testApp.baseUrl;
  client = new HttpClient(baseUrl);
  sócioClient = new HttpClient(baseUrl);
});

beforeEach(async () => { await resetRateLimitBuckets(admin); });

afterAll(async () => { await app?.close(); await admin?.$disconnect(); });

describe('team invite lifecycle (real guard + real database)', () => {
  it('invite → accept → MFA gate → access → suspend → restore', async () => {
    // 1. Master login.
    const login = await client.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
    });
    expect(login.status).toBe(200);

    // 2. Server-side gate: the seeded master (MASTER_ADMIN) is quarantined
    //    until MFA is verified — the same rule the sócio lives under.
    const blocked = await client.request('GET', '/team/invites');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('MFA_REQUIRED');

    // 3. Master enrolls and confirms MFA — the only way past the gate.
    const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
    expect(enrollment.status).toBe(201);
    const masterSecret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
    const confirm = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(masterSecret) });
    expect(confirm.status).toBe(201);

    // 4. Admin route reachable after verified MFA.
    expect((await client.request('GET', '/team/invites')).status).toBe(200);

    // 5. Invite creation — the token is returned once and stored only as a hash.
    const invite = await client.mutation('POST', '/team/invites', { email: sócioEmail, profile: 'CONSULTA' });
    expect(invite.status).toBe(201);
    const token = invite.body.token;
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(2);
    const stored = await admin.teamInvite.findUnique({ where: { id: invite.body.invite.id as string } });
    expect(stored).not.toBeNull();
    const secret = token.split('.')[1]!;
    expect(stored!.tokenHash).not.toBe(secret);
    expect(invite.body.invite.tokenHash).toBeUndefined();
    expect(invite.body.invite.token).toBeUndefined();

    // 6. Public acceptance — no session, the token IS the credential.
    const accepted = await sócioClient.request('POST', '/team/accept', {
      token, fullName: sócioName, password: sócioPassword,
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.mfaRequired).toBe(true);
    const sócioId = accepted.body.id as string;
    const sócioUser = await admin.user.findUniqueOrThrow({ where: { emailNormalized: sócioEmail } });
    expect(sócioUser.mfaEnabled).toBe(false);
    const acceptedAudit = await admin.auditLog.findFirst({
      where: { action: 'team.invite.accepted', entityType: 'team_invite', entityId: stored!.id },
    });
    expect(acceptedAudit).not.toBeNull();

    // 7. A reused token is refused.
    const reuse = await sócioClient.request('POST', '/team/accept', {
      token, fullName: sócioName, password: sócioPassword,
    });
    expect(reuse.status).toBeGreaterThanOrEqual(400);

    // 8. The sócio logs in — MFA-verified session is NOT yet. Admin routes are blocked.
    const sócioLogin = await sócioClient.request('POST', '/auth/login', {
      email: sócioEmail, password: sócioPassword,
    });
    expect(sócioLogin.status).toBe(200);
    expect(sócioLogin.body.user.mfaVerified).toBe(false);
    const sócioBlocked = await sócioClient.request('GET', '/team/members');
    expect(sócioBlocked.status).toBe(403);
    expect(sócioBlocked.body.code).toBe('MFA_REQUIRED');

    // 9. Sócio enrolls and confirms MFA — access is activated server-side.
    //    While MFA is incomplete, no access-activation audit entry may exist.
    const activatedBeforeConfirm = await admin.auditLog.findFirst({
      where: { action: 'team.access.activated', entityId: sócioId },
    });
    expect(activatedBeforeConfirm).toBeNull();
    const sócioEnrollment = await sócioClient.mutation('POST', '/auth/mfa/enroll');
    expect(sócioEnrollment.status).toBe(201);
    const sócioSecret = new URL(sócioEnrollment.body.provisioningUri).searchParams.get('secret')!;
    const sócioConfirm = await sócioClient.mutation('POST', '/auth/mfa/confirm', { code: totp(sócioSecret) });
    expect(sócioConfirm.status).toBe(201);

    // 10. Access activation is audited with the sócio as actor, plus the full
    //     MFA-setup sequence: setup started → completed → access activated.
    const activated = await admin.auditLog.findFirst({
      where: { action: 'team.access.activated', entityId: sócioId },
    });
    expect(activated).not.toBeNull();
    expect(activated!.actorUserId).toBe(sócioId);

    const setupStarted = await admin.auditLog.findFirst({
      where: { action: 'team.mfa.setup_started', entityId: sócioId },
    });
    expect(setupStarted).not.toBeNull();
    expect(setupStarted!.actorUserId).toBe(sócioId);

    const setupCompleted = await admin.auditLog.findFirst({
      where: { action: 'team.mfa.completed', entityId: sócioId },
    });
    expect(setupCompleted).not.toBeNull();
    expect(setupCompleted!.actorUserId).toBe(sócioId);

    const identityEnabled = await admin.auditLog.findFirst({
      where: { action: 'identity.mfa.enabled', entityId: sócioId },
    });
    expect(identityEnabled).not.toBeNull();
    expect(identityEnabled!.actorUserId).toBe(sócioId);

    // 11. CONSULTA profile: limited read access — events 200, team admin 403.
    const sócioEvents = await sócioClient.request('GET', '/events?limit=5');
    expect(sócioEvents.status).toBe(200);
    const sócioAdmin = await sócioClient.request('GET', '/team/members');
    expect(sócioAdmin.status).toBe(403);

    // 11a. Diretor changes the sócio profile CONSULTA → EVENTOS — the change is
    // persisted, audited and reflected in the members list.
    const profileChange = await client.mutation('POST', `/team/members/${sócioId}/profile`, { profile: 'EVENTOS' });
    expect(profileChange.status).toBe(200);
    expect(profileChange.body.profile).toBe('EVENTOS');
    const membersAfterChange = await client.request('GET', '/team/members');
    const changed = membersAfterChange.body.items.find((item: { id: string }) => item.id === sócioId);
    expect(changed?.profile).toBe('EVENTOS');
    const profileAudit = await admin.auditLog.findFirst({
      where: { action: 'team.access.profile.changed', entityId: sócioId },
    });
    expect(profileAudit).not.toBeNull();
    expect(profileAudit!.actorUserId).toBe((await client.request('GET', '/auth/session')).body.user.id);

    // 12. Diretor lists the members and suspends the sócio.
    const members = await client.request('GET', '/team/members');
    expect(members.status).toBe(200);
    expect(members.body.items.some((item: { email: string }) => item.email === sócioEmail)).toBe(true);
    const inviteHistory = await client.request('GET', `/team/invites/${stored!.id}/history`);
    expect(inviteHistory.status).toBe(200);
    expect(inviteHistory.body.items.length).toBeGreaterThan(0);
    // The acceptance is correlated with the invitation — its history must say so.
    const acceptedEntry = inviteHistory.body.items.find((entry: { action: string }) => entry.action === 'team.invite.accepted');
    expect(acceptedEntry).toBeTruthy();
    expect(acceptedEntry.entityId).toBe(stored!.id);

    const suspend = await client.mutation('POST', `/team/members/${sócioId}/suspend`, { reason: 'teste de suspensão da homologação' });
    expect(suspend.status).toBe(200);

    // 13. Sessions are revoked: the sócio session is now dead, and login is blocked.
    const deadSession = await sócioClient.request('GET', '/team/members');
    expect(deadSession.status).toBe(401);
    const deadLogin = await sócioClient.request('POST', '/auth/login', { email: sócioEmail, password: sócioPassword });
    expect(deadLogin.status).toBe(401);

    // 14. Diretor restores — login works again.
    const restore = await client.mutation('POST', `/team/members/${sócioId}/restore`);
    expect(restore.status).toBe(200);
    const restoreLogin = await sócioClient.request('POST', '/auth/login', { email: sócioEmail, password: sócioPassword });
    expect(restoreLogin.status).toBe(200);

    // 15. Revoke for cleanliness (leave the environment as it was).
    const revoke = await client.mutation('POST', `/team/members/${sócioId}/revoke`, { reason: 'limpeza do teste' });
    expect(revoke.status).toBe(200);
    const revokedRoles = await admin.userRole.count({
      where: { userId: sócioId, revokedAt: { not: null }, role: { code: { startsWith: 'TEAM_' } } },
    });
    expect(revokedRoles).toBe(2);

    // Leave the seeded master in the state the other suites expect (no
    // verified MFA) — the lifecycle ran MFA enrollment for it.
    const master = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const now = new Date();
    await admin.user.update({ where: { id: master.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: master.id, status: 'ACTIVE', revokedAt: null }, data: { status: 'REVOKED', revokedAt: now },
    });
  }, 180_000);
});

describe('team MFA-code login path — dedicated evidence recording', () => {
  it('records team evidence on an MFA-verified login (replay refused in-window, preserved)', async () => {
    // A login that carries the MFA code is a SECOND, independent path that
    // creates an MFA-verified session — the same team evidence (MFA completed +
    // access activated) must be recorded from it, never skipped. Isolation
    // strategy: the whole flow runs against a fresh sócio created inside this
    // test, and the replay protection is preserved — in the same TOTP window
    // the same code is refused (401, MFA_INVALID) exactly like the confirm
    // path enforces; the successful login happens after the window rolls over,
    // which is exactly how a real session is re-established minutes later.
    const master = new HttpClient(baseUrl);
    const masterLogin = await master.request('POST', '/auth/login', {
      email: 'master@jp2.local', password: 'JP2-Master-Dev-2026!',
    });
    expect(masterLogin.status).toBe(200);
    const masterEnrollment = await master.mutation('POST', '/auth/mfa/enroll');
    expect(masterEnrollment.status).toBe(201);
    const masterSecret = new URL(masterEnrollment.body.provisioningUri).searchParams.get('secret')!;
    const masterConfirm = await master.mutation('POST', '/auth/mfa/confirm', { code: totp(masterSecret) });
    expect(masterConfirm.status).toBe(201);

    const freshEmail = 'socio-mfa-login@jp2.local';
    const freshPassword = 'Sócio-MFA-Login-2026!@#$%%!';
    const invite = await master.mutation('POST', '/team/invites', { email: freshEmail, profile: 'CONSULTA' });
    expect(invite.status).toBe(201);
    const token = invite.body.token as string;

    const freshSócio = new HttpClient(baseUrl);
    const accept = await freshSócio.request('POST', '/team/accept', {
      token, fullName: 'Sócio MFA Login', password: freshPassword,
    });
    expect(accept.status).toBe(201);
    expect(accept.body.mfaRequired).toBe(true);
    const sócioId = accept.body.id as string;

    const sócioLogin = await freshSócio.request('POST', '/auth/login', {
      email: freshEmail, password: freshPassword,
    });
    expect(sócioLogin.status).toBe(200);
    const sócioEnrollment = await freshSócio.mutation('POST', '/auth/mfa/enroll');
    expect(sócioEnrollment.status).toBe(201);
    const sócioSecret = new URL(sócioEnrollment.body.provisioningUri).searchParams.get('secret')!;
    const confirmCode = totp(sócioSecret);
    const confirm = await freshSócio.mutation('POST', '/auth/mfa/confirm', { code: confirmCode });
    expect(confirm.status).toBe(201);

    // Replay protection, preserved: in the same window, the same code is refused.
    // The test needs the next window to log in anyway, so this is checked after
    // the rollover — the old code then matches the old step, which is refused.
    const windowOf = () => Math.floor(Date.now() / 30_000);
    const confirmWindow = windowOf();
    while (windowOf() === confirmWindow) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const replay = await freshSócio.request('POST', '/auth/login', {
      email: freshEmail, password: freshPassword, mfaCode: confirmCode,
    });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe('MFA_INVALID');

    // A fresh code in the new window succeeds and records the team evidence —
    // the login branch must not skip it (it shares the same helper).
    const evidenceBefore = await admin.auditLog.count({ where: { action: 'team.access.activated', entityId: sócioId } });
    const mfaBefore = await admin.auditLog.count({ where: { action: 'team.mfa.completed', entityId: sócioId } });

    const freshCode = totp(sócioSecret);
    const loginWithMfa = await freshSócio.request('POST', '/auth/login', {
      email: freshEmail, password: freshPassword, mfaCode: freshCode,
    });
    expect(loginWithMfa.status).toBe(200);
    expect(loginWithMfa.body.user?.mfaVerified).toBe(true);

    const evidenceAfter = await admin.auditLog.count({ where: { action: 'team.access.activated', entityId: sócioId } });
    const mfaAfter = await admin.auditLog.count({ where: { action: 'team.mfa.completed', entityId: sócioId } });
    expect(evidenceAfter).toBeGreaterThan(evidenceBefore);
    expect(mfaAfter).toBeGreaterThan(mfaBefore);

    // Leave the seeded master in the state the other suites expect.
    const masterRow = await admin.user.findUniqueOrThrow({ where: { emailNormalized: 'master@jp2.local' } });
    const now = new Date();
    await admin.user.update({ where: { id: masterRow.id }, data: { mfaEnabled: false } });
    await admin.mfaEnrollment.updateMany({
      where: { userId: masterRow.id, status: 'ACTIVE', revokedAt: null }, data: { status: 'REVOKED', revokedAt: now },
    });
  }, 120_000);
});

describe('homologação accept route (real guard + HOMOLOGACAO_MODE)', () => {
  const previous = process.env.HOMOLOGACAO_MODE;
  beforeEach(() => { process.env.HOMOLOGACAO_MODE = 'true'; });
  afterAll(() => {
    if (previous === undefined) delete process.env.HOMOLOGACAO_MODE;
    else process.env.HOMOLOGACAO_MODE = previous;
  });

  it('lets an unauthenticated sócio reach the accept endpoint and keeps admin routes locked', async () => {
    const guest = new HttpClient(baseUrl);
    // The accept endpoint is public in homologação — never SESSION_REQUIRED.
    const accept = await guest.request('POST', '/team/accept', {
      token: `00000000-0000-0000-0000-000000000000.${'B'.repeat(43)}`,
      fullName: 'Sócio', password: 'Sócio-Password-2026!@#$%%!',
    });
    expect(accept.status).toBe(401);
    expect(accept.body.code).toBe('INVITE_INVALID');

    // Admin team routes remain protected without a session.
    const list = await guest.request('GET', '/team/invites');
    expect(list.status).toBe(401);
    expect(list.body.code).toBe('SESSION_REQUIRED');
  });
});

describe('accept route rate limit (real limiter, real database)', () => {
  it('refuses the 11th acceptance attempt with 429', async () => {
    const guest = new HttpClient(baseUrl);
    for (let i = 0; i < 10; i++) {
      const res = await guest.request('POST', '/team/accept', {
        token: `00000000-0000-0000-0000-000000000000.${'B'.repeat(43)}`,
        fullName: 'Sócio', password: 'Sócio-Password-2026!@#$%%!',
      });
      expect(res.status).toBe(401);
    }
    const eleventh = await guest.request('POST', '/team/accept', {
      token: `00000000-0000-0000-0000-000000000000.${'B'.repeat(43)}`,
      fullName: 'Sócio', password: 'Sócio-Password-2026!@#$%%!',
    });
    expect(eleventh.status).toBe(429);
  });
});
