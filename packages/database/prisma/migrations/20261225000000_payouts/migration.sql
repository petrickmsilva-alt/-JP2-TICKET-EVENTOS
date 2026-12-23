-- Pagamentos aos organizadores: solicitação e acompanhamento de repasses.
-- Saldo, pendente e bloqueado são computados a partir do ledger imutável;
-- esta tabela acompanha o ciclo REQUESTED → PROCESSING → PAID / REJECTED / CANCELLED.

CREATE TABLE "payouts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "requested_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "decided_by" UUID REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "currency_code" CHAR(3) NOT NULL DEFAULT 'BRL' CHECK ("currency_code" = 'BRL'),
  "status" TEXT NOT NULL DEFAULT 'REQUESTED' CHECK ("status" IN ('REQUESTED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')),
  "reason" TEXT NOT NULL CHECK (char_length(trim("reason")) BETWEEN 1 AND 500),
  "provider_payout_id" TEXT,
  "correlation_id" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payouts_organizer_correlation_idx" ON "payouts" ("organizer_id", "correlation_id");
CREATE INDEX "payouts_organizer_status_idx" ON "payouts" ("organizer_id", "status");
CREATE INDEX "payouts_requested_by_idx" ON "payouts" ("requested_by");

ALTER TABLE "payouts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payouts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payout_select_owner" ON "payouts" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "requested_by" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "payout_insert_owner" ON "payouts" FOR INSERT TO jp2_runtime
  WITH CHECK (
    jp2_is_internal()
    OR (
      "requested_by" = jp2_current_user_id()
      AND "organizer_id" = ANY(jp2_current_organizer_ids())
      AND "status" = 'REQUESTED'
    )
  );
CREATE POLICY "payout_update_staff" ON "payouts" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "requested_by" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "requested_by" = jp2_current_user_id());

REVOKE ALL ON "payouts" FROM PUBLIC;
GRANT SELECT, INSERT ON "payouts" TO jp2_runtime;
GRANT UPDATE ("status", "decided_by", "provider_payout_id", "version", "updated_at") ON "payouts" TO jp2_runtime;
