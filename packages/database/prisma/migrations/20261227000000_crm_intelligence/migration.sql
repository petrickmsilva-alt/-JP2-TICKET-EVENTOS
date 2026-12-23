-- Fluxo J — CRM, automação comercial e inteligência de vendas.
-- Segmentos e campanhas operam somente sobre usuários identificados; visitantes
-- anônimos nunca são computados como identidade. RLS habilitado/forçado e
-- políticas por dono (owner_user_id / created_by) e por escopo de organizador;
-- dados de supressão nunca são expostos a não-internos.

CREATE TABLE "crm_segments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE CASCADE,
  "owner_user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "filters" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "member_count" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_segments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_segments_organizer_id_status_idx" ON "crm_segments" ("organizer_id", "status");
CREATE INDEX "crm_segments_owner_user_id_idx" ON "crm_segments" ("owner_user_id");

CREATE TABLE "crm_automation_rules" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE CASCADE,
  "owner_user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "config" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_automation_rules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_automation_rules_organizer_id_enabled_idx" ON "crm_automation_rules" ("organizer_id", "enabled");
CREATE INDEX "crm_automation_rules_owner_user_id_idx" ON "crm_automation_rules" ("owner_user_id");

CREATE TABLE "crm_automation_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "rule_id" UUID NOT NULL REFERENCES "crm_automation_rules"("id") ON DELETE CASCADE,
  "trigger" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "attempt_count" INTEGER NOT NULL DEFAULT 1,
  "idempotency_key" TEXT,
  "correlation_id" UUID NOT NULL,
  "payload" JSONB,
  "error_code" TEXT,
  "next_retry_at" TIMESTAMPTZ(6),
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "finished_at" TIMESTAMPTZ(6),
  CONSTRAINT "crm_automation_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crm_automation_runs_rule_id_idempotency_key_key" UNIQUE ("rule_id", "idempotency_key")
);
CREATE INDEX "crm_automation_runs_rule_id_status_idx" ON "crm_automation_runs" ("rule_id", "status");
CREATE INDEX "crm_automation_runs_next_retry_at_idx" ON "crm_automation_runs" ("next_retry_at");

CREATE TABLE "crm_email_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE CASCADE,
  "name" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "body_html" TEXT NOT NULL DEFAULT '',
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_email_templates_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_email_templates_organizer_id_active_idx" ON "crm_email_templates" ("organizer_id", "active");

CREATE TABLE "crm_campaigns" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE CASCADE,
  "event_id" UUID REFERENCES "events"("id") ON DELETE CASCADE,
  "segment_id" UUID REFERENCES "crm_segments"("id") ON DELETE RESTRICT,
  "template_id" UUID REFERENCES "crm_email_templates"("id") ON DELETE SET NULL,
  "kind" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "scheduled_at" TIMESTAMPTZ(6),
  "started_at" TIMESTAMPTZ(6),
  "completed_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_campaigns_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_campaigns_organizer_id_status_idx" ON "crm_campaigns" ("organizer_id", "status");
CREATE INDEX "crm_campaigns_created_by_idx" ON "crm_campaigns" ("created_by");

CREATE TABLE "crm_campaign_deliveries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "campaign_id" UUID NOT NULL REFERENCES "crm_campaigns"("id") ON DELETE CASCADE,
  "contact_type" TEXT NOT NULL,
  "user_id" UUID REFERENCES "users"("id") ON DELETE CASCADE,
  "email" TEXT,
  "status" TEXT NOT NULL DEFAULT 'QUEUED',
  "provider" TEXT NOT NULL DEFAULT 'unconfigured',
  "provider_message_id" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error_code" TEXT,
  "suppressed_reason" TEXT,
  "sent_at" TIMESTAMPTZ(6),
  "delivered_at" TIMESTAMPTZ(6),
  "opened_at" TIMESTAMPTZ(6),
  "clicked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_campaign_deliveries_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_campaign_deliveries_campaign_id_status_idx" ON "crm_campaign_deliveries" ("campaign_id", "status");
CREATE INDEX "crm_campaign_deliveries_user_id_campaign_id_idx" ON "crm_campaign_deliveries" ("user_id", "campaign_id");


CREATE TABLE "crm_suppressions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "contact_type" TEXT NOT NULL,
  "contact_key" TEXT NOT NULL UNIQUE,
  "user_id" UUID REFERENCES "users"("id") ON DELETE SET NULL,
  "email" TEXT,
  "reason" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "created_by" UUID REFERENCES "users"("id") ON DELETE RESTRICT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_suppressions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_suppressions_user_id_idx" ON "crm_suppressions" ("user_id");

CREATE TABLE "crm_checkout_abandonments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL REFERENCES "events"("id") ON DELETE CASCADE,
  "organizer_id" UUID NOT NULL REFERENCES "organizers"("id") ON DELETE CASCADE,
  "order_id" UUID NOT NULL UNIQUE REFERENCES "orders"("id") ON DELETE CASCADE,
  "buyer_user_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "campaign_code" TEXT,
  "utm_source" TEXT,
  "utm_medium" TEXT,
  "utm_campaign" TEXT,
  "utm_term" TEXT,
  "utm_content" TEXT,
  "started_at" TIMESTAMPTZ(6) NOT NULL,
  "abandoned_at" TIMESTAMPTZ(6) NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "recovered_order_id" UUID REFERENCES "orders"("id") ON DELETE SET NULL,
  "recovered_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_checkout_abandonments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_checkout_abandonments_organizer_id_abandoned_at_idx" ON "crm_checkout_abandonments" ("organizer_id", "abandoned_at");
CREATE INDEX "crm_checkout_abandonments_buyer_user_id_abandoned_at_idx" ON "crm_checkout_abandonments" ("buyer_user_id", "abandoned_at");

CREATE TABLE "crm_interactions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID REFERENCES "users"("id") ON DELETE CASCADE,
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE CASCADE,
  "event_id" UUID REFERENCES "events"("id") ON DELETE CASCADE,
  "campaign_id" UUID REFERENCES "crm_campaigns"("id") ON DELETE SET NULL,
  "automation_run_id" UUID REFERENCES "crm_automation_runs"("id") ON DELETE SET NULL,
  "kind" TEXT NOT NULL,
  "correlation_id" UUID NOT NULL,
  "payload" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "crm_interactions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "crm_interactions_user_id_created_at_idx" ON "crm_interactions" ("user_id", "created_at");
CREATE INDEX "crm_interactions_campaign_id_idx" ON "crm_interactions" ("campaign_id");
CREATE INDEX "crm_interactions_organizer_id_created_at_idx" ON "crm_interactions" ("organizer_id", "created_at");

ALTER TABLE "crm_segments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_segments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_segments_select_owner" ON "crm_segments" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "crm_segments_insert_owner" ON "crm_segments" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("owner_user_id" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR "organizer_id" = ANY(jp2_current_organizer_ids()))));
CREATE POLICY "crm_segments_update_owner" ON "crm_segments" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id());

ALTER TABLE "crm_automation_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_automation_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_automation_rules_select_owner" ON "crm_automation_rules" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id());
CREATE POLICY "crm_automation_rules_insert_owner" ON "crm_automation_rules" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id());
CREATE POLICY "crm_automation_rules_update_owner" ON "crm_automation_rules" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "owner_user_id" = jp2_current_user_id());

ALTER TABLE "crm_automation_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_automation_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_automation_runs_select_owner" ON "crm_automation_runs" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR (SELECT "owner_user_id" FROM "crm_automation_rules" r WHERE r.id = "crm_automation_runs"."rule_id") = jp2_current_user_id());
CREATE POLICY "crm_automation_runs_insert_internal" ON "crm_automation_runs" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "crm_automation_runs_update_internal" ON "crm_automation_runs" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal())
  WITH CHECK (jp2_is_internal());

ALTER TABLE "crm_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_campaigns_select_owner" ON "crm_campaigns" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "created_by" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "crm_campaigns_insert_owner" ON "crm_campaigns" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("created_by" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR "organizer_id" = ANY(jp2_current_organizer_ids()))));
CREATE POLICY "crm_campaigns_update_owner" ON "crm_campaigns" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "created_by" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "created_by" = jp2_current_user_id());

ALTER TABLE "crm_campaign_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_campaign_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_campaign_deliveries_select_owner" ON "crm_campaign_deliveries" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR (SELECT "created_by" FROM "crm_campaigns" c WHERE c.id = "crm_campaign_deliveries"."campaign_id") = jp2_current_user_id()
    OR "user_id" = jp2_current_user_id());
CREATE POLICY "crm_campaign_deliveries_insert_owner" ON "crm_campaign_deliveries" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal()
    OR (SELECT "created_by" FROM "crm_campaigns" c WHERE c.id = "crm_campaign_deliveries"."campaign_id") = jp2_current_user_id());
CREATE POLICY "crm_campaign_deliveries_update_internal" ON "crm_campaign_deliveries" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()
    OR (SELECT "created_by" FROM "crm_campaigns" c WHERE c.id = "crm_campaign_deliveries"."campaign_id") = jp2_current_user_id())
  WITH CHECK (jp2_is_internal()
    OR (SELECT "created_by" FROM "crm_campaigns" c WHERE c.id = "crm_campaign_deliveries"."campaign_id") = jp2_current_user_id());

ALTER TABLE "crm_email_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_email_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_email_templates_select_owner" ON "crm_email_templates" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "created_by" = jp2_current_user_id()
    OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "crm_email_templates_insert_owner" ON "crm_email_templates" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("created_by" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR "organizer_id" = ANY(jp2_current_organizer_ids()))));
CREATE POLICY "crm_email_templates_update_owner" ON "crm_email_templates" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "created_by" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "created_by" = jp2_current_user_id());

ALTER TABLE "crm_suppressions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_suppressions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_suppressions_select_internal" ON "crm_suppressions" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal());
CREATE POLICY "crm_suppressions_insert_owner" ON "crm_suppressions" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal()
    OR ("contact_type" = 'EMAIL')
    OR ("contact_type" = 'USER' AND "user_id" = jp2_current_user_id()));
CREATE POLICY "crm_suppressions_update_internal" ON "crm_suppressions" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal())
  WITH CHECK (jp2_is_internal());

ALTER TABLE "crm_checkout_abandonments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_checkout_abandonments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_checkout_abandonments_select_owner" ON "crm_checkout_abandonments" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "buyer_user_id" = jp2_current_user_id()
    OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "crm_checkout_abandonments_insert_owner" ON "crm_checkout_abandonments" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal()
    OR ("buyer_user_id" = jp2_current_user_id()
      AND "organizer_id" = ANY(jp2_current_organizer_ids())));
CREATE POLICY "crm_checkout_abandonments_update_owner" ON "crm_checkout_abandonments" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()
    OR "buyer_user_id" = jp2_current_user_id()
    OR "organizer_id" = ANY(jp2_current_organizer_ids()))
  WITH CHECK (jp2_is_internal()
    OR "buyer_user_id" = jp2_current_user_id()
    OR "organizer_id" = ANY(jp2_current_organizer_ids()));

ALTER TABLE "crm_interactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crm_interactions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "crm_interactions_select_owner" ON "crm_interactions" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "user_id" = jp2_current_user_id()
    OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "crm_interactions_insert_owner" ON "crm_interactions" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR "user_id" = jp2_current_user_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_segments" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_automation_rules" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_automation_runs" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_campaigns" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_campaign_deliveries" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_email_templates" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_suppressions" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "crm_checkout_abandonments" TO jp2_runtime;
GRANT SELECT, INSERT, DELETE ON "crm_interactions" TO jp2_runtime;
