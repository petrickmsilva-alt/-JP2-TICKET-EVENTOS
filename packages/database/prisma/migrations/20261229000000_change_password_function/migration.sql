-- Privileged identity operation: change the authenticated user's password and
-- revoke every session issued under the former credential. Mirrors the
-- jp2_commerce.jp2_register_buyer precedent: the runtime role never writes
-- users.password_hash directly, this narrow SECURITY DEFINER function does,
-- re-deriving the identity from the RLS context and nothing else.
CREATE FUNCTION "jp2_commerce"."jp2_change_password"(
  p_user_id UUID,
  p_password_hash TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_current_user UUID := jp2_current_user_id();
BEGIN
  IF v_current_user IS NULL OR v_current_user <> p_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF p_password_hash IS NULL OR p_password_hash NOT LIKE '$argon2id$%'
    OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_PASSWORD_HASH';
  END IF;

  UPDATE "users"
    SET "password_hash" = p_password_hash,
        "must_change_password" = false,
        "updated_at" = now()
    WHERE "id" = p_user_id;

  UPDATE "sessions"
    SET "revoked_at" = now(), "mfa_verified_at" = NULL
    WHERE "user_id" = p_user_id AND "revoked_at" IS NULL;

  RETURN p_user_id;
END;
$jp2$;

REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_change_password"(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_change_password"(UUID, TEXT) TO jp2_runtime;
-- The definer is pinned: the function runs with the migration owner's rights and
-- never with the runtime caller's. Privilege is granted by EXECUTE only.
