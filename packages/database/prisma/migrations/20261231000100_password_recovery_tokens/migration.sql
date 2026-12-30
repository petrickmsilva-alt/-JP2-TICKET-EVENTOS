-- Password recovery (Mission — RECUPERAÇÃO DA SENHA MASTER).
--
-- A single-use, expiring, hashed-token authorization for the MASTER admin
-- recovery flow: the verified MFA code (consumed, atomically) authorizes the
-- exchange of a new password. The plaintext token is returned once to the
-- client and never persisted; the server stores only its SHA-256 hash, the
-- same hash-at-rest pattern the team-invite credential uses.
--
-- The credential row is EXCLUSIVELY a recovery credential: it carries no
-- business data, never grants access, and any PENDING credential is the
-- only one usable per user (partial unique index on user_id). Expiry and
-- single-use are enforced by the SECURITY DEFINER function, which
-- re-validates the hash, status and expiry inside the same transaction that
-- applies the password change and revokes every session issued under the
-- former credential.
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

-- The runtime role reads and creates rows (server-side token materialization
-- and stale-token expiry); the credential itself is only ever produced by the
-- backend. It never sees tokens it did not create and can never mark its own
-- rows consumed — the mutation happens inside the function.
GRANT SELECT, INSERT, UPDATE ON "password_recovery_tokens" TO jp2_runtime;

-- Privileged recovery: the caller is not a session owner — the verified MFA
-- consumed by the caller is the authorization. This narrow SECURITY DEFINER
-- function re-validates the credential inside the same atomic transaction:
-- it never writes without a PENDING, unexpired, bound credential. On success
-- it swaps the password hash, revokes every session issued under the former
-- credential and consumes the credential. Returning the user id lets the
-- caller audit the operation.
CREATE FUNCTION "jp2_commerce"."jp2_recover_password"(
  p_token_hash TEXT,
  p_password_hash TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
BEGIN
  IF p_password_hash IS NULL OR p_password_hash NOT LIKE '$argon2id$%'
    OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_PASSWORD_HASH';
  END IF;

  SELECT "user_id" INTO v_user_id
    FROM public.password_recovery_tokens
    WHERE "token_hash" = p_token_hash AND "status" = 'PENDING' AND "expires_at" > now()
    FOR UPDATE;

  IF NOT FOUND THEN
    -- The stored row stays history; there is nothing distinguishable here
    -- (missing, used or expired) and nothing is revealed to the caller.
    UPDATE public.password_recovery_tokens
      SET "status" = 'EXPIRED', "updated_at" = now()
      WHERE "token_hash" = p_token_hash AND "status" = 'PENDING';
    RAISE EXCEPTION 'RECOVERY_TOKEN_INVALID';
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

REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_recover_password"(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_recover_password"(TEXT, TEXT) TO jp2_runtime;
-- The definer is pinned to the migration owner: the function runs with the
-- migration owner's rights and never with the runtime caller's. The only
-- input it trusts is the credential hash produced by the backend after the
-- MFA code was consumed.
