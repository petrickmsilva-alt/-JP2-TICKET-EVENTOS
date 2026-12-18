-- Phase 1: MFA replay protection, private documents, idempotency and rate limits.
ALTER TABLE "mfa_enrollments" ADD COLUMN "last_totp_step" BIGINT;

CREATE TABLE "document_requirements" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "scope" TEXT NOT NULL,
  "category_id" UUID,
  "document_type" TEXT NOT NULL,
  "condition_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "condition_version" INTEGER NOT NULL DEFAULT 1,
  "mandatory" BOOLEAN NOT NULL DEFAULT true,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "valid_from" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "valid_until" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "document_requirements_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "document_requirements_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "event_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "document_requirements_scope_check" CHECK ("scope" IN ('ORGANIZER', 'EVENT')),
  CONSTRAINT "document_requirements_scope_category_check" CHECK (("scope" = 'EVENT') OR "category_id" IS NULL),
  CONSTRAINT "document_requirements_condition_check" CHECK ("condition_version" > 0 AND "version" > 0),
  CONSTRAINT "document_requirements_validity_check" CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from")
);
CREATE UNIQUE INDEX "uq_document_requirement_category"
  ON "document_requirements" ("scope", "category_id", "document_type", "condition_version")
  WHERE "category_id" IS NOT NULL;
CREATE UNIQUE INDEX "uq_document_requirement_global"
  ON "document_requirements" ("scope", "document_type", "condition_version")
  WHERE "category_id" IS NULL;
CREATE INDEX "document_requirements_scope_category_id_document_type_idx"
  ON "document_requirements" ("scope", "category_id", "document_type");

CREATE TABLE "organizer_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organizer_id" UUID NOT NULL,
  "requirement_id" UUID,
  "document_type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "storage_object_key" TEXT NOT NULL,
  "original_file_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "uploaded_by" UUID NOT NULL,
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "valid_until" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "organizer_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organizer_documents_id_organizer_id_key" UNIQUE ("id", "organizer_id"),
  CONSTRAINT "organizer_documents_storage_object_key_key" UNIQUE ("storage_object_key"),
  CONSTRAINT "organizer_documents_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organizer_documents_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "document_requirements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organizer_documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organizer_documents_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "organizer_documents_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  CONSTRAINT "organizer_documents_file_check" CHECK ("size_bytes" > 0 AND "sha256" ~ '^[a-f0-9]{64}$' AND "version" > 0),
  CONSTRAINT "organizer_documents_review_sod_check" CHECK ("reviewed_by" IS NULL OR "reviewed_by" <> "uploaded_by"),
  CONSTRAINT "organizer_documents_review_fields_check" CHECK (
    ("status" = 'PENDING' AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL) OR
    ("status" IN ('APPROVED', 'REJECTED', 'EXPIRED') AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL)
  )
);
CREATE INDEX "organizer_documents_organizer_id_requirement_id_status_idx"
  ON "organizer_documents" ("organizer_id", "requirement_id", "status");

CREATE TABLE "event_documents" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "requirement_id" UUID,
  "document_type" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "storage_object_key" TEXT NOT NULL,
  "original_file_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "uploaded_by" UUID NOT NULL,
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "valid_until" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "event_documents_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_documents_id_event_id_organizer_id_key" UNIQUE ("id", "event_id", "organizer_id"),
  CONSTRAINT "event_documents_storage_object_key_key" UNIQUE ("storage_object_key"),
  CONSTRAINT "event_documents_event_id_organizer_id_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_documents_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "document_requirements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_documents_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_documents_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_documents_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED')),
  CONSTRAINT "event_documents_file_check" CHECK ("size_bytes" > 0 AND "sha256" ~ '^[a-f0-9]{64}$' AND "version" > 0),
  CONSTRAINT "event_documents_review_sod_check" CHECK ("reviewed_by" IS NULL OR "reviewed_by" <> "uploaded_by"),
  CONSTRAINT "event_documents_review_fields_check" CHECK (
    ("status" = 'PENDING' AND "reviewed_by" IS NULL AND "reviewed_at" IS NULL) OR
    ("status" IN ('APPROVED', 'REJECTED', 'EXPIRED') AND "reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL)
  )
);
CREATE INDEX "event_documents_event_id_requirement_id_status_idx"
  ON "event_documents" ("event_id", "requirement_id", "status");

CREATE TABLE "event_document_checks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "organizer_id" UUID NOT NULL,
  "requirement_id" UUID NOT NULL,
  "document_id" UUID,
  "status" TEXT NOT NULL,
  "evaluated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "evaluated_by" UUID,
  CONSTRAINT "event_document_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_document_checks_event_id_requirement_id_evaluated_at_key" UNIQUE ("event_id", "requirement_id", "evaluated_at"),
  CONSTRAINT "event_document_checks_event_id_organizer_id_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_document_checks_requirement_id_fkey" FOREIGN KEY ("requirement_id") REFERENCES "document_requirements"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_document_checks_document_fkey" FOREIGN KEY ("document_id", "event_id", "organizer_id") REFERENCES "event_documents"("id", "event_id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_document_checks_evaluated_by_fkey" FOREIGN KEY ("evaluated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "event_document_checks_status_check" CHECK ("status" IN ('PENDING', 'SATISFIED', 'REJECTED', 'EXPIRED', 'NOT_APPLICABLE')),
  CONSTRAINT "event_document_checks_document_status_check" CHECK (
    ("status" = 'SATISFIED' AND "document_id" IS NOT NULL) OR "status" <> 'SATISFIED'
  )
);
CREATE INDEX "event_document_checks_event_id_requirement_id_evaluated_at_idx"
  ON "event_document_checks" ("event_id", "requirement_id", "evaluated_at");

CREATE TABLE "idempotency_keys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "principal_id" UUID NOT NULL,
  "organizer_id" UUID,
  "endpoint" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "request_hash" CHAR(64) NOT NULL,
  "response_status" INTEGER,
  "response_body" JSONB,
  "status" TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "idempotency_keys_principal_id_fkey" FOREIGN KEY ("principal_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "idempotency_keys_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "idempotency_keys_status_check" CHECK ("status" IN ('IN_PROGRESS', 'COMPLETED')),
  CONSTRAINT "idempotency_keys_response_check" CHECK (
    ("status" = 'IN_PROGRESS' AND "response_status" IS NULL AND "response_body" IS NULL) OR
    ("status" = 'COMPLETED' AND "response_status" BETWEEN 200 AND 499 AND "response_body" IS NOT NULL)
  ),
  CONSTRAINT "idempotency_keys_hash_check" CHECK ("request_hash" ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX "uq_idempotency_global"
  ON "idempotency_keys" ("principal_id", "endpoint", "key") WHERE "organizer_id" IS NULL;
CREATE UNIQUE INDEX "uq_idempotency_organizer"
  ON "idempotency_keys" ("principal_id", "organizer_id", "endpoint", "key") WHERE "organizer_id" IS NOT NULL;
CREATE INDEX "idempotency_keys_principal_id_organizer_id_endpoint_key_idx"
  ON "idempotency_keys" ("principal_id", "organizer_id", "endpoint", "key");

CREATE TABLE "auth_rate_limit_buckets" (
  "bucket_key" TEXT NOT NULL,
  "counter" INTEGER NOT NULL,
  "window_started_at" TIMESTAMPTZ(6) NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "auth_rate_limit_buckets_pkey" PRIMARY KEY ("bucket_key"),
  CONSTRAINT "auth_rate_limit_buckets_counter_check" CHECK ("counter" > 0)
);

CREATE OR REPLACE FUNCTION "jp2_guard_event_transition"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (OLD."status" || '->' || NEW."status" = ANY (ARRAY[
    'DRAFT->PENDING_APPROVAL', 'PENDING_APPROVAL->APPROVED', 'PENDING_APPROVAL->DRAFT',
    'APPROVED->PUBLISHED', 'APPROVED->PENDING_APPROVAL', 'APPROVED->SUSPENDED', 'APPROVED->CANCELLED',
    'PUBLISHED->SUSPENDED', 'PUBLISHED->CANCELLED', 'PUBLISHED->FINISHED',
    'SUSPENDED->PUBLISHED', 'SUSPENDED->PENDING_APPROVAL', 'SUSPENDED->CANCELLED'
  ])) THEN
    RAISE EXCEPTION 'invalid event transition: % -> %', OLD."status", NEW."status";
  END IF;
  IF NEW."status" = 'PUBLISHED' AND NEW."approved_revision" IS DISTINCT FROM NEW."revision" THEN
    RAISE EXCEPTION 'publication requires the current approved revision';
  END IF;
  RETURN NEW;
END;
$jp2$;

DO $jp2$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'document_requirements', 'organizer_documents', 'event_documents',
    'idempotency_keys', 'auth_rate_limit_buckets'
  ] LOOP
    EXECUTE format('CREATE TRIGGER "set_updated_at" BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION "jp2_set_updated_at"()', table_name);
  END LOOP;
END;
$jp2$;
CREATE TRIGGER "event_document_checks_append_only" BEFORE UPDATE OR DELETE ON "event_document_checks"
  FOR EACH ROW EXECUTE FUNCTION "jp2_prevent_modification"();

ALTER TABLE "document_requirements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "document_requirements" FORCE ROW LEVEL SECURITY;
CREATE POLICY "requirement_select_authenticated" ON "document_requirements" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR jp2_current_user_id() IS NOT NULL);
CREATE POLICY "requirement_insert_internal" ON "document_requirements" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "requirement_update_internal" ON "document_requirements" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "organizer_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizer_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organizer_document_select" ON "organizer_documents" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "organizer_document_insert" ON "organizer_documents" FOR INSERT TO jp2_runtime
  WITH CHECK ((jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()))
    AND "uploaded_by" = jp2_current_user_id() AND "status" = 'PENDING' AND "reviewed_by" IS NULL);
CREATE POLICY "organizer_document_review_internal" ON "organizer_documents" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "event_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY "event_document_select" ON "event_documents" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "event_document_insert" ON "event_documents" FOR INSERT TO jp2_runtime
  WITH CHECK ((jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()))
    AND "uploaded_by" = jp2_current_user_id() AND "status" = 'PENDING' AND "reviewed_by" IS NULL);
CREATE POLICY "event_document_review_internal" ON "event_documents" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal()) WITH CHECK (jp2_is_internal());

ALTER TABLE "event_document_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_document_checks" FORCE ROW LEVEL SECURITY;
CREATE POLICY "event_document_check_select" ON "event_document_checks" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "event_document_check_insert_internal" ON "event_document_checks" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal() AND "evaluated_by" = jp2_current_user_id());

ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY "idempotency_select_own" ON "idempotency_keys" FOR SELECT TO jp2_runtime
  USING ("principal_id" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())));
CREATE POLICY "idempotency_insert_own" ON "idempotency_keys" FOR INSERT TO jp2_runtime
  WITH CHECK ("principal_id" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())));
CREATE POLICY "idempotency_update_own" ON "idempotency_keys" FOR UPDATE TO jp2_runtime
  USING ("principal_id" = jp2_current_user_id())
  WITH CHECK ("principal_id" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())));

GRANT SELECT, INSERT, UPDATE ON "document_requirements" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE ON "organizer_documents", "event_documents" TO jp2_runtime;
GRANT SELECT, INSERT ON "event_document_checks" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE ON "idempotency_keys" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE ON "auth_rate_limit_buckets" TO jp2_runtime;
REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "public" FROM jp2_runtime;
