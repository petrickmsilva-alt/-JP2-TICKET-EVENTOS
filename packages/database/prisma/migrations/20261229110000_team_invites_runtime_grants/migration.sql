-- Team invite runtime hardening (Mission 7).
--
-- 1. The users status check gains the two lifecycle statuses the sócio
--    lifecycle needs (SUSPENDED, REVOKED) — the initial constraint only allowed
--    PENDING_VERIFICATION / ACTIVE / BLOCKED. No other status enters.
-- 2. team_invites gets the runtime grant it needs for admin reads only
--    (SELECT). All invite writes — creation, revocation, acceptance and the
--    expired/replacement transition — go through the narrow SECURITY DEFINER
--    functions below: the runtime role can never INSERT into team_invites and
--    can never manufacture an invite or a token. Invite creation and change
--    are authorization-checked operations: the actor is re-derived from the
--    RLS context and must be a MASTER_ADMIN, and the invite row is the
--    credential.
-- 3. Identity rows stay behind backend authorization: the runtime role never
--    inserts into users or user_roles directly, and never sets user status.
--    Every identity-table mutation that the team module needs goes through a
--    narrow SECURITY DEFINER function (owned by jp2_commerce_definer), with the
--    inviter/actor derived from the invite row or the RLS context — never from
--    caller-supplied identity. Mirrors the jp2_commerce.jp2_register_buyer
--    precedent.

ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_status_check";
ALTER TABLE "users" ADD CONSTRAINT "users_status_check"
  CHECK ("status" IN ('PENDING_VERIFICATION', 'ACTIVE', 'BLOCKED', 'SUSPENDED', 'REVOKED'));

GRANT SELECT ON "team_invites" TO jp2_runtime;

-- The SECURITY DEFINER functions act as the definer role when they run:
-- they must hold the privilege they need to write the tables they mutate.
-- The runtime role never writes team_invites at all — creation, revocation,
-- acceptance and the replacement transition all happen inside the functions.
GRANT SELECT, INSERT, UPDATE ON "team_invites" TO jp2_commerce_definer;

-- Narrow privileges for the identity-mutation functions, granted to the
-- NOLOGIN definer (never to jp2_runtime directly).
GRANT UPDATE ("status") ON "users" TO jp2_commerce_definer;
GRANT UPDATE ("revoked_at", "revoked_by") ON "user_roles" TO jp2_commerce_definer;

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

-- Create a team invite: the actor is derived from the RLS context and must be
-- a MASTER_ADMIN (the Diretor) — a sócio can never create invites. The profile
-- is validated against the catalog before any write; any stale PENDING invite
-- for the same normalized email (expired but not yet replaced) is atomically
-- marked EXPIRED and kept as history before the new invite is inserted — the
-- partial unique index on (email_normalized) WHERE status = 'PENDING' then
-- proves at most one usable invite per email. The token hash is stored as
-- given: the plaintext token is never allowed to enter the database.
CREATE FUNCTION "jp2_commerce"."jp2_create_team_invite"(
  p_email TEXT,
  p_profile TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMP WITH TIME ZONE
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_email TEXT;
  v_invite_id UUID := gen_random_uuid();
  v_stale UUID;
  v_stale_expires TIMESTAMP WITH TIME ZONE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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
  -- Serialize the replacement of a stale pending invite on this email.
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

-- Revoke a pending invite: authorization-checked (MASTER_ADMIN via the RLS
-- context), and the revocation is conditional on the invite still being
-- PENDING at write time. A row that acceptance has already won cannot be
-- revoked — the function raises INVITE_NOT_PENDING and the caller reports a
-- conflict, never a false success.
CREATE FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(p_invite_id UUID)
RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_id UUID;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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

-- Provision a sócio: the user row and its single team role grant. The invite
-- row is re-derived and re-validated from inside the function (it is the
-- credential), the grant is scoped to the profile's pre-provisioned role, and
-- the inviter comes from the invite row — never from the caller. The invite is
-- consumed atomically: acceptance, the user row and the role grant commit or
-- abort together, and the credential cannot be replayed after this call.
CREATE FUNCTION "jp2_commerce"."jp2_register_team_member"(
  p_invite_id UUID,
  p_full_name TEXT,
  p_password_hash TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_invite RECORD;
  v_role_id UUID;
  v_user_id UUID;
BEGIN
  SELECT * INTO v_invite FROM public.team_invites WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITE_INVALID';
  END IF;
  IF v_invite.status <> 'PENDING' THEN
    RAISE EXCEPTION 'INVITE_ALREADY_USED';
  END IF;
  IF v_invite.expires_at <= now() THEN
    RAISE EXCEPTION 'INVITE_EXPIRED';
  END IF;
  IF length(v_invite.email_normalized) < 3
    OR position('@' IN v_invite.email_normalized) < 2
    OR length(p_full_name) NOT BETWEEN 2 AND 120
    OR p_password_hash NOT LIKE '$argon2id$%'
    OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_TEAM_MEMBER_REGISTRATION';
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

-- Suspend a team member: the actor is derived from the RLS context and must be
-- a MASTER_ADMIN (the Diretor); self-action is refused; the subject must be an
-- active team member. The target row is locked FOR UPDATE before any check so
-- a concurrent lifecycle operation serializes instead of interleaving. Sessions
-- are revoked in the caller (in the same transaction). Returns the resulting
-- status.
CREATE FUNCTION "jp2_commerce"."jp2_team_member_suspend"(p_user_id UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_status TEXT;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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

-- Restore a suspended team member (SUSPENDED → ACTIVE). The target row is
-- locked FOR UPDATE before any check so concurrent lifecycle operations
-- serialize on the same member.
CREATE FUNCTION "jp2_commerce"."jp2_team_member_restore"(p_user_id UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_status TEXT;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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

-- Revoke a team member's access: ACTIVE/SUSPENDED → REVOKED. All active team
-- grants are revoked (by the actor); returns the number of grants revoked.
-- Sessions are revoked in the caller (in the same transaction). The target row
-- is locked FOR UPDATE before any check so concurrent lifecycle operations
-- serialize on the same member.
CREATE FUNCTION "jp2_commerce"."jp2_team_member_revoke"(p_user_id UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_status TEXT;
  v_revoked INTEGER;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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

-- Change a team member's profile: revoke every active team grant (by the
-- actor), then grant the new profile's pre-provisioned role — exactly one
-- active team grant per member is preserved. The profile must be resolvable
-- via its role — anything else is refused. The target row is locked FOR
-- UPDATE before any check so concurrent lifecycle operations serialize on the
-- same member. Returns the role code.
CREATE FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(p_user_id UUID, p_profile TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_actor UUID := jp2_current_user_id();
  v_status TEXT;
  v_role_id UUID;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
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

ALTER FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(UUID) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_team_member_suspend"(UUID) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_team_member_restore"(UUID) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_team_member_revoke"(UUID) OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(UUID, TEXT) OWNER TO jp2_commerce_definer;

REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_suspend"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_restore"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_revoke"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(UUID, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_create_team_invite"(TEXT, TEXT, TEXT, TIMESTAMP WITH TIME ZONE) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_revoke_team_invite"(UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_register_team_member"(UUID, TEXT, TEXT) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_suspend"(UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_restore"(UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_revoke"(UUID) TO jp2_runtime;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_team_member_change_profile"(UUID, TEXT) TO jp2_runtime;
