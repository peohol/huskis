#!/usr/bin/env bash
# Driftsstempelet (supabase/drift-stempel.sql): det release.yml skriver etter en
# verifisert migrering eller publisering, og som avgjør om neste release kan
# hoppe over migreringen. Kjøres fra supabase/tests/run-tests.sh.
#
# Beviser at fila er idempotent, at et stempel overskrives (ikke dobles), at
# databasestempelet bare kan bekreftes av kjøringen som faktisk migrerte (også
# når en eldre release kjøres på nytt etter en nyere), at søppel aldri kan bli
# et gyldig stempel, og at klientrollene ikke når det.
set -euo pipefail
cd "$(dirname "$0")/.."
PSQL="psql -X -v ON_ERROR_STOP=1 --quiet"
A=$(printf 'a%.0s' {1..64}); B=$(printf 'b%.0s' {1..64}); D=$(printf 'd%.0s' {1..64})
C=$(printf 'c%.0s' {1..40})

stempel() { # handling komponent fingeravtrykk kjoring
  $PSQL -v handling="$1" -v komponent="$2" -v fingeravtrykk="$3" -v commit="$C" -v kjoring="$4" \
    -f drift-stempel.sql >/dev/null 2>&1
}
db_stempel() { $PSQL -At -c "select coalesce((select fingeravtrykk from huskis_drift.installert where komponent='database'), 'ingen')"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

$PSQL -c 'drop schema if exists huskis_drift cascade'

# ---- push-send: ett steg, overskrives ----
stempel installert push-send "$A" 1-1
stempel installert push-send "$B" 2-1
stempel installert push-send "$B" 2-1
[ "$($PSQL -At -c "select count(*) || '|' || max(fingeravtrykk) from huskis_drift.installert where komponent='push-send'")" = "1|$B" ] \
  || fail "push-send-stempelet ble ikke overskrevet riktig"
echo "PASS: drift-stempel.sql er idempotent og overskriver stempelet per komponent"

# ---- database: påbegynt → bekreftet ----
stempel paabegynt database "$A" 10-1
[ "$(db_stempel)" = "ingen" ] || fail "en påbegynt migrering lot det gamle stempelet stå"
stempel bekreft database "$A" 10-1 || fail "kjøringen som migrerte, fikk ikke bekreftet stempelet"
[ "$(db_stempel)" = "$A" ] || fail "bekreftelsen skrev ikke stempelet"
stempel paabegynt database "$B" 11-1
[ "$(db_stempel)" = "ingen" ] || fail "en ny migrering slettet ikke det forrige stempelet"
stempel bekreft database "$B" 11-1
[ "$(db_stempel)" = "$B" ] || fail "et nytt stempel erstattet ikke det gamle"
echo "PASS: databasestempelet slettes før migreringen og skrives først når kjøringen bekrefter"

# ---- re-run: samme kjøring etter en feilet smoke-test, ingen andre imellom ----
stempel paabegynt database "$A" 12-1
stempel bekreft database "$A" 12-1 || fail "re-run av samme kjøring fikk ikke bekreftet"
[ "$(db_stempel)" = "$A" ] || fail "re-run av samme kjøring skrev ikke stempelet"

# ---- kryss-kjøring: en eldre release kjøres på nytt etter en nyere ----
stempel paabegynt database "$B" 13-1     # eldre kjøring migrerte, smoke feilet
stempel paabegynt database "$D" 14-1     # nyere kjøring migrerte …
stempel bekreft database "$D" 14-1       # … og ble verifisert
if stempel bekreft database "$B" 13-1; then fail "en eldre kjøring overskrev stempelet til en nyere"; fi
[ "$(db_stempel)" = "$D" ] || fail "stempelet til den nyere kjøringen ble endret"
# Samme rekkefølge før den nyere har bekreftet: ingen av dem får stemple det eldre.
stempel paabegynt database "$B" 15-1
stempel paabegynt database "$D" 16-1
if stempel bekreft database "$B" 15-1; then fail "en avløst kjøring fikk stemple"; fi
[ "$(db_stempel)" = "ingen" ] || fail "en avløst kjøring etterlot et stempel"
# Nytt forsøk (run_attempt) av samme kjøring er en annen migrering.
stempel paabegynt database "$A" 17-2
if stempel bekreft database "$A" 17-1; then fail "forsøk 1 bekreftet forsøk 2 sin migrering"; fi
# Feil filer for riktig kjøring.
if stempel bekreft database "$B" 17-2; then fail "bekreftelsen godtok et annet fingeravtrykk"; fi
[ "$(db_stempel)" = "ingen" ] || fail "en avvist bekreftelse skrev et stempel"
echo "PASS: bare kjøringen og forsøket som migrerte, med de samme filene, kan bekrefte stempelet"

# ---- søppel ----
stempel paabegynt database "$A" 18-1
stempel bekreft database "$A" 18-1
for ugyldig in "kort" "$(printf 'G%.0s' {1..64})" "$A'; drop table huskis_drift.installert; --"; do
  if stempel installert push-send "$ugyldig" 19-1; then fail "et ugyldig fingeravtrykk ble godtatt: $ugyldig"; fi
  if stempel paabegynt database "$ugyldig" 19-1; then fail "et ugyldig fingeravtrykk ble godtatt som påbegynt: $ugyldig"; fi
done
for ugyldig in "" "19" "x-1" "1-1'; drop table huskis_drift.installert; --"; do
  if stempel installert push-send "$A" "$ugyldig"; then fail "en ugyldig kjøring ble godtatt: $ugyldig"; fi
done
if stempel slett database "$A" 19-1; then fail "en ukjent handling ble godtatt"; fi
[ "$(db_stempel)" = "$A" ] || fail "et avvist forsøk endret likevel stempelet"
echo "PASS: søppel blir aldri et gyldig stempel, og et avvist forsøk endrer ingenting"

for rolle in anon authenticated; do
  if [ "$($PSQL -At -c "select has_schema_privilege('$rolle', 'huskis_drift', 'usage')")" != "f" ]; then
    fail "$rolle har tilgang til huskis_drift"
  fi
done
echo "PASS: klientrollene (anon, authenticated) når ikke stempelet"

$PSQL -c 'drop schema huskis_drift cascade'
