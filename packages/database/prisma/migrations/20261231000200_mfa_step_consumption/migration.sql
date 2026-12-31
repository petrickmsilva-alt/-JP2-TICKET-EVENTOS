-- MFA step consumption (Mission — RECUPERAÇÃO DA SENHA MASTER, hardening).
--
-- Complementary to the password-recovery migration. The recovery boundary is
-- only as strong as the step evidence it checks: jp2_recovery_issue re-validates
-- the enrollment's stored TOTP step (and mints a single-use proof) before a
-- credential can be authorized. The runtime role held a table-level UPDATE on
-- mfa_enrollments, so a raw jp2_runtime caller could set last_totp_step to any
-- value, mint a credential without a real MFA verification and consume it —
-- the step would pass the equality re-check because it was fabricated by the
-- caller. The write path for the step and the verified state was moved behind a
-- narrow SECURITY DEFINER function so the only writer of
-- last_totp_step/verified_at inside the runtime trust boundary is the module
-- itself, owned by jp2_commerce_definer.
--
-- What this revision does:
--   1. Removes the runtime role's table-level UPDATE on mfa_enrollments. The
--      runtime keeps SELECT (reads the enrollment), INSERT (enrollment
--      creation) and a narrow column-level UPDATE on (status, revoked_at,
--      updated_at) for status-only transitions (enrollment revoke, enroll
--      redo). The step, the verified state and the secret are never writable
--      by the runtime role.
--   2. Adds jp2_commerce.jp2_consume_mfa_step — the only path that advances a
--      TOTP step. It validates the enrollment row (status matches the expected
--      status, not revoked, and the supplied step is strictly newer than the
--      stored one), advances last_totp_step atomically and flips PENDING
--      enrollments to ACTIVE with verified_at = now() in the same statement —
--      the same semantics the service used to perform directly. EXECUTE is
--      granted to jp2_runtime only; PUBLIC is revoked.
--
-- No existing applied migration is altered; this is a new complementary
-- migration. Nothing is re-applied or re-executed against Neon in this
-- mission.

REVOKE UPDATE ON "mfa_enrollments" FROM jp2_runtime;
GRANT SELECT ON "mfa_enrollments" TO jp2_runtime;
GRANT INSERT ON "mfa_enrollments" TO jp2_runtime;
GRANT UPDATE ("status", "revoked_at", "updated_at") ON "mfa_enrollments" TO jp2_runtime;

-- The SECURITY DEFINER function consumes the step on the definer's behalf.
-- The definer needs the narrow column updates it performs inside the
-- SECURITY DEFINER context.
GRANT SELECT, UPDATE ON "mfa_enrollments" TO jp2_commerce_definer;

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

CREATE FUNCTION "jp2_commerce"."jp2_consume_mfa_step"(
  p_enrollment_id UUID,
  p_step BIGINT,
  p_expected_status TEXT
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_enrollment_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_ID';
  END IF;
  IF p_step IS NULL OR p_step <= 0 THEN
    RAISE EXCEPTION 'INVALID_STEP';
  END IF;
  IF p_expected_status IS NULL OR p_expected_status NOT IN ('PENDING', 'ACTIVE') THEN
    RAISE EXCEPTION 'INVALID_ENROLLMENT_STATUS';
  END IF;

  -- The enrollment must be in exactly the expected state, not revoked, and the
  -- supplied step must be strictly newer than the step the row already holds —
  -- a replay of an old step, or a step the caller cannot advance past, fails
  -- here and never reaches the caller.
  UPDATE public.mfa_enrollments e
    SET "last_totp_step" = p_step,
        "verified_at" = CASE WHEN p_expected_status = 'PENDING' THEN now() ELSE e."verified_at" END,
        "status" = CASE WHEN p_expected_status = 'PENDING' THEN 'ACTIVE' ELSE e."status" END
    WHERE e."id" = p_enrollment_id
      AND e."status" = p_expected_status
      AND e."revoked_at" IS NULL
      AND (e."last_totp_step" IS NULL OR e."last_totp_step" < p_step);

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_consume_mfa_step"(UUID, BIGINT, TEXT) OWNER TO jp2_commerce_definer;

-- Module-private MFA step consumption: runtime EXECUTE only, PUBLIC revoked.
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_consume_mfa_step"(UUID, BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_consume_mfa_step"(UUID, BIGINT, TEXT) TO jp2_runtime;
