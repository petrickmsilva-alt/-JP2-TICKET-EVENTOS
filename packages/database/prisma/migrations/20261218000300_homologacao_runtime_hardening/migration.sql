-- The API role must never bypass RLS or administer the database. Render's
-- bootstrap verifies these attributes before migrations; this check also
-- protects environments provisioned by other tooling.
DO $jp2$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_runtime') THEN
    RAISE EXCEPTION 'Create the jp2_runtime login role before applying this migration';
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles
    WHERE rolname = 'jp2_runtime'
      AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'jp2_runtime must be NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS';
  END IF;
END;
$jp2$;

-- Set only by the homologação bootstrap after an empty-database preflight and before
-- any seed. The keyed marker binds this database to its encryption key. The
-- runtime role receives no privileges on this administrative table.
CREATE TABLE "homologacao_runtime_state" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "key_fingerprint" CHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "homologacao_runtime_state_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "homologacao_runtime_state_singleton" CHECK ("id" = 1),
  CONSTRAINT "homologacao_runtime_state_fingerprint" CHECK ("key_fingerprint" ~ '^[0-9a-f]{64}$')
);
REVOKE ALL ON "homologacao_runtime_state" FROM PUBLIC;
REVOKE ALL ON "homologacao_runtime_state" FROM jp2_runtime;

-- PostgreSQL 15+ already restricts public schema creation by default. These
-- revokes make that boundary explicit on older/managed databases as well.
REVOKE CREATE ON SCHEMA "public" FROM PUBLIC;
REVOKE CREATE ON SCHEMA "public" FROM jp2_runtime;
GRANT USAGE ON SCHEMA "public" TO jp2_runtime;
