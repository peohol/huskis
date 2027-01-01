-- ============================================================
-- Testsuite for BAKGRUNNSHENTINGEN PÅ ANDROID (seksjon 8h,
-- docs/varsler.md «Android henter påminnelser mens appen er lukket»).
-- Kjøres mot en LOKAL PostgreSQL med tests/local-stub.sql +
-- users-and-sharing.sql lastet først (run-tests.sh).
--
-- Det som må være vanntett, siden en hentenøkkel er en NY måte å lese data på:
--   * bare en innlogget app med varsler PÅ får en nøkkel, bundet til økten;
--   * nøkkelen leser bare brukerens EGNE kommende påminnelser, og bare på
--     objekter brukeren fortsatt kan lese;
--   * serveren lagrer aldri selve nøkkelen;
--   * utlogging (økten slettes), «slå av varsler», fjern-avslåing, en ny
--     utstedelse og kontosletting gjør den død — og en død nøkkel sier bare
--     «revoked», aldri hvem den tilhørte;
--   * en økt som har utløpt (not_after) teller som borte;
--   * forekomsten regnes i TELEFONENS sone, slik appen regner sine alarmer;
--   * nøkkelen gir ingen annen tilgang (anon når ingen andre RPC-er).
-- ============================================================

\set ON_ERROR_STOP on
reset role;

create or replace function public.t_check(name text, cond boolean)
returns text language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL: %', name; end if;
  return 'PASS: ' || name;
end $$;
create or replace function public.t_fails(name text, cmd text)
returns text language plpgsql as $$
begin
  begin execute cmd; exception when others then
    return 'PASS (blokkert): ' || name || ' — ' || sqlerrm; end;
  raise exception 'FAIL (skulle vært blokkert): %', name;
end $$;
grant execute on function public.t_check(text, boolean) to public;
grant execute on function public.t_fails(text, text) to public;
-- Den låste tabellen leses gjennom en luke som bare finnes i testen.
create or replace function public.t_fetchrow(p_uid uuid)
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(to_jsonb(n), 'null'::jsonb) from public.native_notif_devices n
   where n.user_id = p_uid and n.device_id = 'tlf-1' and n.origin = 'https://localhost';
$$;
grant execute on function public.t_fetchrow(uuid) to public;
-- Glem strupingen mellom to hentinger (minuttet), så testen slipper å vente.
create or replace function public.t_unthrottle(p_uid uuid)
returns void language sql security definer set search_path = public as $$
  update public.native_notif_devices set fetch_seen_at = fetch_seen_at - 120000
   where user_id = p_uid and fetch_seen_at is not null;
$$;
grant execute on function public.t_unthrottle(uuid) to public;

\set A  'aaaa0020-0000-0000-0000-0000000000a1'
\set B  'bbbb0020-0000-0000-0000-0000000000b1'
\set SA 'aaaa0020-5e55-0000-0000-0000000000a1'
\set SB 'bbbb0020-5e55-0000-0000-0000000000b1'
\set AU '1c000000-8888-0000-0000-000000000001'
\set AG '2c000000-8888-0000-0000-000000000001'
\set AC '3c000000-8888-0000-0000-000000000001'
\set AI '4c000000-8888-0000-0000-000000000001'
\set AI2 '4c000000-8888-0000-0000-000000000002'
\set R1 'e1000000-0000-0000-0000-000000000001'
\set R2 'e1000000-0000-0000-0000-000000000002'
\set R3 'e1000000-0000-0000-0000-000000000003'
\set RB 'e1000000-0000-0000-0000-0000000000b1'

select to_char((now() at time zone 'Europe/Oslo') + interval '2 hours', 'YYYY-MM-DD"T"HH24:MI') as om2t,
       to_char((now() at time zone 'Europe/Oslo') + interval '3 days', 'YYYY-MM-DD"T"HH24:MI') as om3d,
       to_char((now() at time zone 'Europe/Oslo') - interval '1 hour', 'YYYY-MM-DD"T"HH24:MI') as for1t \gset

-- ---------- 0. brukere, økter, innhold og påminnelser ----------
insert into auth.users (id, email) values
  (:'A', 'hent-a@example.com'), (:'B', 'hent-b@example.com') on conflict (id) do nothing;
insert into auth.sessions (id, user_id) values (:'SA', :'A'), (:'SB', :'B') on conflict (id) do nothing;

reset role;
select set_config('request.jwt.claim.sub', :'A', false);
select set_config('request.jwt.claim.session_id', :'SA', false);
set role authenticated;
select public.notify_claim_tz('Europe/Oslo');
insert into public.universes (id, owner_id, name, ts, org) values (:'AU', :'A', 'Hjem', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, ts, org) values (:'AG', :'A', :'AU', 'Felles', 1, 'a');
insert into public.cards  (id, owner_id, group_id, title, ts, org) values (:'AC', :'A', :'AG', 'Huskeliste', 1, 'a');
insert into public.items  (id, owner_id, card_id, text, due_at, ts, org)
  values (:'AI', :'A', :'AC', 'Ringe tannlegen', :'om3d', 1, 'a'),
         (:'AI2', :'A', :'AC', 'Kjøpe gave', null, 1, 'a');
select public.t_check('A lager en påminnelse et fast tidspunkt',
  public.reminder_upsert(:'R1', 'item', :'AI2', 'at', :'om2t') ->> 'status' = 'ok');
select public.t_check('… og én før fristen',
  public.reminder_upsert(:'R2', 'item', :'AI', 'due', null, 60) ->> 'status' = 'ok');

-- ---------- 1. utstedelse ----------
select public.t_check('uten varsler på: ingen nøkkel',
  public.native_fetch_key('tlf-1', 'https://localhost') ->> 'reason' = 'inactive');
select public.native_notif_touch(true, 'Huskis', 'Android', 'https://localhost', 'tlf-1', true);
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k1 \gset
select public.t_check('med varsler på: en nøkkel på 43 tegn (256 bit)', length(:'k1') = 43);
reset role;
select public.t_check('serveren lagrer bare hashen, aldri nøkkelen',
  (select r ->> 'fetch_hash' = encode(sha256(convert_to(:'k1', 'UTF8')), 'hex')
          and position(:'k1' in r::text) = 0
          and r ->> 'fetch_session' = :'SA'
     from public.t_fetchrow(:'A') r));

-- En økt uten claimet kan ikke binde nøkkelen til noe.
select set_config('request.jwt.claim.session_id', '', false);
set role authenticated;
select public.t_check('uten økt-claim: ingen nøkkel',
  public.native_fetch_key('tlf-1', 'https://localhost') ->> 'reason' = 'no_session');
reset role;
select set_config('request.jwt.claim.session_id', :'SA', false);

-- ---------- 2. hentingen (uten økt: anon) ----------
set role anon;
select public.native_fetch(:'k1') as h1 \gset
reset role;
select public.t_check('anon henter med nøkkelen: ok',
  (:'h1')::jsonb ->> 'ok' = 'true');
select public.t_check('… begge påminnelsene, med forekomst og serverens nøkkelform',
  (select count(*) = 2 and bool_and(x ->> 'key' like 'remind%|r' || (x ->> 'rid') || '.%')
     from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x));
select public.t_check('… og nøklene er DE SAMME som serverens planlegging bruker',
  (select bool_and(x ->> 'key' = (select (e).key from (
            select public.reminder_eval(r, ((:'h1')::jsonb ->> 'now')::bigint) e
              from public.reminders r where r.id = (x ->> 'rid')::uuid) q))
     from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x));
select public.t_check('… hver med serverens versjon (ts) av påminnelsen',
  (select bool_and((x ->> 'ts')::bigint = (select r.ts from public.reminders r where r.id = (x ->> 'rid')::uuid))
     from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x));
select public.t_check('… med navnet, men uten sti eller andre brukeres data',
  (select bool_and(x ? 'name' and not x ? 'path' and not x ? 'user_id')
     from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x));
set role anon;
select public.t_check('en ny henting innen et minutt strupes',
  public.native_fetch(:'k1') ->> 'reason' = 'throttled');
select public.t_check('en ukjent nøkkel: bare «revoked»',
  public.native_fetch(repeat('x', 43)) = '{"ok": false, "reason": "revoked"}'::jsonb);
select public.t_check('en for kort nøkkel: det samme', public.native_fetch('kort') ->> 'reason' = 'revoked');
select public.t_fails('nøkkelen gir ingen annen vei inn: anon når ikke get_my_doc', 'select public.get_my_doc()');
select public.t_fails('… og ikke utstedelsen', 'select public.native_fetch_key(''tlf-1'', ''https://localhost'')');
select public.t_fails('… og ikke hjelpefunksjonen', 'select public.native_fetch_hash(''x'')');
select public.t_fails('… og ikke tabellen', 'select * from public.native_notif_devices');
reset role;
select public.t_check('hentingen er notert (beviset på at jobben går)',
  (select (r ->> 'fetch_seen_at')::bigint > 0 from public.t_fetchrow(:'A') r));

-- ---------- 2b. telefonens sone ----------
-- Appen regner påminnelsens veggtid i telefonens lokale tid; jobben må få
-- SAMME tidspunkt, ellers blir det to ulike alarmer for én påminnelse.
reset role;
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.reminder_upsert(:'R3', 'item', :'AI2', 'at', :'for1t');
reset role;
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1', 'America/New_York') as hny \gset
reset role;
select public.t_check('telefon i New York: kl. HH:MM betyr kl. HH:MM i New York',
  (select (x ->> 'at')::bigint = (extract(epoch from (:'om2t'::timestamp at time zone 'America/New_York')) * 1000)::bigint
     from jsonb_array_elements((:'hny')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_check('… med den samme nøkkelen som i planens sone',
  (select x ->> 'key' from jsonb_array_elements((:'hny')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1')
  = (select x ->> 'key' from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_check('forbi i Oslo, men framtid i New York: den ringer der telefonen er',
  (select (x ->> 'at')::bigint = (extract(epoch from (:'for1t'::timestamp at time zone 'America/New_York')) * 1000)::bigint
     from jsonb_array_elements((:'hny')::jsonb -> 'reminders') x where x ->> 'rid' = :'R3'));
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1', 'Asia/Tokyo') as htk \gset
reset role;
select public.t_check('telefon i Tokyo: kl. HH:MM der er allerede forbi — bare rid',
  (select x - 'ts' = jsonb_build_object('rid', :'R1')
     from jsonb_array_elements((:'htk')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1', 'GMT+02:00') as hgmt \gset
reset role;
select public.t_check('«GMT+02:00» (POSIX-fortegn i Postgres): planens sone',
  (select x -> 'at' from jsonb_array_elements((:'hgmt')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1')
  = (select x -> 'at' from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1', 'UTC') as hutc \gset
reset role;
select public.t_check('telefon i UTC: kl. HH:MM i UTC, ikke i planens sone',
  (select (x ->> 'at')::bigint = (extract(epoch from (:'om2t'::timestamp at time zone 'UTC')) * 1000)::bigint
     from jsonb_array_elements((:'hutc')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1', 'Mars/Olympus') as hug \gset
reset role;
select public.t_check('ukjent sone: planens sone, som uten sone',
  (select x -> 'at' from jsonb_array_elements((:'hug')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1')
  = (select x -> 'at' from jsonb_array_elements((:'h1')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1')
  and (select x - 'ts' = jsonb_build_object('rid', :'R3')
         from jsonb_array_elements((:'hug')::jsonb -> 'reminders') x where x ->> 'rid' = :'R3'));
set role authenticated;
select set_config('request.jwt.claim.sub', :'A', false);
select public.reminder_delete(:'R3');
reset role;

-- ---------- 3. det som ikke skal ringe, har ingen forekomst ----------
reset role;
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
update public.items set done = true, ts = ts + 1 where id = :'AI2';
reset role;
select public.t_unthrottle(:'A');
set role anon;
select public.native_fetch(:'k1') as h2 \gset
reset role;
select public.t_check('avkrysset: påminnelsen er levende (rid), men uten forekomst',
  (select x - 'ts' = jsonb_build_object('rid', :'R1')
     from jsonb_array_elements((:'h2')::jsonb -> 'reminders') x where x ->> 'rid' = :'R1'));
select public.t_check('… og den andre ringer fortsatt',
  (select x ->> 'key' is not null
     from jsonb_array_elements((:'h2')::jsonb -> 'reminders') x where x ->> 'rid' = :'R2'));

-- B har sin egen påminnelse; A sin nøkkel skal aldri se den.
reset role;
select set_config('request.jwt.claim.sub', :'B', false);
select set_config('request.jwt.claim.session_id', :'SB', false);
set role authenticated;
insert into public.universes (id, owner_id, name, ts, org)
  values ('1c000000-8888-0000-0000-0000000000b1', :'B', 'B sitt', 1, 'b');
insert into public.groups (id, owner_id, universe_id, name, ts, org)
  values ('2c000000-8888-0000-0000-0000000000b1', :'B', '1c000000-8888-0000-0000-0000000000b1', 'B', 1, 'b');
insert into public.cards (id, owner_id, group_id, title, ts, org)
  values ('3c000000-8888-0000-0000-0000000000b1', :'B', '2c000000-8888-0000-0000-0000000000b1', 'B', 1, 'b');
select public.reminder_upsert(:'RB', 'card', '3c000000-8888-0000-0000-0000000000b1', 'at', :'om2t');
reset role;
select public.t_unthrottle(:'A');
set role anon;
select public.t_check('A sin nøkkel ser aldri B sine påminnelser',
  (select not bool_or(x ->> 'rid' = :'RB')
     from jsonb_array_elements(public.native_fetch(:'k1') -> 'reminders') x));
reset role;

-- ---------- 4. en ny utstedelse erstatter den forrige ----------
select set_config('request.jwt.claim.sub', :'A', false);
select set_config('request.jwt.claim.session_id', :'SA', false);
set role authenticated;
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k2 \gset
reset role;
-- Strupingen følger enheten, ikke nøkkelen: en fornyelse nuller den ikke.
select public.t_unthrottle(:'A');
set role anon;
select public.t_check('ny nøkkel: den gamle er død', public.native_fetch(:'k1') ->> 'reason' = 'revoked');
select public.t_check('… og den nye virker', public.native_fetch(:'k2') ->> 'ok' = 'true');
reset role;

-- ---------- 5. alt som skal drepe den, gjør det ----------
-- 5a. «Slå av varsler» her (statusrunden melder av).
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.native_notif_touch(false, 'Huskis', 'Android', 'https://localhost', 'tlf-1', true);
reset role;
select public.t_check('varsler slått av: hashen er borte i samme skriving (uten at noen henter)',
  (select r ->> 'fetch_hash' is null and r ->> 'fetch_session' is null from public.t_fetchrow(:'A') r));
-- Slå PÅ igjen uten en henting imellom: den gamle nøkkelen skal ikke våkne.
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.native_notif_touch(true, 'Huskis', 'Android', 'https://localhost', 'tlf-1', true);
reset role; select public.t_unthrottle(:'A'); set role anon;
select public.t_check('… og forblir død når varslene slås på igjen (ny nøkkel må utstedes)',
  public.native_fetch(:'k2') ->> 'reason' = 'revoked');
reset role;
-- 5b. Fjern-avslått fra en annen enhet.
set role authenticated;
select public.native_notif_touch(true, 'Huskis', 'Android', 'https://localhost', 'tlf-1', true);
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k3 \gset
select public.native_notif_revoke((public.t_fetchrow(:'A') ->> 'id')::uuid);
reset role;
select public.t_check('fjern-avslått: hashen er borte i samme skriving',
  (select r ->> 'fetch_hash' is null from public.t_fetchrow(:'A') r));
set role anon;
select public.t_check('fjern-avslått: nøkkelen er død', public.native_fetch(:'k3') ->> 'reason' = 'revoked');
reset role;
-- 5c. Utlogging: økten forsvinner.
set role authenticated;
select public.native_notif_touch(true, 'Huskis', 'Android', 'https://localhost', 'tlf-1', true);
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k4 \gset
reset role; set role anon;
select public.t_check('før utlogging virker den', public.native_fetch(:'k4') ->> 'ok' = 'true');
reset role;
delete from auth.sessions where id = :'SA';
select public.t_unthrottle(:'A');
set role anon;
select public.t_check('utlogget (økten er borte): nøkkelen er død', public.native_fetch(:'k4') ->> 'reason' = 'revoked');
reset role;
select public.t_check('… og hashen er fjernet', (select r ->> 'fetch_hash' is null from public.t_fetchrow(:'A') r));

-- ---------- 6. leveringsstatusen er ærlig ----------
insert into auth.sessions (id, user_id) values (:'SA', :'A') on conflict (id) do nothing;
insert into public.device_sessions (session_id, user_id, device_id, origin)
  values (:'SA', :'A', 'tlf-1', 'https://localhost') on conflict (session_id) do nothing;
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.t_check('uten en nøkkel som har hentet: ingen levering mens appen er lukket',
  (public.reminder_delivery_status() ->> 'androidBackground')::int = 0
  and public.reminder_delivery_status() ->> 'closedDelivery' = 'false');
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k5 \gset
reset role; set role anon;
select public.native_fetch(:'k5') ->> 'ok';
reset role; set role authenticated;
select public.t_check('når jobben har hentet: androidBackground teller, og closedDelivery er sann',
  (public.reminder_delivery_status() ->> 'androidBackground')::int = 1
  and public.reminder_delivery_status() ->> 'closedDelivery' = 'true');
reset role;

-- ---------- 6a. en nøkkel har en øvre alder ----------
update public.native_notif_devices set fetch_at = fetch_at - 31::bigint * 86400000
 where user_id = :'A' and fetch_hash is not null;
select public.t_unthrottle(:'A');
set role anon;
select public.t_check('eldre enn 30 dager: nøkkelen er død', public.native_fetch(:'k5') ->> 'reason' = 'revoked');
reset role;
select set_config('request.jwt.claim.sub', :'A', false);
select set_config('request.jwt.claim.session_id', :'SA', false);
set role authenticated;
select public.native_fetch_key('tlf-1', 'https://localhost') ->> 'key' as k5 \gset
reset role;
select public.t_check('en fornyelse beholder beviset på at jobben går (androidBackground faller ikke)',
  (select (r ->> 'fetch_seen_at')::bigint > 0 from public.t_fetchrow(:'A') r));

-- ---------- 6b. en utløpt økt teller som borte ----------
-- Supabase rydder utløpte økter i etterkant; til da står raden med not_after
-- i fortiden. Nøkkelen skal dø med en gang økten har utløpt.
update auth.sessions set not_after = now() - interval '1 minute' where id = :'SA';
select public.t_unthrottle(:'A');
set role anon;
select public.t_check('økten har utløpt: nøkkelen er død', public.native_fetch(:'k5') ->> 'reason' = 'revoked');
reset role;

-- ---------- 7. kontosletting ----------
delete from auth.users where id = :'A';
set role anon;
select public.t_check('kontoen slettet: nøkkelen er død', public.native_fetch(:'k5') ->> 'reason' = 'revoked');
reset role;

drop function public.t_fetchrow(uuid);
drop function public.t_unthrottle(uuid);
