-- Campanhas de divulgação (UTM): atribuição de visitas e conversões.
-- A tabela `marketing_visits` é append-only e não armazena dados pessoais nem
-- IP: somente slug/caminho de entrada, hostname do referrer e parâmetros UTM.

ALTER TABLE "orders" ADD COLUMN "campaign_code" TEXT;

CREATE TABLE "marketing_visits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID REFERENCES "events"("id") ON DELETE CASCADE,
  "slug" TEXT NOT NULL,
  "origin_path" TEXT,
  "referrer_host" TEXT,
  "utm_source" TEXT,
  "utm_medium" TEXT,
  "utm_campaign" TEXT,
  "utm_term" TEXT,
  "utm_content" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "marketing_visits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "marketing_visits_event_id_created_at_idx" ON "marketing_visits" ("event_id", "created_at");
CREATE INDEX "marketing_visits_utm_campaign_idx" ON "marketing_visits" ("utm_campaign");

ALTER TABLE "marketing_visits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketing_visits" FORCE ROW LEVEL SECURITY;

-- Inserções públicas (anônimos) somente pela API com a role jp2_runtime.
CREATE POLICY "marketing_visits_insert_anon" ON "marketing_visits" FOR INSERT TO jp2_runtime WITH CHECK (true);
CREATE POLICY "marketing_visits_select_internal" ON "marketing_visits" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal());

GRANT INSERT ON "marketing_visits" TO jp2_runtime;
GRANT SELECT ON "marketing_visits" TO jp2_runtime;
