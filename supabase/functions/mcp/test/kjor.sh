#!/usr/bin/env bash
# Kjører MCP-serverens tester mot en LOKAL PostgreSQL med hele skjemaet.
#
#   PGHOST=/tmp/hkpg PGPORT=5433 PGUSER=postgres PGDATABASE=hk_test \
#     supabase/functions/mcp/test/kjor.sh [test/fil.test.ts ...]
#
# Databasen tømmes og bygges på nytt fra local-stub.sql + users-and-sharing.sql
# (samme som supabase/tests/run-tests.sh). Krever deno.
set -euo pipefail
HER="$(cd "$(dirname "$0")" && pwd)"
ROT="$(cd "$HER/../../../.." && pwd)"
: "${PGHOST:=/tmp/hkpg}" "${PGPORT:=5433}" "${PGUSER:=postgres}" "${PGDATABASE:=hk_test}"
export PGHOST PGPORT PGUSER PGDATABASE PGOPTIONS="-c client_min_messages=warning"
psql -q -v ON_ERROR_STOP=1 -c "drop schema if exists public cascade; create schema public; grant usage on schema public to public; drop schema if exists auth cascade;" >/dev/null
psql -q -v ON_ERROR_STOP=1 -f "$ROT/supabase/tests/local-stub.sql" >/dev/null
psql -q -v ON_ERROR_STOP=1 -f "$ROT/supabase/users-and-sharing.sql" >/dev/null 2>&1 || psql -v ON_ERROR_STOP=1 -f "$ROT/supabase/users-and-sharing.sql" | tail -5
deno run -A "$HER/../bygg-delt.mjs" >/dev/null
export MCP_DB_URL="${MCP_DB_URL:-postgres://${PGUSER}@localhost:${PGPORT}/${PGDATABASE}}"
psql -q -c "insert into public.app_config (key, value) values ('app_url', 'https://huskis.test/') on conflict (key) do update set value = excluded.value" >/dev/null
export TZ=UTC
cd "$HER/.."
deno test --no-lock -A --no-check=remote "${@:-test/}"
