-- Password recovery (Mission — RECUPERAÇÃO DA SENHA MASTER).
--
-- Single-use, expiring, hashed-token authorization for the MASTER admin
-- recovery flow: a legitimately verified MFA code (consumed, atomically)
-- authorizes the exchange of a new password. The plaintext token is returned
-- once to the client and never persisted; the server stores only its SHA-256
-- hash, the same hash-at-rest pattern the team-invite credential uses.
--
-- Pre-fix state (unmerged, this revision): the runtime role was granted
-- SELECT, INSERT and UPDATE on password_recovery_tokens, so a compromised or
-- careless runtime could fabricate a PENDING authorization, re-point it at
-- another user, or reactivate a consumed token directly, bypassing the MFA
-- verification entirely.
--
-- This revision removes every direct privilege on the credential tables and
-- routes every lifecycle operation through narrow SECURITY DEFINER functions,
-- owned by jp2_commerce_definer (NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE,
-- INHERIT, NOBYPASSRLS) and executable by jp2_runtime only:
--   1. jp2_recovery_issue — the ONLY creator of PENDING rows AND of the
--      single-use MFA proof. It re-validates the enrollment (ACTIVE, verified,
--      step still equal to the one the request consumed), the user's ACTIVE
--      status, the hash shape (43-char base64url) and the expiry bounds, then
--      atomically consumes the MFA proof for this step and inserts the token.
--      The proof is unique per (user, step) and can never be re-minted — not
--      by the service, not by a raw runtime caller, not by a retry.
--   2. jp2_recovery_validate — a read-only gate. It re-validates the
--      credential hash, keeps the credential's PENDING/unexpired/bound check
--      as the single public contract the backend calls BEFORE any
--      same-as-current comparison. It changes nothing.
--   3. jp2_recover_password — the ONLY consumer. It re-validates the hash,
--      the token's PENDING status and expiry, the bound user and the user's
--      ACTIVE status inside the same atomic transaction that swaps the
--      password, revokes every session issued under the former credential
--      and consumes the credential (USED). A stale or invalid credential is
--      rejected and never re-accepted; the next legitimate issuance expires
--      any stale PENDING rows for the user (swept, never left usable).
--
-- RLS: no direct grants exist on either credential table, so no table policy
-- is needed — the runtime role cannot read, write or own them. Access goes
-- through EXECUTE on the functions, which run as the definer role.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE "password_recovery_tokens" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "password_recovery_tokens_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "password_recovery_tokens_status_check" CHECK ("status" IN ('PENDING', 'USED', 'EXPIRED')),
  CONSTRAINT "password_recovery_tokens_token_hash_unique" UNIQUE ("token_hash"),
  CONSTRAINT "password_recovery_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);

CREATE INDEX "password_recovery_tokens_user_id_status_idx" ON "password_recovery_tokens" ("user_id", "status");

-- At most one usable (PENDING) recovery credential per user. Stale rows kept
-- as history (USED / EXPIRED) never block a new credential.
CREATE UNIQUE INDEX "uq_password_recovery_tokens_pending_user"
  ON "password_recovery_tokens" ("user_id")
  WHERE "status" = 'PENDING';

-- A single-use proof that the MFA code for this request was consumed by the
-- enrollment. It is unique per (user, TOTP step): the same step can never
-- authorize more than one credential — the service cannot re-mint a proof for
-- the same step, a raw caller cannot either, and the definition can never be
-- forged by jp2_runtime (no grants, EXECUTE on the function only).
CREATE TABLE "recovery_mfa_proofs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "enrollment_id" UUID NOT NULL,
  "mfa_step" BIGINT NOT NULL,
  "consumed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "recovery_mfa_proofs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "recovery_mfa_proofs_mfa_step_positive" CHECK ("mfa_step" > 0),
  CONSTRAINT "recovery_mfa_proofs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "recovery_mfa_proofs_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "mfa_enrollments"("id") ON DELETE CASCADE
);

CREATE UNIQUE INDEX "uq_recovery_mfa_proofs_user_step"
  ON "recovery_mfa_proofs" ("user_id", "mfa_step");

-- The runtime role never touches either table — every lifecycle operation
-- goes through the SECURITY DEFINER functions below. The definer role holds
-- the narrow table privileges required to run them.
REVOKE ALL ON TABLE "password_recovery_tokens" FROM PUBLIC;
REVOKE ALL ON TABLE "recovery_mfa_proofs" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "password_recovery_tokens" TO jp2_commerce_definer;
GRANT SELECT, INSERT ON "recovery_mfa_proofs" TO jp2_commerce_definer;

-- The definer needs the same narrow, column-level capability on users that
-- jp2_change_password relies on: updating the password-hash columns inside
-- its own SECURITY DEFINER context. The columns it inherits by role
-- membership (updated_at) are not listed here — the grant only covers what
-- the definer does not already hold.
GRANT UPDATE ("password_hash", "must_change_password") ON "users" TO jp2_commerce_definer;

DO $jp2$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_commerce_definer') THEN
    RAISE EXCEPTION 'Create jp2_commerce_definer before applying this migration';
  END IF;
  IF NOT pg_has_role('jp2_commerce_definer', 'jp2_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'Grant jp2_runtime to jp2_commerce_definer before applying this migration';
  END IF;
END;
$jp2$;

-- Create the recovery credential. The proof for the consumed MFA step is
-- consumed atomically with the token insert: the same step can never
-- authorize more than one credential. The user identity is derived from the
-- enrollment — never from caller input. Failures are explicit and atomic.
CREATE FUNCTION "jp2_commerce"."jp2_recovery_issue"(
  p_enrollment_id UUID,
  p_step BIGINT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMP WITH TIME ZONE
) RETURNS TIMESTAMP WITH TIME ZONE LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
  v_user_status TEXT;
  v_password_hash TEXT;
  v_last_totp_step BIGINT;
BEGIN
  IF p_step IS NULL OR p_step <= 0 THEN
    RAISE EXCEPTION 'INVALID_STEP';
  END IF;
  IF p_token_hash IS NULL
    OR length(p_token_hash) <> 43
    OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'INVALID_TOKEN_HASH';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'INVALID_EXPIRY';
  END IF;
  IF p_expires_at > now() + interval '11 minutes' THEN
    RAISE EXCEPTION 'EXPIRY_TOO_LONG';
  END IF;

  SELECT e.user_id, u.status, u.password_hash, e.last_totp_step
    INTO v_user_id, v_user_status, v_password_hash, v_last_totp_step
    FROM public.mfa_enrollments e
    JOIN public.users u ON u.id = e.user_id
    WHERE e.id = p_enrollment_id
      AND e.status = 'ACTIVE'
      AND e.revoked_at IS NULL
      AND e.verified_at IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MFA_ENROLLMENT_INVALID';
  END IF;
  -- The step consumed by THIS request must be the very step the enrollment
  -- currently holds — a stale or replayed step fails here.
  IF v_last_totp_step IS NULL OR v_last_totp_step <> p_step THEN
    RAISE EXCEPTION 'MFA_STEP_NOT_CONSUMED';
  END IF;
  IF v_user_status <> 'ACTIVE' OR v_password_hash IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_ACTIVE';
  END IF;

  -- Serialize the per-(user, step) proof issuance so the same TOTP proof can
  -- never mint two authorizations — even under concurrent requests.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':mfa_proof:' || p_step::text, 0));

  IF EXISTS (SELECT 1 FROM public.recovery_mfa_proofs WHERE "user_id" = v_user_id AND "mfa_step" = p_step) THEN
    RAISE EXCEPTION 'MFA_PROOF_REPLAY';
  END IF;

  INSERT INTO public.recovery_mfa_proofs (id, user_id, enrollment_id, mfa_step, consumed_at, created_at)
  VALUES (gen_random_uuid(), v_user_id, p_enrollment_id, p_step, now(), now());

  -- Serialize the per-user transition so at most one PENDING credential is
  -- ever issued per user.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':recovery_token', 0));
  UPDATE public.password_recovery_tokens
    SET "status" = 'EXPIRED', "updated_at" = now()
    WHERE "user_id" = v_user_id AND "status" = 'PENDING';

  INSERT INTO public.password_recovery_tokens (id, user_id, token_hash, status, expires_at, created_at, updated_at)
  VALUES (gen_random_uuid(), v_user_id, p_token_hash, 'PENDING', p_expires_at, now(), now());
  RETURN p_expires_at;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, BIGINT, TEXT, TIMESTAMP WITH TIME ZONE) OWNER TO jp2_commerce_definer;

-- Module-private credential issuance: runtime EXECUTE only, PUBLIC revoked.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, BIGINT, TEXT, TIMESTAMP WITH TIME ZONE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, BIGINT, TEXT, TIMESTAMP WITH TIME ZONE) TO jp2_runtime;

-- Read-only authorization gate. It validates the credential's hash, its
-- PENDING status, its expiry and its binding to the expected account — the
-- same checks the consumer performs — without changing any state. The
-- backend calls this BEFORE any same-as-current comparison so a request
-- carrying an invalid credential can never observe whether a proposed
-- password matches the current one.
CREATE FUNCTION "jp2_commerce"."jp2_recovery_validate"(
  p_token_hash TEXT,
  p_expected_user_id UUID
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
BEGIN
  IF p_token_hash IS NULL
    OR length(p_token_hash) <> 43
    OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'INVALID_TOKEN_HASH';
  END IF;
  IF p_expected_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_EXPECTED_USER';
  END IF;

  SELECT "user_id" INTO v_user_id
    FROM public.password_recovery_tokens
    WHERE "token_hash" = p_token_hash AND "status" = 'PENDING' AND "expires_at" > now();

  IF NOT FOUND OR v_user_id IS DISTINCT FROM p_expected_user_id THEN
    RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
  END IF;

  RETURN v_user_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_recovery_validate"(TEXT, UUID) OWNER TO jp2_commerce_definer;

-- Read-only validation gate: runtime EXECUTE only, PUBLIC revoked.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_recovery_validate"(TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_recovery_validate"(TEXT, UUID) TO jp2_runtime;

-- Privileged recovery: the MFA-verified credential is the ONLY authorization.
-- This narrow SECURITY DEFINER function re-validates the credential inside
-- the same atomic transaction: it never swaps the password, revokes sessions
-- or consumes the credential without a PENDING, unexpired credential bound to
-- the caller (p_expected_user_id). Nothing in the request body is trusted —
-- the token hash alone authorizes, and it authorizes for exactly one account.
CREATE FUNCTION "jp2_commerce"."jp2_recover_password"(
  p_token_hash TEXT,
  p_password_hash TEXT,
  p_expected_user_id UUID
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
  v_status TEXT;
  v_current_password_hash TEXT;
BEGIN
  IF p_token_hash IS NULL
    OR length(p_token_hash) <> 43
    OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'INVALID_TOKEN_HASH';
  END IF;
  IF p_password_hash IS NULL
    OR p_password_hash NOT LIKE '$argon2id$%'
    OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_PASSWORD_HASH';
  END IF;
  IF p_expected_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_EXPECTED_USER';
  END IF;

  SELECT "user_id" INTO v_user_id
    FROM public.password_recovery_tokens
    WHERE "token_hash" = p_token_hash AND "status" = 'PENDING' AND "expires_at" > now()
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
  END IF;

  -- A credential issued to one account is never honored for another. The
  -- expected user is the only identity the caller may claim; the token is
  -- the only authorization it may consume.
  IF v_user_id IS DISTINCT FROM p_expected_user_id THEN
    RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
  END IF;

  SELECT "status", "password_hash" INTO v_status, v_current_password_hash
    FROM public.users
    WHERE "id" = v_user_id;

  IF v_status IS DISTINCT FROM 'ACTIVE' OR v_current_password_hash IS NULL THEN
    RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
  END IF;
  IF p_password_hash = v_current_password_hash THEN
    RAISE EXCEPTION 'PASSWORD_SAME_AS_CURRENT';
  END IF;

  UPDATE public.users
    SET "password_hash" = p_password_hash,
        "must_change_password" = false,
        "updated_at" = now()
    WHERE "id" = v_user_id;

  UPDATE public.sessions
    SET "revoked_at" = now(), "mfa_verified_at" = NULL
    WHERE "user_id" = v_user_id AND "revoked_at" IS NULL;

  UPDATE public.password_recovery_tokens
    SET "status" = 'USED', "consumed_at" = now(), "updated_at" = now()
    WHERE "token_hash" = p_token_hash AND "status" = 'PENDING';

  RETURN v_user_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_recover_password"(TEXT, TEXT, UUID) OWNER TO jp2_commerce_definer;

-- Privileged recovery: runtime EXECUTE only, PUBLIC revoked. The definer is
-- pinned to jp2_commerce_definer; the function runs with the definer's
-- rights and never with the runtime caller's. The only input it trusts is
-- the credential hash produced by the backend after the MFA code was consumed.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_recover_password"(TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_recover_password"(TEXT, TEXT, UUID) TO jp2_runtime;
