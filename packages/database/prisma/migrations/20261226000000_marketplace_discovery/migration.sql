-- Fluxos I — Vitrine pública e discovery do marketplace.
-- Destaques de eventos (is_featured/featured_order), kind nas visitas de
-- marketing (visit/search/share/checkout_start), favoritos e preferências
-- de newsletter (consenso registrado, sem envio). RLS habilitado/forçado e
-- políticas por usuário; migrations permanecem no repositório até autorização
-- do Diretor para aplicação em bancos persistentes.

ALTER TABLE "events" ADD COLUMN "is_featured" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "events" ADD COLUMN "featured_order" INTEGER;
CREATE INDEX "events_status_starts_at_idx" ON "events" ("status", "starts_at");

ALTER TABLE "marketing_visits" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'visit';
CREATE INDEX "marketing_visits_event_id_kind_idx" ON "marketing_visits" ("event_id", "kind");

CREATE TABLE "marketplace_favorites" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "marketplace_favorites_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "marketplace_favorites_user_event_key" UNIQUE ("user_id", "event_id")
);
ALTER TABLE "marketplace_favorites"
  ADD CONSTRAINT "marketplace_favorites_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "marketplace_favorites"
  ADD CONSTRAINT "marketplace_favorites_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "marketplace_favorites_user_id_idx" ON "marketplace_favorites" ("user_id");

CREATE TABLE "newsletter_preferences" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "consent_version" TEXT NOT NULL,
  "consent" BOOLEAN NOT NULL DEFAULT TRUE,
  "user_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "newsletter_preferences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "newsletter_preferences_email_key" UNIQUE ("email")
);
ALTER TABLE "newsletter_preferences"
  ADD CONSTRAINT "newsletter_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "newsletter_preferences_user_id_idx" ON "newsletter_preferences" ("user_id");

ALTER TABLE "marketplace_favorites" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "marketplace_favorites" FORCE ROW LEVEL SECURITY;
CREATE POLICY "favorites_select_owner" ON "marketplace_favorites" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "user_id" = jp2_current_user_id());
CREATE POLICY "favorites_insert_owner" ON "marketplace_favorites" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("user_id" = jp2_current_user_id() AND "event_id" IS NOT NULL));
CREATE POLICY "favorites_delete_owner" ON "marketplace_favorites" FOR DELETE TO jp2_runtime
  USING (jp2_is_internal() OR "user_id" = jp2_current_user_id());

ALTER TABLE "newsletter_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "newsletter_preferences" FORCE ROW LEVEL SECURITY;
CREATE POLICY "newsletter_select_internal" ON "newsletter_preferences" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "user_id" = jp2_current_user_id());
CREATE POLICY "newsletter_insert_anon" ON "newsletter_preferences" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR "user_id" IS NULL OR "user_id" = jp2_current_user_id());
CREATE POLICY "newsletter_update_owner" ON "newsletter_preferences" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "user_id" = jp2_current_user_id())
  WITH CHECK (jp2_is_internal() OR "user_id" = jp2_current_user_id());
CREATE POLICY "newsletter_delete_internal" ON "newsletter_preferences" FOR DELETE TO jp2_runtime
  USING (jp2_is_internal());
-- Anonymous unsubscribe: any runtime can only flip consent from TRUE to FALSE.
CREATE POLICY "newsletter_anon_unsubscribe" ON "newsletter_preferences" FOR UPDATE TO jp2_runtime
  USING (consent = TRUE)
  WITH CHECK (consent = FALSE);

GRANT SELECT, INSERT, DELETE ON "marketplace_favorites" TO jp2_runtime;
GRANT INSERT, SELECT, UPDATE, DELETE ON "newsletter_preferences" TO jp2_runtime;

-- Visão pública de organizadores (projeção mínima, somente aprovados).
-- View com semântica security-definer: não exposta pelos policies da tabela
-- base (PII excluída), visível a leitores públicos e internos.
CREATE VIEW "public_organizer_directory"
WITH (security_invoker = false)
AS
  SELECT id, legal_name, trade_name, status, is_fictitious, onboarding_status, created_at
  FROM "organizers"
  WHERE status = 'APPROVED' AND onboarding_status = 'APPROVED';

-- Leitura pública de eventos publicados: a governanca da vitrine pública
-- exige que qualquer contexto autenticado/anônimo enxergue apenas eventos
-- PUBLISHED; demais estados permanecem sob os policies tenant existentes.
CREATE POLICY "events_public_published" ON "events" FOR SELECT TO jp2_runtime
  USING (status = 'PUBLISHED');

GRANT SELECT ON "public_organizer_directory" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "marketplace_favorites" TO jp2_runtime;
