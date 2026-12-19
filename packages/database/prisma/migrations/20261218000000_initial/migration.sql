-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email_normalized" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "password_hash" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "last_login_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "profile_type" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "organizer_id" UUID,
    "granted_by" UUID,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "refresh_token_hash" TEXT NOT NULL,
    "csrf_token_hash" TEXT NOT NULL,
    "mfa_verified_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "last_seen_at" TIMESTAMPTZ(6),
    "user_agent" TEXT,
    "ip_address" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'TOTP',
    "secret_encrypted" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verified_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mfa_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "legal_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "tax_id_encrypted" TEXT NOT NULL,
    "tax_id_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "primary_contact_user_id" UUID,
    "validation_notes" TEXT,
    "validated_by" UUID,
    "validated_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "is_fictitious" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "organizers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizer_contracts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizer_id" UUID NOT NULL,
    "contract_number" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "commercial_model" TEXT,
    "terms_snapshot" JSONB NOT NULL,
    "contract_document_key" TEXT NOT NULL,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6),
    "signed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "is_fictitious" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "organizer_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" UUID,
    "module_code" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "venues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address_snapshot" JSONB NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "country_code" CHAR(2) NOT NULL,
    "capacity_total" INTEGER,
    "timezone" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "venues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizer_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "venue_id" UUID NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "age_rating" TEXT,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6),
    "sales_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "sales_ends_at" TIMESTAMPTZ(6),
    "timezone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "approved_revision" INTEGER,
    "created_by" UUID NOT NULL,
    "last_modified_by" UUID NOT NULL,
    "submitted_by" UUID,
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "published_by" UUID,
    "published_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "is_fictitious" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_revisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sectors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "sectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sector_inventories" (
    "sector_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "capacity" INTEGER NOT NULL,
    "reserved_quantity" INTEGER NOT NULL DEFAULT 0,
    "sold_quantity" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "sector_inventories_pkey" PRIMARY KEY ("sector_id")
);

-- CreateTable
CREATE TABLE "ticket_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "sector_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "base_price_amount" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "min_quantity_per_order" INTEGER NOT NULL DEFAULT 1,
    "max_quantity_per_order" INTEGER,
    "transferable" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ticket_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "ticket_type_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "sector_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "price_amount" BIGINT NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "sales_starts_at" TIMESTAMPTZ(6) NOT NULL,
    "sales_ends_at" TIMESTAMPTZ(6),
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ticket_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_inventories" (
    "ticket_batch_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "organizer_id" UUID NOT NULL,
    "sector_id" UUID NOT NULL,
    "total_quantity" INTEGER NOT NULL,
    "reserved_quantity" INTEGER NOT NULL DEFAULT 0,
    "sold_quantity" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "ticket_inventories_pkey" PRIMARY KEY ("ticket_batch_id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_user_id" UUID NOT NULL,
    "organizer_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID,
    "before" JSONB,
    "after" JSONB,
    "correlation_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_normalized_key" ON "users"("email_normalized");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_code_key" ON "permissions"("code");

-- CreateIndex
CREATE INDEX "user_roles_user_id_revoked_at_idx" ON "user_roles"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "user_roles_organizer_id_revoked_at_idx" ON "user_roles"("organizer_id", "revoked_at");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refresh_token_hash_key" ON "sessions"("refresh_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_csrf_token_hash_key" ON "sessions"("csrf_token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_revoked_at_idx" ON "sessions"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "mfa_enrollments_user_id_status_idx" ON "mfa_enrollments"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "organizers_tax_id_hash_key" ON "organizers"("tax_id_hash");

-- CreateIndex
CREATE UNIQUE INDEX "organizer_contracts_organizer_id_contract_number_version_key" ON "organizer_contracts"("organizer_id", "contract_number", "version");

-- CreateIndex
CREATE UNIQUE INDEX "organizer_contracts_id_organizer_id_key" ON "organizer_contracts"("id", "organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_categories_code_key" ON "event_categories"("code");

-- CreateIndex
CREATE UNIQUE INDEX "venues_id_organizer_id_key" ON "venues"("id", "organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "events_slug_key" ON "events"("slug");

-- CreateIndex
CREATE INDEX "events_organizer_id_status_idx" ON "events"("organizer_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "events_id_organizer_id_key" ON "events"("id", "organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_revisions_event_id_revision_key" ON "event_revisions"("event_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "sectors_event_id_name_key" ON "sectors"("event_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "sectors_id_event_id_organizer_id_key" ON "sectors"("id", "event_id", "organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "sector_inventories_sector_id_event_id_organizer_id_key" ON "sector_inventories"("sector_id", "event_id", "organizer_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_types_id_event_id_organizer_id_sector_id_key" ON "ticket_types"("id", "event_id", "organizer_id", "sector_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_batches_ticket_type_id_name_key" ON "ticket_batches"("ticket_type_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_batches_id_event_id_organizer_id_sector_id_key" ON "ticket_batches"("id", "event_id", "organizer_id", "sector_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_inventories_ticket_batch_id_event_id_organizer_id_se_key" ON "ticket_inventories"("ticket_batch_id", "event_id", "organizer_id", "sector_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_created_at_idx" ON "audit_logs"("entity_type", "entity_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_organizer_id_created_at_idx" ON "audit_logs"("organizer_id", "created_at");

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey" FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_enrollments" ADD CONSTRAINT "mfa_enrollments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_primary_contact_user_id_fkey" FOREIGN KEY ("primary_contact_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_validated_by_fkey" FOREIGN KEY ("validated_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_categories" ADD CONSTRAINT "event_categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "event_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venues" ADD CONSTRAINT "venues_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "venues" ADD CONSTRAINT "venues_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "event_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_venue_id_organizer_id_fkey" FOREIGN KEY ("venue_id", "organizer_id") REFERENCES "venues"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_last_modified_by_fkey" FOREIGN KEY ("last_modified_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_published_by_fkey" FOREIGN KEY ("published_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_revisions" ADD CONSTRAINT "event_revisions_event_id_organizer_id_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_revisions" ADD CONSTRAINT "event_revisions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sectors" ADD CONSTRAINT "sectors_event_id_organizer_id_fkey" FOREIGN KEY ("event_id", "organizer_id") REFERENCES "events"("id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sector_inventories" ADD CONSTRAINT "sector_inventories_sector_id_event_id_organizer_id_fkey" FOREIGN KEY ("sector_id", "event_id", "organizer_id") REFERENCES "sectors"("id", "event_id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_sector_id_event_id_organizer_id_fkey" FOREIGN KEY ("sector_id", "event_id", "organizer_id") REFERENCES "sectors"("id", "event_id", "organizer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_batches" ADD CONSTRAINT "ticket_batches_ticket_type_id_event_id_organizer_id_sector_fkey" FOREIGN KEY ("ticket_type_id", "event_id", "organizer_id", "sector_id") REFERENCES "ticket_types"("id", "event_id", "organizer_id", "sector_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_inventories" ADD CONSTRAINT "ticket_inventories_ticket_batch_id_event_id_organizer_id_s_fkey" FOREIGN KEY ("ticket_batch_id", "event_id", "organizer_id", "sector_id") REFERENCES "ticket_batches"("id", "event_id", "organizer_id", "sector_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organizer_id_fkey" FOREIGN KEY ("organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Business invariants that are intentionally outside Prisma's schema language.
ALTER TABLE "users" ADD CONSTRAINT "users_status_check"
  CHECK ("status" IN ('PENDING_VERIFICATION', 'ACTIVE', 'BLOCKED'));
ALTER TABLE "roles" ADD CONSTRAINT "roles_profile_type_check"
  CHECK ("profile_type" IN ('MASTER_ADMIN', 'INTERNAL_OPERATOR', 'ORGANIZER', 'BUYER'));
ALTER TABLE "roles" ADD CONSTRAINT "roles_scope_check"
  CHECK ("scope" IN ('GLOBAL', 'ORGANIZER'));
ALTER TABLE "roles" ADD CONSTRAINT "roles_profile_scope_check"
  CHECK (("profile_type" = 'ORGANIZER' AND "scope" = 'ORGANIZER')
      OR ("profile_type" <> 'ORGANIZER' AND "scope" = 'GLOBAL'));
ALTER TABLE "mfa_enrollments" ADD CONSTRAINT "mfa_enrollments_method_check"
  CHECK ("method" = 'TOTP');
ALTER TABLE "mfa_enrollments" ADD CONSTRAINT "mfa_enrollments_status_check"
  CHECK ("status" IN ('PENDING', 'ACTIVE', 'REVOKED'));
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_status_check"
  CHECK ("status" IN ('DRAFT', 'PENDING_VALIDATION', 'APPROVED', 'REJECTED', 'SUSPENDED'));
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_version_check" CHECK ("version" > 0);
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_validation_sod_check"
  CHECK ("validated_by" IS NULL OR "validated_by" <> "created_by");
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_approval_sod_check"
  CHECK ("approved_by" IS NULL OR "approved_by" <> "created_by");
ALTER TABLE "organizers" ADD CONSTRAINT "organizers_approval_fields_check"
  CHECK ("status" <> 'APPROVED' OR ("validated_by" IS NOT NULL AND "validated_at" IS NOT NULL
    AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL));
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_status_check"
  CHECK ("status" IN ('DRAFT', 'PENDING_SIGNATURE', 'ACTIVE', 'SUSPENDED', 'TERMINATED'));
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_model_check"
  CHECK ("commercial_model" IS NULL OR "commercial_model" IN ('INTERMEDIATION', 'TICKET_SALE'));
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_version_check" CHECK ("version" > 0);
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_validity_check"
  CHECK ("valid_until" IS NULL OR "valid_until" > "valid_from");
ALTER TABLE "organizer_contracts" ADD CONSTRAINT "organizer_contracts_active_check"
  CHECK ("status" <> 'ACTIVE' OR ("signed_at" IS NOT NULL AND "commercial_model" IS NOT NULL));
ALTER TABLE "events" ADD CONSTRAINT "events_status_check"
  CHECK ("status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PUBLISHED', 'SUSPENDED', 'CANCELLED', 'FINISHED'));
ALTER TABLE "events" ADD CONSTRAINT "events_currency_check" CHECK ("currency_code" ~ '^[A-Z]{3}$');
ALTER TABLE "events" ADD CONSTRAINT "events_revision_check" CHECK ("revision" > 0 AND "version" > 0);
ALTER TABLE "events" ADD CONSTRAINT "events_schedule_check" CHECK ("ends_at" IS NULL OR "ends_at" > "starts_at");
ALTER TABLE "events" ADD CONSTRAINT "events_sales_schedule_check"
  CHECK ("sales_ends_at" IS NULL OR "sales_ends_at" > "sales_starts_at");
ALTER TABLE "events" ADD CONSTRAINT "events_approved_revision_check"
  CHECK ("approved_revision" IS NULL OR ("approved_revision" > 0 AND "approved_revision" <= "revision"));
ALTER TABLE "events" ADD CONSTRAINT "events_approval_fields_check"
  CHECK (("approved_revision" IS NULL AND "approved_by" IS NULL AND "approved_at" IS NULL)
      OR ("approved_revision" IS NOT NULL AND "approved_by" IS NOT NULL AND "approved_at" IS NOT NULL));
ALTER TABLE "events" ADD CONSTRAINT "events_approval_sod_check"
  CHECK ("approved_by" IS NULL OR ("approved_by" <> "created_by" AND "approved_by" <> "last_modified_by"));
ALTER TABLE "events" ADD CONSTRAINT "events_approved_status_check"
  CHECK ("status" NOT IN ('APPROVED', 'PUBLISHED') OR "approved_revision" = "revision");
ALTER TABLE "event_revisions" ADD CONSTRAINT "event_revisions_revision_check" CHECK ("revision" > 0);
ALTER TABLE "sectors" ADD CONSTRAINT "sectors_status_check" CHECK ("status" IN ('ACTIVE', 'INACTIVE'));
ALTER TABLE "sectors" ADD CONSTRAINT "sectors_version_check" CHECK ("sort_order" >= 0 AND "version" > 0);
ALTER TABLE "sector_inventories" ADD CONSTRAINT "sector_inventories_quantity_check"
  CHECK ("capacity" >= 0 AND "reserved_quantity" >= 0 AND "sold_quantity" >= 0
    AND "reserved_quantity" + "sold_quantity" <= "capacity" AND "version" > 0);
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_status_check"
  CHECK ("status" IN ('DRAFT', 'ACTIVE', 'INACTIVE'));
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_price_check" CHECK ("base_price_amount" >= 0);
ALTER TABLE "ticket_types" ADD CONSTRAINT "ticket_types_quantity_check"
  CHECK ("min_quantity_per_order" > 0 AND ("max_quantity_per_order" IS NULL
    OR "max_quantity_per_order" >= "min_quantity_per_order") AND "version" > 0);
ALTER TABLE "ticket_batches" ADD CONSTRAINT "ticket_batches_status_check"
  CHECK ("status" IN ('DRAFT', 'ACTIVE', 'PAUSED', 'CLOSED'));
ALTER TABLE "ticket_batches" ADD CONSTRAINT "ticket_batches_price_check"
  CHECK ("price_amount" >= 0 AND "currency_code" ~ '^[A-Z]{3}$');
ALTER TABLE "ticket_batches" ADD CONSTRAINT "ticket_batches_schedule_check"
  CHECK ("sales_ends_at" IS NULL OR "sales_ends_at" > "sales_starts_at");
ALTER TABLE "ticket_batches" ADD CONSTRAINT "ticket_batches_version_check" CHECK ("version" > 0);
ALTER TABLE "ticket_inventories" ADD CONSTRAINT "ticket_inventories_quantity_check"
  CHECK ("total_quantity" >= 0 AND "reserved_quantity" >= 0 AND "sold_quantity" >= 0
    AND "reserved_quantity" + "sold_quantity" <= "total_quantity" AND "version" > 0);

CREATE UNIQUE INDEX "uq_user_roles_global_active" ON "user_roles" ("user_id", "role_id")
  WHERE "organizer_id" IS NULL AND "revoked_at" IS NULL;
CREATE UNIQUE INDEX "uq_user_roles_organizer_active" ON "user_roles" ("user_id", "role_id", "organizer_id")
  WHERE "organizer_id" IS NOT NULL AND "revoked_at" IS NULL;
CREATE UNIQUE INDEX "uq_mfa_enrollment_pending_active" ON "mfa_enrollments" ("user_id", "method")
  WHERE "status" IN ('PENDING', 'ACTIVE') AND "revoked_at" IS NULL;
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_granted_by_fkey"
  FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_revoked_by_fkey"
  FOREIGN KEY ("revoked_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "jp2_validate_user_role"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
DECLARE
  role_scope text;
  role_profile text;
BEGIN
  IF TG_OP = 'UPDATE' AND ROW(NEW."user_id", NEW."role_id", NEW."organizer_id", NEW."granted_by", NEW."granted_at")
    IS DISTINCT FROM ROW(OLD."user_id", OLD."role_id", OLD."organizer_id", OLD."granted_by", OLD."granted_at") THEN
    RAISE EXCEPTION 'user role grants are immutable, revoke and create a new grant';
  END IF;
  SELECT "scope", "profile_type" INTO role_scope, role_profile FROM "roles" WHERE "id" = NEW."role_id";
  IF role_scope IS NULL THEN
    RAISE EXCEPTION 'role does not exist';
  END IF;
  IF role_scope = 'ORGANIZER' THEN
    IF role_profile <> 'ORGANIZER' OR NEW."organizer_id" IS NULL THEN
      RAISE EXCEPTION 'ORGANIZER role requires matching profile and organizer_id';
    END IF;
  ELSIF NEW."organizer_id" IS NOT NULL THEN
    RAISE EXCEPTION 'GLOBAL role requires NULL organizer_id';
  END IF;
  RETURN NEW;
END;
$jp2$;
CREATE TRIGGER "user_roles_validate_scope" BEFORE INSERT OR UPDATE ON "user_roles"
  FOR EACH ROW EXECUTE FUNCTION "jp2_validate_user_role"();

CREATE FUNCTION "jp2_guard_organizer_transition"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (OLD."status" || '->' || NEW."status" = ANY (ARRAY[
    'DRAFT->PENDING_VALIDATION', 'PENDING_VALIDATION->APPROVED', 'PENDING_VALIDATION->REJECTED',
    'PENDING_VALIDATION->DRAFT', 'APPROVED->SUSPENDED', 'APPROVED->REJECTED',
    'SUSPENDED->APPROVED', 'SUSPENDED->REJECTED', 'REJECTED->DRAFT'
  ])) THEN
    RAISE EXCEPTION 'invalid organizer transition: % -> %', OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END;
$jp2$;
CREATE TRIGGER "organizers_guard_transition" BEFORE UPDATE OF "status" ON "organizers"
  FOR EACH ROW EXECUTE FUNCTION "jp2_guard_organizer_transition"();

CREATE FUNCTION "jp2_guard_event_transition"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (OLD."status" || '->' || NEW."status" = ANY (ARRAY[
    'DRAFT->PENDING_APPROVAL', 'PENDING_APPROVAL->APPROVED', 'PENDING_APPROVAL->DRAFT',
    'APPROVED->PUBLISHED', 'APPROVED->PENDING_APPROVAL', 'APPROVED->CANCELLED',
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
CREATE TRIGGER "events_guard_transition" BEFORE UPDATE OF "status", "revision", "approved_revision" ON "events"
  FOR EACH ROW EXECUTE FUNCTION "jp2_guard_event_transition"();

CREATE FUNCTION "jp2_set_updated_at"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  NEW."updated_at" = now();
  RETURN NEW;
END;
$jp2$;
DO $jp2$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'users', 'sessions', 'mfa_enrollments', 'organizers', 'organizer_contracts', 'venues',
    'events', 'sectors', 'sector_inventories', 'ticket_types', 'ticket_batches', 'ticket_inventories'
  ] LOOP
    EXECUTE format('CREATE TRIGGER "set_updated_at" BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION "jp2_set_updated_at"()', table_name);
  END LOOP;
END;
$jp2$;

CREATE FUNCTION "jp2_prevent_modification"() RETURNS trigger LANGUAGE plpgsql AS $jp2$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$jp2$;
CREATE TRIGGER "audit_logs_append_only" BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "jp2_prevent_modification"();
CREATE TRIGGER "event_revisions_append_only" BEFORE UPDATE OR DELETE ON "event_revisions"
  FOR EACH ROW EXECUTE FUNCTION "jp2_prevent_modification"();

-- RLS context is derived by the backend after authentication. Identity tables
-- remain behind backend authorization because login precedes an RLS principal.
CREATE FUNCTION "jp2_current_user_id"() RETURNS uuid LANGUAGE sql STABLE AS $jp2$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid;
$jp2$;
CREATE FUNCTION "jp2_is_internal"() RETURNS boolean LANGUAGE sql STABLE AS $jp2$
  SELECT COALESCE(current_setting('app.is_internal', true), 'false') = 'true';
$jp2$;
CREATE FUNCTION "jp2_current_organizer_ids"() RETURNS uuid[] LANGUAGE sql STABLE AS $jp2$
  SELECT COALESCE(string_to_array(NULLIF(current_setting('app.organizer_ids', true), ''), ',')::uuid[], '{}'::uuid[]);
$jp2$;

ALTER TABLE "organizers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organizers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "organizer_select" ON "organizers" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "organizer_insert_internal" ON "organizers" FOR INSERT TO jp2_runtime
  WITH CHECK (jp2_is_internal());
CREATE POLICY "organizer_update" ON "organizers" FOR UPDATE TO jp2_runtime
  USING (jp2_is_internal() OR "id" = ANY(jp2_current_organizer_ids()))
  WITH CHECK (jp2_is_internal() OR "id" = ANY(jp2_current_organizer_ids()));

DO $jp2$
DECLARE
  table_name text;
  tenant_predicate constant text := '(jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()))';
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'organizer_contracts', 'venues', 'events', 'sectors',
    'sector_inventories', 'ticket_types', 'ticket_batches', 'ticket_inventories'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY "tenant_select" ON %I FOR SELECT TO jp2_runtime USING %s', table_name, tenant_predicate);
    EXECUTE format('CREATE POLICY "tenant_insert" ON %I FOR INSERT TO jp2_runtime WITH CHECK %s', table_name, tenant_predicate);
    EXECUTE format('CREATE POLICY "tenant_update" ON %I FOR UPDATE TO jp2_runtime USING %s WITH CHECK %s', table_name, tenant_predicate, tenant_predicate);
  END LOOP;
END;
$jp2$;

ALTER TABLE "event_revisions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "event_revisions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "revision_select" ON "event_revisions" FOR SELECT TO jp2_runtime
  USING (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids()));
CREATE POLICY "revision_insert" ON "event_revisions" FOR INSERT TO jp2_runtime
  WITH CHECK ("created_by" = jp2_current_user_id()
    AND (jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())));

ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "audit_select_internal" ON "audit_logs" FOR SELECT TO jp2_runtime USING (jp2_is_internal());
CREATE POLICY "audit_insert_actor" ON "audit_logs" FOR INSERT TO jp2_runtime
  WITH CHECK ("actor_user_id" = jp2_current_user_id()
    AND ("organizer_id" IS NULL OR jp2_is_internal() OR "organizer_id" = ANY(jp2_current_organizer_ids())));

DO $jp2$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_runtime') THEN
    RAISE EXCEPTION 'Create the jp2_runtime login role before applying this migration';
  END IF;
END;
$jp2$;
GRANT USAGE ON SCHEMA "public" TO jp2_runtime;
GRANT SELECT ON "roles", "permissions", "role_permissions", "user_roles", "event_categories" TO jp2_runtime;
GRANT SELECT ON "users" TO jp2_runtime;
GRANT UPDATE ("last_login_at", "mfa_enabled", "updated_at") ON "users" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE ON "sessions", "mfa_enrollments" TO jp2_runtime;
GRANT SELECT, INSERT, UPDATE ON "organizers", "organizer_contracts", "venues", "events",
  "sectors", "sector_inventories", "ticket_types", "ticket_batches", "ticket_inventories" TO jp2_runtime;
GRANT SELECT, INSERT ON "event_revisions", "audit_logs" TO jp2_runtime;
REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA "public" FROM jp2_runtime;
