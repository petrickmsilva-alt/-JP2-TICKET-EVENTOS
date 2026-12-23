import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { totp } from '../dist/identity/totp';
import { createTestApplication } from './app';
import { HttpClient } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let admin: PrismaClient;
let baseUrl: string;
let adminUrl: string;

beforeEach(async () => { await resetRateLimitBuckets(admin); });

beforeAll(async () => {
  const env = inject('databaseEnv');
  adminUrl = env.adminUrl;
  admin = createDatabaseClient(adminUrl);
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  baseUrl = testApp.baseUrl;
});

afterAll(async () => {
  await app?.close();
  await admin?.$disconnect();
});

async function login(client: HttpClient, email: string, password: string) {
  const response = await client.request('POST', '/auth/login', { email, password });
  expect(response.status).toBe(200);
  return response.body;
}

async function enroll(client: HttpClient) {
  const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
  expect(enrollment.status).toBe(201);
  const secret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
  const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(secret) });
  expect(confirmed.status).toBe(201);
  expect(confirmed.body.user.mfaVerified).toBe(true);
}

function eventInput(organizerId: string, title: string, slug: string) {
  return {
    organizerId, categoryCode: 'GENERAL', title, slug,
    description: 'Evento sintético sem venda real', startsAt: '2027-06-01T20:00:00Z',
    endsAt: '2027-06-01T23:00:00Z', salesStartsAt: '2026-12-01T12:00:00Z',
    salesEndsAt: '2027-06-01T19:00:00Z', timezone: 'America/Sao_Paulo', currencyCode: 'BRL',
    venue: {
      name: 'Local de Desenvolvimento', addressSnapshot: { synthetic: true }, city: 'Goiânia', state: 'GO',
      countryCode: 'BR', capacityTotal: 100, timezone: 'America/Sao_Paulo',
    },
    sectors: [{
      name: 'Geral', description: 'Setor de desenvolvimento', capacity: 100, sortOrder: 0,
      ticketTypes: [{
        name: 'Inteira', description: 'Tipo de desenvolvimento', basePriceCents: 5_000,
        minQuantityPerOrder: 1, maxQuantityPerOrder: 10, transferable: false,
        batches: [{
          name: 'Lote único', priceCents: 5_000, totalQuantity: 100,
          salesStartsAt: '2026-12-01T12:00:00Z', salesEndsAt: '2027-06-01T19:00:00Z',
        }],
      }],
    }],
  };
}

const key = (prefix: string) => `${prefix}-${randomUUID()}`;

describe('Phase 1 vertical slice', () => {
  it('proves identity, SoD, tenant isolation, approval, publication and audit', async () => {
    const master = new HttpClient(baseUrl);
    const publisher = new HttpClient(baseUrl);
    const approver = new HttpClient(baseUrl);
    await login(master, 'master@jp2.local', 'JP2-Master-Dev-2026!');
    await enroll(master);
    await login(publisher, 'publisher@jp2.local', 'JP2-Publisher-Dev-2026!');
    await enroll(publisher);
    await login(approver, 'approver@jp2.local', 'JP2-Approver-Dev-2026!');

    const organizerList = await master.request('GET', '/organizers?limit=100');
    expect(organizerList.status).toBe(200);
    const organizerA = organizerList.body.items.find((item: any) => item.tradeName === 'Org A de Desenvolvimento');
    const organizerB = organizerList.body.items.find((item: any) => item.tradeName === 'Org B de Desenvolvimento');
    expect(organizerA?.status).toBe('APPROVED');
    expect(organizerB?.status).toBe('APPROVED');

    const inputA = eventInput(organizerA.id, 'Evento A', `evento-a-${randomUUID().slice(0, 8)}`);
    const createKey = key('create-event-a');
    const createdA = await master.mutation('POST', '/events', inputA, createKey);
    expect(createdA.status).toBe(201);
    const eventAId = createdA.body.id;
    const replay = await master.mutation('POST', '/events', inputA, createKey);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(eventAId);
    const mismatch = await master.mutation('POST', '/events', { ...inputA, title: 'Payload diferente' }, createKey);
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');

    const inputB = eventInput(organizerB.id, 'Evento B', `evento-b-${randomUUID().slice(0, 8)}`);
    const createdB = await master.mutation('POST', '/events', inputB, key('create-event-b'));
    expect(createdB.status).toBe(201);
    const eventBId = createdB.body.id;

    const edited = await publisher.mutation('PATCH', `/events/${eventAId}`, {
      title: 'Evento A editado por outra persona', version: 1,
    }, key('edit-event-a'));
    expect(edited.status).toBe(200);
    expect(edited.body.revision).toBe(2);
    expect(edited.body.createdBy.id).not.toBe(edited.body.lastModifiedBy.id);

    const submitted = await master.mutation('POST', `/events/${eventAId}/submit`, {
      revision: 2, version: 2, note: 'Submissão de desenvolvimento',
    }, key('submit-event-a'));
    expect(submitted.status).toBe(200);
    expect(submitted.body.status).toBe('PENDING_APPROVAL');

    const withoutMfa = await approver.mutation('POST', `/events/${eventAId}/approve`, {
      revision: 2, version: 3,
    }, key('approve-without-mfa'));
    expect(withoutMfa.status).toBe(403);
    expect(withoutMfa.body.code).toBe('MFA_REQUIRED');
    await enroll(approver);

    const creatorSelfApproval = await master.mutation('POST', `/events/${eventAId}/approve`, {
      revision: 2, version: 3,
    }, key('creator-self-approval'));
    expect(creatorSelfApproval.status).toBe(403);
    expect(creatorSelfApproval.body.code).toBe('SELF_APPROVAL_DENIED');

    const editorSelfApproval = await publisher.mutation('POST', `/events/${eventAId}/approve`, {
      revision: 2, version: 3,
    }, key('editor-self-approval'));
    expect(editorSelfApproval.status).toBe(403);
    expect(editorSelfApproval.body.code).toBe('SELF_APPROVAL_DENIED');

    const approved = await approver.mutation('POST', `/events/${eventAId}/approve`, {
      revision: 2, version: 3, note: 'Aprovação independente',
    }, key('independent-approval'));
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('APPROVED');
    expect(approved.body.approvedBy.id).not.toBe(approved.body.createdBy.id);
    expect(approved.body.approvedBy.id).not.toBe(approved.body.lastModifiedBy.id);

    const published = await publisher.mutation('POST', `/events/${eventAId}/publish`, {
      revision: 2, version: 4,
    }, key('publish-event-a'));
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('PUBLISHED');
    expect(published.body.approvedRevision).toBe(2);

    const anonymous = new HttpClient(baseUrl);
    expect((await anonymous.request('GET', `/public/events/${inputA.slug}`)).status).toBe(200);
    expect((await anonymous.request('GET', `/public/events/${inputB.slug}`)).status).toBe(404);
    const editPublished = await master.mutation('PATCH', `/events/${eventAId}`, {
      title: 'Edição indevida', version: 5,
    }, key('edit-published'));
    expect(editPublished.status).toBe(409);
    expect(editPublished.body.code).toBe('EVENT_LOCKED');

    const organizer = new HttpClient(baseUrl);
    await login(organizer, 'organizer-a@jp2.local', 'JP2-Organizer-Dev-2026!');
    const ownEvent = await organizer.request('GET', `/events/${eventAId}`);
    expect(ownEvent.status).toBe(200);
    expect(ownEvent.body).not.toHaveProperty('rejectionReason');
    const crossTenant = await organizer.request('GET', `/events/${eventBId}`);
    expect([403, 404]).toContain(crossTenant.status);
    if (crossTenant.status === 404) expect(crossTenant.body.code).toBe('NOT_FOUND');
    expect(crossTenant.body.code).toBe('NOT_FOUND');
    const organizerApproval = await organizer.mutation('POST', `/events/${eventAId}/approve`, {
      revision: 2, version: 5,
    }, key('organizer-approve'));
    expect(organizerApproval.status).toBe(403);

    // Organizer self-service: own events can be created, published and edited without internal steps.
    const orgB = new HttpClient(baseUrl);
    await login(orgB, 'organizer-b@jp2.local', 'JP2-Organizer-Dev-2026!');
    const orgBOwnEvent = await orgB.request('GET', `/events/${eventBId}`);
    expect(orgBOwnEvent.status).toBe(200);
    const orgBCrossTenant = await orgB.request('GET', `/events/${eventAId}`);
    expect([403, 404]).toContain(orgBCrossTenant.status);
    const selfPublish = await orgB.mutation('POST', `/events/${eventBId}/publish`, {
      revision: 1, version: 1,
    }, key('organizer-b-self-publish'));
    expect(selfPublish.status).toBe(200);
    expect(selfPublish.body.status).toBe('PUBLISHED');
    expect(selfPublish.body.approvedRevision).toBe(1);
    const orgBEditDraft = await orgB.request('GET', `/events/${eventBId}`);
    expect(orgBEditDraft.status).toBe(200);
    const orgBCreateForeign = await orgB.mutation('POST', '/events', {
      ...eventInput(organizerA!.id!, 'Evento fora do escopo', `evento-fora-${randomUUID().slice(0, 8)}`),
    }, key('organizer-b-create-foreign'));
    expect(orgBCreateForeign.status).toBe(403);

    // T05b: the organizer who created or last edited the revision cannot publish it.
    const selfOwned = await orgB.mutation('POST', '/events', eventInput(
      organizerB!.id!, 'Evento B próprio', `evento-b-proprio-${randomUUID().slice(0, 8)}`,
    ), key('organizer-b-create-self'));
    expect(selfOwned.status).toBe(201);
    const selfOwnedId = selfOwned.body.id;
    const selfPublishOwn = await orgB.mutation('POST', `/events/${selfOwnedId}/publish`, {
      revision: 1, version: 1,
    }, key('organizer-b-publish-own-self'));
    expect(selfPublishOwn.status).toBe(403);
    expect(selfPublishOwn.body.code).toBe('SELF_APPROVAL_DENIED');
    const selfOwnedEdit = await orgB.mutation('PATCH', `/events/${selfOwnedId}`, {
      title: 'Evento B próprio editado', version: 1,
    }, key('organizer-b-edit-own-self'));
    expect(selfOwnedEdit.status).toBe(200);
    const selfPublishEdited = await orgB.mutation('POST', `/events/${selfOwnedId}/publish`, {
      revision: 2, version: 2,
    }, key('organizer-b-publish-own-edited'));
    expect(selfPublishEdited.status).toBe(403);
    expect(selfPublishEdited.body.code).toBe('SELF_APPROVAL_DENIED');

    const audit = await approver.request('GET', `/audit?entityType=event&entityId=${eventAId}&limit=100`);
    expect(audit.status).toBe(200);
    expect(audit.body.some((entry: any) => entry.action === 'events.approve.denied')).toBe(true);
    expect(audit.body.some((entry: any) => entry.action === 'events.approve.succeeded')).toBe(true);
    expect(audit.body.every((entry: any) => !('before' in entry) && !('after' in entry))).toBe(true);
    expect(await admin.eventRevision.count({ where: { eventId: eventAId } })).toBe(2);

    // A new organizer proves the administrative cadastre and the contract publication gate.
    const newOrganizer = await master.mutation('POST', '/organizers', {
      legalName: 'Organizador C de Desenvolvimento Ltda.', tradeName: 'Org C de Desenvolvimento',
      taxId: `FICT-${randomUUID().slice(0, 8)}`,
    }, key('create-organizer-c'));
    expect(newOrganizer.status).toBe(201);
    const organizerCId = newOrganizer.body.id;
    expect((await master.mutation('POST', `/organizers/${organizerCId}/submit`, {
      version: 1,
    }, key('submit-organizer-c'))).status).toBe(200);
    expect((await approver.mutation('POST', `/organizers/${organizerCId}/validate`, {
      version: 2, note: 'Validação de desenvolvimento',
    }, key('validate-organizer-c'))).status).toBe(200);
    expect((await approver.mutation('POST', `/organizers/${organizerCId}/approve`, {
      version: 3, note: 'Aprovação de desenvolvimento',
    }, key('approve-organizer-c'))).status).toBe(200);

    const inputC = eventInput(organizerCId, 'Evento C', `evento-c-${randomUUID().slice(0, 8)}`);
    const createdC = await master.mutation('POST', '/events', inputC, key('create-event-c'));
    const eventCId = createdC.body.id;
    await master.mutation('POST', `/events/${eventCId}/submit`, { revision: 1, version: 1 }, key('submit-event-c'));
    await approver.mutation('POST', `/events/${eventCId}/approve`, { revision: 1, version: 2 }, key('approve-event-c'));
    const publishKey = key('publish-event-c');
    const noContract = await publisher.mutation('POST', `/events/${eventCId}/publish`, {
      revision: 1, version: 3,
    }, publishKey);
    expect(noContract.status).toBe(422);
    expect(noContract.body.code).toBe('CONTRACT_REQUIRED');

    const contract = await approver.mutation('POST', `/organizers/${organizerCId}/contracts`, {
      contractNumber: `FICT-C-${randomUUID().slice(0, 8)}`, commercialModel: 'INTERMEDIATION',
      termsSnapshot: { synthetic: true }, validFrom: '2026-01-01T00:00:00Z', fictitiousConfirmation: true,
    }, key('contract-organizer-c'));
    expect(contract.status).toBe(201);
    expect(contract.body.isFictitious).toBe(true);
    expect(contract.body.termsSnapshot.legalEffect).toBe(false);
    const publishedC = await publisher.mutation('POST', `/events/${eventCId}/publish`, {
      revision: 1, version: 3,
    }, publishKey);
    expect(publishedC.status).toBe(200);
    expect(publishedC.body.status).toBe('PUBLISHED');
  }, 120_000);
});
