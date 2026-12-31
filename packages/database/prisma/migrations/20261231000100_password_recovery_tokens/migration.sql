-- Password recovery (Mission — RECUPERAÇÃO DA SENHA MASTER).
--
-- A single-use, expiring, hashed-token authorization for the MASTER admin
-- recovery flow: the verified MFA code (consumed, atomically) authorizes the
-- exchange of a new password. The plaintext token is returned once to the
-- client and never persisted; the server stores only its SHA-256 hash, the
-- same hash-at-rest pattern the team-invite credential uses.
--
-- Pre-fix state (unmerged, this revision): the runtime role was granted
-- SELECT, INSERT and UPDATE on password_recovery_tokens, so a compromised or
-- careless runtime could fabricate a PENDING authorization, re-point it at
-- another user, or reactivate a consumed token directly, bypassing the MFA
-- verification entirely.
--
-- This revision removes every direct privilege on the token table and routes
-- every lifecycle operation through narrow SECURITY DEFINER functions, owned
-- by jp2_commerce_definer and executable by jp2_runtime:
--   1. jp2_recovery_issue — the ONLY creator of PENDING rows. It re-validates
--      the enrollment-backed identity (ACTIVE, verified, step consumed), the
--      user's ACTIVE status, the hash format (43-char base64url) and the
--      expiry (later than now, at most 11 minutes), marks stale PENDING rows
--      for the same user EXPIRED, inserts the new PENDING row and returns the
--      expiry. The user is derived from the enrollment — never from caller
--      input — so the credential can never be bound to a different user and
--      a caller cannot synthesize a valid enrollment state from nothing.
--   2. jp2_recover_password — the ONLY consumer. It re-validates the hash,
--      the token's PENDING status and expiry, and the user's ACTIVE status
--      inside the same atomic transaction that swaps the password, revokes
--      every session issued under the former credential, and consumes the
--      credential (USED). A stale or invalid credential is marked EXPIRED and
--      rejected; a PENDING-but-expired credential can never be reaccepted.
--
-- RLS: no direct grants exist on password_recovery_tokens, so no table policy
-- is needed — the runtime role cannot read, write or own the table. Access
-- goes through EXECUTE on the functions, which run as the definer role
-- (NOLOGIN, NOSUPERUSER, NOCREATEDB, INHERIT, NOBYPASSRLS). The definer role
-- holds the narrow table privileges it needs to run the functions.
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

-- The runtime role never touches this table — every lifecycle operation goes
-- through the SECURITY DEFINER functions below. The definer role holds the
-- narrow table privileges required to run them.
REVOKE ALL ON TABLE "password_recovery_tokens" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "password_recovery_tokens" TO jp2_commerce_definer;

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

-- Create the recovery credential. Validated exclusively through the
-- enrollment the MFA flow verified; the user identity is derived from the
-- enrollment, never from caller input. Failures are explicit and atomic.
CREATE FUNCTION "jp2_commerce"."jp2_recovery_issue"(
  p_enrollment_id UUID,
  p_token_hash TEXT,
  p_expires_at TIMESTAMP WITH TIME ZONE
) RETURNS TIMESTAMP WITH TIME ZONE LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
  v_user_status TEXT;
  v_password_hash TEXT;
  v_last_totp_step BIGINT;
BEGIN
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
  IF v_last_totp_step IS NULL THEN
    RAISE EXCEPTION 'MFA_STEP_NOT_CONSUMED';
  END IF;
  IF v_user_status <> 'ACTIVE' OR v_password_hash IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_ACTIVE';
  END IF;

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

ALTER FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, TEXT, TIMESTAMP WITH TIME ZONE) OWNER TO jp2_commerce_definer;

-- Module-private credential issuance: runtime EXECUTE only, PUBLIC revoked.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, TEXT, TIMESTAMP WITH TIME ZONE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_recovery_issue"(UUID, TEXT, TIMESTAMP WITH TIME ZONE) TO jp2_runtime;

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
    UPDATE public.password_recovery_tokens
      SET "status" = 'EXPIRED', "updated_at" = now()
      WHERE "token_hash" = p_token_hash AND "status" = 'PENDING';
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

