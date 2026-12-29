import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { redact, requiredEnv, root } from './shared.mjs';
import { expectStatus, SmokeClient } from './smoke-client.mjs';

async function smoke() {
  const webUrl = new URL(requiredEnv('WEB_URL'));
  if (webUrl.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(webUrl.hostname)) {
    throw new Error('WEB_URL must use HTTPS outside local smoke tests');
  }
  const baseUrl = webUrl.origin;
  // The director identity is configured exclusively via Render secret env; the
  // repository never carries it.
  const email = (process.env.HOMOLOGACAO_MASTER_EMAIL ?? 'master@masterplay.local').trim().toLowerCase();
  const password = requiredEnv('HOMOLOGACAO_MASTER_PASSWORD');
  const totpSecret = process.env.HOMOLOGACAO_TOTP_SECRET;
  const slug = process.env.HOMOLOGACAO_EVENT_SLUG ?? 'festival-masterplay-2027';
  const apiRequire = createRequire(path.join(root, 'apps/api/package.json'));
  const { totp } = totpSecret ? apiRequire(path.join(root, 'apps/api/dist/identity/totp.js')) : {};

  const anonymous = new SmokeClient(baseUrl, baseUrl);
  const health = expectStatus(await anonymous.request('GET', '/api/v1/health'), 200);
  if (health.homologacaoMode !== true || health.database !== 'up') throw new Error('Homologação health check did not report homologacaoMode=true and database=up');
  expectStatus(await anonymous.request('GET', `/api/v1/public/events/${slug}`), 401, 'SESSION_REQUIRED');
  expectStatus(await anonymous.mutation('POST', '/api/v1/auth/login', {
    email: 'operator@masterplay.local', password,
  }), 401, 'INVALID_CREDENTIALS');

  const client = new SmokeClient(baseUrl, baseUrl);
  let loggedIn = false;
  try {
    const login = expectStatus(await client.mutation('POST', '/api/v1/auth/login', {
      email,
      password,
      ...(totpSecret ? { mfaCode: totp(totpSecret) } : {}),
    }), 200);
    loggedIn = true;
    const sessionCookie = client.lastSetCookie.find((value) => value.startsWith('jp2_session='));
    if (!sessionCookie || !/HttpOnly/i.test(sessionCookie) || !/Secure/i.test(sessionCookie)
      || !/SameSite=Strict/i.test(sessionCookie)) {
      throw new Error('Session cookie is missing HttpOnly, Secure or SameSite=Strict');
    }
    expectStatus(await client.request('GET', '/api/v1/auth/session'), 200);

    if (login.passwordChangeRequired) {
      expectStatus(await client.mutation('POST', '/api/v1/auth/logout', {}), 204);
      loggedIn = false;
      console.log('Health, access denial and password login passed. The director identity requires an initial password change in the web UI before the authenticated read smoke can run.');
      return;
    }

    if (login.mfaRequired) {
      expectStatus(await client.mutation('POST', '/api/v1/auth/logout', {}), 204);
      loggedIn = false;
      if (login.mfaEnrollmentRequired) {
        console.log('Health, access denial and password login passed. Complete MFA enrollment in the web UI for the full smoke.');
        return;
      }
      throw new Error('MFA is already enrolled; set HOMOLOGACAO_TOTP_SECRET to run the authenticated read smoke');
    }

    const publicEvent = expectStatus(await client.request('GET', `/api/v1/public/events/${slug}`), 200);
    if (publicEvent.slug !== slug || publicEvent.isFictitious !== true) throw new Error('Published homologação event was not returned');
    const events = expectStatus(await client.request('GET', '/api/v1/events?limit=50'), 200);
    if (!events.items?.some((event) => event.slug === slug)) throw new Error('Homologação event is missing from the internal list');
    const organizers = expectStatus(await client.request('GET', '/api/v1/organizers?limit=50'), 200);
    if (!organizers.items?.some((organizer) => organizer.isFictitious === true)) {
      throw new Error('Homologação organizer is missing from the internal list');
    }
    expectStatus(await client.mutation('POST', '/api/v1/organizers', {
      legalName: 'Bloqueio Remoto Homologação', taxId: 'HOMOLOGACAO-REMOTE-LOCK-001',
    }, randomUUID()), 503, 'REAL_WORKFLOW_LOCKED');
    expectStatus(await client.request('GET', `/api/v1/event-documents/${randomUUID()}/download`), 503, 'REAL_WORKFLOW_LOCKED');
    console.log('Render homologação smoke passed: health, anonymous denial, single-account login+MFA, cookies, reads and business/download locks.');
  } finally {
    if (loggedIn) await client.mutation('POST', '/api/v1/auth/logout', {}).catch(() => {});
  }
}

smoke().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : 'Render smoke failed'));
  process.exitCode = 1;
});
