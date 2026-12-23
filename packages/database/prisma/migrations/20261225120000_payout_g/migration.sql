-- Fluxo G: saques reais, contas de recebimento, PSP e conciliação.
--
-- Estende o ciclo de repasses de REQUESTED → APPROVED → PROCESSING → PAID,
-- mantendo ledger append-only. A reserva financeira (PAYOUT_HOLD) é registrada
-- no ledger na aprovação e revertida (PAYOUT_RELEASE) em falha definitiva ou
-- cancelamento após a reserva.

ALTER TABLE "payouts" DROP CONSTRAINT "payouts_status_check";
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_status_check" CHECK ("status" IN ('REQUESTED', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'FAILED', 'REQUIRES_ACTION'));
ALTER TABLE "payouts" ADD COLUMN "provider_failure_reason" TEXT;

ALTER TABLE "ledger_entries" DROP CONSTRAINT "ledger_entries_kind_check";
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_kind_check" CHECK ("kind" IN (
  'GROSS_SALE', 'PLATFORM_FEE', 'PSP_FEE', 'NET_REVENUE',
  'REFUND_ADJUSTMENT', 'CHARGEBACK', 'ADJUSTMENT',
  'PAYOUT_HOLD', 'PAYOUT_RELEASE', 'PAYOUT_PAID'
));

-- ---------------- Configuração do PSP (credenciais cifradas) ----------------

CREATE TABLE "psp_provider_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider_code" TEXT NOT NULL CHECK (char_length(trim("provider_code")) BETWEEN 2 AND 64),
  "environment" TEXT NOT NULL CHECK ("environment" IN ('test', 'live')),
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "api_key_encrypted" TEXT,
  "api_secret_encrypted" TEXT,
  "webhook_secret_encrypted" TEXT,
  "external_account_id" TEXT,
  "transfer_params" JSONB,
  "last_verified_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "updated_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "psp_provider_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "psp_provider_configs_provider_environment_idx" ON "psp_provider_configs" ("provider_code", "environment");

ALTER TABLE "psp_provider_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "psp_provider_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "provider_config_internal" ON "psp_provider_configs" FOR ALL TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

-- ---------------- Contas de recebimento dos organizadores ----------------

CREATE TABLE "payout_accounts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL UNIQUE REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "beneficiary_name" TEXT NOT NULL CHECK (char_length(trim("beneficiary_name")) BETWEEN 2 AND 200),
  "document_type" TEXT NOT NULL CHECK ("document_type" IN ('CPF', 'CNPJ')),
  "document_encrypted" TEXT NOT NULL,
  "document_hash" TEXT NOT NULL,
  "bank_type" TEXT NOT NULL CHECK ("bank_type" IN ('pix', 'bank')),
  "pix_key_encrypted" TEXT,
  "bank_code" TEXT,
  "bank_branch" TEXT,
  "bank_account_encrypted" TEXT,
  "bank_account_type" TEXT CHECK ("bank_account_type" IN ('CHECKING', 'SAVINGS', NULL)),
  "psp_account_id" TEXT,
  "validation_status" TEXT NOT NULL DEFAULT 'PENDING_VALIDATION' CHECK ("validation_status" IN ('PENDING_VALIDATION', 'VALIDATED', 'REJECTED', 'SUSPENDED')),
  "payout_enabled" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "updated_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payout_accounts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_accounts_pix_key_check" CHECK (
    ("bank_type" = 'pix' AND "pix_key_encrypted" IS NOT NULL)
    OR ("bank_type" = 'bank' AND "bank_account_encrypted" IS NOT NULL AND "bank_code" IS NOT NULL)
  )
);

ALTER TABLE "payout_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_account_select" ON "payout_accounts" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "payout_account_write" ON "payout_accounts" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "payout_account_update" ON "payout_accounts" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

-- ---------------- Histórico de alterações das contas ----------------

CREATE TABLE "payout_account_history" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "account_id" UUID NOT NULL REFERENCES "payout_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "action" TEXT NOT NULL CHECK ("action" IN ('CREATED', 'UPDATED', 'STATUS_CHANGED', 'RETIRED')),
  "actor_user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "before" JSONB,
  "after" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payout_account_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "payout_account_history_account_idx" ON "payout_account_history" ("account_id", "created_at");

ALTER TABLE "payout_account_history" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_account_history" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_account_history_internal" ON "payout_account_history" FOR ALL TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

REVOKE ALL ON "psp_provider_configs" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "psp_provider_configs" TO jp2_runtime;

REVOKE ALL ON "payout_accounts" FROM PUBLIC;
GRANT SELECT ON "payout_accounts" TO jp2_runtime;
GRANT INSERT, UPDATE ON "payout_accounts" TO jp2_runtime;

REVOKE ALL ON "payout_account_history" FROM PUBLIC;
GRANT SELECT, INSERT ON "payout_account_history" TO jp2_runtime;

GRANT UPDATE ("status", "decided_by", "provider_payout_id", "provider_failure_reason", "version", "updated_at") ON "payouts" TO jp2_runtime;

-- Dedupe financial reservation/release entries at the database level.
CREATE UNIQUE INDEX "ledger_entries_payout_hold_correlation_idx" ON "ledger_entries" ("correlation_id", "kind")
  WHERE "order_id" IS NULL AND "kind" IN ('PAYOUT_HOLD', 'PAYOUT_RELEASE', 'PAYOUT_PAID');

-- ---------------- Webhooks de repasses (idempotentes e auditáveis) ----------------

CREATE TABLE "payout_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL CHECK (char_length(trim("provider")) BETWEEN 2 AND 64),
  "provider_event_id" TEXT NOT NULL CHECK (char_length(trim("provider_event_id")) BETWEEN 1 AND 200),
  "provider_payout_id" TEXT NOT NULL CHECK (char_length(trim("provider_payout_id")) BETWEEN 1 AND 200),
  "event" TEXT NOT NULL CHECK ("event" IN ('approved', 'processing', 'paid', 'failed', 'requires_action')),
  "payload_hash" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PROCESSED' CHECK ("status" IN ('PROCESSED', 'IGNORED', 'CONFLICT')),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payout_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payout_webhook_events_provider_event_unique" UNIQUE ("provider", "provider_event_id")
);

CREATE INDEX "payout_webhook_events_payout_idx" ON "payout_webhook_events" ("provider_payout_id");

ALTER TABLE "payout_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payout_webhook_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_webhook_events_internal" ON "payout_webhook_events" FOR ALL TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

REVOKE ALL ON "payout_webhook_events" FROM PUBLIC;
GRANT SELECT, INSERT ON "payout_webhook_events" TO jp2_runtime;
