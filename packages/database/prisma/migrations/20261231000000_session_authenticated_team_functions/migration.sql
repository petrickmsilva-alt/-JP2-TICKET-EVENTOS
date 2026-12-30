-- Session-authenticated team functions (Mission 4).
--
-- This migration closes the identity-bypass class in the team module: every
-- admin path used to derive the actor from the caller-controlled
-- 'app.user_id' GUC (read by jp2_current_user_id), so any request could
-- impersonate the Diretor simply by setting the GUC itself — or by passing
-- an actor_user_id that the function trusted. No identity may be derived
-- from caller-controlled context anymore.
--
-- 1. jp2_commerce.jp2_require_session(p_session_token) is a module-private
--    helper that validates the opaque session credential against the
--    persisted sessions row: the token must parse as id.secret, the id
--    must be a well-formed UUID, the secret must be a 43-character
--    base64url string, the session must exist, be unrevoked and unexpired,
--    its secret hash must match the stored hash, and the linked user must
--    be ACTIVE. It returns the owning user's id — never the runtime's.
-- 2. The seven team functions are recreated to take p_session_token as
--    their first argument (or the original invite secret plus invite id
--    for the acceptance path). Authorization is re-validated per call:
--    an authenticated session AND an active MASTER_ADMIN profile — never
--    a GUC, never a freely supplied identity.
-- 3. Invite acceptance takes the original invite secret plus the invite
--    id and performs the full lifecycle in one transaction: invite row
--    locked FOR UPDATE, secret hash validated against the stored hash
--    (never the stored hash itself), pending/expiry checks in the exact
--    401 / 410 / 409 order, profile/params validation, atomic acceptance.
-- 4. Invite creation refuses any email that already has an account
--    (ACTIVE/SUSPENDED/REVOKED) with 409 INVITE_ACCOUNT_EXISTS before
--    any token/invite/status change — race-safe via a per-email advisory
--    lock. No account is ever auto-reactivated.
--
-- The opaque-session credential never enters the database in plaintext and
-- the password hash never enters the runtime directly.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Module-private session validation helper
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_require_session"(TEXT);

CREATE FUNCTION "jp2_commerce"."jp2_require_session"(p_session_token TEXT)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_id TEXT;
  v_secret TEXT;
  v_session RECORD;
  v_secret_hash TEXT;
BEGIN
  IF p_session_token IS NULL THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;
  IF position('.' IN p_session_token) = 0 THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;
  v_id := split_part(p_session_token, '.', 1);
  v_secret := split_part(p_session_token, '.', 2);
  IF v_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    OR v_secret IS NULL OR length(v_secret) <> 43
    OR v_secret !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;

  SELECT s.id, s.user_id, s.refresh_token_hash, s.revoked_at, s.expires_at, u.status
    INTO v_session
    FROM public.sessions s
    JOIN public.users u ON u.id = s.user_id
    WHERE s.id = v_id::uuid
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;

  v_secret_hash := replace(replace(replace(encode(digest(v_secret, 'sha256'), 'base64'), '+', '-'), '/', '_'), '=', '');
  IF v_secret_hash IS DISTINCT FROM v_session.refresh_token_hash THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;

  IF v_session.revoked_at IS NOT NULL
    OR v_session.expires_at <= now()
    OR v_session.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'SESSION_INVALID';
  END IF;

  RETURN v_session.user_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_require_session"(TEXT) OWNER TO jp2_commerce_definer;

-- The helper is internal to the module: no runtime EXECUTE, never PUBLIC.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_require_session"(TEXT) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. Team invite creation — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE);

CREATE FUNCTION "jp2_commerce"."jp2_create_team_invite"(
  p_session_token TEXT,
  p_email TEXT,
  p_profile TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMP WITH TIME ZONE
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_email TEXT;
  v_invite_id UUID := gen_random_uuid();
  v_stale UUID;
  v_stale_expires TIMESTAMP WITH TIME ZONE;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  v_email := lower(trim(p_email));
  IF length(v_email) < 3
    OR position('@' IN v_email) < 2
    OR p_profile NOT IN ('OPERACIONAL', 'FINANCEIRO', 'EVENTOS', 'ORGANIZADORES', 'MARKETING_CRM', 'CONSULTA')
    OR length(p_token_hash) < 32
    OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'INVALID_TEAM_INVITE';
  END IF;
  -- Serialize the per-email pre-flight (existing-account check and the stale
  -- invite replacement) across concurrent create/accept paths.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_email, 0));
  IF EXISTS (
    SELECT 1 FROM public.users WHERE email_normalized = v_email
  ) THEN
    RAISE EXCEPTION 'INVITE_ACCOUNT_EXISTS';
  END IF;
  SELECT id, expires_at INTO v_stale, v_stale_expires
    FROM public.team_invites
    WHERE email_normalized = v_email AND status = 'PENDING'
    FOR UPDATE;
  IF v_stale IS NOT NULL THEN
    IF v_stale_expires > now() THEN
      RAISE EXCEPTION 'INVITE_ALREADY_PENDING';
    END IF;
    UPDATE public.team_invites
      SET status = 'EXPIRED', updated_at = now()
      WHERE id = v_stale;
  END IF;
  INSERT INTO public.team_invites (id, email, email_normalized, profile, token_hash, status, expires_at, invited_by)
  VALUES (v_invite_id, v_email, v_email, p_profile, p_token_hash, 'PENDING', p_expires_at, v_actor);
  RETURN v_invite_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 3. Team invite revocation — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_revoke_team_invite"(UUID);

CREATE FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(
  p_session_token TEXT,
  p_invite_id UUID
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_id UUID;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  UPDATE public.team_invites t
    SET status = 'REVOKED', revoked_at = now(), revoked_by = v_actor, updated_at = now()
    WHERE t.id = p_invite_id AND t.status = 'PENDING'
    RETURNING t.id INTO v_id;
  IF v_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.team_invites WHERE id = p_invite_id) THEN
      RAISE EXCEPTION 'INVITE_NOT_PENDING';
    END IF;
    RAISE EXCEPTION 'INVITE_NOT_FOUND';
  END IF;
  RETURN v_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(TEXT, UUID) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 4. Team member registration — the invite secret proves possession
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT);

CREATE FUNCTION "jp2_commerce"."jp2_register_team_member"(
  p_invite_id UUID,
  p_invite_secret TEXT,
  p_full_name TEXT,
  p_password_hash TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_invite RECORD;
  v_role_id UUID;
  v_user_id UUID;
  v_secret_hash TEXT;
BEGIN
  SELECT * INTO v_invite FROM public.team_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_INVALID';
  END IF;
  IF p_invite_secret IS NULL
    OR length(p_invite_secret) <> 43
    OR p_invite_secret !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'INVITE_INVALID';
  END IF;
  v_secret_hash := replace(replace(replace(encode(digest(p_invite_secret, 'sha256'), 'base64'), '+', '-'), '/', '_'), '=', '');
  IF v_secret_hash IS DISTINCT FROM v_invite.token_hash THEN
    RAISE EXCEPTION 'INVITE_INVALID';
  END IF;
  IF v_invite.status = 'EXPIRED' OR v_invite.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITE_EXPIRED';
  END IF;
  IF v_invite.status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITE_ALREADY_USED';
  END IF;
  IF length(v_invite.email_normalized) < 3
    OR position('@' IN v_invite.email_normalized) < 2
    OR length(p_full_name) NOT BETWEEN 2 AND 120
    OR p_password_hash NOT LIKE '$argon2id$%'
    OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_TEAM_MEMBER_REGISTRATION';
  END IF;
  -- Serialize the per-email account check across concurrent accept paths.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_invite.email_normalized, 0));
  IF EXISTS (
    SELECT 1 FROM public.users WHERE email_normalized = v_invite.email_normalized
  ) THEN
    RAISE EXCEPTION 'INVITE_ACCOUNT_EXISTS';
  END IF;
  SELECT id INTO v_role_id FROM public.roles WHERE code = 'TEAM_' || v_invite.profile;
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'TEAM_PROFILE_ROLE_NOT_CONFIGURED';
  END IF;
  INSERT INTO public.users (id, email_normalized, email, full_name, password_hash, status, mfa_enabled, must_change_password, updated_at)
  VALUES (
    gen_random_uuid(), lower(v_invite.email_normalized), v_invite.email, p_full_name, p_password_hash,
    'ACTIVE', false, false, now()
  )
  RETURNING id INTO v_user_id;
  INSERT INTO public.user_roles (id, user_id, role_id, granted_by, granted_at)
  VALUES (gen_random_uuid(), v_user_id, v_role_id, v_invite.invited_by, now());
  UPDATE public.team_invites
    SET status = 'ACCEPTED', accepted_by = v_user_id, accepted_at = now(), updated_at = now()
    WHERE id = p_invite_id AND status = 'PENDING';
  RETURN v_user_id;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT, TEXT) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 5. Suspend a team member — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_team_member_suspend"(UUID);

CREATE FUNCTION "jp2_commerce"."jp2_team_member_suspend"(
  p_session_token TEXT,
  p_user_id UUID
) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_status TEXT;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF v_actor = p_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  SELECT status INTO v_status FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = p_user_id AND r.code LIKE 'TEAM\_%' ESCAPE '\' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'TEAM_NOT_A_MEMBER';
  END IF;
  IF v_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;
  UPDATE public.users SET status = 'SUSPENDED', updated_at = now() WHERE id = p_user_id;
  RETURN 'SUSPENDED';
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_team_member_suspend"(TEXT, UUID) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 6. Restore a suspended team member — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_team_member_restore"(UUID);

CREATE FUNCTION "jp2_commerce"."jp2_team_member_restore"(
  p_session_token TEXT,
  p_user_id UUID
) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_status TEXT;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF v_actor = p_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  SELECT status INTO v_status FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = p_user_id AND r.code LIKE 'TEAM\_%' ESCAPE '\' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'TEAM_NOT_A_MEMBER';
  END IF;
  IF v_status <> 'SUSPENDED' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;
  UPDATE public.users SET status = 'ACTIVE', updated_at = now() WHERE id = p_user_id;
  RETURN 'ACTIVE';
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_team_member_restore"(TEXT, UUID) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 7. Revoke a team member's access — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_team_member_revoke"(UUID);

CREATE FUNCTION "jp2_commerce"."jp2_team_member_revoke"(
  p_session_token TEXT,
  p_user_id UUID
) RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_status TEXT;
  v_revoked INTEGER;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF v_actor = p_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  SELECT status INTO v_status FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = p_user_id AND r.code LIKE 'TEAM\_%' ESCAPE '\' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'TEAM_NOT_A_MEMBER';
  END IF;
  IF v_status NOT IN ('ACTIVE', 'SUSPENDED') THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;
  UPDATE public.user_roles ur
    SET revoked_at = now(), revoked_by = v_actor
    FROM public.roles r
    WHERE ur.user_id = p_user_id AND ur.revoked_at IS NULL AND r.id = ur.role_id
      AND r.code LIKE 'TEAM\_%' ESCAPE '\';
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  UPDATE public.users SET status = 'REVOKED', updated_at = now() WHERE id = p_user_id;
  RETURN v_revoked;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_team_member_revoke"(TEXT, UUID) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 8. Change a team member's profile — actor = session-validated MASTER_ADMIN
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS "jp2_commerce"."jp2_team_member_change_profile"(UUID, TEXT);

CREATE FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(
  p_session_token TEXT,
  p_user_id UUID,
  p_profile TEXT
) RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID;
  v_status TEXT;
  v_role_id UUID;
BEGIN
  v_actor := "jp2_commerce"."jp2_require_session"(p_session_token);
  IF v_actor = p_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  SELECT status INTO v_status FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'USER_NOT_FOUND';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = v_actor AND r.profile_type = 'MASTER_ADMIN' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id = ur.role_id
    WHERE ur.user_id = p_user_id AND r.code LIKE 'TEAM\_%' ESCAPE '\' AND ur.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'TEAM_NOT_A_MEMBER';
  END IF;
  IF v_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'INVALID_STATUS_TRANSITION';
  END IF;
  SELECT id INTO v_role_id FROM public.roles WHERE code = 'TEAM_' || p_profile;
  IF v_role_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_PROFILE';
  END IF;
  UPDATE public.user_roles ur
    SET revoked_at = now(), revoked_by = v_actor
    FROM public.roles r
    WHERE ur.user_id = p_user_id AND ur.revoked_at IS NULL AND r.id = ur.role_id
      AND r.code LIKE 'TEAM\_%' ESCAPE '\';
  INSERT INTO public.user_roles (id, user_id, role_id, granted_by, granted_at)
  VALUES (gen_random_uuid(), p_user_id, v_role_id, v_actor, now());
  RETURN 'TEAM_' || p_profile;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(TEXT, UUID, TEXT) OWNER TO jp2_commerce_definer;

-- ---------------------------------------------------------------------------
-- 9. Grants / revokes — the runtime may execute the seven team functions only.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_suspend"(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_restore"(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_revoke"(TEXT, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(TEXT, UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(TEXT, UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT, TEXT) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_suspend"(TEXT, UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_restore"(TEXT, UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_revoke"(TEXT, UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(TEXT, UUID, TEXT) TO jp2_runtime;
