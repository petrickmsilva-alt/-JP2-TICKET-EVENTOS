// Mission 10.1 — sanitized preflight diagnostics for the Neon-backed homologação.
//
// The controlled workflow fails inside the protected environment, and when
// the raw Actions log is unavailable the failure can be opaque. This module
// gives the CLI a deterministic shape for the failure:
//   - a category (secret/var missing, host divergent, user/database, pooler,
//     SSL, password length, URL parse, import failure, live connection)
//   - a short sanitized detail (no DATABASE_URL, no password, no token)
//   - concrete guidance per category
//
// It never reads, prints or writes the DATABASE_URL value, RUNTIME_DATABASE_PASSWORD,
// any password or any token — the caller applies redact() before echoing.
import { appendFileSync } from 'node:fs';
import { redact } from './shared.mjs';

const CATEGORIES = {
  'secret-missing': {
    guidance: 'In the protected environment `homologacao-mission3`, verify the secret named in the detail (DATABASE_URL, RUNTIME_DATABASE_PASSWORD) is set by the Diretor. Do NOT re-run with a different reason to "fix" a failure and do NOT create secrets from this CLI.',
    title: 'Secret absent',
  },
  'var-missing': {
    guidance: 'In the protected environment `homologacao-mission3`, verify the variable named in the detail (NEON_EXPECTED_HOST, DATABASE_SSL) is set by the Diretor and matches the approved Neon host. Do NOT create or change variables from this CLI.',
    title: 'Variable absent',
  },
  'host-mismatch': {
    guidance: 'The connection host or NEON_EXPECTED_HOST diverges from the approved Neon topology. Confirm with the Diretor that the Neon host, branch and NEON_EXPECTED_HOST variable agree; do NOT change the Neon identity or the topology to make it pass.',
    title: 'Host divergent',
  },
  'pooler-host': {
    guidance: 'The connection uses the Neon pooler host. The approved topology requires the direct host (no -pooler). Confirm the DATABASE_URL direct host with the Diretor.',
    title: 'Pooler host',
  },
  'user-mismatch': {
    guidance: 'The connection user does not match the approved Neon role (neondb_owner for admin, jp2_runtime for runtime). Confirm the Neon roles with the Diretor; do NOT alter roles or credentials from this CLI.',
    title: 'User incorrect',
  },
  'database-mismatch': {
    guidance: 'The connection does not target the approved database `neondb`. Confirm the Neon database name with the Diretor; do NOT change the database from this CLI.',
    title: 'Database incorrect',
  },
  'ssl-incompatible': {
    guidance: 'DATABASE_SSL is not `verify-full`. The controlled flow requires verify-full; do NOT weaken TLS. Confirm with the Diretor before anything changes.',
    title: 'SSL incompatible',
  },
  'password-length': {
    guidance: 'RUNTIME_DATABASE_PASSWORD must contain between 16 and 128 characters. Confirm the password with the Diretor; do NOT weaken or truncate it from this CLI.',
    title: 'Runtime password out of range',
  },
  'url-parse': {
    guidance: 'DATABASE_URL or RUNTIME_DATABASE_URL is not a parseable postgresql:// or postgres:// URL (or has no host). Confirm the connection string with the Diretor; this CLI never echoes its value.',
    title: 'URL parse failure',
  },
  'import-failure': {
    guidance: 'The repository cannot load the controlled-migration module (dist/ or a broken dependency). This is a build/tooling problem, not a Neon problem: run the build step and confirm the shared workspaces compiled.',
    title: 'Controlled module failure',
  },
  'live-connection': {
    guidance: 'Static preflight passed but the live Neon check failed (connectivity, TLS, or Neon state). Do NOT apply migrations by hand; verify connectivity and the Neon branch with the Diretor.',
    title: 'Live Neon check failed',
  },
  'config-guard': {
    guidance: 'A required homologação flag was missing or has an unexpected value. The controlled workflow sets these flags; confirm the workflow env and the reason, then re-run Etapa A with an authorized reason.',
    title: 'Configuration guard',
  },
};

/** Map the raw error from the CLI to a specific category + sanitized detail. */
export function classifyMigrationFailure(error, env = process.env) {
  const rawMessage = error instanceof Error ? error.message : String(error || 'Controlled migration failed');
  // Defend in depth: the summary must never carry the full connection URL or
  // password, even on unexpected failures.
  const sanitized = redact(rawMessage, env);

  let category = 'live-connection';
  if (/import|cannot find module|MODULE_NOT_FOUND|ERR_MODULE/i.test(sanitized)) {
    category = 'import-failure';
  } else if (/\bDATABASE_URL\b is required|\bRUNTIME_DATABASE_PASSWORD\b is required|\bAUTH_ENCRYPTION_KEY\b/i.test(sanitized)
    || /connection string is required/i.test(sanitized)) {
    category = 'secret-missing';
  } else if (/\bNEON_EXPECTED_HOST\b is required|\bDATABASE_SSL\b is required|\bHOMOLOGACAO_MODE\b is required|\bENABLE_REAL_APPROVALS\b is required|\bSEED_DEV_USERS\b is required|\bNODE_ENV\b is required/i.test(sanitized)) {
    category = 'var-missing';
  } else if (/between 16 and 128 characters/i.test(sanitized)) {
    category = 'password-length';
  } else if (/must not use the Neon pooler host/i.test(sanitized)) {
    category = 'pooler-host';
  } else if (/must authenticate as/i.test(sanitized)) {
    category = 'user-mismatch';
  } else if (/must target database/i.test(sanitized)) {
    category = 'database-mismatch';
  } else if (/must use postgresql:\/\/|must include a database host|invalid url|url must be/i.test(sanitized)) {
    category = 'url-parse';
  } else if (/DATABASE_SSL/i.test(sanitized)) {
    category = 'ssl-incompatible';
  } else if (/NEON_EXPECTED_HOST/i.test(sanitized)
    || /not a valid Neon hostname|Neon host ending in \.neon\.tech|must not be a valid Neon hostname|hostname is not a valid Neon hostname/i.test(sanitized)
    || /Connection hostname does not match/i.test(sanitized)) {
    category = 'host-mismatch';
  } else if (/HOMOLOGACAO_MODE|ENABLE_REAL_APPROVALS|SEED_DEV_USERS|NODE_ENV|RENDER=/i.test(sanitized)) {
    category = 'config-guard';
  }

  const meta = CATEGORIES[category] ?? CATEGORIES['live-connection'];
  return {
    category,
    title: meta.title,
    detail: sanitized,
    guidance: meta.guidance,
  };
}

/** Append lines to the GitHub Actions Step Summary. No-op outside CI. */
export function writeStepSummary(lines, env = process.env) {
  const path = env.GITHUB_STEP_SUMMARY;
  if (!path || !Array.isArray(lines) || lines.length === 0) return false;
  try {
    appendFileSync(path, `${lines.filter(Boolean).join('\n')}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/** A sanitized, redacted one-liner for stderr, safe to echo in the Actions log. */
export function formatFailureLine(diagnostic) {
  return `Etapa A — Migração controlada: falhou (${diagnostic.category} / ${diagnostic.title}) — ${diagnostic.detail}`;
}

/** Markdown block for $GITHUB_STEP_SUMMARY. Never carries secrets. */
export function formatFailureSummary(diagnostic, extra = {}) {
  const lines = [
    '## Etapa A — Migração controlada',
    '',
    `**Status:** ❌ falhou`,
    `**Categoria:** ${diagnostic.category}`,
    `**Detalhe:** ${diagnostic.detail}`,
    `**Próximo passo:** ${diagnostic.guidance}`,
  ];
  if (extra.workflow && extra.runId) {
    lines.push(`**Workflow:** ${extra.workflow}`);
    lines.push(`**Run:** ${extra.runId}`);
  }
  if (extra.headSha) lines.push(`**Commit:** ${extra.headSha.slice(0, 7)}`);
  lines.push('', '_Sem credenciais, URLs de conexão ou valores de segredos são exibidos._');
  return lines;
}

/** Markdown block for a successful Etapa A step summary. */
export function formatSuccessSummary(report, extra = {}) {
  const pending = Array.isArray(report?.pending) ? report.pending : [];
  const applied = Array.isArray(report?.applied) ? report.applied : [];
  const alreadyCurrent = report?.status === 'already_current';
  const lines = [
    '## Etapa A — Migração controlada',
    '',
    `**Status:** ✅ concluída`,
    alreadyCurrent ? '**Resultado:** banco já atualizado — nenhuma migration pendente.' : '**Resultado:** migrações aplicadas.',
    pending.length ? `**Pendentes:** ${pending.join(', ')}` : '**Pendentes:** nenhuma',
    applied.length ? `**Aplicadas:** ${applied.join(', ')}` : '',
    extra.workflow ? `**Workflow:** ${extra.workflow}` : '',
    extra.runId ? `**Run:** ${extra.runId}` : '',
    extra.headSha ? `**Commit:** ${extra.headSha.slice(0, 7)}` : '',
  ].filter(Boolean);
  return lines;
}
