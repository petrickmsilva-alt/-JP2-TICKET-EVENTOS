# Mission 12 — Root-cause investigation: HTTP 500 in login (contato@masterplayx.com.br)

**Status: read-only investigation (no changes made). Facts verified in the sandbox vs.
blocked items are separated below and labelled. STOP before any correction — awaiting Diretor
authorization. No migrations, grants, roles, secrets, code, data, commits or deploys were changed.
Nothing in this file contains passwords, hashes, MFA secrets, cookies, tokens or connection strings.**

- **Target identity:** `contato@masterplayx.com.br` (the only identity the homologação allows).
- **Request ref (correlation ID, from the client-facing problem response):**
  `6568d718-d978-48fe-86a6-e8cd694e2889`. This is exactly the value the operator sees in the
  admin-gate error alert ("referência `…`", `adminErrorMessage` in
  `apps/web/lib/admin-errors.ts`), i.e. the `x-correlation-id` returned by the API.
- **Branch / base commit in this investigation:** `arena/1f183844-jp2-ticket-eventos` @ `da9b201`
  (2026-12-30 16:35 UTC), content-identical to `main` `3a5401a` (merge PR #21).

---

## 1. Symptom (as reported)

A 500 on the email + password login of the homologação MASTER_ADMIN identity, **before the MFA step**.
The reported domain (`GET /auth/session` vs. `POST /auth/login`) is **undecided** from the
user's report; both are documented below with their evidence.

## 2. Request-level trace — what is known vs. what cannot be proven

| Item | Status |
|---|---|
| Method / route | **Unverified.** Either `POST /auth/login` (public; the submit button in `admin-login.tsx` posts `{ email, password }`) or `GET /auth/session` (the admin-gate bootstrap on every mount). Both are in the login path of `/admin`. |
| Correlation ID | **Known** — `6568d718-d978-48fe-86a6-e8cd694e2889` (request ref). |
| Timestamp | **Blocked** — Render logs unavailable (no Render connector/CLI/API key in this sandbox). |
| Service executing (API vs. Web) | **Blocked** — cannot confirm which service returned the failing response; Web is a same-origin proxy (`next.config.ts` rewrites `/api/v1/*` → `${API_PROXY_URL}/api/v1/*`). |
| Executing commit SHA | **Blocked** — `render.yaml` sets `autoDeployTrigger: "off"` for **both** services; the deployed SHA is **not** guaranteed to equal `main` (`da9b201`). No Render access to confirm the live SHA. |
| Full stack trace | **Blocked** — the problem filter logs one structured JSON line (`http.error`: correlationId, method, path, status, code — no stack); the client-facing `ApiProblem` carries `code`/`detail`/`correlationId` (no stack, no errorName, no stage). The full stack and `errorName` exist only in the Render API logs (access denied). |
| Underlying exception type | **Blocked** — see §7. The problem body carries no `errorName`; the `errorName` appears only in the server-side `http.error` structured log line (access denied). |

No Render logs were consulted; no Render service was queried; no live credentials were used.

## 3. Route classification (guard, `apps/api/src/identity/auth.guard.ts`)

In homologação mode (`HOMOLOGACAO_MODE=true`), the route classifier gives:

- `POST /auth/login` → **public** (first branch of `classifyHomologacaoRoute`; `isPublic` also applies
  to the `@Public()`-decorated handler — either way it returns `true` before any auth work).
- `GET /auth/session` → **auth** (`/auth/*` prefix → not public; not protected). Guarded by
  `resolvePrincipal`; cookie required; MASTER_ADMIN/INTERNAL_OPERATOR must carry a verified MFA
  session before non-allowed routes (`isPrivilegedPrincipal`); while an initial password change is
  still pending (`mustChangePassword=true`, freshly provisioned MASTER_ADMIN), only the forced-change
  allowed set is reachable (`GET /auth/session`, `POST /auth/password`, `POST /auth/logout`,
  `POST /auth/session/refresh`, `POST /auth/mfa/enroll`, `POST /auth/mfa/confirm`, `POST /auth/mfa/verify`).
- Everything else → protected (`REAL_WORKFLOW_LOCKED` for business writes).

**Fact:** the guard does not throw on `/auth/login` for this identity; the public classification and
`@Public()` both short-circuit before the guard does any work.

## 4. The login path (`apps/api/src/identity/auth.service.ts`, lines 148–204)

The non-MFA branch of `login()`:

```
rateLimit.consume('login:ip:${ip}', 30, 15*60)                      (line 149)
rateLimit.consume('login:account:${email}', 5, 15*60)               (line 150)
  → HMAC-SHA256(AUTH_ENCRYPTION_KEY) → base64url; withAnonymous;
    INSERT INTO auth_rate_limit_buckets … ON CONFLICT DO UPDATE … RETURNING (line 14-45 of rate-limit.service.ts)
withAnonymous(tx)
  SELECT users WHERE email_normalized = input.email (incl. mfaEnrollments[ACTIVE, revokedAt null], take 1)
  argon2 verify (or dummy hash) — .catch(() => false) (lines 158–163)
  status !== 'ACTIVE' → 401 INVALID_CREDENTIALS (lines 159–164)
  user.mfaEnabled !== Boolean(activeMfa) → 409 MFA_ENROLLMENT_INVALID (line 168)
  mfaCode absent → mfaVerifiedAt = null
  createSession → INSERT sessions (line 181; createSession → session.create)
  UPDATE users SET last_login_at = now() (line 182; users grant: last_login_at/mfa_enabled/updated_at — 20261218000000_initial:744)
  SELECT set_config('app.user_id', ${user.id}, true) (line 183)
  INSERT INTO audit_logs … (actor_user_id, action 'identity.login.password_verified', entity_id = sessionId, correlationId) (lines 184–192)
  recordTeamMfaEvidence — SKIPPED (mfaVerifiedAt null; only the MFA-verified branch is covered — 2ce6ce4)
resolvePrincipal(created.token) — outside the anonymous tx: withAnonymous session findUnique (incl. userRoles/role/permissions) (line 200);
  lastSeenAt update if > 60 s (line 97–104); buildPrincipal → validation of role profileType/scope (line 429–455)
```

In an MFA-verified login (code absent for this case), the same path adds `recordTeamMfaEvidence`
(`teamRoleCode` query + `team.mfa.completed`/`team.access.activated` audit inserts) — **not triggered**
here.

## 5. What a 500 is — the problem filter (`apps/api/src/common/problem.filter.ts`)

- `@Catch()` → unknown exception → **500 INTERNAL_ERROR** (`'An unexpected error occurred'`),
  `x-correlation-id` echoed back, **errorName** in the server-side structured log line only,
  **no stack trace to the client**.
- `ApiException` (e.g. 401/409/429/403) → structured `code` + `detail` — these are **not** 500s.
  The only non-ApiException producers in the login path are:
  - `rateLimit.consume` → plain `Error('AUTH_ENCRYPTION_KEY is required')` (line 91 of rate-limit.service.ts)
  - `rateLimit.consume` → plain `Error('Rate limit bucket did not return a row')` (line 50 of rate-limit.service.ts)
  - Prisma/PG errors (privilege denial, RLS denial, FK violation, schema drift, connection loss)
  - argon2 verify — wrapped in `.catch(() => false)` (async function → rejection, not sync throw)
  - `buildPrincipal` role-config validation → **403 ROLE_CONFIGURATION_INVALID** (not 500)

## 6. The MFA-pending gate (for context — not the failing step)

Freshly provisioned MASTER_ADMIN: `status ACTIVE`, `mustChangePassword = true` (Mission 3 initial
credential). After a successful login the admin gate renders the **password-change panel**
(`PasswordChangePanel`), not the MFA box (`mfaPending` is only evaluated after the password panel).
MFA enrollment/verify flow is reached later (`POST /auth/mfa/*` — public-classification `auth`,
never `protected`, never gated by business-write lock). Privileged-principal MFA gate
(`auth.guard.ts` lines ~105–121) does **not** stack on top of the forced-change gate.

## 7. Facts vs. hypotheses

### 7.1 Facts (verified in-sandbox, from code/migrations/config)

1. The non-MFA login branch contains **no** recent change. The only PR touching the login path is
   **PR #17** (`7f85895` + `2ce6ce4`, 2026-12-29–30) — the only addition there is
   `recordTeamMfaEvidence` in the MFA-verified branch (`2ce6ce4` diff — visible in `auth.service.ts`
   around the `mfaVerifiedAt` branch), **not** the email+password branch.
2. **PR #19** (scripts only: homologacao-migrate, neon-preflight-diagnostic, test-homologacao-render),
   **PR #20** (workflow + doc + test script: homologacao-controlled-flow.yml, RENDER_HOMOLOGACAO_MIGRATION.md),
   **PR #21** (docs only: NEON_MIGRATION_RECONCILIATION_MISSION_10_2/10.3) — **no login-path code changes**.
3. `users`, `sessions`, `mfa_enrollments` and `auth_rate_limit_buckets` have **no RLS** (RLS with
   FORCE is enabled for `organizers`, `event_revisions`, `audit_logs`, `document_*`, `idempotency_keys`
   and the commerce/marketplace/crm tables — see `20261218000000_initial` and
   `20261218000100_phase1_controls`). `auth_rate_limit_buckets` is only granted (SELECT/INSERT/UPDATE)
   to `jp2_runtime`; no RLS policy exists on it in any migration.
   `auth_rate_limit_buckets` is read by `consume()` with full INSERT/UPDATE/SELECT to `jp2_runtime`.
4. `users` UPDATE grant is column-restricted
   (`GRANT UPDATE ("last_login_at", "mfa_enabled", "updated_at") ON "users"`) — covers `lastLoginAt`
   + the trigger-set `updated_at`.
5. `audit_logs` is **FORCE RLS**; the insert policy
   (`audit_insert_actor`: actor = current user AND organizer_id IS NULL) passes for the login insert
   (`${user.id}` = `app.user_id`, organizer NULL). INSERT is allowed; append-only trigger only fires
   on UPDATE/DELETE.
6. `audit_logs` is **INSERT-only in practice** to `jp2_runtime`: the migration grants SELECT and INSERT (`GRANT SELECT, INSERT ON "event_revisions", "audit_logs" TO jp2_runtime`), but the only SELECT policy (`audit_select_internal`) requires `jp2_is_internal()`, which the authenticated runtime never asserts — so the runtime can effectively read nothing back, and the login INSERT is the only realistic write.
7. `sessions` grants: SELECT/INSERT/UPDATE to `jp2_runtime`. No SELECT-before-INSERT ordering issue
   (the insert itself is INSERT-only).
8. `_prisma_migrations` and `_prisma_migration_lock` migrations applied: schema is consistent with
   `_prisma_migrations` in this sandbox-local repository; the account cannot see the live Neon state.
9. `render.yaml` sets `autoDeployTrigger: "off"` on **both** Web and API services; deploy is manual;
   the deployed SHA is **not** provable from here and may lag `main`.
10. The Mission 3 controlled operation (`homologacao-controlled-flow.yml`) **failed on Etapa A**
    ("Migração controlada") on **2026-12-30T14:22:38Z** (run `52769096933`, headSha `75214fc`,
    conclusion `failure`); Etapa B (MASTER_ADMIN provisioning) was **skipped**. This is a pre-existing
    controlled-flow failure (logged historically in mission state) — not a code-level defect and not
    necessarily related to the login.
11. The API never receives `HOMOLOGACAO_MASTER_PASSWORD` (deleted in `scripts/render/start-api.mjs`);
    the login password is read **only** from the DB hash.
12. `test:render` cannot confirm live connectivity; it is an offline contract battery.
13. argon2 errors are handled (`.catch(() => false)` on the async `verify`).
14. The `audit_logs` insert inside the **anonymous** transaction passes the RLS policy **in theory**
    — verified as code; the live behavior at the target DB cannot be confirmed.

### 7.2 Hypotheses (not verified — cannot be proven without Render logs / Neon access)

- [ ] **H1 — rate-limit bucket failure** (e.g. `auth_rate_limit_buckets` missing a grant, schema
      drift, or an RLS/privilege denial at the runtime role) → `consume()` throws → 500. Symptoms: the
      login always 500s at the same step; `login:ip`/`login:account` bucket rows missing/wrong.
- [ ] **H2 — audit INSERT failure** (RLS policy/grant drift on `audit_logs`, append-only trigger edge,
      or `gen_random_uuid()`/`${}` injection error inside the raw SQL) → 500 at the insert point.
- [ ] **H3 — session creation failure** (insert into `sessions` failing — e.g. column/grant drift).
- [ ] **H4 — `resolvePrincipal` failure** (withAnonymous re-read returning a bad record or triggering
      the > 60 s `lastSeenAt` update, which writes to `sessions` — a privilege or trigger issue).
- [ ] **H5 — environment drift** (Neon role/policy drift since the deploy; the preflight at boot passed
      but the runtime path does not). Unlikely to be login-specific.
- [ ] **H6 — login-attempts burnout** → **429 RATE_LIMITED, not 500** (only if the account bucket
      exceeded 5 in 15 min). Secondary / ruled out as the cause of a 500.
- [ ] **H7 — a recent login-path code change** — **ruled out** for the non-MFA branch (see §7.1 #1).

No 500 in this path is expected from code alone; the evidence points at the **runtime environment /
Neon privileges / live state of the MASTER_ADMIN identity**, not at a static code defect.

## 8. Introducing PR / commit

**No login-path code change in PR #16/#17/#19/#20/#21 for the non-MFA branch.**
The only commit touching non-MFA-relevant files is `2caf7be` (Mission 6, 2026-12-29 00:15 UTC — forced
initial password change; `auth.service.ts` + `auth.guard.ts` + admin-gate UI), which introduced the
forced-change flow — its `auth.service.ts` changes are around the password-change path
(`changePassword`) and the forced-change gate; `auth.guard.ts` changes are the MFA gate
(`7f85895`, added for privileged principals — **not** triggered by the public login route).

**Verdict: the failure is pre-existing / environmental, not introduced by a recent PR.** The code in
`apps/api/src/identity/auth.service.ts` is unchanged in the email+password branch by the recent PRs;
the only recent login-adjacent change is the MFA-verified branch addition in `2ce6ce4`.

## 9. Minimal fix — not proposed (awaiting confirmation + authorization)

No safe fix can be proposed until the failing statement is confirmed. Required, in order:

1. Render API logs / problem-filter `http.error` line for correlationId
   `6568d718-d978-48fe-86a6-e8cd694e2889` → `errorName` + stage. (The log line the problem filter emits contains `errorName`; a `pg` SQLSTATE + position would
   pin the table.)
2. If it is a privilege/policy/RLS error → read-only Neon inspection (supervised by Diretor) of:
   - `GRANT`/`REVOKE` state of `jp2_runtime` on `auth_rate_limit_buckets`, `sessions`, `users`,
     `audit_logs` (column-level for `users`);
   - RLS/forced-RLS/policies on `audit_logs`;
   - `_prisma_migrations` vs the repository's migration list;
   - the MASTER_ADMIN identity's `status` / `password_hash` / `must_change_password` / `mfa_enabled` /
     `mfaEnrollments` (read-only).
3. Once confirmed → minimal, surgical fix (e.g. restore a missing grant, align the RLS/policy, or a
   one-line code fix) — **only after Diretor authorization**. Do NOT reset the password, create
   accounts, reprovision, revoke sessions, delete/recreate MFA, disable MFA, change Neon privileges,
   or run migrations — all are prohibited.

## 10. Files and lines (login path)

| File | Lines | Concern |
|---|---|---|
| `apps/api/src/identity/auth.service.ts` | 149–150 | `rateLimit.consume` (IP + account) — plain Error possible |
| `apps/api/src/identity/auth.service.ts` | 155–164 | user lookup, argon2 verify, 401 path (safe) |
| `apps/api/src/identity/auth.service.ts` | 168 | 409 MFA_ENROLLMENT_INVALID (not 500) |
| `apps/api/src/identity/auth.service.ts` | 181–199 | session create, users update, set_config, audit INSERT, skip team evidence |
| `apps/api/src/identity/auth.service.ts` | 200 | `resolvePrincipal` (withAnonymous + lastSeenAt update + buildPrincipal) |
| `apps/api/src/rate-limit/rate-limit.service.ts` | 18–50 | `consume` — plain `Error` on missing key / missing row; HMAC bucket key |
| `apps/api/src/database/database.service.ts` | 23–38 | `withContext` — 3 `set_config` (30 s timeout) |
| `apps/api/src/common/problem.filter.ts` | 14–46 | 500 → INTERNAL_ERROR; structured log (errorName only) |
| `apps/api/src/identity/auth.guard.ts` | 78–100 | guard: public login → short-circuit; session validation |
| `apps/web/components/admin/admin-gate.tsx` | 33–42 | mount: GET `/auth/session` — 401 ignored; others surface as error alert |
| `apps/web/components/admin-login.tsx` | 54–62 | submit `POST /auth/login` — error surfaced to the login shell |
| `apps/web/lib/admin-errors.ts` | 1–44 | formats the error + correlation ref (visible to the operator) |

## 11. Specific tests — current state and what to add

Current tests (all static, sandbox-verifiable):
- `apps/api/test/auth.e2e.ts` — public health, 401 invalid credentials, CSRF + MFA enrollment
  + replay protection, token rotation, logout, forced initial password change.
- `apps/api/src/identity/auth.guard.test.ts` — guard behavior.
- No test covers the exact path "login → 500" for the homologação MASTER_ADMIN with an unreachable
  or drifted `auth_rate_limit_buckets`/`audit_logs`/`sessions` — none exists.

**Specific tests to add (after confirmation):**
1. `auth.service` unit: `login` with an `auth_rate_limit_buckets` INSERT failure → 500
   `INTERNAL_ERROR` (not swallowed).
2. `auth.service` unit: `login` with an `audit_logs` INSERT failure → 500 (RLS/policy drift).
3. `auth.service` unit: `login` with an `sessions` INSERT failure → 500.
4. End-to-end regression for the exact failing configuration once confirmed.

## 12. Prohibited / pending operations

Not executed in this investigation (read-only): migrations, privilege changes, role changes, secrets,
password reset, new accounts, MFA deletion/re-creation, session revocation, session deletion,
deploy, env changes, commits, PRs, merges.

**Required before any correction:** Diretor authorization + (if needed) Render/Neon operational access
(Render logs/SHA; read-only Neon effective-privilege inspection). No correction stage may begin
without both.

## 13. One-line summary

A 500 on `POST /auth/login` (or the admin gate's `GET /auth/session`, undecided) for the homologação
MASTER_ADMIN **cannot be pinned statically**; the evidence points at the runtime environment / Neon
privileges / identity state, not at a recent code change. `6568d718-…` is the problem's correlation
ID; the failing service + SHA + exception remain unknown pending Render/Neon access. **No correction
has been applied or proposed** — awaiting Diretor authorization.
