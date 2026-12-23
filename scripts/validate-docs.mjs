import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const specPath = path.join(root, 'docs/api/API_SPEC.yaml');
const source = await readFile(specPath, 'utf8');
const parsed = parseDocument(source, { prettyErrors: true, strict: true });
if (parsed.errors.length) throw new Error(parsed.errors.map((error) => error.message).join('\n'));
const spec = parsed.toJS();
if (spec.openapi !== '3.0.3') throw new Error('OpenAPI version must be 3.0.3');
if (!spec.info?.title || !spec.info?.version || !spec.components?.schemas?.ApiProblem) {
  throw new Error('OpenAPI info and ApiProblem schema are required');
}

const expected = {
  '/health': ['get'], '/health/live': ['get'],
  '/auth/register': ['post'], '/auth/login': ['post'], '/auth/session': ['get'], '/auth/session/refresh': ['post'],
  '/auth/logout': ['post'], '/auth/mfa/enroll': ['post'], '/auth/mfa/confirm': ['post'], '/auth/mfa/verify': ['post'],
  '/organizers': ['get', 'post'], '/organizers/{id}': ['get'],
  '/organizers/{id}/submit': ['post'], '/organizers/{id}/validate': ['post'], '/organizers/{id}/approve': ['post'],
  '/organizers/{id}/contracts': ['get', 'post'], '/organizers/{id}/documents': ['get', 'post'],
  '/document-requirements': ['get', 'post'], '/events/{id}/documents': ['get', 'post'],
  '/organizer-documents/{id}/review': ['post'], '/event-documents/{id}/review': ['post'],
  '/organizer-documents/{id}/download': ['get'], '/event-documents/{id}/download': ['get'],
  '/events': ['get', 'post'], '/events/{id}': ['get', 'patch'],
  '/events/{id}/batches/{batchId}': ['patch'],
  '/events/{id}/submit': ['post'], '/events/{id}/approve': ['post'], '/events/{id}/reject': ['post'],
  '/events/{id}/publish': ['post'], '/events/{id}/suspend': ['post'],
  '/public/events/{slug}': ['get'], '/public/events/{slug}/checkout': ['get'],
  '/orders': ['get', 'post'], '/orders/{id}': ['get'], '/orders/{id}/pix': ['get'],
  '/orders/{id}/refresh': ['post'], '/orders/{id}/reconcile': ['post'],
  '/tickets': ['get'], '/tickets/{id}/credential': ['get'], '/checkin/validate': ['post'],
  '/checkin/logs': ['get'], '/checkin/stats': ['get'],
  '/public/marketing/visits': ['post'],
  '/marketing/campaigns': ['get'], '/marketing/events/{id}/stats': ['get'],
  '/coupons': ['get', 'post'], '/coupons/{id}': ['get'],
  '/coupons/{id}/activate': ['post'], '/coupons/{id}/deactivate': ['post'],
  '/webhooks/mercado-pago': ['post'], '/audit': ['get'],
  '/finance/balance': ['get'], '/finance/events/{id}/report': ['get'],
  '/finance/payouts': ['get', 'post'], '/finance/payouts/{id}': ['get'],
  '/finance/payouts/{id}/approve': ['post'], '/finance/payouts/{id}/mark-paid': ['post'],
  '/finance/payouts/{id}/reject': ['post'], '/finance/payouts/{id}/cancel': ['post'],
  '/finance/payouts/{id}/process': ['post'],
  '/finance/accounts': ['get', 'post'], '/finance/accounts/{id}': ['get', 'patch'],
  '/finance/accounts/{id}/history': ['get'], '/finance/accounts/{id}/validate': ['post'],
  '/finance/provider-configs': ['get', 'post'], '/finance/provider-configs/{id}': ['get', 'patch'],
  '/finance/provider-configs/{id}/verify': ['post'],
  '/finance/reconciliation': ['get'],
  '/webhooks/payouts': ['post'],
  '/organizers/onboarding/queue': ['get'],
  '/organizers/{id}/onboarding': ['get'],
  '/organizers/{id}/onboarding/history': ['get'],
  '/organizers/{id}/onboarding/register': ['post'],
  '/organizers/{id}/onboarding/approve': ['post'],
  '/organizers/{id}/onboarding/reject': ['post'],
  '/organizers/{id}/onboarding/complement': ['post'],
  '/organizers/{id}/onboarding/block': ['post'],
  '/organizers/{id}/onboarding/unblock': ['post'],
  '/organizers/{id}/onboarding/corrections': ['post'],
  '/organizers/{id}/onboarding/corrections/{correctionId}/review': ['post'],
  '/organizers/{id}/kyc': ['get'],
  '/organizers/{id}/kyc/start': ['post'],
  '/organizers/{id}/kyc/simulate/{caseId}': ['post'],
  '/organizers/{id}/kyc/cases/{caseId}/review': ['post'],
  '/kyc/providers': ['get', 'post'],
  '/kyc/providers/{id}': ['patch'],
  '/kyc/providers/{id}/verify': ['post'],
  '/kyc/providers/{id}/activate-live': ['post'],
  '/public/marketplace/events': ['get'],
  '/public/marketplace/events/featured': ['get'],
  '/public/marketplace/categories': ['get'],
  '/public/marketplace/cities': ['get'],
  '/public/marketplace/organizers/{id}': ['get'],
  '/marketplace/favorites': ['get', 'post'],
  '/marketplace/favorites/{eventId}': ['delete'],
  '/marketplace/newsletter/subscribe': ['post'],
  '/marketplace/newsletter/unsubscribe': ['post'],
  '/marketing/featured': ['get'],
  '/marketing/featured/{eventId}': ['post'],
  '/kyc/webhooks/{providerCode}': ['post'],
  '/crm/me': ['get'],
  '/crm/buyers': ['get'],
  '/crm/buyers/{id}': ['get'],
  '/crm/exports/buyers.csv': ['get'],
  '/crm/segments': ['get', 'post'],
  '/crm/segments/{id}': ['get', 'patch', 'delete'],
  '/crm/segments/{id}/recompute': ['post'],
  '/crm/campaigns': ['get', 'post'],
  '/crm/campaigns/{id}': ['get', 'patch', 'delete'],
  '/crm/campaigns/{id}/schedule': ['post'],
  '/crm/campaigns/{id}/preview': ['get'],
  '/crm/campaigns/{id}/send': ['post'],
  '/crm/campaigns/{id}/results': ['get'],
  '/crm/templates': ['get', 'post'],
  '/crm/templates/{id}': ['patch', 'delete'],
  '/crm/suppressions': ['get', 'post'],
  '/crm/suppressions/{id}': ['delete'],
  '/crm/automations': ['get', 'post'],
  '/crm/automations/{id}': ['get', 'patch', 'delete'],
  '/crm/automations/{id}/run': ['post'],
  '/crm/automations/runs': ['get'],
  '/crm/automations/runs/process': ['post'],
  '/crm/recovery/abandonments': ['get'],
  '/crm/recovery/sweep': ['post'],
  '/crm/recovery/abandonments/{id}/recover': ['post'],
  '/crm/recovery/eligibility': ['get'],
  '/crm/recovery/metrics': ['get'],
  '/crm/analytics/overview': ['get'],
  '/crm/analytics/events': ['get'],
  '/crm/analytics/categories': ['get'],
  '/crm/analytics/origin': ['get'],
  '/crm/analytics/campaigns': ['get'],
  '/crm/analytics/reports-by-organizer': ['get'],
  '/crm/providers': ['get'],
  '/crm/providers/check': ['get'],
  '/crm/providers/webhooks/email': ['post'],
};
const methods = new Set(['get', 'post', 'patch', 'put', 'delete']);
const actual = Object.fromEntries(Object.entries(spec.paths ?? {}).map(([route, item]) => [
  route, Object.keys(item).filter((method) => methods.has(method)).sort(),
]));
const normalize = (value) => JSON.stringify(Object.fromEntries(Object.entries(value)
  .sort(([left], [right]) => left.localeCompare(right))
  .map(([key, item]) => [key, [...item].sort()])));
if (normalize(actual) !== normalize(expected)) {
  throw new Error(`Route drift.\nExpected: ${normalize(expected)}\nActual: ${normalize(actual)}`);
}

const publicRoutes = new Set([
  '/health', '/health/live', '/auth/register', '/auth/login',
  '/public/events/{slug}', '/public/events/{slug}/checkout', '/webhooks/mercado-pago', '/webhooks/payouts',
  '/kyc/webhooks/{providerCode}', '/crm/providers/webhooks/email',
  '/public/marketplace/events', '/public/marketplace/events/featured', '/public/marketplace/categories',
  '/public/marketplace/cities', '/public/marketplace/organizers/{id}',
  '/marketplace/newsletter/subscribe', '/marketplace/newsletter/unsubscribe',
]);
const csrfExempt = new Set(['/auth/register', '/auth/login', '/webhooks/mercado-pago', '/webhooks/payouts', '/public/marketing/visits', '/kyc/webhooks/{providerCode}', '/marketplace/newsletter/subscribe', '/marketplace/newsletter/unsubscribe', '/crm/providers/webhooks/email']);
let operationCount = 0;
for (const [route, item] of Object.entries(spec.paths)) {
  for (const method of Object.keys(item).filter((method) => methods.has(method))) {
    operationCount += 1;
    const operation = item[method];
    if (!operation.responses || !Object.keys(operation.responses).some((status) => /^2\d\d$/.test(status))) {
      throw new Error(`${method.toUpperCase()} ${route} needs a success response`);
    }
    if (operation.responses.default?.$ref !== '#/components/responses/Problem') {
      throw new Error(`${method.toUpperCase()} ${route} needs the RFC 7807 default response`);
    }
    if (publicRoutes.has(route) && !Array.isArray(operation.security)) {
      throw new Error(`${method.toUpperCase()} ${route} must explicitly disable cookie security`);
    }
    const parameters = JSON.stringify(operation.parameters ?? []);
    if (['post', 'patch', 'put', 'delete'].includes(method) && !csrfExempt.has(route)
      && !parameters.includes('#/components/parameters/CsrfToken')) {
      throw new Error(`${method.toUpperCase()} ${route} needs CSRF documentation`);
    }
    const businessMutation = (['post', 'patch'].includes(method)
      && /^\/(organizers|events|document-requirements|organizer-documents|event-documents)/.test(route))
      || (method === 'post' && route === '/orders');
    if (businessMutation && !parameters.includes('#/components/parameters/IdempotencyKey')) {
      throw new Error(`${method.toUpperCase()} ${route} needs idempotency documentation`);
    }
  }
}

let referenceCount = 0;
function visit(value) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.$ref === 'string') {
    referenceCount += 1;
    if (!value.$ref.startsWith('#/')) throw new Error(`External $ref is not allowed: ${value.$ref}`);
    const target = value.$ref.slice(2).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce((current, part) => current?.[part], spec);
    if (target === undefined) throw new Error(`Unresolved $ref: ${value.$ref}`);
  }
  for (const child of Object.values(value)) visit(child);
}
visit(spec);
if (/[\u0400-\u04ff\u4e00-\u9fff]/u.test(source)) throw new Error('Unexpected non-Portuguese script in API_SPEC.yaml');

async function markdownFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await markdownFiles(target));
    else if (entry.name.endsWith('.md')) files.push(target);
  }
  return files;
}
let linkCount = 0;
for (const file of [
  path.join(root, 'README.md'),
  path.join(root, 'RENDER_HOMOLOGACAO.md'),
  ...await markdownFiles(path.join(root, 'docs')),
]) {
  const markdown = await readFile(file, 'utf8');
  for (const match of markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const link = match[1].split(/\s+/)[0].replace(/^<|>$/g, '');
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const target = link.split('#')[0];
    if (!target) continue;
    linkCount += 1;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    try { await readFile(resolved); } catch { throw new Error(`Broken Markdown link in ${path.relative(root, file)}: ${link}`); }
  }
}
console.log(`Docs valid: ${Object.keys(expected).length} paths, ${operationCount} operations, ${referenceCount} local refs, ${linkCount} Markdown links.`);
