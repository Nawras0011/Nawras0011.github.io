#!/usr/bin/env bash
# Local test stack for the Amlak app (uses the Postgres installed on this machine).
#   bash stack.sh --check   build a scratch database and run the database checks
#   bash stack.sh           the above, then serve the app + API stand-in on :8787
set -euo pipefail
cd "$(dirname "$0")"

pg_lsclusters | grep -q online || { pg_ctlcluster 16 main start; sleep 2; }

psql_as() { su postgres -c "psql -v ON_ERROR_STOP=1 -q -o /dev/null -h /var/run/postgresql $*"; }

build() {  # build <database>: fresh database with the Supabase stand-in + all migrations
  # force: a test server left running from an earlier run must not block the rebuild
  psql_as "-d postgres -c 'drop database if exists $1 with (force)' -c 'create database $1'" 2>/dev/null
  psql_as "-d $1 -f $PWD/local-stub.sql"
  for f in ../supabase/migrations/*.sql; do
    psql_as "-d $1 -f $(realpath "$f")"
  done
}

build amlak_check
psql_as "-d amlak_check -f $PWD/rls-test.sql"

[ "${1:-}" = "--check" ] && exit 0

build amlak_test
psql_as "-d postgres -c \"alter role postgres password 'postgres'\""
pkill -f 'node server.mjs' 2>/dev/null || true   # free port 8787 from an earlier run
exec node server.mjs
