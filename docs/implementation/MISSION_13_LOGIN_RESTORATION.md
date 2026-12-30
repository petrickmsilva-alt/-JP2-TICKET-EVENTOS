# Mission 13 — Login MASTER_ADMIN: interface hardening + estado operacional

**Status:** Interface half delivered (code, typecheck, build, tests).
**Operational half (500 fix + homologação flow):** NOT completed — blocked on Render/Neon
operational evidence and Diretor authorization, exactly as Mission 12 documented. No fix was
fabricated and no operational change was applied.

**Branch / commit:** `arena/1f183844-jp2-ticket-eventos` (see PR). Content-identical to
`origin/main` `3a5401a` before this change; this document adds the Mission 13 interface work
only. No login-path, session, MFA, RLS, Neon, Render or database changes were made.

---

## 1. Interface half — delivered

### Files changed

| File | Change |
|---|---|
| `apps/web/components/password-field.tsx` | **NEW.** Shared accessible password input. Default hidden (`type="password"`). Toggle button `type="button"` (click never submits), fully keyboard-focusable, `aria-pressed` synced (`false`/`true`), `aria-label` ("Mostrar senha …"/"Ocultar senha …"), `aria-controls` pointing at the input, `title`, svg eye/eye-off icons (stroke currentColor, `aria-hidden`). Toggle only switches `type` — the typed value is **never reset**. `useId()` output is sanitized to `[a-zA-Z0-9_-]` before use as id. |
| `apps/web/components/admin-login.tsx` | `PasswordField` wired into **PasswordChangePanel** (3 fields: Senha atual / Nova senha / Confirmar nova senha) and the **login form** (Senha). Same labels, `autoComplete` hints and `minLength={12}` preserved; `name` attributes added (`currentPassword`/`newPassword`/`confirmPassword`/`password`). |
| `apps/web/app/premium.css` | **NEW block** (~lines 960–970, before `/* ---- Login (admin) polish ---- */`): `.mp-password-field-group` (grid gap 6px, mirrors `label` styling), `.mp-password-field-label`, `.mp-password-field` (position:relative), input (width 100%, right padding 46px for the toggle, focus outline 3px #78bba2), `.mp-password-toggle` (34×34 absolute right, transparent bg, hover/focus styles), `.mp-password-toggle-icon` + svg sizing. Uses the existing `--mp-*`/`--muted` tokens. |
| `apps/web/components/password-field.test.tsx` | **NEW.** 6 tests: default hidden + required/minLength contract; toggle preserves value + syncs aria-pressed; keyboard-focusable native button; value survives double toggle; autoComplete pass-through; form integration proving the typed value is submitted unchanged after a toggle cycle. |
| `apps/web/components/admin-login.test.tsx` | **NEW.** 3 tests: `AdminLogin` password hidden by default, focused toggle (Escape activeElement) never calls apiFetch; typed value preserved across toggles and submitted exactly as typed via `/auth/login`; `PasswordChangePanel` renders all three fields hidden and toggles independently. |

### Contract (mandatory functional-test dimensions, interface scope)

- **Eye icon to view password + closed eye to hide** — yes, two icons (open eye → hidden; eye-off → visible), swapped by `type`.
- **Hidden by default** — `useState(false)`, `type="password"`.
- **Toggle without clearing/modifying typed content** — toggle only flips `visible`; `value`/`onChange` are untouched. Proven by 6 `password-field.test.tsx` tests + 3 `admin-login.test.tsx` tests.
- **Icon click must not submit the form** — `type="button"`, verified at component level (`apiFetch` not called on toggle click).
- **Keyboard accessible** — native `<button>`, `focus()` moves `document.activeElement` to the toggle; `aria-controls`/`aria-pressed`/`aria-label` expose state to assistive tech.

### Tests / results (this pass, 2026-12-30)

- `corepack pnpm --filter @jp2/web test` — **22 files / 128 tests passed** (incl. 6 + 3 new).
- `corepack pnpm --filter @jp2/web typecheck` — **exit 0**.
- `corepack pnpm --filter @jp2/web build` — **exit 0** (Next.js build, static + dynamic routes).

---

## 2. Operational half — 500 fix (NOT completed, honestly stated)

### What is known (Mission 12, re-verified in this pass)

- The login path (`auth.service.ts` lines 148–204, non-MFA branch) is **unchanged** by recent PRs; PR #17 only touched the MFA-verified branch.
- The problem filter returns a correlated RFC 7807 problem (`code`/`detail`/`correlationId`) with no stack; the server-side structured log line additionally carries `errorName` (no stack, no stage).
- The non-MFA login path contains no provable static defect; Mission 12's facts: user lookup + argon2 (safe, `.catch`), session insert, users update, `audit_logs` insert (RLS policy passes for the login insert in theory), `resolvePrincipal`.
- Mission 3 controlled-flow Etapa A runs **FAILED** (latest `52769096933`, 6h before this pass; `52755021192`/`52740616096`/`52515028562` also failed) — pre-existing, not login-specific, and not a code defect.
- `render.yaml` sets `autoDeployTrigger: "off"` for Web and API — the live deployed SHA **is not provable from the sandbox**.

### What is missing (required to fix the 500 honestly)

1. **Render API logs for correlationId `6568d718-d978-48fe-86a6-e8cd694e2889`** → the server-side `http.error` structured log line, which carries `errorName` (plus correlationId, method, path, status, code — **not** a stage or stack). The client-facing problem body carries only `code`/`detail`/`correlationId`. Without the log line, no fix can be proven and every "fix" would be a hypothesis.
2. **Read-only Neon inspection** (Diretor-supervised): `GRANT`/`REVOKE` state on `auth_rate_limit_buckets`, `sessions`, `users` (column-level), `audit_logs`; forced-RLS/policies on `audit_logs`; `_prisma_migrations` vs repo list; MASTER_ADMIN identity state (`status`, `password_hash`, `must_change_password`, `mfa_enabled`, `mfa_enrollment`).
3. **Diretor authorization** for any operational correction (no password reset, no MFA changes, no session revocation, no migrations, no privilege changes).

### Minimal fix (once evidence exists, example shape — NOT executed)

- If it is a missing grant: restore the missing `GRANT` to `jp2_runtime` on the offending table (one-line migration or supervised read-only inspection + controlled script) — only after Diretor authorization.
- If it is RLS/policy drift: align the policy (e.g. `audit_insert_actor`) — supervised, one-shot.
- If it is an identity/flag problem (e.g. `must_change_password` stuck): the supported path is the normal Mission 13 flow — login → forced password change → clear flag — with no reset, no delete, no re-provisioning.
- If the state is an `mfa_enabled`/enrollment mismatch (login rejected with 409 `MFA_ENROLLMENT_INVALID` before any session is created): do **not** assume the forced-password-change recovery applies — the login is rejected server-side; it requires a deliberate Diretor-supervised check of the enrollment and the flag, not a client-side retry.

---

## 3. Mandatory functional test — status

| Dimension | Status |
|---|---|
| Open admin page → login loads with no 500 | **Blocked** — requires the live homologação. Interface verified locally. |
| Type email + password → toggle view/hide → submit | **Verified in interface tests** (jsdom + form submit → `apiFetch('/auth/login', { body: { email, password } })`). |
| Submit → reach MFA stage | **Blocked** — requires live homologação MASTER_ADMIN identity (local e2e uses `master@jp2.local`-style dev users, not the real identity). |
| Validate MFA → establish session | **Blocked** — same. |
| Access protected panel | **Blocked** — same. |
| Reload and confirm session per auth policy | **Blocked** — same. |

The local e2e suite (26/26 PASS earlier this session, `corepack pnpm --filter @jp2/api test:e2e`, 70.91 s) covers the full login → forced password change → re-auth flow against an embedded PostgreSQL — **it does not close the homologação 500**.

---

## 4. Files changed (this pass)

```
apps/web/components/password-field.tsx        (NEW)
apps/web/components/password-field.test.tsx   (NEW)
apps/web/components/admin-login.test.tsx      (NEW)
apps/web/components/admin-login.tsx           (MOD — import + 4 fields wired)
apps/web/app/premium.css                      (MOD — new password-field block)
docs/implementation/MISSION_12_LOGIN_500_INVESTIGATION.md (NEW — Mission 12 report, carried over)
```

**No** API/auth/session/MFA/RLS/Neon/Render code was changed. No operational command was run.

---

## 5. Exactly what the Diretor must provide to finish Mission 13

1. Render API logs (or the problem-filter `http.error` line) for `6568d718-d978-48fe-86a6-e8cd694e2889` — `errorName` + method/path/status (the line carries no stage or stack).
2. Read-only Neon access to the homologação database (supervised).
3. Authorization for the minimal correction (if any), with the exact script/SQL shown before execution.

Once (1)–(3) are provided, the fix, the homologação login+MFA evidence, and the PR can be completed in a single pass.
