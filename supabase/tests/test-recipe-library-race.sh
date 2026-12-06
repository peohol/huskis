#!/usr/bin/env bash
# ============================================================
# SAMTIDIGHET I KOKEBOKBIBLIOTEKET (users-and-sharing.sql seksjon 9h): det
# test-recipe-library.sql ikke kan bevise fra én databaseøkt.
#
# Hvert scenario holder én operasjon åpen (ferdig, men ikke committet) mens en
# annen kommer inn imellom, og så omvendt. BEGGE utfallene sjekkes eksplisitt:
# hvilken som lyktes, hvilken som feilet og med HVILKEN feil — en vranglås
# («deadlock detected») eller en uventet feil stopper testen. Ingenting
# svelges.
#
# 1–4  EN KOKEBOK SOM LAGES I SAMME ØYEBLIKK SOM BIBLIOTEKET GODTAS ELLER
#      AVSLUTTES, HAVNER PÅ RIKTIG SIDE. Uten låsen kunne den falle mellom to
#      stoler (A lager, B godtar — ingen av dem ser den andres rad). 1–2: mot
#      en aksept, SKAL være delt. 3–4: mot en avslutning, skal IKKE være delt.
# 5–6  OPPGRADERING TIL FELLES MOT AVSLUTNING AV DEN GAMLE DELINGEN. Aksepten
#      løser inn den gamle delingen og låser den; avslutningen låser den samme.
#      Med fast låserekkefølge (bibliotekslås før radlås) venter den ene på den
#      andre i stedet for at de låser hverandre fast.
# 7–8  OPPRETTEREN KASTES UT AV EN KOKEBOK MENS BIBLIOTEKET GODTAS. Aksepten
#      kan aldri gi videre et eierskap som er i ferd med å forsvinne: kommer
#      utkastet først, får mottakeren ingenting; kommer aksepten først, venter
#      utkastet og går så gjennom.
# 9–10 INVITASJONEN ENDRES MENS DEN GODTAS. Mottakeren godtar aldri en annen
#      form enn den hen så.
# 11–15 SISTE EIER FORSVINNER ALDRI. A og B er eneste eiere av As kokebok, B
#      gjennom et felles bibliotek. A går ut (eller trer ned til medlem) mens B
#      avslutter biblioteket — begge teller eierne, og uten eierlåsen ser begge
#      den andres rad og går. Med låsen: kommer A først, blir B stående som
#      siste eier; kommer avslutningen først, avvises A. 13–14: det samme når
#      avslutningen setter B tilbake til en individuell MEDLEMSrolle. 15: to
#      vanlige eiere som går samtidig, uten noe bibliotek.
# 16–17 «KAST UT» MOT AVSLUTNING. B (eier gjennom biblioteket) kaster ut A mens A
#      avslutter: den samme garantien — aldri null eiere.
# 18–19 AKSEPT MOT KONTOSLETTING. Kontoslettingen leser partnerne og arvingene
#      før den venter på låsene; en aksept som committer imens, gjør en ny
#      partner aktuell. Kommer aksepten først, arver den nye partneren
#      kokeboken; kommer slettingen først, avvises aksepten (delingen er borte).
#
# Kjøres av run-tests.sh mot den samme databasen som resten av suiten.
# Autoritativt for modellen: docs/oppskrifter.md.
# ============================================================
set -euo pipefail
cd "$(dirname "$0")/.."

PSQL="psql -X -v ON_ERROR_STOP=1 --quiet --no-psqlrc -t -A"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

A='aaaa000e-0000-0000-0000-0000000000aa'
B='bbbb000e-0000-0000-0000-0000000000bb'
C='cccc000e-0000-0000-0000-0000000000cc'
BOOKS=('dddd000e-0000-0000-0000-000000000001' 'dddd000e-0000-0000-0000-000000000002'
       'dddd000e-0000-0000-0000-000000000003' 'dddd000e-0000-0000-0000-000000000004'
       'dddd000e-0000-0000-0000-000000000005' 'dddd000e-0000-0000-0000-000000000006'
       'dddd000e-0000-0000-0000-000000000007' 'dddd000e-0000-0000-0000-000000000008'
       'dddd000e-0000-0000-0000-000000000009' 'dddd000e-0000-0000-0000-00000000000a'
       'dddd000e-0000-0000-0000-00000000000b' 'dddd000e-0000-0000-0000-00000000000c'
       'dddd000e-0000-0000-0000-00000000000d' 'dddd000e-0000-0000-0000-00000000000e'
       'dddd000e-0000-0000-0000-00000000000f' 'dddd000e-0000-0000-0000-000000000010')
K="${BOOKS[4]}"     # As kokebok, til 5–6
KX1="${BOOKS[5]}"   # As kokebok med C som medeier, til 7
KX2="${BOOKS[6]}"   # det samme, til 8
L1="${BOOKS[7]}"; L2="${BOOKS[8]}"   # As kokebøker, til 11–12
L3="${BOOKS[9]}"; L4="${BOOKS[10]}"  # det samme, B individuelt MEDLEM, til 13–14
L5="${BOOKS[11]}"                    # A og C vanlige eiere, til 15
L6="${BOOKS[12]}"; L7="${BOOKS[13]}" # As kokebøker, til 16–17
KD1="${BOOKS[14]}"; KD2="${BOOKS[15]}" # kokebøkene til D1/D2, som sletter kontoen, til 18–19
D1='dddd000e-0000-0000-0000-0000000000d1'
D2='dddd000e-0000-0000-0000-0000000000d2'

feil() { echo "FAIL: $1" >&2; exit 1; }
ok()   { echo "PASS: $1"; }

# Én setning som en av brukerne. Feiler den, stopper testen (set -e).
som() {
  $PSQL -c "select set_config('request.jwt.claim.sub', '$1', false);
            set role authenticated;
            $2" | tail -n 1
}
# Én setning som SKAL feile, og med nettopp denne feilen.
som_feiler() {
  local ut
  if ut=$($PSQL -c "select set_config('request.jwt.claim.sub', '$1', false);
                    set role authenticated;
                    $2" 2>&1); then
    feil "$4: skulle feilet med «$3», men lyktes"
  fi
  grep -q "deadlock" <<<"$ut" && feil "$4: vranglås — $ut"
  grep -q "$3" <<<"$ut" || feil "$4: feilet med noe annet enn «$3»: $ut"
}
# Det samme som `som`, men i en transaksjon som holdes åpen en stund FØR den
# committer — i bakgrunnen. Utfallet (kode og utskrift) skrives til $T/<navn>,
# og sjekkes med `vent_ok`/`vent_feiler`.
treigt() {
  ( set +e
    $PSQL >"$T/$1.out" 2>&1 <<SQL
begin;
select set_config('request.jwt.claim.sub', '$2', false);
set local role authenticated;
$3;
select pg_sleep(1.5);
commit;
SQL
    echo $? >"$T/$1.rc" ) &
  echo $! >"$T/$1.pid"
  sleep 0.4
}
vent() { wait "$(cat "$T/$1.pid")" || true; }
vent_ok() {
  vent "$1"
  [ "$(cat "$T/$1.rc")" = 0 ] || feil "$2: den trege operasjonen feilet: $(cat "$T/$1.out")"
}
vent_feiler() {
  vent "$1"
  [ "$(cat "$T/$1.rc")" != 0 ] || feil "$3: den trege operasjonen skulle feilet med «$2»"
  grep -q "deadlock" "$T/$1.out" && feil "$3: vranglås — $(cat "$T/$1.out")"
  grep -q "$2" "$T/$1.out" || feil "$3: feilet med noe annet enn «$2»: $(cat "$T/$1.out")"
}

lag_bok() {
  echo "insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
        values ('$1', '$A', 'Ny kokebok', 'recipe', 1, 'a', 9, 1, 'a')"
}
# Bs rolle på en kokebok, med '+lib' når den er bibliotekets.
rolle() { $PSQL -c "select coalesce((select role || case when library_share_id is not null
                                                          then '+lib' else '' end
                                      from public.memberships
                                      where note_project_id = '$1' and user_id = '${2:-$B}'), 'ingen')"; }
inviter() { som "$A" "select public.recipe_library_invite('lib-race-b@example.com', ${1:-false}) ->> 'id'"; }
godta()   { echo "select public.recipe_library_accept('$1'::uuid, ${2:-false})"; }
avslutt() { echo "select public.recipe_library_end('$1'::uuid)"; }
kast_ut() { echo "select public.revoke_share('note_project', '$1'::uuid, '$A'::uuid)"; }

# ---------- fikstur (tåler å kjøres om igjen) ----------
$PSQL >/dev/null <<SQL
insert into auth.users (id, email) values
  ('$A', 'lib-race-a@example.com'), ('$B', 'lib-race-b@example.com'),
  ('$C', 'lib-race-c@example.com'),
  ('$D1', 'lib-race-d1@example.com'), ('$D2', 'lib-race-d2@example.com')
on conflict (id) do nothing;
select set_config('huskis.privileged_op', '1', false);
delete from public.note_projects where id in ($(printf "'%s'," "${BOOKS[@]}" | sed 's/,$//'));
delete from public.tombstones where resource_id in ($(printf "'%s'," "${BOOKS[@]}" | sed 's/,$//'));
delete from public.recipe_library_shares where owner_id in ('$A', '$B', '$C');
SQL
# C blir medeier av KX1 og KX2 (eierskap gis bare via en invitasjon).
for kx in "$KX1" "$KX2"; do
  som "$A" "$(lag_bok "$kx")" >/dev/null
  inv=$(som "$A" "select public.create_share_invite('note_project', '$kx'::uuid,
                    'lib-race-c@example.com', 'owner') ->> 'id'")
  som "$C" "select public.accept_share_invite('$inv'::uuid) is not null" >/dev/null
done
som "$A" "$(lag_bok "$K")" >/dev/null
for l in "$L1" "$L2" "$L3" "$L4" "$L5" "$L6" "$L7"; do som "$A" "$(lag_bok "$l")" >/dev/null; done
for d in "$D1:$KD1" "$D2:$KD2"; do
  som "${d%%:*}" "insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
        values ('${d##*:}', '${d%%:*}', 'Ds kokebok', 'recipe', 1, 'd', 1, 1, 'd')" >/dev/null
done
for l in "$L3" "$L4"; do
  inv=$(som "$A" "select public.create_share_invite('note_project', '$l'::uuid,
                    'lib-race-b@example.com', 'member') ->> 'id'")
  som "$B" "select public.accept_share_invite('$inv'::uuid) is not null" >/dev/null
done
inv=$(som "$A" "select public.create_share_invite('note_project', '$L5'::uuid,
                  'lib-race-c@example.com', 'owner') ->> 'id'")
som "$C" "select public.accept_share_invite('$inv'::uuid) is not null" >/dev/null
forlat()  { echo "select public.leave_share('note_project', '$1'::uuid)"; }
tre_ned() { echo "select public.set_member_role('note_project', '$1'::uuid, '$A'::uuid, 'member')"; }
kast_a()  { echo "select public.revoke_share('note_project', '$1'::uuid, '$A'::uuid)"; }
eiere()   { $PSQL -c "select count(*) from public.memberships where note_project_id = '$1' and role = 'owner'"; }

# ---------- 1. Opprettelsen er treig, aksepten kommer inn imellom ----------
S=$(inviter)
treigt t1 "$A" "$(lag_bok "${BOOKS[0]}")"
som "$B" "$(godta "$S")" >/dev/null
vent_ok t1 "1"
r=$(rolle "${BOOKS[0]}")
[ "$r" = "member+lib" ] || feil "en kokebok laget mens biblioteket ble godtatt, ble ikke delt ($r)"
ok "1. opprettelse treig, aksept imellom: kokeboken er delt  [rolle=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 2. Aksepten er treig, opprettelsen kommer inn imellom ----------
S=$(inviter)
treigt t2 "$B" "$(godta "$S")"
som "$A" "$(lag_bok "${BOOKS[1]}")" >/dev/null
vent_ok t2 "2"
r=$(rolle "${BOOKS[1]}")
[ "$r" = "member+lib" ] || feil "en kokebok laget mens aksepten var uavklart, ble ikke delt ($r)"
ok "2. aksept treig, opprettelse imellom: kokeboken er delt  [rolle=$r]"

# ---------- 3. Avslutningen er treig, opprettelsen kommer inn imellom ----------
treigt t3 "$A" "$(avslutt "$S")"
som "$A" "$(lag_bok "${BOOKS[2]}")" >/dev/null
vent_ok t3 "3"
r=$(rolle "${BOOKS[2]}")
[ "$r" = "ingen" ] || feil "en kokebok laget mens biblioteket ble avsluttet, ble stående delt ($r)"
ok "3. avslutning treig, opprettelse imellom: kokeboken er ikke delt  [rolle=$r]"

# ---------- 4. Opprettelsen er treig, avslutningen kommer inn imellom ----------
S=$(inviter)
som "$B" "$(godta "$S")" >/dev/null
treigt t4 "$A" "$(lag_bok "${BOOKS[3]}")"
som "$B" "$(avslutt "$S")" >/dev/null
vent_ok t4 "4"
r=$(rolle "${BOOKS[3]}")
[ "$r" = "ingen" ] || feil "en kokebok laget mens biblioteket ble avsluttet, ble stående delt ($r)"
ok "4. opprettelse treig, avslutning imellom: kokeboken er ikke delt  [rolle=$r]"

# ---------- 5. Oppgraderingen til felles er treig, avslutningen av den gamle kommer imellom ----------
S1=$(inviter false); som "$B" "$(godta "$S1")" >/dev/null
S2=$(inviter true)
treigt t5 "$B" "$(godta "$S2" true)"
som_feiler "$A" "$(avslutt "$S1")" "fant ingen aktiv deling" "5"
vent_ok t5 "5"
r=$(rolle "$K")
[ "$r" = "owner+lib" ] || feil "oppgraderingen ga ikke eierskap ($r)"
ok "5. oppgradering treig, avslutning av den gamle imellom: avslutningen venter og finner den innløst  [rolle=$r]"
som "$A" "$(avslutt "$S2")" >/dev/null

# ---------- 6. Avslutningen av den gamle er treig, oppgraderingen kommer imellom ----------
S1=$(inviter false); som "$B" "$(godta "$S1")" >/dev/null
S2=$(inviter true)
treigt t6 "$A" "$(avslutt "$S1")"
som "$B" "$(godta "$S2" true)" >/dev/null
vent_ok t6 "6"
r=$(rolle "$K")
[ "$r" = "owner+lib" ] || feil "oppgraderingen etter avslutningen ga ikke eierskap ($r)"
ok "6. avslutning treig, oppgradering imellom: begge går gjennom, i rekkefølge  [rolle=$r]"
som "$A" "$(avslutt "$S2")" >/dev/null

# ---------- 7. Utkastet er treigt, aksepten kommer imellom ----------
S=$(inviter true)
treigt t7 "$C" "$(kast_ut "$KX1")"
som "$B" "$(godta "$S" true)" >/dev/null
vent_ok t7 "7"
r=$(rolle "$KX1"); a=$(rolle "$KX1" "$A")
[ "$r" = "ingen" ] || feil "aksepten ga videre en kokebok oppretteren var i ferd med å bli kastet ut av ($r)"
[ "$a" = "ingen" ] || feil "utkastet gikk ikke gjennom ($a)"
ok "7. utkast treigt, aksept imellom: mottakeren får ikke kokeboken  [B=$r, A=$a]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 8. Aksepten er treig, utkastet kommer imellom ----------
S=$(inviter true)
treigt t8 "$B" "$(godta "$S" true)"
som "$C" "$(kast_ut "$KX2")" >/dev/null
vent_ok t8 "8"
r=$(rolle "$KX2"); a=$(rolle "$KX2" "$A")
[ "$r" = "owner+lib" ] || feil "aksepten (som kom først) ga ikke kokeboken ($r)"
[ "$a" = "ingen" ] || feil "utkastet som ventet, gikk ikke gjennom ($a)"
ok "8. aksept treig, utkast imellom: utkastet venter og går gjennom etterpå  [B=$r, A=$a]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 9. Invitasjonen endres treigt, mottakeren godtar den gamle imellom ----------
S=$(inviter false)
treigt t9 "$A" "select public.recipe_library_invite('lib-race-b@example.com', true)"
som_feiler "$B" "$(godta "$S" false)" "ikke lenger åpen" "9"
vent_ok t9 "9"
r=$(rolle "$K")
[ "$r" = "ingen" ] || feil "mottakeren fikk en rolle fra en invitasjon som var endret ($r)"
ok "9. endring treig, aksept av den gamle imellom: aksepten avvises  [rolle=$r]"
N=$(inviter true)   # den samme ventende invitasjonen — samme form gir samme id
som "$A" "$(avslutt "$N")" >/dev/null

# ---------- 10. Aksepten er treig, endringen kommer imellom ----------
S=$(inviter false)
treigt t10 "$B" "$(godta "$S" false)"
N=$(som "$A" "select public.recipe_library_invite('lib-race-b@example.com', true) ->> 'id'")
vent_ok t10 "10"
r=$(rolle "$K")
[ "$r" = "member+lib" ] || feil "aksepten som kom først, ga ikke det mottakeren så ($r)"
[ "$N" != "$S" ] || feil "felles-invitasjonen etterpå fikk den godtatte invitasjonens id"
ok "10. aksept treig, endring imellom: mottakeren får det hen så, og felles er en ny invitasjon  [rolle=$r]"
som "$A" "$(avslutt "$N")" >/dev/null
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 11. A går treigt ut, avslutningen kommer imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
treigt t11 "$A" "$(forlat "$L1")"
som "$B" "$(avslutt "$S")" >/dev/null
vent_ok t11 "11"
r=$(rolle "$L1"); n=$(eiere "$L1")
[ "$r" = "owner" ] && [ "$n" = 1 ] || feil "11: B skulle stått igjen som siste eier ($r, $n eiere)"
ok "11. forlat treigt, avslutning imellom: B blir stående som siste eier  [B=$r, eiere=$n]"

# ---------- 12. Avslutningen er treig, A går ut imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
treigt t12 "$B" "$(avslutt "$S")"
som_feiler "$A" "$(forlat "$L2")" "minst én eier" "12"
vent_ok t12 "12"
a=$(rolle "$L2" "$A"); n=$(eiere "$L2")
[ "$a" = "owner" ] && [ "$n" = 1 ] || feil "12: A skulle vært avvist og stått igjen som eier ($a, $n eiere)"
ok "12. avslutning treig, forlat imellom: A avvises og er fortsatt eier  [A=$a, eiere=$n]"

# ---------- 13. A går treigt ut, avslutningen (tilbake til medlem) kommer imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
r=$(rolle "$L3"); [ "$r" = "owner+lib" ] || feil "13: fiksturen ga ikke B eierskap ($r)"
treigt t13 "$A" "$(forlat "$L3")"
som "$B" "$(avslutt "$S")" >/dev/null
vent_ok t13 "13"
r=$(rolle "$L3"); n=$(eiere "$L3")
[ "$r" = "owner" ] && [ "$n" = 1 ] || feil "13: B skulle beholdt eierskapet som siste eier ($r, $n eiere)"
ok "13. forlat treigt, tilbakeføring til medlem imellom: B beholder eierskapet  [B=$r, eiere=$n]"

# ---------- 14. Tilbakeføringen er treig, A trer ned imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
treigt t14 "$B" "$(avslutt "$S")"
som_feiler "$A" "$(tre_ned "$L4")" "minst én eier" "14"
vent_ok t14 "14"
a=$(rolle "$L4" "$A"); r=$(rolle "$L4"); n=$(eiere "$L4")
[ "$a" = "owner" ] && [ "$r" = "member" ] && [ "$n" = 1 ] \
  || feil "14: A skulle vært avvist, B tilbake til medlem ($a, $r, $n eiere)"
ok "14. tilbakeføring treig, nedtrapping imellom: A avvises, B er medlem igjen  [A=$a, B=$r, eiere=$n]"

# ---------- 15. To vanlige eiere går samtidig ----------
treigt t15 "$A" "$(forlat "$L5")"
som_feiler "$C" "$(forlat "$L5")" "minst én eier" "15"
vent_ok t15 "15"
n=$(eiere "$L5")
[ "$n" = 1 ] || feil "15: kokeboken har $n eiere"
ok "15. to eiere går samtidig, uten bibliotek: den siste avvises  [eiere=$n]"

# ---------- 16. B kaster ut A treigt, A avslutter imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
treigt t16 "$B" "$(kast_a "$L6")"
som "$A" "$(avslutt "$S")" >/dev/null
vent_ok t16 "16"
r=$(rolle "$L6"); n=$(eiere "$L6")
[ "$r" = "owner" ] && [ "$n" = 1 ] || feil "16: B skulle stått igjen som siste eier ($r, $n eiere)"
ok "16. kast ut treigt, avslutning imellom: B blir stående som siste eier  [B=$r, eiere=$n]"

# ---------- 17. A avslutter treigt, B kaster ut A imellom ----------
S=$(inviter true); som "$B" "$(godta "$S" true)" >/dev/null
treigt t17 "$A" "$(avslutt "$S")"
som_feiler "$B" "$(kast_a "$L7")" "minst én eier" "17"
vent_ok t17 "17"
a=$(rolle "$L7" "$A"); n=$(eiere "$L7")
[ "$a" = "owner" ] && [ "$n" = 1 ] || feil "17: A skulle stått igjen som eier ($a, $n eiere)"
ok "17. avslutning treig, kast ut imellom: utkastet avvises, A er fortsatt eier  [A=$a, eiere=$n]"

# ---------- 18. Aksepten er treig, kontoslettingen kommer imellom ----------
S=$(som "$D1" "select public.recipe_library_invite('lib-race-a@example.com', true) ->> 'id'")
treigt t18 "$A" "$(godta "$S" true)"
som "$D1" "select public.delete_account()" >/dev/null
vent_ok t18 "18"
a=$(rolle "$KD1" "$A"); o=$($PSQL -c "select owner_id from public.note_projects where id = '$KD1'")
[ "$a" = "owner" ] && [ "$o" = "$A" ] || feil "18: den nye partneren skulle arvet kokeboken ($a, oppretter=$o)"
ok "18. aksept treig, kontosletting imellom: den nye partneren arver kokeboken  [A=$a]"

# ---------- 19. Kontoslettingen er treig, aksepten kommer imellom ----------
S=$(som "$D2" "select public.recipe_library_invite('lib-race-a@example.com', true) ->> 'id'")
treigt t19 "$D2" "select public.delete_account()"
som_feiler "$A" "$(godta "$S" true)" "finnes ikke" "19"
vent_ok t19 "19"
k=$($PSQL -c "select count(*) from public.note_projects where id = '$KD2'")
[ "$k" = 0 ] || feil "19: kokeboken til den slettede kontoen skulle vært borte ($k)"
ok "19. kontosletting treig, aksept imellom: aksepten avvises, ingenting arves  [kokebøker=$k]"
