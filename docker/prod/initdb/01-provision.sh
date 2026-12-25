#!/bin/sh
# Runs once, when the production-like database volume is first created (P0-13).
# The same roles and schemas as a laptop (docker/postgres/provision), one
# database, and a marker that is not 'local', so no seed will ever run here.
# Tables, grants and RLS come from the migrate command.
set -eu

dir=/labflow/provision

psql --username postgres --dbname postgres --no-psqlrc \
  -v owner_pw="$LABFLOW_OWNER_PASSWORD" \
  -v app_pw="$LABFLOW_APP_PASSWORD" \
  -v auth_pw="$LABFLOW_AUTH_PASSWORD" \
  -v jobs_pw="$LABFLOW_JOBS_PASSWORD" \
  -f "$dir/roles.psql"

psql --username postgres --dbname postgres --no-psqlrc \
  -v db=labflow -v environment=production-like \
  -f "$dir/database.psql"

# Nobody gets in over the network without TLS (SEC-C-14).
sed -i 's/^host all all all /hostssl all all all /' "$PGDATA/pg_hba.conf"
grep -q '^hostssl all all all ' "$PGDATA/pg_hba.conf"
if grep -q '^host all all all ' "$PGDATA/pg_hba.conf"; then exit 1; fi
