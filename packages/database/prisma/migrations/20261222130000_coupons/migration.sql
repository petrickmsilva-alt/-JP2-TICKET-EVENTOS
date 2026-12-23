-- Fase 2: cupons and discounts for sandbox checkout.
-- Coupons are scoped (platform = organizer_id NULL, organizer = organizer-scoped),
-- counted atomically with the order reservation, and never waive the
-- event/sale guards. The coupon snapshot lives on the order, never re-priced later.

CREATE TABLE "coupons" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" TEXT NOT NULL,
  "description" TEXT,
  "discount_type" TEXT NOT NULL CHECK ("discount_type" IN ('PERCENTAGE', 'FIXED_AMOUNT')),
  "discount_value" BIGINT NOT NULL CHECK (
    ("discount_type" = 'PERCENTAGE' AND "discount_value" BETWEEN 1 AND 100)
    OR ("discount_type" = 'FIXED_AMOUNT' AND "discount_value" >= 1)
  ),
  "organizer_id" UUID REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "starts_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "ends_at" TIMESTAMPTZ(6),
  "max_uses" INTEGER CHECK ("max_uses" IS NULL OR "max_uses" > 0),
  "current_uses" INTEGER NOT NULL DEFAULT 0 CHECK ("current_uses" >= 0),
  "active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "coupons_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "coupons_code_key" UNIQUE ("code"),
  CONSTRAINT "coupons_code_check" CHECK ("code" = upper(trim("code")) AND "code" ~ '^[A-Z0-9]([A-Z0-9_-]{2,63})$'),
  CONSTRAINT "coupons_window_check" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at"),
  CONSTRAINT "coupons_usage_check" CHECK ("max_uses" IS NULL OR "current_uses" <= "max_uses")
);

CREATE INDEX "coupons_organizer_active_idx" ON "coupons"("organizer_id", "active");
CREATE INDEX "coupons_code_idx" ON "coupons"("code") WHERE "active";

ALTER TABLE "orders" ADD COLUMN "coupon_code" TEXT;
ALTER TABLE "orders" ADD COLUMN "discount_amount" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD CONSTRAINT "orders_discount_amount_check" CHECK ("discount_amount" >= 0);
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_code_check" CHECK ("coupon_code" IS NULL OR "discount_amount" > 0);

-- Two tables need RLS.
ALTER TABLE "coupons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "coupons" FORCE ROW LEVEL SECURITY;
CREATE POLICY "coupon_select" ON "coupons" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "coupon_insert_internal" ON "coupons" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "coupon_update_internal" ON "coupons" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

-- Runtime may read and manage metadata only, never the usage counter.
REVOKE ALL ON "coupons" FROM PUBLIC;
GRANT SELECT, INSERT ON "coupons" TO jp2_runtime;
GRANT UPDATE ("description", "starts_at", "ends_at", "max_uses", "discount_value",
              "discount_type", "active", "version", "updated_at") ON "coupons" TO jp2_runtime;
-- The usage counter is bumped only inside the SECURITY DEFINER function, as its definer.
GRANT UPDATE ("current_uses", "version", "updated_at") ON "coupons" TO jp2_commerce_definer;
REVOKE DELETE ON "coupons" FROM jp2_runtime;

-- Replace the reservation function: one coupon parameter, snapshot of the discount,
-- atomic coupon usage increment. The function itself stays SECURITY DEFINER.
DROP FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN);

CREATE FUNCTION "jp2_commerce"."jp2_reserve_order"(
  p_event_id UUID,
  p_items JSONB,
  p_minutes INTEGER,
  p_platform_organizer_id UUID,
  p_real_sales_configured BOOLEAN,
  p_coupon_code TEXT DEFAULT NULL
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
  v_base_total NUMERIC(36, 0) := 0;
  v_discount BIGINT := 0;
  v_coupon_id UUID;
  v_coupon_code TEXT;
  v_coupon_discount_type TEXT;
  v_coupon_discount_value BIGINT;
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

  -- Validate the coupon, if any, against the resolved organizer scope before any
  -- inventory is touched. The same transaction makes the usage count atomic.
  IF p_coupon_code IS NOT NULL AND btrim(p_coupon_code) <> '' THEN
    DECLARE v_coupon RECORD; BEGIN
    SELECT c.* INTO v_coupon FROM "coupons" c
    WHERE c."code" = upper(btrim(p_coupon_code))
      AND c."active" = true
      AND (c."organizer_id" IS NULL OR c."organizer_id" = v_organizer)
      AND c."starts_at" <= now()
      AND (c."ends_at" IS NULL OR c."ends_at" > now())
    FOR UPDATE OF c;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'COUPON_INVALID';
    END IF;
    IF v_coupon."max_uses" IS NOT NULL AND v_coupon."current_uses" >= v_coupon."max_uses" THEN
      RAISE EXCEPTION 'COUPON_EXHAUSTED';
    END IF;
    v_coupon_id := v_coupon."id";
    v_coupon_code := v_coupon."code";
    v_coupon_discount_type := v_coupon."discount_type";
    v_coupon_discount_value := v_coupon."discount_value";
    END;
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

  -- Apply the discount on the computed subtotal. A coupon never raises the price:
  -- discount <= subtotal and final total must stay positive.
  v_base_total := v_total;
  IF v_coupon_code IS NOT NULL THEN
    IF v_coupon_discount_type = 'PERCENTAGE' THEN
      v_discount := floor((v_base_total * v_coupon_discount_value) / 100)::bigint;
    ELSE
      v_discount := v_coupon_discount_value;
    END IF;
    v_discount := GREATEST(0, LEAST(v_discount, v_base_total))::bigint;
    v_total := v_base_total - v_discount;
    IF v_total <= 0 THEN
      RAISE EXCEPTION 'INVALID_ORDER_AMOUNT';
    END IF;
  END IF;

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
    "currency_code", "total_amount", "coupon_code", "discount_amount", "expires_at", "updated_at"
  ) VALUES (
    gen_random_uuid(), 'JP2-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' ||
      upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
    p_event_id, v_organizer, v_buyer, v_event_fictitious,
    'BRL', v_total::bigint,
    v_coupon_code,
    v_discount, v_expires, now()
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

  -- Consume one use of the coupon exactly once per reservation.
  IF v_coupon_code IS NOT NULL THEN
    UPDATE "coupons"
    SET "current_uses" = "current_uses" + 1, "version" = "version" + 1, "updated_at" = now()
    WHERE "id" = v_coupon_id
      AND ("max_uses" IS NULL OR "current_uses" < "max_uses");
    IF NOT FOUND THEN RAISE EXCEPTION 'COUPON_EXHAUSTED'; END IF;
  END IF;

  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RETURN QUERY SELECT v_order, p_event_id, v_organizer, v_total::bigint,
    v_expires, v_event_fictitious, v_event_title;
EXCEPTION WHEN OTHERS THEN
  -- Also restore when an outer subtransaction catches and handles the error.
  PERFORM set_config('app.is_internal', COALESCE(v_old_internal, 'false'), true);
  RAISE;
END;
$jp2$;

ALTER FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN, TEXT)
  OWNER TO jp2_commerce_definer;

REVOKE ALL ON FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "jp2_commerce"."jp2_reserve_order"(UUID, JSONB, INTEGER, UUID, BOOLEAN, TEXT) TO jp2_runtime;
