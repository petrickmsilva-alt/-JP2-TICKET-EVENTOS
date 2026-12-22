import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it, inject } from 'vitest';
import { DOCUMENT_MAX_BYTES } from '@jp2/contracts';
import { createDatabaseClient, type PrismaClient } from '@jp2/database';
import { totp } from '../dist/identity/totp';
import { createTestApplication } from './app';
import { HttpClient, type TestResponse } from './http-client';
import { resetRateLimitBuckets } from './rate-limit-reset';

let app: INestApplication;
let admin: PrismaClient;
let baseUrl: string;
let storageDir: string;
let previousStorageDir: string | undefined;

beforeEach(async () => { await resetRateLimitBuckets(admin); });
let master: HttpClient;
let reviewer: HttpClient;
let publisher: HttpClient;
let organizerA: HttpClient;
let organizerB: HttpClient;
let organizerAId: string;
let organizerBId: string;
const requirementIds = new Set<string>();
const pdf = Buffer.from('%PDF-1.4\n% JP2 fictitious document\n%%EOF\n');
const key = (prefix: string) => `${prefix}-${randomUUID()}`;

beforeAll(async () => {
  const env = inject('databaseEnv');
  admin = createDatabaseClient(env.adminUrl);
  previousStorageDir = process.env.STORAGE_LOCAL_DIR;
  const parent = path.join(process.cwd(), '.data');
  await mkdir(parent, { recursive: true });
  storageDir = await mkdtemp(path.join(parent, 'documents-test-'));
  process.env.STORAGE_LOCAL_DIR = storageDir;
  const testApp = await createTestApplication(env.runtimeUrl);
  app = testApp.app;
  baseUrl = testApp.baseUrl;

  master = new HttpClient(baseUrl);
  reviewer = new HttpClient(baseUrl);
  publisher = new HttpClient(baseUrl);
  organizerA = new HttpClient(baseUrl);
  organizerB = new HttpClient(baseUrl);
  await login(master, 'docs-master@jp2.local', 'JP2-Docs-Master-Dev-2026!');
  await enroll(master);
  await login(reviewer, 'docs-reviewer@jp2.local', 'JP2-Docs-Reviewer-Dev-2026!');
  await enroll(reviewer);
  await login(publisher, 'docs-publisher@jp2.local', 'JP2-Docs-Publisher-Dev-2026!');
  await enroll(publisher);
  await login(organizerA, 'organizer-a@jp2.local', 'JP2-Organizer-Dev-2026!');
  await login(organizerB, 'organizer-b@jp2.local', 'JP2-Organizer-Dev-2026!');

  const organizers = await master.request('GET', '/organizers?limit=100');
  expect(organizers.status).toBe(200);
  organizerAId = organizers.body.items.find((item: any) => item.tradeName === 'Org A de Desenvolvimento').id;
  organizerBId = organizers.body.items.find((item: any) => item.tradeName === 'Org B de Desenvolvimento').id;
  expect(organizerAId).toBeDefined();
  expect(organizerBId).toBeDefined();
});

afterAll(async () => {
  await app?.close();
  if (admin && requirementIds.size) {
    await admin.documentRequirement.updateMany({
      where: { id: { in: [...requirementIds] } }, data: { active: false },
    });
  }
  await admin?.$disconnect();
  if (storageDir) await rm(storageDir, { recursive: true, force: true });
  if (previousStorageDir === undefined) delete process.env.STORAGE_LOCAL_DIR;
  else process.env.STORAGE_LOCAL_DIR = previousStorageDir;
});

async function login(client: HttpClient, email: string, password: string) {
  const response = await client.request('POST', '/auth/login', { email, password });
  expect(response.status).toBe(200);
}

async function enroll(client: HttpClient) {
  const enrollment = await client.mutation('POST', '/auth/mfa/enroll');
  expect(enrollment.status).toBe(201);
  const secret = new URL(enrollment.body.provisioningUri).searchParams.get('secret')!;
  const confirmed = await client.mutation('POST', '/auth/mfa/confirm', { code: totp(secret) });
  expect(confirmed.status).toBe(201);
  expect(confirmed.body.user.mfaVerified).toBe(true);
}

async function createRequirement(input: Record<string, unknown>) {
  const response = await master.mutation('POST', '/document-requirements', input, key('requirement'));
  expect(response.status).toBe(201);
  requirementIds.add(response.body.id);
  return response.body;
}

async function upload(
  client: HttpClient, kind: 'organizer' | 'event', parentId: string,
  requirementId: string, documentType: string, idempotencyKey: string,
  contents: Uint8Array = pdf, mimeType = 'application/pdf',
): Promise<TestResponse> {
  const parent = kind === 'organizer' ? 'organizers' : 'events';
  return client.upload(`/${parent}/${parentId}/documents`, { requirementId, documentType }, {
    name: 'fictitious.pdf', type: mimeType, contents,
  }, idempotencyKey);
}

async function review(
  client: HttpClient, kind: 'organizer' | 'event', id: string,
  decision: 'APPROVED' | 'REJECTED', version: number, idempotencyKey: string, note = 'Revisão de desenvolvimento',
) {
  return client.mutation('POST', `/${kind}-documents/${id}/review`, { decision, version, note }, idempotencyKey);
}

function eventInput(organizerId: string, slug: string) {
  return {
    organizerId, categoryCode: 'GENERAL', title: 'Evento documental de desenvolvimento', slug,
    description: 'Evento sintético sem venda real', startsAt: '2027-07-01T20:00:00Z',
    endsAt: '2027-07-01T23:00:00Z', salesStartsAt: '2026-12-01T12:00:00Z',
    salesEndsAt: '2027-07-01T19:00:00Z', timezone: 'America/Sao_Paulo', currencyCode: 'BRL',
    venue: {
      name: 'Local Documental de Desenvolvimento', addressSnapshot: { synthetic: true }, city: 'Goiânia', state: 'GO',
      countryCode: 'BR', capacityTotal: 100, timezone: 'America/Sao_Paulo',
    },
    sectors: [{
      name: 'Geral', description: 'Setor de desenvolvimento', capacity: 100, sortOrder: 0,
      ticketTypes: [{
        name: 'Inteira', description: 'Tipo de desenvolvimento', basePriceCents: 5_000,
        minQuantityPerOrder: 1, maxQuantityPerOrder: 10, transferable: false,
        batches: [{
          name: 'Lote único', priceCents: 5_000, totalQuantity: 100,
          salesStartsAt: '2026-12-01T12:00:00Z', salesEndsAt: '2027-07-01T19:00:00Z',
        }],
      }],
    }],
  };
}

describe('private document workflow', () => {
  it('enforces requirements, SoD, tenancy, idempotency, private download and publication gates', async () => {
    const suffix = randomUUID().slice(0, 8);
    const organizerDocumentType = `FICT_ORG_${suffix}`;
    const organizerRequirement = await createRequirement({
      scope: 'ORGANIZER', documentType: organizerDocumentType,
      conditionJson: { synthetic: true }, conditionVersion: 1, mandatory: true,
      validFrom: '2026-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
    });

    const createdOrganizer = await master.mutation('POST', '/organizers', {
      legalName: `Organizador Documental ${suffix} Ltda.`, tradeName: `Docs ${suffix}`,
      taxId: `FICT-DOCS-${suffix}`,
    }, key('create-organizer'));
    expect(createdOrganizer.status).toBe(201);
    const organizerId = createdOrganizer.body.id;
    const submittedOrganizer = await master.mutation('POST', `/organizers/${organizerId}/submit`, {
      version: 1,
    }, key('submit-organizer'));
    expect(submittedOrganizer.status).toBe(200);

    const blockedValidation = await reviewer.mutation('POST', `/organizers/${organizerId}/validate`, {
      version: 2, note: 'Validação de desenvolvimento',
    }, key('blocked-validation'));
    expect(blockedValidation.status).toBe(422);
    expect(blockedValidation.body.code).toBe('DOCUMENT_REQUIRED');

    const invalidSignature = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, key('invalid-signature'), Buffer.from('not a PDF'));
    expect(invalidSignature.status).toBe(422);
    expect(invalidSignature.body.code).toBe('DOCUMENT_SIGNATURE_MISMATCH');
    const invalidMime = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, key('invalid-mime'), pdf, 'text/plain');
    expect(invalidMime.status).toBe(422);
    expect(invalidMime.body.code).toBe('DOCUMENT_MIME_TYPE_DENIED');
    const tooLarge = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, key('too-large'), Buffer.alloc(DOCUMENT_MAX_BYTES + 1, 65));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.code).toBe('DOCUMENT_TOO_LARGE');

    const uploadKey = key('organizer-document');
    const uploaded = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, uploadKey);
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.status).toBe('PENDING');
    expect(uploaded.body.sha256).toBe(createHash('sha256').update(pdf).digest('hex'));
    expect(uploaded.body).not.toHaveProperty('storageObjectKey');
    const documentId = uploaded.body.id;
    const replay = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, uploadKey);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(documentId);
    const mismatch = await upload(master, 'organizer', organizerId,
      organizerRequirement.id, organizerDocumentType, uploadKey, Buffer.from('%PDF-1.4\n%different\n%%EOF\n'));
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('IDEMPOTENCY_PAYLOAD_MISMATCH');
    expect(await admin.organizerDocument.count({ where: { id: documentId } })).toBe(1);

    const selfReview = await review(master, 'organizer', documentId, 'APPROVED', 1, key('self-review'));
    expect(selfReview.status).toBe(403);
    expect(selfReview.body.code).toBe('SELF_REVIEW_DENIED');
    const reviewKey = key('review-organizer');
    const reviewed = await review(reviewer, 'organizer', documentId, 'APPROVED', 1, reviewKey);
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.status).toBe('APPROVED');
    expect(reviewed.body.version).toBe(2);
    expect(reviewed.body.reviewedBy).not.toBe(reviewed.body.uploadedBy);
    const reviewReplay = await review(reviewer, 'organizer', documentId, 'APPROVED', 1, reviewKey);
    expect(reviewReplay.status).toBe(200);
    expect(reviewReplay.body.version).toBe(2);
    const repeatedReview = await review(reviewer, 'organizer', documentId, 'APPROVED', 1, key('repeated-review'));
    expect(repeatedReview.status).toBe(409);
    expect(repeatedReview.body.code).toBe('DOCUMENT_NOT_PENDING');

    const downloaded = await reviewer.request('GET', `/organizer-documents/${documentId}/download`);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body).toBe(pdf.toString());
    expect(downloaded.headers.get('content-type')).toContain('application/pdf');
    expect(downloaded.headers.get('cache-control')).toBe('private, no-store');
    const anonymous = new HttpClient(baseUrl);
    expect((await anonymous.request('GET', `/organizer-documents/${documentId}/download`)).status).toBe(401);
    expect((await organizerB.request('GET', `/organizer-documents/${documentId}/download`)).status).toBe(404);

    const ownUpload = await upload(organizerA, 'organizer', organizerAId,
      organizerRequirement.id, organizerDocumentType, key('own-upload'));
    expect(ownUpload.status).toBe(201);
    const crossUpload = await upload(organizerB, 'organizer', organizerAId,
      organizerRequirement.id, organizerDocumentType, key('cross-upload'));
    expect(crossUpload.status).toBe(404);
    expect(crossUpload.body.code).toBe('NOT_FOUND');
    expect((await organizerA.request('GET', `/organizer-documents/${ownUpload.body.id}/download`)).status).toBe(200);
    expect((await organizerB.request('GET', `/organizer-documents/${ownUpload.body.id}/download`)).status).toBe(404);
    expect((await review(reviewer, 'organizer', ownUpload.body.id, 'APPROVED', 1, key('review-own-upload'))).status).toBe(200);

    const staleUpload = await upload(organizerA, 'organizer', organizerAId,
      organizerRequirement.id, organizerDocumentType, key('stale-upload'));
    expect(staleUpload.status).toBe(201);
    const staleReview = await review(reviewer, 'organizer', staleUpload.body.id, 'APPROVED', 2, key('stale-review'));
    expect(staleReview.status).toBe(409);
    expect(staleReview.body.code).toBe('VERSION_CONFLICT');

    const validated = await reviewer.mutation('POST', `/organizers/${organizerId}/validate`, {
      version: 2, note: 'Documentos de desenvolvimento verificados',
    }, key('validate-organizer'));
    expect(validated.status).toBe(200);
    expect(validated.body.version).toBe(3);
    const approvedOrganizer = await reviewer.mutation('POST', `/organizers/${organizerId}/approve`, {
      version: 3, note: 'Aprovação de desenvolvimento',
    }, key('approve-organizer'));
    expect(approvedOrganizer.status).toBe(200);
    expect(approvedOrganizer.body.status).toBe('APPROVED');
    const contract = await reviewer.mutation('POST', `/organizers/${organizerId}/contracts`, {
      contractNumber: `FICT-DOCS-${suffix}`, commercialModel: 'INTERMEDIATION',
      termsSnapshot: { synthetic: true }, validFrom: '2026-01-01T00:00:00Z', fictitiousConfirmation: true,
    }, key('contract'));
    expect(contract.status).toBe(201);

    const firstEventRequirement = await createRequirement({
      scope: 'EVENT', categoryCode: 'GENERAL', documentType: `FICT_EVENT_A_${suffix}`,
      conditionJson: {}, conditionVersion: 1, mandatory: true,
      validFrom: '2026-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
    });
    const slug = `evento-documental-${suffix}`;
    const createdEvent = await master.mutation('POST', '/events', eventInput(organizerId, slug), key('create-event'));
    expect(createdEvent.status).toBe(201);
    const eventId = createdEvent.body.id;
    const blockedSubmit = await master.mutation('POST', `/events/${eventId}/submit`, {
      revision: 1, version: 1,
    }, key('blocked-submit'));
    expect(blockedSubmit.status).toBe(422);
    expect(blockedSubmit.body.code).toBe('DOCUMENT_REQUIRED');

    const rejectedUpload = await upload(master, 'event', eventId,
      firstEventRequirement.id, firstEventRequirement.documentType, key('rejected-upload'));
    expect(rejectedUpload.status).toBe(201);
    const rejected = await review(reviewer, 'event', rejectedUpload.body.id, 'REJECTED', 1, key('reject-document'), 'Documento de desenvolvimento ilegível');
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('REJECTED');
    const rejectedSubmit = await master.mutation('POST', `/events/${eventId}/submit`, {
      revision: 1, version: 1,
    }, key('rejected-submit'));
    expect(rejectedSubmit.status).toBe(422);

    const approvedUpload = await upload(master, 'event', eventId,
      firstEventRequirement.id, firstEventRequirement.documentType, key('approved-upload'));
    expect(approvedUpload.status).toBe(201);
    expect((await review(reviewer, 'event', approvedUpload.body.id, 'APPROVED', 1, key('approve-document'))).status).toBe(200);
    const submittedEvent = await master.mutation('POST', `/events/${eventId}/submit`, {
      revision: 1, version: 1,
    }, key('submit-event'));
    expect(submittedEvent.status).toBe(200);
    expect(submittedEvent.body.status).toBe('PENDING_APPROVAL');
    const approvedEvent = await reviewer.mutation('POST', `/events/${eventId}/approve`, {
      revision: 1, version: 2, note: 'Aprovação independente',
    }, key('approve-event'));
    expect(approvedEvent.status).toBe(200);
    expect(approvedEvent.body.status).toBe('APPROVED');

    const secondEventRequirement = await createRequirement({
      scope: 'EVENT', categoryCode: 'GENERAL', documentType: `FICT_EVENT_B_${suffix}`,
      conditionJson: {}, conditionVersion: 1, mandatory: true,
      validFrom: '2026-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
    });
    const publishKey = key('publish-event');
    const blockedPublish = await publisher.mutation('POST', `/events/${eventId}/publish`, {
      revision: 1, version: 3,
    }, publishKey);
    expect(blockedPublish.status).toBe(422);
    expect(blockedPublish.body.code).toBe('DOCUMENT_REQUIRED');
    const lateUpload = await upload(master, 'event', eventId,
      secondEventRequirement.id, secondEventRequirement.documentType, key('late-upload'));
    expect(lateUpload.status).toBe(201);
    expect((await review(reviewer, 'event', lateUpload.body.id, 'APPROVED', 1, key('approve-late-document'))).status).toBe(200);
    const published = await publisher.mutation('POST', `/events/${eventId}/publish`, {
      revision: 1, version: 3,
    }, publishKey);
    expect(published.status).toBe(200);
    expect(published.body.status).toBe('PUBLISHED');

    const publicEvent = await anonymous.request('GET', `/public/events/${slug}`);
    expect(publicEvent.status).toBe(200);
    expect(publicEvent.body.isFictitious).toBe(true);
    expect(publicEvent.body).not.toHaveProperty('approvedBy');
    expect(publicEvent.body).not.toHaveProperty('sectors');
    expect((await anonymous.request('GET', `/event-documents/${approvedUpload.body.id}/download`)).status).toBe(401);
    expect((await organizerB.request('GET', `/event-documents/${approvedUpload.body.id}/download`)).status).toBe(404);
    expect((await reviewer.request('GET', `/event-documents/${approvedUpload.body.id}/download`)).status).toBe(200);
    const list = await master.request('GET', `/events/${eventId}/documents?limit=100`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(3);
    expect(list.body.items.every((item: any) => !('storageObjectKey' in item))).toBe(true);
    const firstPage = await master.request('GET', `/events/${eventId}/documents?limit=2`);
    expect(firstPage.status).toBe(200);
    expect(firstPage.body.items).toHaveLength(2);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));
    const secondPage = await master.request('GET', `/events/${eventId}/documents?limit=2&cursor=${firstPage.body.nextCursor}`);
    expect(secondPage.status).toBe(200);
    expect(secondPage.body.items).toHaveLength(1);
    expect(secondPage.body.nextCursor).toBeNull();
    expect(secondPage.body.items[0].id).not.toBe(firstPage.body.items[0].id);
    expect(secondPage.body.items[0].id).not.toBe(firstPage.body.items[1].id);

    const audit = await master.request('GET', `/audit?entityType=organizerDocument&entityId=${documentId}&limit=100`);
    expect(audit.status).toBe(200);
    expect(audit.body.some((entry: any) => entry.action === 'documents.organizer.review.denied')).toBe(true);
    expect(audit.body.some((entry: any) => entry.action === 'documents.organizer.approved')).toBe(true);
  }, 120_000);
});
