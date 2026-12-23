-- Fase 2 financeiro: ledger imutável + reembolsos auditados.
--
-- ledger_entries é append-only: nunca é alterado nem apagado a aplicação;
-- correções são lançamentos compensatórios novos. O corpo de um pagamento
-- confirmado gera GROSS_SALE, PLATFORM_FEE, PSP_FEE e NET_REVENUE uma única vez
-- (UNIQUE (order_id, kind)). Um reembolso aprovado gera REFUND_ADJUSTMENT.
-- Nenhum lançamento financeiros é criado fora de uma transação coerente.

CREATE TABLE "ledger_entries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "order_id" UUID REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "event_id" UUID REFERENCES "events"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "kind" TEXT NOT NULL CHECK ("kind" IN (
    'GROSS_SALE', 'PLATFORM_FEE', 'PSP_FEE', 'NET_REVENUE',
    'REFUND_ADJUSTMENT', 'CHARGEBACK', 'ADJUSTMENT'
  )),
  "amount" BIGINT NOT NULL CHECK ("amount" >= 0),
  "currency_code" CHAR(3) NOT NULL DEFAULT 'BRL' CHECK ("currency_code" = 'BRL'),
  "correlation_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ledger_entries_order_kind_correlation_idx" ON "ledger_entries" ("order_id", "kind", "correlation_id")
  WHERE "order_id" IS NOT NULL;
CREATE INDEX "ledger_entries_organizer_idx" ON "ledger_entries" ("organizer_id", "created_at");
CREATE INDEX "ledger_entries_kind_idx" ON "ledger_entries" ("kind");
CREATE INDEX "ledger_entries_order_idx" ON "ledger_entries" ("order_id") WHERE "order_id" IS NOT NULL;

CREATE TABLE "refunds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "order_id" UUID NOT NULL REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "payment_id" UUID REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "requested_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "currency_code" CHAR(3) NOT NULL DEFAULT 'BRL' CHECK ("currency_code" = 'BRL'),
  "reason" TEXT NOT NULL CHECK (char_length(trim("reason")) BETWEEN 1 AND 500),
  "status" TEXT NOT NULL DEFAULT 'REQUESTED' CHECK ("status" IN ('REQUESTED', 'COMPLETED', 'REJECTED')),
  "correlation_id" UUID NOT NULL,
  "decided_by" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "decided_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "refunds_order_correlation_idx" ON "refunds" ("order_id", "correlation_id");
CREATE INDEX "refunds_organizer_status_idx" ON "refunds" ("organizer_id", "status");
CREATE INDEX "refunds_payment_idx" ON "refunds" ("payment_id");
CREATE INDEX "refunds_requested_by_idx" ON "refunds" ("requested_by");

-- Grants + RLS. Ledger nunca é escrita/lida por principal; escrita é do sistema
-- (withSystem) e leitura é internal-only. Reembolsos permitem leitura/escrita
-- do próprio comprador e da equipe interna.
ALTER TABLE "ledger_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ledger_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ledger_select_internal" ON "ledger_entries" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal());
CREATE POLICY "ledger_insert_internal" ON "ledger_entries" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());

ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "refund_select_owner" ON "refunds" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "requested_by" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "refund_insert_buyer" ON "refunds" FOR INSERT TO jp2_runtime
  WITH CHECK (
    jp2_is_internal() OR (
      "requested_by" = jp2_current_user_id() AND "status" = 'REQUESTED'
      AND "decided_by" IS NULL AND "decided_at" IS NULL
    )
  );
CREATE POLICY "refund_update_internal" ON "refunds" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

REVOKE ALL ON "ledger_entries" FROM PUBLIC;
GRANT SELECT, INSERT ON "ledger_entries" TO jp2_runtime;
REVOKE ALL ON "refunds" FROM PUBLIC;
GRANT SELECT, INSERT ON "refunds" TO jp2_runtime;
GRANT UPDATE ("status", "decided_by", "decided_at", "version", "updated_at") ON "refunds" TO jp2_runtime;

-- Tickets are only state-updated by the backend with a narrow column allow-list.
-- The finance refund flow invalidates tickets of a fully refunded order, which
-- needs the single `cancelled_at` column beyond the commerce allow-list.
GRANT UPDATE ("cancelled_at") ON "tickets" TO jp2_runtime;

-- Ledger é append-only: UPDATE/DELETE falham sempre. Correções entram como
-- lançamentos compensatórios novos, nunca como sobrescrita.
CREATE TRIGGER "ledger_entries_append_only" BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION "jp2_prevent_modification"();
