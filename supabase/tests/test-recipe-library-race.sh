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
# 20–21 FELLES AKSEPT MOT NEDGRADERING av B, som alt er individuell medeier.
#      Aksepten har ingen rad å endre (B er alt eier), så bare eierlåsen
#      skiller dem: kommer aksepten først, avvises nedgraderingen; kommer
#      nedgraderingen først, gjør aksepten B til eier igjen.
# 22–23 «FORLAT» MOT AVSLUTNING PÅ DEN SAMME MERKEDE RADEN. Begge tar
#      eierlåsen før raden; ingen vranglås i noen rekkefølge.
# 24   MIDT I OPERASJONEN: en tredje tilkobling holder eierlåsen mens hver
#      inngang (kast ut, nedgrader, godta invitasjon, forlat, avslutt, godta
#      bibliotek, slett konto) kjører. Operasjonen skal stå og vente på den,
#      og radene den skal endre, skal fortsatt være ledige (FOR UPDATE NOWAIT)
#      — eierlåsen før den første radlåsen, ikke bare etter fullført RPC.
# 25–26 EIERSKAPSAKSEPT MOT KONTOSLETTING. Kommer aksepten først, arver den
#      nye medeieren; kommer slettingen først, venter aksepten og finner
#      invitasjonen borte — ingen ny arving etter at slettingen har valgt.
# 27   MIDT I EN OPPGRADERING til felles, der en vanlig deling alt har merket
#      Bs rad: aksepten tar alle eierlåsene før den første ommerkingen.
# 28–30 OPPGRADERING MOT «KAST UT» (begge rekkefølger) og mot «Forlat» på den
#      samme merkede raden.
# 31–32 KONTOSLETTING FRA MOTTAKERSIDEN: kontoen godtar et medeierskap i en
#      annen økt mens den slettes. Begge tar brukerens egen lås først, så
#      slettingen velger eierlåsene sine etter at aksepten er ferdig — eller
#      aksepten venter og finner invitasjonen borte.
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
       'dddd000e-0000-0000-0000-00000000000f' 'dddd000e-0000-0000-0000-000000000010'
       'dddd000e-0000-0000-0000-000000000011' 'dddd000e-0000-0000-0000-000000000012'
       'dddd000e-0000-0000-0000-000000000013' 'dddd000e-0000-0000-0000-000000000014'
       'dddd000e-0000-0000-0000-000000000015' 'dddd000e-0000-0000-0000-000000000016'
       'dddd000e-0000-0000-0000-000000000017' 'dddd000e-0000-0000-0000-000000000018'
       'dddd000e-0000-0000-0000-000000000019' 'dddd000e-0000-0000-0000-00000000001a'
       'dddd000e-0000-0000-0000-00000000001b' 'dddd000e-0000-0000-0000-00000000001c'
       'dddd000e-0000-0000-0000-00000000001d' 'dddd000e-0000-0000-0000-00000000001e'
       'dddd000e-0000-0000-0000-00000000001f')
K="${BOOKS[4]}"     # As kokebok, til 5–6
KX1="${BOOKS[5]}"   # As kokebok med C som medeier, til 7
KX2="${BOOKS[6]}"   # det samme, til 8
L1="${BOOKS[7]}"; L2="${BOOKS[8]}"   # As kokebøker, til 11–12
L3="${BOOKS[9]}"; L4="${BOOKS[10]}"  # det samme, B individuelt MEDLEM, til 13–14
L5="${BOOKS[11]}"                    # A og C vanlige eiere, til 15
L6="${BOOKS[12]}"; L7="${BOOKS[13]}" # As kokebøker, til 16–17
KD1="${BOOKS[14]}"; KD2="${BOOKS[15]}" # kokebøkene til D1/D2, som sletter kontoen, til 18–19
M1="${BOOKS[16]}"; M2="${BOOKS[17]}" # As kokebøker, B individuell EIER, til 20–21
P1="${BOOKS[18]}"; P2="${BOOKS[19]}" # As kokebøker, B bare gjennom biblioteket, til 22–23
Q="${BOOKS[20]}"                     # As kokebok, B bare gjennom biblioteket, til 24
R1="${BOOKS[21]}"; R2="${BOOKS[22]}" # As kokebøker, B individuelt medlem/eier, til 24
R3="${BOOKS[23]}"                    # As kokebok, B invitert midt i 24
KD3="${BOOKS[24]}"; KD4="${BOOKS[25]}"; KD5="${BOOKS[26]}" # D3–D5s kokebøker, til 24–26
U1="${BOOKS[27]}"; U2="${BOOKS[28]}"; U3="${BOOKS[29]}" # As kokebøker, til 27–30
W1="${BOOKS[30]}"                    # As kokebok, D6 invitert som medeier, til 31–32
D1='dddd000e-0000-0000-0000-0000000000d1'
D2='dddd000e-0000-0000-0000-0000000000d2'
D3='dddd000e-0000-0000-0000-0000000000d3'
D4='dddd000e-0000-0000-0000-0000000000d4'
D5='dddd000e-0000-0000-0000-0000000000d5'
D6='dddd000e-0000-0000-0000-0000000000d6'
D7='dddd000e-0000-0000-0000-0000000000d7'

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
select pg_sleep(${SOV:-1.5});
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

# MIDT I EN OPERASJON: en tredje økt holder eierlåsen på en kokebok, så
# operasjonen blir stående på den — og det beviser rekkefølgen å se HVOR den
# står: radene den skal endre, må fortsatt være ledige (FOR UPDATE NOWAIT),
# altså tar den eierlåsen FØR den første radlåsen. Med motsatt rekkefølge
# holder den raden mens den venter, og to slike operasjoner på den samme
# raden låser hverandre fast.
holde() {
  ( set +e
    $PSQL >"$T/$1.out" 2>&1 <<SQL
begin;
select pg_advisory_xact_lock(hashtextextended('note_project_owners:$2', 0));
\! touch "$T/$1.har"; for i in \$(seq 400); do [ -f "$T/$1.slipp" ] && break; sleep 0.05; done
commit;
SQL
    echo $? >"$T/$1.rc" ) &
  echo $! >"$T/$1.pid"
  til "[ -f '$T/$1.har' ]" || feil "$1: fikk ikke holdt eierlåsen"
}
# Venter til <kommando> er sann (tid på en treg maskin skal ikke felle testen).
til() { local i; for i in $(seq 200); do eval "$1" && return 0; sleep 0.05; done; return 1; }
# midt_i <nr> <kokebok> <bruker> <operasjon> <radsjekk> [forventet feil]
# <radsjekk> teller radene operasjonen skal låse, med FOR UPDATE NOWAIT;
# den må lykkes og finne minst én rad.
midt_i() {
  local ut
  holde "h$1" "$2"
  SOV=0 treigt "o$1" "$3" "$4"
  til "[ -f '$T/o$1.rc' ] || venter_advisory" || feil "$1: operasjonen står ikke og venter på eierlåsen"
  [ -f "$T/o$1.rc" ] && feil "$1: operasjonen ventet ikke på eierlåsen: $(cat "$T/o$1.out")"
  ut=$($PSQL -c "$5" 2>&1) || feil "$1: operasjonen låste en rad FØR eierlåsen: $ut"
  [ "$ut" -ge 1 ] || feil "$1: radsjekken fant ingen rad å prøve ($ut)"
  touch "$T/h$1.slipp"
  vent_ok "h$1" "$1"
  if [ -n "${6:-}" ]; then vent_feiler "o$1" "$6" "$1"; else vent_ok "o$1" "$1"; fi
}
# Står økten som kjører <mønster> (utelatt: en hvilken som helst) og venter på en rådgivende lås (og ikke på
# en rad)?
venter_advisory() {
  [ "$($PSQL -c "select count(*) from pg_stat_activity
                  where wait_event_type = 'Lock' and wait_event = 'advisory'
                    and query like '%${1:-}%' and pid <> pg_backend_pid()")" -ge 1 ]
}
ledig() { echo "select count(*) from (select 1 from public.memberships
                 where note_project_id = '$1' and user_id = '${2:-$B}' for update nowait) x"; }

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
kast_b()  { echo "select public.revoke_share('note_project', '$1'::uuid, '$B'::uuid)"; }

# ---------- fikstur (tåler å kjøres om igjen) ----------
$PSQL >/dev/null <<SQL
insert into auth.users (id, email) values
  ('$A', 'lib-race-a@example.com'), ('$B', 'lib-race-b@example.com'),
  ('$C', 'lib-race-c@example.com'),
  ('$D1', 'lib-race-d1@example.com'), ('$D2', 'lib-race-d2@example.com'),
  ('$D3', 'lib-race-d3@example.com'), ('$D4', 'lib-race-d4@example.com'),
  ('$D5', 'lib-race-d5@example.com'), ('$D6', 'lib-race-d6@example.com'),
  ('$D7', 'lib-race-d7@example.com')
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
for l in "$M1" "$M2" "$P1" "$P2" "$Q" "$R1" "$R2" "$R3" "$U1" "$U2" "$U3" "$W1"; do som "$A" "$(lag_bok "$l")" >/dev/null; done
for x in "$M1:owner" "$M2:owner" "$R1:member" "$R2:owner"; do
  inv=$(som "$A" "select public.create_share_invite('note_project', '${x%%:*}'::uuid,
                    'lib-race-b@example.com', '${x##*:}') ->> 'id'")
  som "$B" "select public.accept_share_invite('$inv'::uuid) is not null" >/dev/null
done
for d in "$D3:$KD3" "$D4:$KD4" "$D5:$KD5"; do
  som "${d%%:*}" "insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
        values ('${d##*:}', '${d%%:*}', 'Ds kokebok', 'recipe', 1, 'd', 1, 1, 'd')" >/dev/null
done
# D4 og D5 har invitert B som medeier (godtas midt i 25–26).
INV_D4=$(som "$D4" "select public.create_share_invite('note_project', '$KD4'::uuid,
                     'lib-race-b@example.com', 'owner') ->> 'id'")
INV_D5=$(som "$D5" "select public.create_share_invite('note_project', '$KD5'::uuid,
                     'lib-race-b@example.com', 'owner') ->> 'id'")
# D6 og D7 er invitert som medeiere av W1 (godtas mens kontoen slettes, 31–32).
INV_D6=$(som "$A" "select public.create_share_invite('note_project', '$W1'::uuid,
                    'lib-race-d6@example.com', 'owner') ->> 'id'")
INV_D7=$(som "$A" "select public.create_share_invite('note_project', '$W1'::uuid,
                    'lib-race-d7@example.com', 'owner') ->> 'id'")
forlat()  { echo "select public.leave_share('note_project', '$1'::uuid)"; }
tre_ned_b() { echo "select public.set_member_role('note_project', '$1'::uuid, '$B'::uuid, 'member')"; }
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
som_feiler "$A" "$(forlat "$L2")" "minst én eier\|siste eier" "12"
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
som_feiler "$A" "$(tre_ned "$L4")" "minst én eier\|siste eier" "14"
vent_ok t14 "14"
a=$(rolle "$L4" "$A"); r=$(rolle "$L4"); n=$(eiere "$L4")
[ "$a" = "owner" ] && [ "$r" = "member" ] && [ "$n" = 1 ] \
  || feil "14: A skulle vært avvist, B tilbake til medlem ($a, $r, $n eiere)"
ok "14. tilbakeføring treig, nedtrapping imellom: A avvises, B er medlem igjen  [A=$a, B=$r, eiere=$n]"

# ---------- 15. To vanlige eiere går samtidig ----------
treigt t15 "$A" "$(forlat "$L5")"
som_feiler "$C" "$(forlat "$L5")" "minst én eier\|siste eier" "15"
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
som_feiler "$B" "$(kast_a "$L7")" "mangler myndighet" "17"
vent_ok t17 "17"
a=$(rolle "$L7" "$A"); n=$(eiere "$L7")
[ "$a" = "owner" ] && [ "$n" = 1 ] || feil "17: A skulle stått igjen som eier ($a, $n eiere)"
ok "17. avslutning treig, kast ut imellom: B er ikke eier lenger, utkastet avvises, A er fortsatt eier  [A=$a, eiere=$n]"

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

# ---------- 20. Felles aksept er treig, A nedgraderer B (individuell medeier) imellom ----------
# B er alt eier av M1, så aksepten har ingen medlemsrad å endre — bare
# eierlåsen hindrer at nedgraderingen sniker seg imellom.
S=$(inviter true)
treigt t20 "$B" "$(godta "$S" true)"
som_feiler "$A" "$(tre_ned_b "$M1")" "felles kokebokbibliotek" "20"
vent_ok t20 "20"
r=$(rolle "$M1")
[ "$r" = "owner" ] || feil "20: B skulle vært eier så lenge det felles biblioteket er aktivt ($r)"
som "$A" "$(avslutt "$S")" >/dev/null
r2=$(rolle "$M1")
[ "$r2" = "owner" ] || feil "20: B skulle beholdt det individuelle eierskapet etter avslutningen ($r2)"
ok "20. felles aksept treig, nedgradering imellom: nedgraderingen avvises  [B=$r, etter avslutning=$r2]"

# ---------- 21. Nedgraderingen er treig, den felles aksepten kommer imellom ----------
S=$(inviter true)
treigt t21 "$A" "$(tre_ned_b "$M2")"
som "$B" "$(godta "$S" true)" >/dev/null
vent_ok t21 "21"
r=$(rolle "$M2")
[ "$r" = "owner+lib" ] || feil "21: aksepten etter nedgraderingen skulle gjort B til eier igjen ($r)"
som "$A" "$(avslutt "$S")" >/dev/null
r2=$(rolle "$M2")
[ "$r2" = "member" ] || feil "21: avslutningen skulle satt B tilbake til den individuelle rollen ($r2)"
ok "21. nedgradering treig, felles aksept imellom: B er eier så lenge biblioteket varer  [B=$r, etter avslutning=$r2]"

# ---------- 22. B går treigt ut av en bibliotekskokebok, A avslutter imellom (SAMME rad) ----------
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
treigt t22 "$B" "$(forlat "$P1")"
som "$A" "$(avslutt "$S")" >/dev/null
vent_ok t22 "22"
r=$(rolle "$P1")
[ "$r" = "ingen" ] || feil "22: B skulle vært ute av kokeboken ($r)"
ok "22. forlat treigt, avslutning imellom: begge går gjennom, ingen vranglås  [B=$r]"

# ---------- 23. A avslutter treigt, B går ut av den samme kokeboken imellom ----------
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
treigt t23 "$A" "$(avslutt "$S")"
som_feiler "$B" "$(forlat "$P2")" "ingen rolle" "23"
vent_ok t23 "23"
r=$(rolle "$P2")
[ "$r" = "ingen" ] || feil "23: B skulle vært ute av kokeboken ($r)"
ok "23. avslutning treig, forlat imellom: avslutningen tok raden, forlat får beskjed  [B=$r]"

# ---------- 24. MIDT I OPERASJONEN: eierlåsen før den første radlåsen, på hver inngang ----------
midt_i 24a "$R1" "$A" "select public.revoke_share('note_project', '$R1'::uuid, '$B'::uuid)" "$(ledig "$R1")"
midt_i 24b "$R2" "$A" "$(tre_ned_b "$R2")" "$(ledig "$R2")"
inv=$(som "$A" "select public.create_share_invite('note_project', '$R3'::uuid,
                  'lib-race-b@example.com', 'member') ->> 'id'")
midt_i 24c "$R3" "$B" "select public.accept_share_invite('$inv'::uuid) is not null" \
  "select count(*) from (select 1 from public.share_invites where id = '$inv' for update nowait) x"
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
midt_i 24d "$Q" "$B" "$(forlat "$Q")" "$(ledig "$Q")"
midt_i 24e "$P1" "$A" "$(avslutt "$S")" "$(ledig "$P1")"
S=$(inviter true)
midt_i 24f "$M1" "$B" "$(godta "$S" true)" \
  "select count(*) from (select 1 from public.memberships
     where user_id = '$B' and note_project_id is not null for update nowait) x"
som "$A" "$(avslutt "$S")" >/dev/null
midt_i 24g "$KD3" "$D3" "select public.delete_account()" \
  "select count(*) from (select 1 from public.memberships where user_id = '$D3' for update nowait) x"
[ "$(rolle "$R1")" = "ingen" ] && [ "$(rolle "$R2")" = "member" ] && [ "$(rolle "$R3")" = "member" ] \
  && [ "$(rolle "$Q")" = "ingen" ] && [ "$(rolle "$P1")" = "ingen" ] \
  && [ "$($PSQL -c "select count(*) from public.profiles where id = '$D3'")" = 0 ] \
  || feil "24: en av operasjonene ga feil resultat etter ventingen"
ok "24. kast ut, nedgrader, godta invitasjon, forlat, avslutt, godta bibliotek og slett konto: eierlåsen før radene"

# ---------- 25. B godtar eierskap treigt, kontoslettingen kommer imellom ----------
treigt t25 "$B" "select public.accept_share_invite('$INV_D4'::uuid) is not null"
som "$D4" "select public.delete_account()" >/dev/null
vent_ok t25 "25"
r=$(rolle "$KD4"); o=$($PSQL -c "select owner_id from public.note_projects where id = '$KD4'")
[ "$r" = "owner" ] && [ "$o" = "$B" ] || feil "25: B skulle arvet kokeboken ($r, oppretter=$o)"
ok "25. eierskapsaksept treig, kontosletting imellom: den nye medeieren arver  [B=$r]"

# ---------- 26. Kontoslettingen er treig, B godtar eierskap imellom ----------
treigt t26 "$D5" "select public.delete_account()"
som_feiler "$B" "select public.accept_share_invite('$INV_D5'::uuid)" "finnes ikke" "26"
vent_ok t26 "26"
k=$($PSQL -c "select count(*) from public.note_projects where id = '$KD5'")
[ "$k" = 0 ] || feil "26: kokeboken til den slettede kontoen skulle vært borte ($k)"
ok "26. kontosletting treig, eierskapsaksept imellom: ingen ny arving, kokeboken er borte  [kokebøker=$k]"

# ---------- 27. MIDT I EN OPPGRADERING: eierlåsene før ommerkingen ----------
# B har en merket rad på U1 fra et vanlig bibliotek; aksepten av felles skal
# merke den om. Med eierlåsen holdt skal aksepten stå og vente på den, og
# ALLE Bs rader skal fortsatt være ledige.
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
[ "$(rolle "$U1")" = "member+lib" ] || feil "27: fiksturen — B skulle hatt en merket rad på U1"
S=$(inviter true)
midt_i 27 "$U1" "$B" "$(godta "$S" true)" \
  "select count(*) from (select 1 from public.memberships
     where user_id = '$B' and note_project_id is not null for update nowait) x"
r=$(rolle "$U1")
[ "$r" = "owner+lib" ] || feil "27: oppgraderingen skulle gjort B til eier ($r)"
ok "27. midt i oppgraderingen til felles: eierlåsene før den første ommerkingen  [B=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 28. Oppgraderingen er treig, A kaster ut B fra den samme kokeboken imellom ----------
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
S=$(inviter true)
treigt t28 "$B" "$(godta "$S" true)"
som "$A" "$(kast_b "$U2")" >/dev/null
vent_ok t28 "28"
r=$(rolle "$U2")
[ "$r" = "ingen" ] || feil "28: utkastet etter oppgraderingen skulle tatt B ut ($r)"
ok "28. oppgradering treig, kast ut imellom: utkastet venter og går gjennom etterpå  [B=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 29. Utkastet er treigt, oppgraderingen kommer imellom ----------
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
S=$(inviter true)
treigt t29 "$A" "$(kast_b "$U2")"
som "$B" "$(godta "$S" true)" >/dev/null
vent_ok t29 "29"
r=$(rolle "$U2")
[ "$r" = "owner+lib" ] || feil "29: oppgraderingen etter utkastet skulle gitt B kokeboken igjen ($r)"
ok "29. kast ut treigt, oppgradering imellom: oppgraderingen venter og gir alle kokebøkene  [B=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 30. B går treigt ut av en bibliotekskokebok, oppgraderingen kommer imellom ----------
S=$(inviter); som "$B" "$(godta "$S")" >/dev/null
S=$(inviter true)
treigt t30 "$B" "$(forlat "$U3")"
som "$B" "$(godta "$S" true)" >/dev/null
vent_ok t30 "30"
r=$(rolle "$U3")
[ "$r" = "owner+lib" ] || feil "30: oppgraderingen etter forlat skulle gitt B kokeboken igjen ($r)"
ok "30. forlat treigt, oppgradering imellom: ingen vranglås, felles gir alle kokebøkene  [B=$r]"
som "$A" "$(avslutt "$S")" >/dev/null

# ---------- 31. D6 godtar eierskap treigt, D6 sletter kontoen i en annen økt imellom ----------
# Slettingen skal vente på brukerlåsen FØR den velger eierlåsene sine — ikke
# på en rad — og så ta med den nye eierraden.
treigt t31 "$D6" "select public.accept_share_invite('$INV_D6'::uuid) is not null"
SOV=0 treigt t31b "$D6" "select public.delete_account()"
til 'venter_advisory "delete_account"' || feil "31: kontoslettingen venter ikke på brukerlåsen"
vent_ok t31 "31"; vent_ok t31b "31"
d=$(rolle "$W1" "$D6"); n=$(eiere "$W1")
[ "$d" = "ingen" ] && [ "$n" = 1 ] \
  && [ "$($PSQL -c "select count(*) from public.profiles where id = '$D6'")" = 0 ] \
  || feil "31: D6 skulle vært slettet og A eneste eier ($d, $n eiere)"
ok "31. eierskapsaksept treig, kontosletting imellom: slettingen venter på brukerlåsen  [D6=$d, eiere=$n]"

# ---------- 32. D7 sletter kontoen treigt, godtar eierskap i en annen økt imellom ----------
treigt t32 "$D7" "select public.delete_account()"
SOV=0 treigt t32b "$D7" "select public.accept_share_invite('$INV_D7'::uuid) is not null"
til 'venter_advisory "accept_share_invite"' || feil "32: aksepten venter ikke på brukerlåsen"
vent_ok t32 "32"; vent_feiler t32b "finnes ikke" "32"
d=$(rolle "$W1" "$D7"); n=$(eiere "$W1")
[ "$d" = "ingen" ] && [ "$n" = 1 ] || feil "32: D7 skulle ikke fått noen rad ($d, $n eiere)"
ok "32. kontosletting treig, eierskapsaksept imellom: aksepten venter og avvises  [D7=$d, eiere=$n]"
