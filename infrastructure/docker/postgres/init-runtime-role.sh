#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_runtime') THEN
    CREATE ROLE jp2_runtime LOGIN PASSWORD 'jp2_runtime_dev' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'jp2_commerce_definer') THEN
    CREATE ROLE jp2_commerce_definer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
  END IF;
END
$$;
GRANT jp2_runtime TO jp2_commerce_definer;
GRANT jp2_commerce_definer TO CURRENT_USER;
SQL
