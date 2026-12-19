-- JP2K Ticket pilot: authenticated Pix checkout for the platform's own event.
-- No split, payout, card, guest checkout or third-party sale is enabled here.

-- The definer is provisioned by a role administrator, never by the runtime.
-- It inherits runtime policies/privileges, but runtime cannot inherit or replace
-- the definer. The migration administrator must be a member to alter ownership.
DO $jp2$
DECLARE
  v_definer RECORD;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_runtime') THEN
    RAISE EXCEPTION 'Create jp2_runtime before applying commerce migrations';
  END IF;
  SELECT * INTO v_definer FROM pg_roles WHERE rolname = 'jp2_commerce_definer';
  IF NOT FOUND OR v_definer.rolcanlogin OR v_definer.rolsuper OR v_definer.rolcreaterole
    OR v_definer.rolcreatedb OR v_definer.rolbypassrls OR NOT v_definer.rolinherit THEN
    RAISE EXCEPTION 'jp2_commerce_definer must be NOLOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB INHERIT NOBYPASSRLS';
  END IF;
  IF NOT pg_has_role('jp2_commerce_definer', 'jp2_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'Grant jp2_runtime to jp2_commerce_definer before applying commerce migrations';
  END IF;
  IF NOT pg_has_role(current_user, 'jp2_commerce_definer', 'MEMBER') THEN
    RAISE EXCEPTION 'Grant jp2_commerce_definer to the migration administrator before applying commerce migrations';
  END IF;
END;
$jp2$;

CREATE SCHEMA "jp2_commerce" AUTHORIZATION "jp2_commerce_definer";
REVOKE CREATE, USAGE ON SCHEMA "jp2_commerce" FROM PUBLIC;
REVOKE CREATE ON SCHEMA "jp2_commerce" FROM jp2_runtime;
GRANT USAGE ON SCHEMA "jp2_commerce" TO jp2_runtime;

CREATE TABLE "orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_number" TEXT NOT NULL,
  "event_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "buyer_user_id" UUID NOT NULL,
  "sale_mode" TEXT NOT NULL DEFAULT 'OWN_EVENT',
  "is_fictitious" BOOLEAN NOT NULL DEFAULT true,
  "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  "inventory_status" TEXT NOT NULL DEFAULT 'RESERVED',
  "currency_code" CHAR(3) NOT NULL,
  "total_amount" BIGINT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "paid_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "orders_order_number_key" UNIQUE ("order_number"),
  CONSTRAINT "orders_id_organizer_id_key" UNIQUE ("id", "organizer_id"),
  CONSTRAINT "orders_id_organizer_id_event_id_key" UNIQUE ("id", "organizer_id", "event_id"),
  CONSTRAINT "orders_event_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "orders_organizer_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "orders_buyer_fkey" FOREIGN KEY ("buyer_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "orders_sale_mode_check" CHECK ("sale_mode" = 'OWN_EVENT'),
  CONSTRAINT "orders_status_check" CHECK ("status" IN ('PENDING_PAYMENT', 'PAID', 'PAYMENT_FAILED', 'PAYMENT_REVIEW', 'EXPIRED', 'CANCELLED', 'REFUNDED')),
  CONSTRAINT "orders_inventory_status_check" CHECK ("inventory_status" IN ('RESERVED', 'CONFIRMED', 'RELEASED')),
  CONSTRAINT "orders_currency_check" CHECK ("currency_code" = 'BRL'),
  CONSTRAINT "orders_amount_check" CHECK ("total_amount" > 0 AND "version" > 0),
  CONSTRAINT "orders_expiration_check" CHECK ("expires_at" > "created_at")
);
CREATE INDEX "orders_buyer_user_id_created_at_idx" ON "orders"("buyer_user_id", "created_at");
CREATE INDEX "orders_status_expires_at_idx" ON "orders"("status", "expires_at");
CREATE INDEX "orders_organizer_id_created_at_idx" ON "orders"("organizer_id", "created_at");

CREATE TABLE "order_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "sector_id" UUID NOT NULL,
  "ticket_batch_id" UUID NOT NULL,
  "ticket_type_name_snapshot" TEXT NOT NULL,
  "batch_name_snapshot" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unit_price_amount" BIGINT NOT NULL,
  "total_amount" BIGINT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "order_items_order_id_ticket_batch_id_key" UNIQUE ("order_id", "ticket_batch_id"),
  CONSTRAINT "order_items_id_organizer_id_key" UNIQUE ("id", "organizer_id"),
  CONSTRAINT "order_items_id_organizer_id_event_id_sector_id_ticket_batch_id_key" UNIQUE ("id", "organizer_id", "event_id", "sector_id", "ticket_batch_id"),
  CONSTRAINT "order_items_order_id_id_organizer_id_event_id_sector_id_ticket_batch_id_key" UNIQUE ("order_id", "id", "organizer_id", "event_id", "sector_id", "ticket_batch_id"),
  CONSTRAINT "order_items_order_fkey" FOREIGN KEY ("order_id", "organizer_id", "event_id") REFERENCES "orders"("id", "organizer_id", "event_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "order_items_batch_fkey" FOREIGN KEY ("ticket_batch_id", "event_id", "organizer_id", "sector_id") REFERENCES "ticket_batches"("id", "event_id", "organizer_id", "sector_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "order_items_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "order_items_amount_check" CHECK ("unit_price_amount" >= 0 AND "total_amount" > 0 AND "total_amount" = "quantity" * "unit_price_amount")
);
CREATE INDEX "order_items_organizer_id_event_id_idx" ON "order_items"("organizer_id", "event_id");

CREATE TABLE "payments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'MERCADO_PAGO',
  "provider_mode" TEXT NOT NULL,
  "is_fictitious" BOOLEAN NOT NULL DEFAULT true,
  "provider_order_id" TEXT,
  "provider_payment_id" TEXT,
  "external_reference" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "method" TEXT NOT NULL DEFAULT 'PIX',
  "status" TEXT NOT NULL DEFAULT 'CREATED',
  "status_detail" TEXT,
  "amount" BIGINT NOT NULL,
  "currency_code" CHAR(3) NOT NULL,
  "pix_qr_code_encrypted" TEXT,
  "pix_ticket_url_encrypted" TEXT,
  "expires_at" TIMESTAMPTZ(6),
  "last_provider_attempt_at" TIMESTAMPTZ(6),
  "last_verified_at" TIMESTAMPTZ(6),
  "paid_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payments_order_id_key" UNIQUE ("order_id"),
  CONSTRAINT "payments_id_organizer_id_key" UNIQUE ("id", "organizer_id"),
  CONSTRAINT "payments_order_id_organizer_id_key" UNIQUE ("order_id", "organizer_id"),
  CONSTRAINT "payments_provider_order_id_key" UNIQUE ("provider_order_id"),
  CONSTRAINT "payments_provider_payment_id_key" UNIQUE ("provider_payment_id"),
  CONSTRAINT "payments_external_reference_key" UNIQUE ("external_reference"),
  CONSTRAINT "payments_idempotency_key_key" UNIQUE ("idempotency_key"),
  CONSTRAINT "payments_order_fkey" FOREIGN KEY ("order_id", "organizer_id") REFERENCES "orders"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payments_provider_check" CHECK ("provider" = 'MERCADO_PAGO' AND "provider_mode" IN ('TEST', 'LIVE') AND "method" = 'PIX'),
  CONSTRAINT "payments_status_check" CHECK ("status" IN ('CREATED', 'CREATING', 'PENDING', 'APPROVED', 'FAILED', 'CANCELLED', 'EXPIRED', 'NEEDS_REVIEW', 'REFUNDED', 'CHARGEBACK')),
  CONSTRAINT "payments_amount_check" CHECK ("amount" > 0 AND "currency_code" = 'BRL' AND "version" > 0),
  CONSTRAINT "payments_external_reference_check" CHECK ("external_reference" ~ '^jp2_[a-f0-9]{32}$')
);
CREATE INDEX "payments_organizer_id_status_idx" ON "payments"("organizer_id", "status");

CREATE TABLE "payment_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "payment_id" UUID NOT NULL,
  "order_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "source" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "provider_status" TEXT,
  "provider_status_detail" TEXT,
  "provider_order_id" TEXT,
  "provider_payment_id" TEXT,
  "amount" BIGINT NOT NULL,
  "currency_code" CHAR(3) NOT NULL,
  "detail_code" TEXT,
  "correlation_id" UUID NOT NULL,
  "provider_amount" BIGINT,
  "provider_currency_code" CHAR(3),
  "observation_hash" CHAR(64),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_events_payment_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_events_order_fkey" FOREIGN KEY ("order_id", "organizer_id") REFERENCES "orders"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payment_events_source_check" CHECK ("source" IN ('CHECKOUT', 'WEBHOOK', 'BUYER_REFRESH', 'EXPIRATION', 'RECONCILIATION')),
  CONSTRAINT "payment_events_outcome_check" CHECK ("outcome" IN ('CREATED', 'PENDING', 'APPROVED', 'FAILED', 'CANCELLED', 'EXPIRED', 'NEEDS_REVIEW', 'REFUNDED', 'CHARGEBACK', 'IGNORED')),
  CONSTRAINT "payment_events_amount_check" CHECK ("amount" > 0 AND "currency_code" = 'BRL'),
  CONSTRAINT "payment_events_observation_hash_check" CHECK ("observation_hash" IS NULL OR "observation_hash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "payment_events_payment_id_observation_hash_key" UNIQUE ("payment_id", "observation_hash")
);
CREATE INDEX "payment_events_payment_id_created_at_idx" ON "payment_events"("payment_id", "created_at");
CREATE INDEX "payment_events_order_id_created_at_idx" ON "payment_events"("order_id", "created_at");
CREATE INDEX "payment_events_organizer_id_created_at_idx" ON "payment_events"("organizer_id", "created_at");

CREATE TABLE "payment_webhook_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL,
  "provider_notification_id" TEXT NOT NULL,
  "provider_request_id" TEXT NOT NULL,
  "resource_type" TEXT NOT NULL,
  "resource_id" TEXT NOT NULL,
  "payload_hash" CHAR(64) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RECEIVED',
  "attempt_count" INTEGER NOT NULL DEFAULT 1,
  "last_error_code" TEXT,
  "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "processed_at" TIMESTAMPTZ(6),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "payment_webhook_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "payment_webhook_events_provider_notification_key" UNIQUE ("provider", "provider_notification_id"),
  CONSTRAINT "payment_webhook_events_provider_request_key" UNIQUE ("provider", "provider_request_id"),
  CONSTRAINT "payment_webhook_events_provider_check" CHECK ("provider" = 'MERCADO_PAGO' AND "resource_type" = 'order'),
  CONSTRAINT "payment_webhook_events_status_check" CHECK ("status" IN ('RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED', 'IGNORED') AND "attempt_count" > 0),
  CONSTRAINT "payment_webhook_events_hash_check" CHECK ("payload_hash" ~ '^[a-f0-9]{64}$')
);
CREATE INDEX "payment_webhook_events_status_received_at_idx" ON "payment_webhook_events"("status", "received_at");

CREATE TABLE "tickets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "order_item_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "sector_id" UUID NOT NULL,
  "ticket_batch_id" UUID NOT NULL,
  "ticket_sequence" INTEGER NOT NULL,
  "current_holder_user_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'ISSUED',
  "credential_hash" TEXT NOT NULL,
  "credential_encrypted" TEXT NOT NULL,
  "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "used_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "tickets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "tickets_credential_hash_key" UNIQUE ("credential_hash"),
  CONSTRAINT "tickets_order_item_id_ticket_sequence_key" UNIQUE ("order_item_id", "ticket_sequence"),
  CONSTRAINT "tickets_id_organizer_id_key" UNIQUE ("id", "organizer_id"),
  CONSTRAINT "tickets_id_organizer_id_event_id_key" UNIQUE ("id", "organizer_id", "event_id"),
  CONSTRAINT "tickets_order_fkey" FOREIGN KEY ("order_id", "organizer_id") REFERENCES "orders"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_organizer_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_order_item_fkey" FOREIGN KEY ("order_id", "order_item_id", "organizer_id", "event_id", "sector_id", "ticket_batch_id") REFERENCES "order_items"("order_id", "id", "organizer_id", "event_id", "sector_id", "ticket_batch_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_event_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_sector_fkey" FOREIGN KEY ("sector_id", "event_id", "organizer_id") REFERENCES "sectors"("id", "event_id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_batch_fkey" FOREIGN KEY ("ticket_batch_id", "event_id", "organizer_id", "sector_id") REFERENCES "ticket_batches"("id", "event_id", "organizer_id", "sector_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_holder_fkey" FOREIGN KEY ("current_holder_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "tickets_status_check" CHECK ("status" IN ('ISSUED', 'USED', 'CANCELLED', 'REFUNDED') AND "ticket_sequence" > 0 AND "version" > 0),
  CONSTRAINT "tickets_used_fields_check" CHECK (("status" = 'USED' AND "used_at" IS NOT NULL) OR ("status" <> 'USED' AND "used_at" IS NULL)),
  CONSTRAINT "tickets_credential_check" CHECK ("credential_hash" ~ '^[A-Za-z0-9_-]{43}$' AND "credential_encrypted" LIKE 'v1.%')
);
CREATE INDEX "tickets_current_holder_user_id_status_idx" ON "tickets"("current_holder_user_id", "status");
CREATE INDEX "tickets_organizer_id_event_id_status_idx" ON "tickets"("organizer_id", "event_id", "status");

CREATE TABLE "checkins" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "ticket_id" UUID,
  "organizer_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "actor_user_id" UUID NOT NULL,
  "outcome" TEXT NOT NULL,
  "detail_code" TEXT,
  "correlation_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "checkins_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "checkins_ticket_fkey" FOREIGN KEY ("ticket_id", "organizer_id", "event_id") REFERENCES "tickets"("id", "organizer_id", "event_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkins_event_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkins_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "checkins_outcome_check" CHECK ("outcome" IN ('SUCCESS', 'DUPLICATE', 'INVALID', 'BLOCKED')),
  CONSTRAINT "checkins_success_scope_check" CHECK (("outcome" = 'SUCCESS' AND "ticket_id" IS NOT NULL) OR "outcome" <> 'SUCCESS')
);
CREATE UNIQUE INDEX "uq_checkin_success_ticket" ON "checkins"("ticket_id") WHERE "outcome" = 'SUCCESS' AND "ticket_id" IS NOT NULL;
CREATE INDEX "checkins_ticket_id_created_at_idx" ON "checkins"("ticket_id", "created_at");
CREATE INDEX "checkins_organizer_id_event_id_created_at_idx" ON "checkins"("organizer_id", "event_id", "created_at");

-- Public catalog projection: no buyer, order, payment or organizer PII is exposed.
CREATE POLICY "public_sector_select" ON "sectors" FOR SELECT TO jp2_runtime
  USING ("status" = 'ACTIVE' AND EXISTS (SELECT 1 FROM "events" AS e WHERE e."id" = "sectors"."event_id" AND e."organizer_id" = "sectors"."organizer_id" AND e."status" = 'PUBLISHED'));
CREATE POLICY "public_sector_inventory_select" ON "sector_inventories" FOR SELECT TO jp2_runtime
  USING (EXISTS (SELECT 1 FROM "events" AS e WHERE e."id" = "sector_inventories"."event_id" AND e."organizer_id" = "sector_inventories"."organizer_id" AND e."status" = 'PUBLISHED'));
CREATE POLICY "public_ticket_type_select" ON "ticket_types" FOR SELECT TO jp2_runtime
  USING ("status" = 'ACTIVE' AND EXISTS (SELECT 1 FROM "events" AS e WHERE e."id" = "ticket_types"."event_id" AND e."organizer_id" = "ticket_types"."organizer_id" AND e."status" = 'PUBLISHED'));
CREATE POLICY "public_ticket_batch_select" ON "ticket_batches" FOR SELECT TO jp2_runtime
  USING ("status" = 'ACTIVE' AND EXISTS (SELECT 1 FROM "events" AS e WHERE e."id" = "ticket_batches"."event_id" AND e."organizer_id" = "ticket_batches"."organizer_id" AND e."status" = 'PUBLISHED'));
CREATE POLICY "public_ticket_inventory_select" ON "ticket_inventories" FOR SELECT TO jp2_runtime
  USING (EXISTS (SELECT 1 FROM "events" AS e WHERE e."id" = "ticket_inventories"."event_id" AND e."organizer_id" = "ticket_inventories"."organizer_id" AND e."status" = 'PUBLISHED'));

-- Buyer ownership and organizer scope are enforced in addition to backend RBAC.
ALTER TABLE "orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY "order_select_owner" ON "orders" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "buyer_user_id" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "order_insert_buyer" ON "orders" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR ("buyer_user_id" = jp2_current_user_id() AND "status" = 'PENDING_PAYMENT' AND "inventory_status" = 'RESERVED' AND "sale_mode" = 'OWN_EVENT'));
CREATE POLICY "order_update_internal" ON "orders" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "order_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY "order_item_select_owner" ON "order_items" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()) OR EXISTS (SELECT 1 FROM "orders" AS o WHERE o."id" = "order_items"."order_id" AND o."organizer_id" = "order_items"."organizer_id" AND o."buyer_user_id" = jp2_current_user_id()));
CREATE POLICY "order_item_insert_buyer" ON "order_items" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR EXISTS (SELECT 1 FROM "orders" AS o WHERE o."id" = "order_items"."order_id" AND o."organizer_id" = "order_items"."organizer_id" AND o."buyer_user_id" = jp2_current_user_id()));

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_select_owner" ON "payments" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()) OR EXISTS (SELECT 1 FROM "orders" AS o WHERE o."id" = "payments"."order_id" AND o."organizer_id" = "payments"."organizer_id" AND o."buyer_user_id" = jp2_current_user_id()));
CREATE POLICY "payment_insert_buyer" ON "payments" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() OR EXISTS (SELECT 1 FROM "orders" AS o WHERE o."id" = "payments"."order_id" AND o."organizer_id" = "payments"."organizer_id" AND o."buyer_user_id" = jp2_current_user_id()));
CREATE POLICY "payment_update_internal" ON "payments" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "payment_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_event_select_owner" ON "payment_events" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()) OR EXISTS (SELECT 1 FROM "orders" AS o WHERE o."id" = "payment_events"."order_id" AND o."organizer_id" = "payment_events"."organizer_id" AND o."buyer_user_id" = jp2_current_user_id()));
CREATE POLICY "payment_event_insert_internal" ON "payment_events" FOR INSERT TO jp2_runtime WITH CHECK (jp2_is_internal());

ALTER TABLE "payment_webhook_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_webhook_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_webhook_select_internal" ON "payment_webhook_events" FOR SELECT TO jp2_runtime USING (jp2_is_internal());
CREATE POLICY "payment_webhook_insert_internal" ON "payment_webhook_events" FOR INSERT TO jp2_runtime WITH CHECK (jp2_is_internal());
CREATE POLICY "payment_webhook_update_internal" ON "payment_webhook_events" FOR UPDATE TO jp2_runtime USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY "ticket_select_owner" ON "tickets" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "current_holder_user_id" = jp2_current_user_id() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "ticket_insert_internal" ON "tickets" FOR INSERT TO jp2_runtime WITH CHECK (jp2_is_internal());
CREATE POLICY "ticket_update_staff" ON "tickets" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()))
  WITH CHECK (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));

ALTER TABLE "checkins" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "checkins" FORCE ROW LEVEL SECURITY;
CREATE POLICY "checkin_select_staff" ON "checkins" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "checkin_insert_staff" ON "checkins" FOR INSERT TO jp2_runtime
  WITH CHECK ((jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())) AND "actor_user_id" = jp2_current_user_id());

DO $jp2$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['orders', 'payments', 'payment_webhook_events', 'tickets'] LOOP
    EXECUTE format('CREATE TRIGGER "set_updated_at" BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION "jp2_set_updated_at"()', table_name);
  END LOOP;
  FOREACH table_name IN ARRAY ARRAY['order_items', 'payment_events', 'checkins'] LOOP
    EXECUTE format('CREATE TRIGGER "append_only" BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION "jp2_prevent_modification"()', table_name);
  END LOOP;
END;
$jp2$;

-- Narrow SECURITY DEFINER registration: callers cannot choose a role or status.
CREATE FUNCTION "jp2_commerce"."jp2_register_buyer"(
  p_email_normalized TEXT, p_email TEXT, p_full_name TEXT, p_password_hash TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_user_id UUID;
  v_role_id UUID;
  v_old_internal TEXT := NULLIF(current_setting('app.is_internal', true), '');
BEGIN
  IF p_email_normalized IS NULL OR p_email_normalized <> lower(p_email)
    OR length(p_email_normalized) NOT BETWEEN 3 AND 254 OR position('@' IN p_email_normalized) < 2
    OR length(p_full_name) NOT BETWEEN 2 AND 120
    OR p_password_hash NOT LIKE '$argon2id$%' OR length(p_password_hash) NOT BETWEEN 60 AND 256 THEN
    RAISE EXCEPTION 'INVALID_BUYER_REGISTRATION';
  END IF;
  PERFORM set_config('app.is_internal', 'true', true);
  SELECT "id" INTO v_role_id FROM "roles"
    WHERE "code" = 'buyer_global' AND "profile_type" = 'BUYER' AND "scope" = 'GLOBAL' AND "is_system" = true;
  IF v_role_id IS NULL THEN RAISE EXCEPTION 'BUYER_ROLE_NOT_CONFIGURED'; END IF;
  INSERT INTO "users" ("id", "email_normalized", "email", "full_name", "password_hash", "status", "updated_at")
  VALUES (gen_random_uuid(), p_email_normalized, p_email, p_full_name, p_password_hash, 'ACTIVE', now())
  RETURNING "id" INTO v_user_id;
  INSERT INTO "user_roles" ("id", "user_id", "role_id", "organizer_id")
  VALUES (gen_random_uuid(), v_user_id, v_role_id, NULL);
  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RETURN v_user_id;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RAISE;
END;
$jp2$;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_register_buyer"(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_register_buyer"(TEXT, TEXT, TEXT, TEXT) TO jp2_runtime;

-- Narrow transactional reservation entry point. The buyer identity comes only
-- from the authenticated RLS context; callers cannot select another buyer.
CREATE FUNCTION "jp2_commerce"."jp2_reserve_order"(
  p_event_id UUID,
  p_items JSONB,
  p_minutes INTEGER,
  p_platform_organizer_id UUID,
  p_real_sales_configured BOOLEAN
) RETURNS TABLE(
  out_order_id UUID, out_event_id UUID, out_organizer_id UUID, out_total_amount BIGINT,
  out_expires_at TIMESTAMPTZ(6), out_is_fictitious BOOLEAN, out_event_title TEXT
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $jp2$
DECLARE
  v_buyer UUID := jp2_current_user_id();
  v_old_internal TEXT := NULLIF(current_setting('app.is_internal', true), '');
  v_organizer UUID;
  v_event_fictitious BOOLEAN;
  v_event_title TEXT;
  v_event_starts TIMESTAMPTZ(6);
  v_sales_starts TIMESTAMPTZ(6);
  v_sales_ends TIMESTAMPTZ(6);
  v_organizer_status TEXT;
  v_organizer_fictitious BOOLEAN;
  v_item JSONB;
  v_batch UUID;
  v_sector UUID;
  v_quantity INTEGER;
  v_price BIGINT;
  v_min INTEGER;
  v_max INTEGER;
  v_type_name TEXT;
  v_batch_name TEXT;
  v_batch_starts TIMESTAMPTZ(6);
  v_batch_ends TIMESTAMPTZ(6);
  v_currency CHAR(3);
  v_resolved JSONB := '[]'::jsonb;
  v_total NUMERIC(36, 0) := 0;
  v_order UUID;
  v_expires TIMESTAMPTZ(6) := now() + (p_minutes * interval '1 minute');
  v_sector_quantity INTEGER;
BEGIN
  IF v_buyer IS NULL OR p_minutes NOT BETWEEN 30 AND 43200
    OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'INVALID_ORDER_INPUT';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_items)) <>
     (SELECT count(DISTINCT value->>'ticketBatchId') FROM jsonb_array_elements(p_items)) THEN
    RAISE EXCEPTION 'INVALID_ORDER_INPUT';
  END IF;
  -- Elevation lasts only inside this fixed function and is restored before return.
  PERFORM set_config('app.is_internal', 'true', true);
  IF NOT EXISTS (
    SELECT 1 FROM "users" u
    JOIN "user_roles" ur ON ur."user_id" = u."id" AND ur."revoked_at" IS NULL
    JOIN "roles" r ON r."id" = ur."role_id"
    WHERE u."id" = v_buyer AND u."status" = 'ACTIVE'
      AND r."code" = 'buyer_global' AND r."profile_type" = 'BUYER'
      AND r."scope" = 'GLOBAL' AND ur."organizer_id" IS NULL
  ) THEN
    RAISE EXCEPTION 'BUYER_PROFILE_REQUIRED';
  END IF;

  SELECT e."organizer_id", e."is_fictitious", e."title", e."starts_at",
    e."sales_starts_at", e."sales_ends_at", o."status", o."is_fictitious"
  INTO v_organizer, v_event_fictitious, v_event_title, v_event_starts,
    v_sales_starts, v_sales_ends, v_organizer_status, v_organizer_fictitious
  FROM "events" e JOIN "organizers" o ON o."id" = e."organizer_id"
  WHERE e."id" = p_event_id AND e."status" = 'PUBLISHED'
  FOR UPDATE OF e, o;
  IF NOT FOUND OR now() < v_sales_starts OR (v_sales_ends IS NOT NULL AND now() > v_sales_ends)
    OR now() >= v_event_starts THEN
    RAISE EXCEPTION 'EVENT_NOT_ON_SALE';
  END IF;
  IF NOT v_event_fictitious AND (
    NOT COALESCE(p_real_sales_configured, false) OR v_organizer_status <> 'APPROVED'
    OR v_organizer_fictitious
  ) THEN
    RAISE EXCEPTION 'REAL_SALES_LOCKED';
  END IF;
  IF NOT v_event_fictitious AND (
    p_platform_organizer_id IS NULL OR p_platform_organizer_id <> v_organizer
  ) THEN
    RAISE EXCEPTION 'THIRD_PARTY_SALES_LOCKED';
  END IF;

  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_items) ORDER BY value->>'ticketBatchId'
  LOOP
    BEGIN
      v_batch := (v_item->>'ticketBatchId')::uuid;
      v_quantity := (v_item->>'quantity')::integer;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'INVALID_ORDER_INPUT';
    END;
    IF v_quantity IS NULL OR v_quantity NOT BETWEEN 1 AND 10
      OR jsonb_typeof(v_item->'quantity') IS DISTINCT FROM 'number'
      OR COALESCE(v_item->>'quantity', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'INVALID_ORDER_INPUT';
    END IF;
    SELECT tt."sector_id", tb."price_amount", tt."min_quantity_per_order",
      tt."max_quantity_per_order", tt."name", tb."name", tb."sales_starts_at",
      tb."sales_ends_at", tb."currency_code"
    INTO v_sector, v_price, v_min, v_max, v_type_name, v_batch_name,
      v_batch_starts, v_batch_ends, v_currency
    FROM "ticket_batches" tb
    JOIN "ticket_types" tt ON tt."id" = tb."ticket_type_id"
      AND tt."event_id" = tb."event_id" AND tt."organizer_id" = tb."organizer_id"
      AND tt."sector_id" = tb."sector_id"
    WHERE tb."id" = v_batch AND tb."event_id" = p_event_id
      AND tb."organizer_id" = v_organizer AND tb."status" = 'ACTIVE' AND tt."status" = 'ACTIVE'
    FOR UPDATE OF tb, tt;
    IF NOT FOUND OR now() < v_batch_starts OR (v_batch_ends IS NOT NULL AND now() > v_batch_ends) THEN
      RAISE EXCEPTION 'TICKET_BATCH_UNAVAILABLE';
    END IF;
    IF v_currency <> 'BRL' THEN RAISE EXCEPTION 'CURRENCY_NOT_SUPPORTED'; END IF;
    IF v_quantity < v_min OR (v_max IS NOT NULL AND v_quantity > v_max) THEN
      RAISE EXCEPTION 'TICKET_QUANTITY_INVALID';
    END IF;

    UPDATE "ticket_inventories" SET
      "reserved_quantity" = "reserved_quantity" + v_quantity,
      "version" = "version" + 1, "updated_at" = now()
    WHERE "ticket_batch_id" = v_batch AND "event_id" = p_event_id
      AND "organizer_id" = v_organizer AND "sector_id" = v_sector
      AND "reserved_quantity" + v_quantity <= "total_quantity" - "sold_quantity";
    IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_STOCK'; END IF;

    v_total := v_total + (v_price::numeric * v_quantity);
    IF v_total <= 0 OR v_total > 9007199254740991 THEN
      RAISE EXCEPTION 'INVALID_ORDER_AMOUNT';
    END IF;
    v_resolved := v_resolved || jsonb_build_array(jsonb_build_object(
      'ticketBatchId', v_batch, 'sectorId', v_sector, 'quantity', v_quantity,
      'unitPriceAmount', v_price, 'totalAmount', v_price::numeric * v_quantity,
      'ticketTypeName', v_type_name, 'batchName', v_batch_name
    ));
  END LOOP;

  FOR v_sector IN
    SELECT DISTINCT (value->>'sectorId')::uuid FROM jsonb_array_elements(v_resolved) ORDER BY 1
  LOOP
    SELECT sum((value->>'quantity')::integer)::integer INTO v_sector_quantity
    FROM jsonb_array_elements(v_resolved) WHERE (value->>'sectorId')::uuid = v_sector;
    UPDATE "sector_inventories" SET
      "reserved_quantity" = "reserved_quantity" + v_sector_quantity, "updated_at" = now()
    WHERE "sector_id" = v_sector AND "event_id" = p_event_id AND "organizer_id" = v_organizer
      AND "reserved_quantity" + v_sector_quantity <= "capacity" - "sold_quantity";
    IF NOT FOUND THEN RAISE EXCEPTION 'INSUFFICIENT_SECTOR_CAPACITY'; END IF;
  END LOOP;

  INSERT INTO "orders" (
    "id", "order_number", "event_id", "organizer_id", "buyer_user_id", "is_fictitious",
    "currency_code", "total_amount", "expires_at", "updated_at"
  ) VALUES (
    gen_random_uuid(), 'JP2-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' ||
      upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_event_id, v_organizer, v_buyer, v_event_fictitious,
    'BRL', v_total::bigint, v_expires, now()
  ) RETURNING "id" INTO v_order;

  INSERT INTO "order_items" (
    "id", "order_id", "organizer_id", "event_id", "sector_id", "ticket_batch_id",
    "ticket_type_name_snapshot", "batch_name_snapshot", "quantity",
    "unit_price_amount", "total_amount"
  )
  SELECT gen_random_uuid(), v_order, v_organizer, p_event_id,
    (value->>'sectorId')::uuid, (value->>'ticketBatchId')::uuid,
    value->>'ticketTypeName', value->>'batchName', (value->>'quantity')::integer,
    (value->>'unitPriceAmount')::bigint, (value->>'totalAmount')::bigint
  FROM jsonb_array_elements(v_resolved);

  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RETURN QUERY SELECT v_order, p_event_id, v_organizer, v_total::bigint,
    v_expires, v_event_fictitious, v_event_title;
EXCEPTION WHEN OTHERS THEN
  -- Also restore when an outer subtransaction catches and handles the error.
  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RAISE;
END;
$jp2$;
REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN) TO jp2_runtime;

GRANT SELECT, INSERT, UPDATE ON "orders", "payments", "payment_webhook_events", "tickets" TO jp2_runtime;
GRANT SELECT, INSERT ON "order_items", "payment_events", "checkins" TO jp2_runtime;

-- Immutable commercial facts cannot be rewritten even by a compromised runtime
-- query. Only the explicit state fields used by the backend are updatable.
REVOKE UPDATE ON "orders", "payments", "payment_webhook_events", "tickets" FROM jp2_runtime;
GRANT UPDATE ("status", "inventory_status", "paid_at", "updated_at", "version") ON "orders" TO jp2_runtime;
GRANT UPDATE (
  "status", "status_detail", "provider_order_id", "provider_payment_id",
  "pix_qr_code_encrypted", "pix_ticket_url_encrypted", "last_provider_attempt_at",
  "last_verified_at", "paid_at", "updated_at", "version"
) ON "payments" TO jp2_runtime;
GRANT UPDATE ("status", "attempt_count", "last_error_code", "processed_at", "updated_at")
  ON "payment_webhook_events" TO jp2_runtime;
GRANT UPDATE ("status", "used_at", "updated_at", "version") ON "tickets" TO jp2_runtime;

-- Only the fixed registration function needs to insert identity rows. These
-- privileges belong to the NOLOGIN definer, never directly to jp2_runtime.
GRANT INSERT ON "users", "user_roles" TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_register_buyer"(TEXT, TEXT, TEXT, TEXT)
  OWNER TO jp2_commerce_definer;
ALTER FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN)
  OWNER TO jp2_commerce_definer;

REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "public" FROM jp2_runtime;
REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "public" FROM jp2_commerce_definer;
