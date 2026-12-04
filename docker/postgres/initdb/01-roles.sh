#!/bin/sh
# Runs once, when the local database volume is first created (P0-02).
# Creates the login roles. Schemas, grants and RLS come with migrations in P0-03.
# No role here is a superuser or has BYPASSRLS (CLAUDE.md, doc 05).
set -eu

psql -v ON_ERROR_STOP=1 \
  -v owner_pw="$LABFLOW_OWNER_PASSWORD" \
  -v app_pw="$LABFLOW_APP_PASSWORD" \
  -v auth_pw="$LABFLOW_AUTH_PASSWORD" \
  --username postgres --dbname labflow <<'SQL'
-- Owns app, audit and platform schemas. Runs migrations and the seed.
CREATE ROLE labflow_owner LOGIN PASSWORD :'owner_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;

-- Used by the API and worker. Subject to RLS.
CREATE ROLE labflow_app LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;

-- Used only by the login service. Owns the auth schema and the password hashes.
-- Neither app role can read it (security/07 section 2.1).
CREATE ROLE labflow_auth LOGIN PASSWORD :'auth_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;

ALTER DATABASE labflow OWNER TO labflow_owner;
REVOKE ALL ON DATABASE labflow FROM PUBLIC;
GRANT CONNECT ON DATABASE labflow TO labflow_owner, labflow_app, labflow_auth;
GRANT CREATE ON DATABASE labflow TO labflow_owner;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE SCHEMA auth AUTHORIZATION labflow_auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
ALTER ROLE labflow_auth SET search_path = auth;
SQL
