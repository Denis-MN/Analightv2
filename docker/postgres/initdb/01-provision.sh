#!/bin/sh
# Runs once, when the local database volume is first created.
# Creates the roles, then the dev database (labflow) and the test database
# (labflow_test), each with its schemas and the 'local' marker (P0-03).
# Tables, grants and RLS come from migrations: pnpm db:migrate.
set -eu

dir=/labflow/provision

psql --username postgres --dbname postgres --no-psqlrc \
  -v owner_pw="$LABFLOW_OWNER_PASSWORD" \
  -v app_pw="$LABFLOW_APP_PASSWORD" \
  -v auth_pw="$LABFLOW_AUTH_PASSWORD" \
  -v jobs_pw="$LABFLOW_JOBS_PASSWORD" \
  -f "$dir/roles.psql"

for db in labflow labflow_test; do
  psql --username postgres --dbname postgres --no-psqlrc \
    -v db="$db" -v environment=local \
    -f "$dir/database.psql"
done
