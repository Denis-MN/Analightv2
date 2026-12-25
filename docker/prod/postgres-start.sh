#!/bin/sh
# Postgres refuses a TLS key that others can read, so it gets its own copy in
# memory before the image's normal start (P0-13, SEC-C-14).
set -eu
install -o postgres -g postgres -m 600 /run/labflow/postgres.key /run/labflow-tls/server.key
install -o postgres -g postgres -m 644 /run/labflow/postgres.pem /run/labflow-tls/server.pem
exec docker-entrypoint.sh "$@"
