-- Fluxo H: cadastro e habilitação do organizador (ciclo completo) + KYC.
--
-- Separa três eixos operacionais:
--   Cadastro (registration_type, representante, documentos) -> status cadastral
--     (INCOMPLETE, PENDING_VALIDATION, UNDER_REVIEW, APPROVED, REJECTED, REQUIRES_ACTION)
--   Validação KYC (KYC provider adapter + webhook autenticado + evidência)
--   Recebimento (conta de repasse; payout_enabled só com habilitação APPROVED)

ALTER TABLE "organizers" ADD COLUMN "registration_type" TEXT NOT NULL DEFAULT 'PJ';
ALTER TABLE "organizers" ADD COLUMN "representative_name" TEXT;
ALTER TABLE "organizers" ADD COLUMN "representative_document_hash" TEXT;
ALTER TABLE "organizers" ADD COLUMN "onboarding_status" TEXT NOT NULL DEFAULT 'INCOMPLETE';

ALTER TABLE "organizers" ADD CONSTRAINT "organizers_registration_type_check"
  CHECK ("registration_type" IN ('PF', 'PJ'));
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_onboarding_status_check"
  CHECK ("onboarding_status" IN ('INCOMPLETE', 'PENDING_VALIDATION', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'REQUIRES_ACTION'));

-- Alinha linhas existentes ao estado cadastral interno (status) legado.
UPDATE "organizers" SET "onboarding_status" = CASE "status"
  WHEN 'APPROVED' THEN 'APPROVED'
  WHEN 'REJECTED' THEN 'REJECTED'
  WHEN 'SUSPENDED' THEN 'REQUIRES_ACTION'
  ELSE 'INCOMPLETE'
END
WHERE "onboarding_status" = 'INCOMPLETE';

CREATE INDEX "organizers_onboarding_status_idx" ON "organizers" ("onboarding_status");

-- ---------------- Histórico cadastral de eventos ----------------

CREATE TABLE "organizer_onboarding_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "actor_id" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "type" TEXT NOT NULL CHECK (char_length(trim("type")) BETWEEN 3 AND 120),
  "payload" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "organizer_onboarding_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "organizer_onboarding_events_organizer_created_idx" ON "organizer_onboarding_events" ("organizer_id", "created_at");

ALTER TABLE "organizer_onboarding_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizer_onboarding_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "onboarding_events_select" ON "organizer_onboarding_events" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "onboarding_events_insert" ON "organizer_onboarding_events" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("organizer_id" = ANY(jp2_current_organizer_ids()) AND "type" = 'CORRECTION_REQUESTED'));
CREATE POLICY "onboarding_events_update" ON "organizer_onboarding_events" FOR UPDATE TO jp2_runtime
  USING (false) WITH CHECK (false);
CREATE POLICY "onboarding_events_delete" ON "organizer_onboarding_events" FOR DELETE TO jp2_runtime
  USING (false);

REVOKE ALL ON "organizer_onboarding_events" FROM PUBLIC;
GRANT SELECT, INSERT ON "organizer_onboarding_events" TO jp2_runtime;

-- ---------------- Pedidos de correção cadastral ----------------

CREATE TABLE "organizer_correction_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'REQUESTED' CHECK ("status" IN ('REQUESTED', 'IN_REVIEW', 'APPLIED', 'REJECTED', 'CANCELLED')),
  "reason" TEXT NOT NULL CHECK (char_length(trim("reason")) BETWEEN 3 AND 2000),
  "submitted_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "reviewed_by" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "review_notes" TEXT,
  "decided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "organizer_correction_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "organizer_correction_requests_organizer_created_idx" ON "organizer_correction_requests" ("organizer_id", "created_at");

ALTER TABLE "organizer_correction_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizer_correction_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY "correction_requests_select" ON "organizer_correction_requests" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "correction_requests_insert" ON "organizer_correction_requests" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("organizer_id" = ANY(jp2_current_organizer_ids()) AND "submitted_by" = jp2_current_user_id()));
CREATE POLICY "correction_requests_update" ON "organizer_correction_requests" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());
CREATE POLICY "correction_requests_delete" ON "organizer_correction_requests" FOR DELETE TO jp2_runtime
  USING (false);

REVOKE ALL ON "organizer_correction_requests" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "organizer_correction_requests" TO jp2_runtime;

-- ---------------- Configuração de provedores KYC ----------------

CREATE TABLE "kyc_provider_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider_code" TEXT NOT NULL CHECK (char_length(trim("provider_code")) BETWEEN 2 AND 64),
  "environment" TEXT NOT NULL CHECK ("environment" IN ('test', 'live')),
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "webhook_secret_encrypted" TEXT,
  "last_verified_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "updated_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "kyc_provider_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kyc_provider_configs_provider_environment_unique" UNIQUE ("provider_code", "environment")
);

ALTER TABLE "kyc_provider_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kyc_provider_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "kyc_provider_configs_internal" ON "kyc_provider_configs" FOR ALL TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

REVOKE ALL ON "kyc_provider_configs" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "kyc_provider_configs" TO jp2_runtime;

-- ---------------- Casos KYC ----------------

CREATE TABLE "kyc_cases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "provider_code" TEXT NOT NULL CHECK (char_length(trim("provider_code")) BETWEEN 2 AND 64),
  "environment" TEXT NOT NULL CHECK ("environment" IN ('test', 'live')),
  "status" TEXT NOT NULL DEFAULT 'PENDING'
    CHECK ("status" IN ('PENDING', 'UNDER_REVIEW', 'PASSED', 'FAILED', 'REQUIRES_ACTION', 'MANUAL_REVIEW')),
  "reference_id" TEXT,
  "evidence_hash" TEXT,
  "decision_note" TEXT,
  "manual_review_required" BOOLEAN NOT NULL DEFAULT false,
  "manual_review_by" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "manual_review_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "kyc_cases_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "kyc_cases_organizer_created_idx" ON "kyc_cases" ("organizer_id", "created_at");

ALTER TABLE "kyc_cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kyc_cases" FORCE ROW LEVEL SECURITY;
CREATE POLICY "kyc_cases_select" ON "kyc_cases" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "kyc_cases_insert" ON "kyc_cases" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "kyc_cases_update" ON "kyc_cases" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());
CREATE POLICY "kyc_cases_delete" ON "kyc_cases" FOR DELETE TO jp2_runtime
  USING (false);

REVOKE ALL ON "kyc_cases" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "kyc_cases" TO jp2_runtime;

-- ---------------- Provedores/webhook KYC idempotente ----------------

CREATE TABLE "kyc_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider_code" TEXT NOT NULL CHECK (char_length(trim("provider_code")) BETWEEN 2 AND 64),
  "provider_event_id" TEXT NOT NULL CHECK (char_length(trim("provider_event_id")) BETWEEN 1 AND 200),
  "reference_id" TEXT NOT NULL CHECK (char_length(trim("reference_id")) BETWEEN 1 AND 200),
  "outcome" TEXT NOT NULL CHECK ("outcome" IN ('PASSED', 'FAILED', 'REQUIRES_ACTION')),
  "payload_hash" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PROCESSED' CHECK ("status" IN ('PROCESSED', 'DUPLICATE', 'REJECTED')),
  "case_id" UUID REFERENCES "kyc_cases"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "kyc_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "kyc_webhook_events_provider_event_unique" UNIQUE ("provider_code", "provider_event_id")
);

CREATE INDEX "kyc_webhook_events_case_idx" ON "kyc_webhook_events" ("case_id");

ALTER TABLE "kyc_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kyc_webhook_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "kyc_webhook_events_internal" ON "kyc_webhook_events" FOR ALL TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

REVOKE ALL ON "kyc_webhook_events" FROM PUBLIC;
GRANT SELECT, INSERT ON "kyc_webhook_events" TO jp2_runtime;
