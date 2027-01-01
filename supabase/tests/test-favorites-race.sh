#!/usr/bin/env bash
# ============================================================
# SAMTIDIGHET I FAVORITTENE (users-and-sharing.sql seksjon 9f-2): det
# test-favorites.sql ikke kan bevise fra én databaseøkt.
#
# EN FAVORITT SOM ER PÅ, PEKER ALLTID PÅ NOE BRUKEREN KAN LESE. Hvert scenario
# holder én operasjon åpen (ferdig, men ikke committet) mens den andre kommer:
#
#   1. B merker listen, og A fjerner B fra området før Bs skriving er committet.
#      Uten favorittlåsen ser oppryddingen ikke raden, og den blir stående på.
#   2. Omvendt: fjerningen er i gang når B merker. Merkingen slipper gjennom på
#      det gamle bildet, og oppryddingen tar den når fjerningen committer.
#   3. Listen flyttes bort mens B merker den (tilgang tapt via forelderen).
#   4. Listen slettes for godt mens den merkes: begge fullfører, ingen vranglås.
#   5. Mappen flyttes til et annet eierskapsdomene (kopi) mens A merker en liste
#      i den: ingen vranglås, og ingen favoritt på en liste som er borte.
#   6. To enheter merker det samme samtidig: én rad, ingen feil.
#   7. En avslått favoritt slås på med en vanlig oppdatering mens listen slettes:
#      den som holder favorittraden, venter ikke på målraden. Ingen vranglås.
#   8. … eller mens en opprydding holder favorittlåsen: beskjeden er «prøv igjen».
#   9. Området slettes for godt mens noen holder favorittlåsen: slettingen har
#      ingenting å rydde etter medlemmene og venter ikke.
#  10. B merker et notat, og A sletter notatboken det ligger i (notatet består,
#      og B mister det) før Bs skriving er committet: oppryddingen venter på B.
#
# Kjøres av run-tests.sh. Autoritativt: docs/favoritter.md.
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/.."

PSQL="psql -X -v ON_ERROR_STOP=1 --quiet --no-psqlrc -t -A"
A='fa1a0000-0000-0000-0000-0000000000aa'
B='fa1b0000-0000-0000-0000-0000000000bb'
U='fa1e0000-0000-0000-0000-000000000001'
U2='fa1e0000-0000-0000-0000-000000000002'
G='fa1e0000-0000-0000-0000-000000000003'
G2='fa1e0000-0000-0000-0000-000000000004'
K='fa1e0000-0000-0000-0000-000000000005'
UB='fa1e0000-0000-0000-0000-000000000006'
UT=$(mktemp -d); trap 'rm -rf "$UT"' EXIT

feil() { echo "FAIL: $1" >&2; cat "$UT"/*.out >&2 2>/dev/null || true; exit 1; }
ok()   { echo "PASS: $1"; }

# som <bruker> <sekunder å holde transaksjonen åpen> <sql>
som() {
  $PSQL <<SQL
begin;
select set_config('request.jwt.claim.sub', '$1', true);
set local role authenticated;
$3;
select pg_sleep($2);
commit;
SQL
}
merk() {
  echo "insert into public.favorites (user_id, id, card_id, active, ts, org) values ('$1', 'card:$2', '$2', true, (extract(epoch from clock_timestamp()) * 1000)::bigint + 100000, '$3')
        on conflict (user_id, id) do update set active = true, ts = excluded.ts, org = excluded.org"
}
på() { $PSQL -c "select count(*) from public.favorites where user_id = '$1' and active and card_id = '$2'"; }

fikstur() {
  $PSQL >/dev/null <<SQL
insert into auth.users (id, email) values ('$A', 'favrace-a@example.com'), ('$B', 'favrace-b@example.com') on conflict (id) do nothing;
delete from public.favorites where user_id in ('$A', '$B');
delete from public.universes where id in ('$U', '$U2', '$UB');
-- Den samme fiksturen settes opp på nytt: gravsteinene etter forrige runde må vekk.
delete from public.tombstones where resource_id in ('$U', '$U2', '$UB', '$G', '$G2', '$K');
select set_config('request.jwt.claim.sub', '$A', false);
set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values ('$U', '$A', 'Delt', 1, 'a'), ('$U2', '$A', 'Privat', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, ts, org) values ('$G', '$A', '$U', 'Mappe', 1, 'a'), ('$G2', '$A', '$U2', 'Privat', 1, 'a');
insert into public.cards (id, owner_id, group_id, title, ts, org) values ('$K', '$A', '$G', 'Liste', 1, 'a');
reset role;
select set_config('request.jwt.claim.sub', '$B', false);
set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values ('$UB', '$B', 'Bs', 1, 'b');
reset role;
insert into public.memberships (user_id, universe_id, role) values ('$B', '$U', 'member'), ('$A', '$UB', 'member');
SQL
}
# kappløp <navn> <bruker1> <sql1> <bruker2> <sql2>: 1 er ferdig, men holdes åpen, når 2 kommer.
kappløp() {
  som "$2" 1.2 "$3" > "$UT/1.out" 2>&1 & local p1=$!
  sleep 0.4
  som "$4" 0 "$5" > "$UT/2.out" 2>&1 || feil "$1: den andre operasjonen feilet"
  wait "$p1" || feil "$1: den første operasjonen feilet"
}

fikstur
kappløp 1 "$B" "$(merk "$B" "$K" b)" "$A" "select public.revoke_share('universe', '$U', '$B')"
[ "$(på "$B" "$K")" = 0 ] || feil "1: favoritten står på uten tilgang"
ok "1: merket rett før tilgangen ble fjernet — favoritten er av"

fikstur
kappløp 2 "$A" "select public.revoke_share('universe', '$U', '$B')" "$B" "$(merk "$B" "$K" b)"
[ "$(på "$B" "$K")" = 0 ] || feil "2: favoritten står på uten tilgang"
ok "2: merket mens tilgangen ble fjernet — favoritten er av"

fikstur
kappløp 3 "$B" "$(merk "$B" "$K" b)" "$A" "update public.cards set group_id = '$G2', pos_ts = 9, pos_org = 'a' where id = '$K'"
[ "$(på "$B" "$K")" = 0 ] || feil "3: favoritten står på etter flyttingen"
ok "3: listen flyttet bort mens den ble merket — favoritten er av"

fikstur
kappløp 4 "$B" "$(merk "$B" "$K" b)" "$A" "delete from public.cards where id = '$K'"
[ "$(på "$B" "$K")" = 0 ] || feil "4: favoritt på en slettet liste"
ok "4: listen slettet mens den ble merket — begge fullførte, ingen vranglås"

fikstur
kappløp 5 "$A" "$(merk "$A" "$K" a)" "$A" "select public.move_group('$G', '$UB')"
[ "$($PSQL -c "select count(*) from public.favorites f join public.cards c on c.id = f.card_id where f.user_id = '$A' and f.active and c.title = 'Liste' and c.id <> '$K'")" = 1 ] \
  || feil "5: favoritten fulgte ikke med over til den nye listen"
ok "5: mappen kopiert til et annet domene mens en liste ble merket — favoritten fulgte med"

fikstur
kappløp 6 "$B" "$(merk "$B" "$K" b1)" "$B" "$(merk "$B" "$K" b2)"
[ "$(på "$B" "$K")" = 1 ] || feil "6: ventet nøyaktig én rad"
ok "6: to enheter merket det samme samtidig — én rad"

PAA_IGJEN="update public.favorites set active = true, ts = ts + 900000, org = 'b2' where user_id = '$B' and card_id = '$K'"
avslaatt() { fikstur; som "$B" 0 "$(merk "$B" "$K" b)" >/dev/null; som "$B" 0 "update public.favorites set active = false, ts = ts + 1000 where user_id = '$B'" >/dev/null; }

avslaatt
som "$A" 0 "select 1 from public.cards where id = '$K' for update; select pg_sleep(0.8); delete from public.cards where id = '$K'" > "$UT/1.out" 2>&1 & p1=$!
sleep 0.3
som "$B" 1 "$PAA_IGJEN" > "$UT/2.out" 2>&1 || feil "7: påslagingen feilet"
wait "$p1" || feil "7: slettingen feilet"
ok "7: slått på igjen mens listen ble slettet — begge fullførte, ingen vranglås"

avslaatt
$PSQL > "$UT/1.out" 2>&1 <<SQL & p1=$!
begin; select public.favorites_access_lock(true); select pg_sleep(1.2);
update public.favorites set org = org where user_id = '$B'; commit;
SQL
sleep 0.4
if som "$B" 0 "$PAA_IGJEN" > "$UT/2.out" 2>&1; then feil "8: påslagingen skulle bedt om et nytt forsøk"; fi
grep -q 'prøv igjen' "$UT/2.out" || feil "8: påslagingen feilet av en annen grunn"
wait "$p1" || feil "8: oppryddingen feilet"
som "$B" 0 "$PAA_IGJEN" >/dev/null
[ "$(på "$B" "$K")" = 1 ] || feil "8: det nye forsøket skulle lyktes"
ok "8: slått på igjen under en opprydding — nytt forsøk, ingen vranglås"

fikstur
som "$B" 0 "$(merk "$B" "$K" b)" >/dev/null
$PSQL -c "begin; select public.favorites_access_lock(false); select pg_sleep(1.2); commit" > "$UT/1.out" 2>&1 & p1=$!
sleep 0.4
som "$A" 0 "set local lock_timeout = '300ms'; delete from public.universes where id = '$U'" > "$UT/2.out" 2>&1 || feil "9: slettingen ventet på favorittlåsen"
wait "$p1"
[ "$(på "$B" "$K")" = 0 ] || feil "9: favoritt på en slettet liste"
ok "9: området slettet mens noen holdt favorittlåsen — ingen venting"

NP='fa1e0000-0000-0000-0000-000000000007'
NF='fa1e0000-0000-0000-0000-000000000008'
N='fa1e0000-0000-0000-0000-000000000009'
fikstur
$PSQL >/dev/null <<SQL
delete from public.note_projects where id = '$NP';
delete from public.tombstones where resource_id in ('$NP', '$NF', '$N');
select set_config('request.jwt.claim.sub', '$A', false);
set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org) values ('$NP', '$A', 'Hylle', 'note', 1, 'a');
insert into public.note_folders (id, owner_id, project_id, name, ts, org) values ('$NF', '$A', '$NP', 'Bok', 1, 'a');
insert into public.notes (id, owner_id, project_id, folder_id, title, ts, org) values ('$N', '$A', '$NP', '$NF', 'Notat', 1, 'a');
reset role;
insert into public.memberships (user_id, note_folder_id, role) values ('$B', '$NF', 'member');
SQL
kappløp 10 "$B" "insert into public.favorites (user_id, id, note_id, active, ts, org) values ('$B', 'note:$N', '$N', true, 1, 'b')" \
  "$A" "delete from public.note_folders where id = '$NF'"
[ "$($PSQL -c "select count(*) from public.notes where id = '$N'")" = 1 ] || feil "10: notatet skulle bestå"
[ "$($PSQL -c "select count(*) from public.favorites where user_id = '$B' and active and note_id = '$N'")" = 0 ] || feil "10: favoritten står på uten tilgang"
ok "10: notatboken slettet mens et notat i den ble merket — favoritten er av"
