import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const blueprint = parse(readFileSync(new URL('../render.yaml', import.meta.url), 'utf8'));
const blueprintRaw = readFileSync(new URL('../render.yaml', import.meta.url), 'utf8');
const assert = (condition, message) => { if (!condition) throw new Error(`render.yaml: ${message}`); };
const services = Object.fromEntries((blueprint.services ?? []).map((service) => [service.name, service]));
const env = (service) => Object.fromEntries((service.envVars ?? []).map((item) => [item.key, item]));

const approvedNeonHost = 'ep-odd-hat-bmsxaab4.c-18.us-east-1.aws.neon.tech';

assert(Object.keys(services).sort().join(',') === 'jp2-homologacao-api,jp2-homologacao-web', 'expected exactly API and Web services');

// Neon topology: no Render Postgres database may exist in the Blueprint.
assert(!blueprint.databases || (blueprint.databases ?? []).length === 0, 'Blueprint must not declare any Render Postgres database');
assert(!blueprintRaw.includes('fromDatabase'), 'Blueprint must not reference a Render Postgres database');
assert(!blueprintRaw.includes('jp2-homologacao-db'), 'Blueprint must not reference the legacy jp2-homologacao-db database');
assert(!blueprintRaw.includes('jp2_admin'), 'Blueprint must not reference the legacy jp2_admin user');

for (const [name, service] of Object.entries(services)) {
  assert(service.type === 'web' && service.runtime === 'node', `${name} must be a Node web service in the free topology`);
  assert(service.plan === 'free' && service.region === 'ohio' && service.numInstances === 1, `${name} plan/region/instance mismatch`);
  assert(service.branch === 'main', `${name} must deploy the main branch`);
  assert(service.repo === 'https://github.com/petrickmsilva-alt/-JP2-TICKET-EVENTOS', `${name} repository mismatch`);
  assert(service.autoDeployTrigger === 'off', `${name} must not deploy automatically before manual preflight`);
  assert(service.buildCommand.includes('npm install --global corepack@0.34.6 && corepack enable'), `${name} must pin a Corepack version compatible with pnpm 12`);
  assert(service.buildCommand.includes('install --frozen-lockfile --config.production=false'), `${name} must install locked devDependencies for build`);
  assert(service.buildCommand.includes(`corepack pnpm --filter @jp2/${name === 'jp2-homologacao-api' ? 'api' : 'web'}... run build`), `${name} must build only its dependency graph without Turbo`);
  assert(!service.buildCommand.includes('scripts/render/bootstrap.mjs'), `${name} build must not presume private database connectivity`);
  assert(!service.preDeployCommand, `${name} must not use the paid pre-deploy feature`);
  assert(!service.disk && !service.scaling, `${name} must not request paid disk or scaling`);
  assert(service.envVars.some((item) => item.key === 'SKIP_INSTALL_DEPS' && item.value === 'true'), `${name} must skip Render's npm auto-install`);
  assert(service.envVars.some((item) => item.key === 'NPM_CONFIG_PRODUCTION' && item.value === 'false'), `${name} must preserve build devDependencies`);
  assert(service.envVars.some((item) => item.key === 'NODE_ENV' && item.value === 'production'), `${name} must explicitly preserve production guards`);
}
const apiStart = services['jp2-homologacao-api'].startCommand;
const preflightAt = apiStart.indexOf('node scripts/render/preflight.mjs');
const apiAt = apiStart.indexOf('node scripts/render/start-api.mjs');
assert(preflightAt >= 0 && preflightAt < apiAt,
  'API start must run preflight, then the production server');
// The normal start command must NEVER run the dedicated bootstrap (it rejects
// the existing Neon database), the controlled migration, or identity
// provisioning: those are one-shot operational steps, not boot logic.
for (const forbidden of ['bootstrap.mjs', 'homologacao-migrate.mjs', 'homologacao-provision.mjs']) {
  assert(apiStart.indexOf(forbidden) === -1, `API start must not run ${forbidden}`);
}
assert(services['jp2-homologacao-web'].startCommand === 'node scripts/render/start-web.mjs', 'Web start wrapper mismatch');

const bootstrap = readFileSync(new URL('../scripts/render/bootstrap.mjs', import.meta.url), 'utf8');
const bootstrapSteps = [
  'SELECT pg_advisory_lock(841917231)',
  'await ensureRuntimeRole(adminUrl',
  'await assertDedicatedHomologacaoDatabase(adminUrl, runtimeUrl',
  "'migrate', 'deploy'",
  'await initializeHomologacaoDatabaseMarker(adminUrl, runtimeUrl',
  "packages/database/dist/seed.js",
  "packages/database/dist/homologacao-seed.js",
];
const bootstrapPositions = bootstrapSteps.map((step) => bootstrap.indexOf(step));
assert(bootstrapPositions.every((position, index) => position >= 0
  && (index === 0 || position > bootstrapPositions[index - 1])),
'bootstrap must lock, verify role/dedication, migrate, mark, then run base/homologação seeds in that order');
assert(bootstrap.includes("DATABASE_SSL must be verify-full"), 'bootstrap must require DATABASE_SSL=verify-full for the Neon topology');
assert(bootstrap.includes('assertNeonHomologacaoTarget'), 'bootstrap must validate the Neon target before any lock, check or seed');

const api = env(services['jp2-homologacao-api']);
const web = env(services['jp2-homologacao-web']);
// The private homologação read-only must never carry configuration that can enable
// checkout, live payments or commercial mutations. These keys are forbidden by
// design; the commerce vertical slice stays mock-only in a homologação.
const forbiddenHomologacaoKeys = /^(ENABLE_REAL_SALES|REAL_WORKFLOW_APPROVED|MERCADO_PAGO_[A-Z_]*|JP2K_PLATFORM_ORGANIZER_ID|TICKET_CREDENTIAL_ENCRYPTION_KEY|ORDER_RESERVATION_MINUTES)$/u;
for (const [key, item] of Object.entries({...api, ...web})) {
  assert(!forbiddenHomologacaoKeys.test(key), `${key} must never be set in the homologacao read-only blueprint`);
}
for (const key of ['RUNTIME_DATABASE_PASSWORD', 'HOMOLOGACAO_MASTER_PASSWORD']) {
  assert(api[key]?.sync === false && !('value' in api[key]) && !api[key].generateValue, `${key} must be a prompt-only secret`);
}
assert(api.AUTH_ENCRYPTION_KEY?.generateValue === true, 'AUTH_ENCRYPTION_KEY must be generated by Render');
assert(api.DATABASE_URL?.sync === false && !('value' in api.DATABASE_URL) && !('fromDatabase' in api.DATABASE_URL),
  'DATABASE_URL must be a prompt-only secret for the admin role; it must not be tied to a Blueprint database');
assert(!api.RUNTIME_DATABASE_URL, 'RUNTIME_DATABASE_URL must be derived by the wrapper, not tied to the admin credential');
assert(api.HOMOLOGACAO_MODE?.value === 'true' && api.HOMOLOGACAO_SEED?.value === 'true', 'explicit homologação mode and seed are required');
assert(api.SEED_DEV_USERS?.value === 'false' && api.ENABLE_REAL_APPROVALS?.value === 'false', 'development users and real approvals must remain disabled');
assert(api.PAYMENT_RECONCILIATION_INTERVAL_MS?.value === '0', 'homologação read-only must disable the payment reconciliation worker');
assert(api.DATABASE_SSL?.value === 'verify-full', 'homologação must require full certificate/hostname verification; require/no-verify/disable are never acceptable');
assert(api.NEON_EXPECTED_HOST?.value === approvedNeonHost, 'NEON_EXPECTED_HOST must pin the approved direct Neon host exactly');
assert(!api.NEON_EXPECTED_HOST?.value?.toLowerCase().includes('.pooler.'), 'NEON_EXPECTED_HOST must never be a pooler endpoint');
assert(blueprintRaw.includes(approvedNeonHost), 'Blueprint must carry the approved direct Neon host as NEON_EXPECTED_HOST');
assert(blueprint.services.some((service) => service.envVars?.some((item) => item.key === 'NEON_EXPECTED_HOST')), 'Blueprint must declare NEON_EXPECTED_HOST');

assert(typeof api.NEON_EXPECTED_HOST?.value === 'string' && !api.NEON_EXPECTED_HOST.value.includes('-pooler'),
  'NEON_EXPECTED_HOST must be the direct Neon host, never the pooler endpoint');
assert(api.APP_ORIGINS?.value === 'https://jp2-homologacao-web.onrender.com' && api.WEB_ORIGIN?.value === api.APP_ORIGINS.value,
  'API origins must exactly match the assigned Web origin and be reviewed after sync');
assert(web.API_PROXY_URL?.fromService?.envVarKey === 'RENDER_EXTERNAL_URL', 'free Web proxy must use the public HTTPS API URL');
assert(web.NEXT_PUBLIC_HOMOLOGACAO_MODE?.value === 'true', 'Web must hide data panels until login na homologação+MFA');
for (const [key, item] of Object.entries({...api, ...web})) {
  if (/PASSWORD|SECRET|TOKEN|PRIVATE_KEY/u.test(key)) {
    assert(item.sync === false || item.generateValue === true, `${key} contains a hardcoded secret`);
  }
  assert(!(key === 'NODE_ENV' && item.value === 'development'), 'NODE_ENV must never be lowered for a homologação');
}

console.log('render.yaml structural checks passed: manual free deploy, Neon direct host with verify-full, no Render Postgres, no pooler, locked dedication/marker before seeds, production guards, private topology and no hardcoded secrets.');
