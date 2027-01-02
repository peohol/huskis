#!/usr/bin/env bash
# Kjører SQL-testsuiten for users-and-sharing.sql mot en LOKAL PostgreSQL.
# Forutsetter en kjørende server og en tom testdatabase, f.eks.:
#   initdb -D /tmp/hkpg/data -U postgres --auth=trust
#   pg_ctl -D /tmp/hkpg/data -o "-p 5433 -k /tmp/hkpg" start
#   psql -h /tmp/hkpg -p 5433 -U postgres -c 'create database hk_test'
# Bruk:  PGHOST=/tmp/hkpg PGPORT=5433 PGUSER=postgres PGDATABASE=hk_test ./run-tests.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PSQL="psql -X -v ON_ERROR_STOP=1 --quiet"

fresh_schema() {
  $PSQL -c 'drop schema if exists public cascade; create schema public;
            grant usage on schema public to public;
            drop schema if exists auth cascade;'
  $PSQL -f tests/local-stub.sql
}

# ---- 1. Vanlig løp: nytt skjema, migreringen kjørt to ganger (idempotens) ----
fresh_schema
$PSQL -f users-and-sharing.sql
$PSQL -f users-and-sharing.sql   # idempotens: må tåle re-kjøring
$PSQL --no-psqlrc --echo-errors -f tests/test-users-and-sharing.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-roles-and-sharing.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-group-moves.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-email-sharing.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-tombstones.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-trash-retention.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-ideas.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-notes.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-note-sharing.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-note-links.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-favorites.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-note-collab.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-note-versions.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-recipes.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-recipe-library.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-account-deletion.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-notifications.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-push.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-sessions.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-native-notif.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-reminders.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-mcp.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-native-fetch.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-login.sql

# Låsen i push_subscribe() kan ikke bevises fra ÉN databaseøkt: den handler om
# to samtidige. Denne kjører fornyelse og «slå av» mot hverandre i begge
# rekkefølger, med to ekte tilkoblinger.
tests/test-push-race.sh

# Det samme slaget kappløp i historikken: to enheter som tar bilde av det SAMME
# notatet samtidig skal ende med ett bilde, ikke to like. Kan heller ikke
# bevises fra én økt.
tests/test-note-version-race.sh

# Oppskriftene: en offentlig lenke som skulle vært død, kan aldri gjenoppstå
# gjennom et kappløp med en rolleendring eller flytting, og «Løs opp
# kapittelet» er alt eller ingenting også når rettighetene endres midt i.
tests/test-recipe-race.sh

# Kokebokbiblioteket: en kokebok som lages i samme øyeblikk som biblioteket
# godtas eller avsluttes, havner alltid på riktig side; en aksept, en
# avslutning, et utkast av oppretteren og en endret invitasjon venter på
# hverandre i fast rekkefølge — ingen vranglås, ingen uautorisert tildeling.
tests/test-recipe-library-race.sh

# Den automatiske tømmingen: en gjenoppretting som lyktes, skal aldri bli
# slettet etterpå — kandidatene låses mellom valget og slettingen.
tests/test-trash-race.sh

# Favorittene: en favoritt som er på, peker alltid på noe brukeren kan lese —
# også når tilgangen forsvinner i samme øyeblikk som den merkes.
tests/test-favorites-race.sh

# Takene på innloggingskoder holder også når kallene kommer samtidig.
tests/test-login-race.sh

# Smoke-testen som produksjonsdeployen henger på (release.yml) må bevises her:
# den skal være GRØNN mot et ferdig migrert skjema. Er den det ikke lokalt,
# blokkerer den deployen i produksjon uten at noe faktisk er galt.
$PSQL --no-psqlrc --echo-errors -f smoke-test.sql

# …og den må BITE der produksjonen krever kjøreplanen (`-v require_cron=1`, som
# release.yml sender): her finnes ingen pg_cron, så da skal den feile.
if $PSQL --no-psqlrc -v require_cron=1 -f smoke-test.sql >/tmp/smoke-cron.out 2>&1; then
  echo "FAIL: smoke-testen slapp gjennom en database uten kjøreplan med require_cron=1" >&2; exit 1
fi
grep -q 'pg_cron er ikke installert' /tmp/smoke-cron.out \
  || { cat /tmp/smoke-cron.out >&2; echo "FAIL: smoke-testen feilet av en annen grunn enn kjøreplanen" >&2; exit 1; }
echo "PASS: smoke-testen stopper deployen når kjøreplanen mangler (require_cron=1)"
rm -f /tmp/smoke-cron.out

# Driftsstempelet som avgjør om en release kan hoppe over migreringen
# (supabase/drift-stempel.sql, docs/release-og-deploy.md).
tests/test-drift-stempel.sh

# ---- 2. Oppgraderingsløp: den GAMLE databasefasongen med data, migrert ----
fresh_schema
$PSQL -f tests/legacy-share-fixture.sql
$PSQL -f users-and-sharing.sql
# En tilkobling brukeren alt har godkjent, får aldri en fullmakt av en migrering.
$PSQL -c "insert into auth.users (id, email) values ('fa1c0000-0000-0000-0000-0000000000cc', 'gammel-ki@example.com');
          insert into public.mcp_clients (id, kind, name, redirect_uris) values ('gammel-klient', 'dcr', 'Gammel', array['https://x.test/cb']);
          insert into public.mcp_grants (user_id, client_id, label, perms) values ('fa1c0000-0000-0000-0000-0000000000cc', 'gammel-klient', 'Gammel', array['read','edit','shared'])"
$PSQL -f users-and-sharing.sql   # idempotens også på migreringen av gamle data
[ "$($PSQL -t -A -c "select perms from public.mcp_grants where client_id = 'gammel-klient'")" = '{read,edit,shared}' ] \
  || { echo "FAIL: migreringen endret fullmaktene til en eksisterende tilkobling" >&2; exit 1; }
echo "PASS: en eksisterende tilkobling beholder nøyaktig fullmaktene sine"
$PSQL --no-psqlrc --echo-errors -f tests/test-list-share-migration.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-password-migration.sql
# Også en oppgradert gammel database må tilfredsstille deploy-kontrakten.
$PSQL --no-psqlrc --echo-errors -f smoke-test.sql

# ---- 3. Reparasjonsløp: en HALVMIGRERT database, slik produksjon sto ----
# Fila kjøres uten transaksjon rundt, så en feil midt i den etterlater alt over
# feilpunktet committet. Migreringen må derfor kunne KJØRES FERDIG fra en slik
# mellomtilstand — ikke bare fra en gammel eller en ferdig migrert database.
fresh_schema
$PSQL -f tests/legacy-share-fixture.sql
$PSQL -f users-and-sharing.sql
$PSQL -f tests/partial-migration-fixture.sql   # skru tilbake til mellomtilstanden
$PSQL -f users-and-sharing.sql                 # reparasjonen
$PSQL -f users-and-sharing.sql                 # og den må fortsatt tåle re-kjøring
$PSQL --no-psqlrc --echo-errors -f tests/test-list-share-migration.sql
$PSQL --no-psqlrc --echo-errors -f tests/test-password-migration.sql
$PSQL --no-psqlrc --echo-errors -f smoke-test.sql

echo "✅ Alle SQL-tester grønne (roller, capabilities, mappeflytting, e-postvarsel,"
echo "   gravsteiner, automatisk tømming av søppelkassene, idéer, notater, arkiv, koblinger, favoritter (òg samtidighet), notatdeling, samskriving og
   notathistorikk (òg samtidighet), oppskrifter, offentlige lenker og kokebokbiblioteket (òg samtidighet),
   kontosletting, varsler,"
echo "   web push (òg samtidighet), økter,"
echo "   native varselenheter, påminnelser, Android-bakgrunnshentingen,"
echo "   migrering av gamle listedelinger, deploy-smoke-testen og driftsstempelet — alle tre løp)."
