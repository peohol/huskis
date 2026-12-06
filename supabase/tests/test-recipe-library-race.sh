#!/usr/bin/env bash
# ============================================================
# SAMTIDIGHET I KOKEBOKBIBLIOTEKET (users-and-sharing.sql seksjon 9h): det
# test-recipe-library.sql ikke kan bevise fra én databaseøkt.
#
# EN KOKEBOK SOM LAGES I SAMME ØYEBLIKK SOM BIBLIOTEKET GODTAS ELLER
# AVSLUTTES, SKAL HAVNE PÅ RIKTIG SIDE. Uten en lås kunne den falle mellom to
# stoler:
#
#      A  lager kokeboken; triggeren ser ingen godtatt deling (ikke committet)
#      B  godtar; ser ikke kokeboken (ikke committet)
#      →  kokeboken er aldri delt, selv om biblioteket er det
#
# og omvendt ved avslutning: en kokebok som deles i det biblioteket tas
# tilbake, kunne blitt stående delt. Alt som leser eller endrer et bibliotek
# tar derfor den SAMME rådgivende låsen per bibliotekseier
# (`recipe_library_lock`). Scenario 1–2 lager en kokebok mot en aksept, i
# begge rekkefølger: kokeboken SKAL være delt. Scenario 3–4 lager en mot en
# avslutning: den skal IKKE være delt.
#
# Kjøres av run-tests.sh mot den samme databasen som resten av suiten.
# Autoritativt for modellen: docs/oppskrifter.md.
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/.."

PSQL="psql -X -v ON_ERROR_STOP=1 --quiet --no-psqlrc -t -A"

A='aaaa000e-0000-0000-0000-0000000000aa'
B='bbbb000e-0000-0000-0000-0000000000bb'
BOOKS=('dddd000e-0000-0000-0000-000000000001' 'dddd000e-0000-0000-0000-000000000002'
       'dddd000e-0000-0000-0000-000000000003' 'dddd000e-0000-0000-0000-000000000004')

feil() { echo "FAIL: $1" >&2; exit 1; }
ok()   { echo "PASS: $1"; }

som() {
  $PSQL -c "select set_config('request.jwt.claim.sub', '$1', false);
            set role authenticated;
            $2" | tail -n 1
}
# Det samme, men i en transaksjon som holdes åpen en stund FØR den committer.
treigt() {
  $PSQL >/dev/null 2>&1 <<SQL || true
begin;
select set_config('request.jwt.claim.sub', '$1', false);
set local role authenticated;
$2;
select pg_sleep(1.5);
commit;
SQL
}
lag_bok() {
  echo "insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
        values ('$1', '$A', 'Ny kokebok', 'recipe', 1, 'a', 9, 1, 'a')"
}
rolle() { $PSQL -c "select coalesce((select role from public.memberships
                                      where note_project_id = '$1' and user_id = '$B'), 'ingen')"; }
inviter() { som "$A" "select public.recipe_library_invite('lib-race-b@example.com', false) ->> 'id'"; }
godta() { echo "select public.recipe_library_accept('$1'::uuid)"; }
avslutt() { echo "select public.recipe_library_end('$1'::uuid)"; }

# ---------- fikstur (tåler å kjøres om igjen) ----------
$PSQL >/dev/null <<SQL
insert into auth.users (id, email) values
  ('$A', 'lib-race-a@example.com'), ('$B', 'lib-race-b@example.com')
on conflict (id) do nothing;
delete from public.note_projects where id in ('${BOOKS[0]}', '${BOOKS[1]}', '${BOOKS[2]}', '${BOOKS[3]}');
delete from public.tombstones where resource_id in ('${BOOKS[0]}', '${BOOKS[1]}', '${BOOKS[2]}', '${BOOKS[3]}');
update public.recipe_library_shares set status = 'revoked' where owner_id = '$A';
SQL

# ---------- 1. Opprettelsen er treig, aksepten kommer inn imellom ----------
S=$(inviter)
( treigt "$A" "$(lag_bok "${BOOKS[0]}")" ) &
treig=$!
sleep 0.4
som "$B" "$(godta "$S")" >/dev/null
wait $treig
r=$(rolle "${BOOKS[0]}")
[ "$r" = "member" ] || feil "en kokebok laget mens biblioteket ble godtatt, ble ikke delt ($r)"
ok "opprettelse treig, aksept imellom: kokeboken er delt  [rolle=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 2. Aksepten er treig, opprettelsen kommer inn imellom ----------
S=$(inviter)
( treigt "$B" "$(godta "$S")" ) &
treig=$!
sleep 0.4
som "$A" "$(lag_bok "${BOOKS[1]}")" >/dev/null
wait $treig
r=$(rolle "${BOOKS[1]}")
[ "$r" = "member" ] || feil "en kokebok laget mens aksepten var uavklart, ble ikke delt ($r)"
ok "aksept treig, opprettelse imellom: kokeboken er delt  [rolle=$r]"

# ---------- 3. Avslutningen er treig, opprettelsen kommer inn imellom ----------
( treigt "$A" "$(avslutt "$S")" ) &
treig=$!
sleep 0.4
som "$A" "$(lag_bok "${BOOKS[2]}")" >/dev/null
wait $treig
r=$(rolle "${BOOKS[2]}")
[ "$r" = "ingen" ] || feil "en kokebok laget mens biblioteket ble avsluttet, ble stående delt ($r)"
ok "avslutning treig, opprettelse imellom: kokeboken er ikke delt  [rolle=$r]"

# ---------- 4. Opprettelsen er treig, avslutningen kommer inn imellom ----------
S=$(inviter)
som "$B" "$(godta "$S")" >/dev/null
( treigt "$A" "$(lag_bok "${BOOKS[3]}")" ) &
treig=$!
sleep 0.4
som "$B" "$(avslutt "$S")" >/dev/null
wait $treig
r=$(rolle "${BOOKS[3]}")
[ "$r" = "ingen" ] || feil "en kokebok laget mens biblioteket ble avsluttet, ble stående delt ($r)"
ok "opprettelse treig, avslutning imellom: kokeboken er ikke delt  [rolle=$r]"
