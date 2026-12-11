#!/bin/sh
# Local only: empties one local database and rebuilds it from migrations (P0-03).
#   pnpm db:reset          resets labflow (dev)
#   pnpm db:reset --test   resets labflow_test
# It reaches Postgres only through `docker compose exec`, so it can only touch
# the container on this laptop. It still checks LABFLOW_ENV and the database's
# 'local' marker before dropping anything. The auth schema (login service) is kept.
set -eu
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

db=labflow
migrate_flag=
if [ "${1:-}" = "--test" ]; then
  db=labflow_test
  migrate_flag=--test
fi

if [ "${LABFLOW_ENV:-}" != "local" ]; then
  echo "db:reset refused: LABFLOW_ENV must be local" >&2
  exit 1
fi

psql_admin() {
  docker compose exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"
}

marker=$(psql_admin -d "$db" -tAc "SELECT current_setting('labflow.environment', true)")
if [ "$marker" != "local" ]; then
  echo "db:reset refused: database $db has no 'local' marker" >&2
  exit 1
fi

echo "Resetting $db"
psql_admin -d "$db" -c 'DROP SCHEMA IF EXISTS app, audit, platform, identity CASCADE'
# Sent over stdin, not read from the container's mount: a git checkout can
# replace the folder and leave the bind mount pointing at an empty one.
psql_admin -d postgres -v db="$db" -v environment=local -f - \
  <docker/postgres/provision/database.psql >/dev/null
pnpm --filter @labflow/db migrate $migrate_flag
