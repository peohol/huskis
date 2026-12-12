#!/usr/bin/env bash
# Driftsstempelet (supabase/drift-stempel.sql): det release.yml skriver etter en
# verifisert migrering eller publisering, og som avgjør om neste release kan
# hoppe over migreringen. Kjøres fra supabase/tests/run-tests.sh.
#
# Beviser at fila er idempotent, at et stempel overskrives (ikke dobles), at
# søppel aldri kan bli et gyldig stempel, og at klientrollene ikke når det.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL="psql -X -v ON_ERROR_STOP=1 --quiet"
A=$(printf 'a%.0s' {1..64}); B=$(printf 'b%.0s' {1..64}); C=$(printf 'c%.0s' {1..40})

$PSQL -c 'drop schema if exists huskis_drift cascade'
$PSQL -v komponent=database -v fingeravtrykk="$A" -v commit="$C" -f drift-stempel.sql
$PSQL -v komponent=database -v fingeravtrykk="$B" -v commit="$C" -f drift-stempel.sql
$PSQL -v komponent=push-send -v fingeravtrykk="$A" -v commit="$C" -f drift-stempel.sql

ut=$($PSQL -At -c "select komponent || '|' || fingeravtrykk from huskis_drift.installert order by 1")
[ "$ut" = "database|$B
push-send|$A" ] || { echo "FAIL: stemplene ble ikke overskrevet riktig: $ut" >&2; exit 1; }
echo "PASS: drift-stempel.sql er idempotent og overskriver stempelet per komponent"

for ugyldig in "kort" "$(printf 'G%.0s' {1..64})" "$A'; drop table huskis_drift.installert; --"; do
  if $PSQL -v komponent=database -v fingeravtrykk="$ugyldig" -v commit="$C" -f drift-stempel.sql >/dev/null 2>&1; then
    echo "FAIL: et ugyldig fingeravtrykk ble godtatt: $ugyldig" >&2; exit 1
  fi
done
[ "$($PSQL -At -c "select fingeravtrykk from huskis_drift.installert where komponent='database'")" = "$B" ] \
  || { echo "FAIL: et avvist stempel endret likevel raden" >&2; exit 1; }
echo "PASS: søppel blir aldri et gyldig stempel, og et avvist forsøk endrer ingenting"

for rolle in anon authenticated; do
  if [ "$($PSQL -At -c "select has_schema_privilege('$rolle', 'huskis_drift', 'usage')")" != "f" ]; then
    echo "FAIL: $rolle har tilgang til huskis_drift" >&2; exit 1
  fi
done
echo "PASS: klientrollene (anon, authenticated) når ikke stempelet"

$PSQL -c 'drop schema huskis_drift cascade'
