-- ============================================================
-- Testsuite for PÅMINNELSENE (seksjon 4f/8g, docs/varsler.md «Påminnelser»):
-- tidsregningen mot en uavhengig fasit, RPC-ene, LWW og gravstein, at
-- serveren planlegger og avlyser forekomster i varselhistorikken og
-- web push-utboksen, at personlige påminnelser på delt innhold er
-- personlige, og at tap av tilgang stopper dem.
-- Kjøres mot en LOKAL PostgreSQL med tests/local-stub.sql +
-- users-and-sharing.sql lastet først. Se run-tests.sh.
--
-- To brukere:
--   A = eier av et område med en mappe som er delt med B
--   B = medlem i mappen, med sine EGNE påminnelser på A sitt innhold
--   C = utenforstående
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
-- Som t_fails, men krever en bestemt SQLSTATE: klienten skiller et ENDELIG nei
-- (22023 ugyldig verdi, P0002 finnes ikke) fra en forbigående feil.
create or replace function public.t_code(name text, cmd text, code text)
returns text language plpgsql as $$
begin
  begin execute cmd; exception when others then
    if sqlstate = code then return 'PASS (' || code || '): ' || name; end if;
    raise exception 'FAIL (fikk %, ventet %): %', sqlstate, code, name; end;
  raise exception 'FAIL (skulle vært blokkert): %', name;
end $$;
grant execute on function public.t_code(text, text, text) to public;
grant execute on function public.t_check(text, boolean) to public;
grant execute on function public.t_fails(text, text) to public;

-- Planlagte påminnelsesrader for én bruker (som superbruker: tabellen er
-- brukerens egen, men testen skal kunne se alt).
create or replace function public.t_rem_rows(p_uid uuid)
returns table (key text, type text, at bigint, name text, path text, snoozed boolean)
language sql as $$
  select key, type, at, name, path, snoozed from public.notifications
   where user_id = p_uid and type like 'remind%' order by at;
$$;

\set A  'aaaa0010-0000-0000-0000-0000000000a1'
\set B  'bbbb0010-0000-0000-0000-0000000000b1'
\set C  'cccc0010-0000-0000-0000-0000000000c1'
\set AU '1c000000-9999-0000-0000-000000000001'
\set AG '2c000000-9999-0000-0000-000000000001'
\set AC '3c000000-9999-0000-0000-000000000001'
\set AI '4c000000-9999-0000-0000-000000000001'
\set AI2 '4c000000-9999-0000-0000-000000000002'
\set AK '5c000000-9999-0000-0000-000000000001'
\set R1 'e0000000-0000-0000-0000-000000000001'
\set R2 'e0000000-0000-0000-0000-000000000002'
\set R3 'e0000000-0000-0000-0000-000000000003'
\set R4 'e0000000-0000-0000-0000-000000000004'
\set R5 'e0000000-0000-0000-0000-000000000005'
\set RB 'e0000000-0000-0000-0000-0000000000b1'
\set RZ 'e0000000-0000-0000-0000-0000000000f1'

-- ---------- 0. Tidsregningen mot fasiten ----------
-- Den SAMME fila kjøres mot reminderInstant() i app.js (tests/reminders.test.js).
\set fx `cat ../tests/reminder-times.json`
select public.t_check('fasit: ' || (c ->> 'why'),
  public.reminder_instant(c ->> 'anchor', c ->> 'value', (c ->> 'offset')::int,
                          c ->> 'clock', (c ->> 'snooze')::bigint, c ->> 'tz')
    is not distinct from
  case when c ->> 'want' is null then null
       else (extract(epoch from (c ->> 'want')::timestamptz) * 1000)::bigint end)
  from jsonb_array_elements((:'fx')::jsonb -> 'cases') c;

-- Veggtider i planens sone, relativt til serverens klokke (Oslo).
select to_char((now() at time zone 'Europe/Oslo') + interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI') as om10,
       to_char((now() at time zone 'Europe/Oslo') + interval '20 minutes', 'YYYY-MM-DD"T"HH24:MI') as om20,
       to_char((now() at time zone 'Europe/Oslo') + interval '2 hours', 'YYYY-MM-DD"T"HH24:MI') as om2t,
       to_char((now() at time zone 'Europe/Oslo') + interval '3 hours', 'YYYY-MM-DD"T"HH24:MI') as om3t,
       to_char((now() at time zone 'Europe/Oslo') - interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI') as for10,
       (extract(epoch from now()) * 1000)::bigint as naa \gset

-- ---------- 1. brukere + delt tre ----------
insert into auth.users (id, email) values
  (:'A', 'paaminn-a@example.com'), (:'B', 'paaminn-b@example.com'), (:'C', 'paaminn-c@example.com')
on conflict (id) do nothing;

reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values (:'AU', :'A', 'Hjem', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, ts, org) values (:'AG', :'A', :'AU', 'Felles', 1, 'a');
insert into public.cards  (id, owner_id, group_id, title, ts, org) values (:'AC', :'A', :'AG', 'Huskeliste', 1, 'a');
insert into public.items  (id, owner_id, card_id, text, ts, org) values (:'AI', :'A', :'AC', 'Bestille tannlege', 1, 'a');
insert into public.items  (id, owner_id, card_id, text, ts, org) values (:'AI2', :'A', :'AC', 'Kjøpe gave', 1, 'a');
select public.notify_claim_tz('Europe/Oslo');
select public.create_share_invite('group', :'AG', 'paaminn-b@example.com') ->> 'id' as inv \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.accept_share_invite(:'inv'::uuid);
select public.notify_claim_tz('Europe/Oslo');

-- ---------- 2. validering ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('ukjent anker avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''snart'')', :'R1', :'AI'));
select public.t_fails('et fast tidspunkt uten klokkeslett avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', ''2026-12-16'')', :'R1', :'AI'));
select public.t_fails('en dato som ikke finnes avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', ''2026-02-30T09:00'')', :'R1', :'AI'));
select public.t_fails('klokkeslett krever hele døgn',
  format('select public.reminder_upsert(%L, ''item'', %L, ''due'', null, 90, ''09:00'')', :'R1', :'AI'));
select public.t_fails('klokkeslettet 24:00 avvises (døgnet har timene 00–23)',
  format('select public.reminder_upsert(%L, ''item'', %L, ''due'', null, null, ''24:00'')', :'R1', :'AI'));
select public.t_fails('et fast tidspunkt kl. 24:00 avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', ''2026-12-16T24:00'')', :'R1', :'AI'));
select public.t_fails('negativ forskyvning avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''due'', null, -5)', :'R1', :'AI'));
select public.t_fails('ukjent tidssone avvises',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', %L, 0, null, null, ''Mars/Olympus'')', :'R1', :'AI', :'om10'));
select public.t_fails('feil type for objektet avvises (et listepunkt er ikke en kategori)',
  format('select public.reminder_upsert(%L, ''category'', %L, ''due'')', :'R1', :'AI'));

reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
select public.t_fails('C kan ikke lage en påminnelse på et objekt hen ikke kan lese',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', %L)', :'R1', :'AI', :'om10'));
select public.t_fails('anon kan ikke kalle RPC-ene', 'set local role anon; select public.reminder_list()');
select public.t_code('et objekt brukeren ikke kan lese er et endelig nei: P0002',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', %L)', :'R1', :'AI', :'om10'), 'P0002');
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_code('en ugyldig verdi er et endelig nei: 22023',
  format('select public.reminder_upsert(%L, ''item'', %L, ''due'', null, -5)', :'R1', :'AI'), '22023');
select public.t_code('… også et ukjent anker',
  format('select public.reminder_upsert(%L, ''item'', %L, ''snart'')', :'R1', :'AI'), '22023');

-- Omplanleggingen velter aldri skrivingen den følger: feiler planleggingen
-- (vranglås, tidsavbrudd), lagres påminnelsen og innholdsendringen likevel, og
-- tikket retter opp. Planleggeren byttes ut med en som feiler, i en transaksjon
-- som rulles tilbake.
reset role;
begin;
create or replace function public.reminder_plan(p_uid uuid default null, p_ids uuid[] default null)
returns integer language plpgsql as $f$ begin raise exception 'test: planleggingen feiler'; end $f$;
select set_config('request.jwt.claim.sub', :'A', true);
set local role authenticated;
select public.t_check('påminnelsen lagres selv om planleggingen feiler',
  public.reminder_upsert(gen_random_uuid(), 'item', :'AI', 'at', :'om10') ->> 'status' = 'ok');
update public.items set text = text || ' (endret)', ts = ts + 1 where id = :'AI';
select public.t_check('… og en innholdsendring på objektet går gjennom',
  (select count(*) = 1 from public.items where id = :'AI' and text like '% (endret)'));
rollback;

-- ---------- 3. et fast tidspunkt planlegges med en gang ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.reminder_upsert(:'R1', 'item', :'AI', 'at', :'om10', 0, null, 1000) as svar \gset
select public.t_check('upsert svarer ok, og at den kommer til å ringe',
  (:'svar'::jsonb ->> 'status') = 'ok'
  and (:'svar'::jsonb -> 'reminder' ->> 'willFire')::boolean
  and (:'svar'::jsonb -> 'reminder' ->> 'nextLocal') = :'om10'
  and (:'svar'::jsonb -> 'reminder' ->> 'zone') = 'Europe/Oslo');
reset role;
select public.t_check('forekomsten ligger i varselhistorikken som en PLANLAGT rad',
  (select count(*) = 1 and bool_and(type = 'remindAt' and at > :naa and not snoozed
                                     and name = 'Bestille tannlege'
                                     and path = 'Hjem › Felles › Huskeliste')
     from public.t_rem_rows(:'A')));

-- Et abonnement → forekomsten havner i web push-utboksen.
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.push_subscribe('https://push.example.com/rem-a', 'BP' || repeat('k', 83) || 'r1',
  repeat('s', 20) || 'r1', '{"remindAt": "Påminnelse"}'::jsonb, 'Europe/Oslo');
reset role;
select public.t_check('… og i web push-utboksen med terskeltiden som forfallstid',
  (select count(*) = 1 and bool_and(d.due_at = n.at)
     from public.push_deliveries d join public.notifications n on n.id = d.notification_id
    where n.user_id = :'A' and n.type = 'remindAt'));
select public.t_check('senderens kropp får etiketten for påminnelser',
  (select s.labels ->> 'remindAt' = 'Påminnelse' from public.push_subscriptions s
    where s.endpoint = 'https://push.example.com/rem-a'));

-- Doc-et: påminnelsesradene står under sin EGEN nøkkel, så en eldre klient
-- (som ikke kjenner typene) aldri får dem i `notifications`.
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('get_my_doc: påminnelsesraden ligger i remind_notifications …',
  (select count(*) = 1 from jsonb_array_elements(public.get_my_doc() -> 'remind_notifications') j
    where j ->> 'type' = 'remindAt'));
select public.t_check('… og ALDRI i notifications',
  not exists (select 1 from jsonb_array_elements(public.get_my_doc() -> 'notifications') j
               where j ->> 'type' like 'remind%'));
select public.t_check('… og påminnelsen selv står i reminders',
  (select count(*) = 1 from jsonb_array_elements(public.get_my_doc() -> 'reminders') j
    where j ->> 'id' = :'R1'));
-- Klienten kan ikke planlegge en påminnelse selv — bare utsette en som har ringt.
select public.t_check('notify_record avviser en planlagt påminnelsesrad fra klienten',
  public.notify_record(jsonb_build_array(jsonb_build_object(
    'key', 'remindAt|item|' || :'AI' || '|x|rfalsk', 'type', 'remindAt',
    'obj_type', 'item', 'obj_id', :'AI', 'at', :naa + 600000))) = 0);
select public.t_check('… men tar imot brukerens «Utsett»-kopi',
  public.notify_record(jsonb_build_array(jsonb_build_object(
    'key', 'remindAt|item|' || :'AI' || '|x|rutsatt|s1', 'type', 'remindAt',
    'obj_type', 'item', 'obj_id', :'AI', 'at', :naa + 600000, 'snoozed', true))) = 1);
reset role;
delete from public.notifications where key like '%|rutsatt|s1';

-- ---------- 4. idempotens og LWW ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('et nytt forsøk med samme id og samme ts endrer ingenting',
  (public.reminder_upsert(:'R1', 'item', :'AI', 'at', :'om10', 0, null, 1000) ->> 'status') = 'stale');
select public.t_check('en ELDRE skriving taper',
  (public.reminder_upsert(:'R1', 'item', :'AI', 'at', :'om20', 0, null, 900) ->> 'status') = 'stale');
reset role;
select public.t_check('… og forekomsten står urørt',
  (select count(*) from public.reminders where id = :'R1' and at_value = :'om10') = 1
  and (select count(*) from public.t_rem_rows(:'A')) = 1);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('en nyere skriving vinner',
  (public.reminder_upsert(:'R1', 'item', :'AI', 'at', :'om20', 0, null, 2000) ->> 'status') = 'ok');
reset role;
select public.t_check('… og den gamle forekomsten er byttet ut med den nye (én rad)',
  (select count(*) = 1 and bool_and(key like '%|r' || :'R1' || '.2000')
     from public.t_rem_rows(:'A')));
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('en påminnelse kan ikke flyttes til et annet objekt',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', %L, 0, null, 3000)', :'R1', :'AI2', :'om20'));

-- ---------- 5. utenfor horisonten: lagret, men ikke planlagt ennå ----------
select public.reminder_upsert(:'R2', 'item', :'AI2', 'at', :'om2t', 0, null, 1000) as svar2 \gset
select public.t_check('to timer fram: willFire, men ingen planlagt rad ennå',
  (:'svar2'::jsonb -> 'reminder' ->> 'willFire')::boolean);
reset role;
select public.t_check('… bare den innenfor horisonten ligger i planen',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R2' || '.%') = 0);

-- ---------- 6. et tidspunkt som har passert ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.reminder_upsert(:'R3', 'item', :'AI2', 'at', :'for10', 0, null, 1000) as svar3 \gset
select public.t_check('et passert tidspunkt lagres, men sier ærlig at det ikke kommer',
  not (:'svar3'::jsonb -> 'reminder' ->> 'willFire')::boolean
  and (:'svar3'::jsonb -> 'reminder' ->> 'reason') = 'past');
select public.reminder_delete(:'R3');

-- ---------- 7. avkrysning avlyser, gjenåpning planlegger igjen ----------
update public.items set done = true, ts = 10, org = 'a' where id = :'AI';
reset role;
select public.t_check('avkrysset listepunkt: den planlagte forekomsten er borte MED EN GANG',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R1' || '.%') = 0);
select public.t_check('… og leveringen i utboksen med den',
  (select count(*) from public.push_deliveries d join public.notifications n on n.id = d.notification_id
    where n.user_id = :'A' and n.key like '%|r' || :'R1' || '.%') = 0);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('reminder_list sier hvorfor: inactive',
  (select j ->> 'reason' from jsonb_array_elements(public.reminder_list('item', :'AI')) j) = 'inactive');
update public.items set done = false, ts = 11, org = 'a' where id = :'AI';
reset role;
select public.t_check('gjenåpnet: planlagt igjen',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R1' || '.%') = 1);

-- ---------- 8. relativt til fristen, og en flyttet frist ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.items set due_at = :'om3t', ts = 12, org = 'a' where id = :'AI2';
-- To timer og femti minutter før en frist om tre timer = om ti minutter.
select public.reminder_upsert(:'R4', 'item', :'AI2', 'due', null, 170, null, 1000) as svar4 \gset
select public.t_check('relativ påminnelse: ankerverdien er fristen, og den ringer om ti minutter',
  (:'svar4'::jsonb -> 'reminder' ->> 'anchorValue') = :'om3t'
  and (:'svar4'::jsonb -> 'reminder' ->> 'nextLocal') = :'om10');
reset role;
select public.t_check('… og ligger i planen som remindDue med fristen som verdi',
  (select count(*) from public.notifications where user_id = :'A' and type = 'remindDue'
     and value = :'om3t' and key like '%|r' || :'R4' || '.%') = 1);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.items set due_at = :'om2t', ts = 13, org = 'a' where id = :'AI2';
reset role;
select public.t_check('fristen flyttet så forekomsten har passert: den gamle er avlyst, ingen ny',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R4' || '.%') = 0);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.items set due_at = :'om3t', ts = 14, org = 'a' where id = :'AI2';
reset role;
select public.t_check('fristen tilbake: planlagt igjen',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R4' || '.%') = 1);

-- Låste tider: listen styrer listepunktet.
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.cards set due_at = :'om2t', lock_times = true, ts = 20, org = 'a' where id = :'AC';
select public.t_check('låst liste: ankeret er LISTENS frist',
  (select j ->> 'anchorValue' from jsonb_array_elements(public.reminder_list('item', :'AI2')) j
    where j ->> 'id' = :'R4') = :'om2t');
update public.cards set lock_times = false, ts = 21, org = 'a' where id = :'AC';

-- ---------- 9. utsettelse ----------
select public.reminder_snooze(:'R2', :naa + 15 * 60000) as svar5 \gset
select public.t_check('utsatt: neste forekomst er utsettelsen',
  (:'svar5'::jsonb -> 'reminder' ->> 'nextAt')::bigint = :naa + 15 * 60000);
reset role;
select public.t_check('… og den ligger i planen nå',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R2' || '.%'
     and at = :naa + 15 * 60000) = 1);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('en utsettelse bakover i tid avvises',
  format('select public.reminder_snooze(%L, %s)', :'R2', :naa - 1000));

-- ---------- 10. personlige påminnelser på delt innhold ----------
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.reminder_upsert(:'RB', 'item', :'AI', 'at', :'om10', 0, null, 1000) ->> 'status' as sb \gset
select public.t_check('B lager sin EGEN påminnelse på A sitt listepunkt', :'sb' = 'ok');
select public.t_check('B ser bare sin egen påminnelse',
  jsonb_array_length(public.reminder_list()) = 1);
select public.t_check('get_my_doc() bærer B sin påminnelse, ikke A sine',
  (select jsonb_array_length(d -> 'reminders') = 1 and d -> 'reminders' -> 0 ->> 'id' = :'RB'
     from (select public.get_my_doc() d) q));
select public.t_fails('B kan ikke slette A sin påminnelse (svarer som om den ikke fantes)',
  format('select 1/0 from public.reminder_delete(%L) r where r ->> ''status'' = ''not_found''', :'R1'));
select public.t_fails('B kan ikke ta over A sin påminnelse-id',
  format('select public.reminder_upsert(%L, ''item'', %L, ''at'', %L, 0, null, 99999)', :'R1', :'AI', :'om10'));
select public.t_fails('tabellen er låst for klienten (ingen direkte lesing)',
  'select * from public.reminders');
select public.t_fails('… og ingen direkte skriving',
  format('insert into public.reminders (id, user_id, obj_type, obj_id, anchor, at_value) values (gen_random_uuid(), %L, ''item'', %L, ''at'', %L)', :'B', :'AI', :'om10'));
select public.t_fails('planleggingen er ikke en RPC', 'select public.reminder_plan(null, null)');
select public.t_fails('tikket er ikke en RPC', 'select public.reminder_tick()');
reset role;
select public.t_check('B sin forekomst ligger i B sin historikk, uten områdets navn hvis B ikke er områdemedlem',
  (select count(*) = 1 and bool_and(path = 'Felles › Huskeliste') from public.t_rem_rows(:'B')));
select public.t_check('A sin historikk har ingen av B sine rader',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'RB' || '.%') = 0);

-- Planleggingen holder seg til dem den er bedt om. Med p_uid = A røres ikke
-- B: en planlagt rad som er borte hos B, legges ikke tilbake. Og med p_ids
-- leses bare varslene til den som eier påminnelsen, også når en annens nøkkel
-- bærer den samme id-en.
begin;
delete from public.notifications where user_id = :'B' and key like '%|r' || :'RB' || '.%';
select public.reminder_plan(:'A');
select public.t_check('planlegging for A legger ikke tilbake B sin rad',
  not exists (select 1 from public.t_rem_rows(:'B') where key like '%|r' || :'RB' || '.%'));
select public.reminder_plan(:'B');
select public.t_check('… men planlegging for B gjør det',
  (select count(*) from public.t_rem_rows(:'B') where key like '%|r' || :'RB' || '.%') = 1);
select public.reminder_plan(:'A');
select public.t_check('… og den neste planleggingen for A lar B sin rad stå',
  (select count(*) from public.t_rem_rows(:'B') where key like '%|r' || :'RB' || '.%') = 1);
insert into public.notifications (user_id, key, type, obj_type, obj_id, name, path, value, at, snoozed)
select user_id, 'fremmed|r' || :'R1' || '.1', type, obj_type, obj_id, name, path, value, at, false
  from public.notifications where user_id = :'B' and key like '%|r' || :'RB' || '.%';
select public.reminder_plan(null, array[:'R1']::uuid[]);
select public.t_check('… og A sin påminnelse rydder ikke i B sine varsler',
  (select count(*) from public.t_rem_rows(:'B') where key = 'fremmed|r' || :'R1' || '.1') = 1);
rollback;

-- Tap av tilgang MELLOM planleggingen og forfallet: B har web push, og
-- forekomsten er allerede forfalt (planlagt 12:00, forfall 12:01, delingen
-- trekkes 12:00:30) — tikket rekker ikke å avlyse en rad som har forfalt.
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.push_subscribe('https://push.example.com/rem-b', 'BP' || repeat('k', 83) || 'rb',
  repeat('s', 20) || 'rb', '{"remindAt": "Påminnelse"}'::jsonb, 'Europe/Oslo');
reset role;
update public.notifications set at = :naa - 1000
 where user_id = :'B' and key like '%|r' || :'RB' || '.%';
update public.push_deliveries d set due_at = :naa - 1000
  from public.notifications n
 where n.id = d.notification_id and n.user_id = :'B' and n.key like '%|r' || :'RB' || '.%';
select public.t_check('(B har en forfalt levering som venter)',
  (select count(*) = 1 from public.push_deliveries d join public.notifications n on n.id = d.notification_id
    where n.user_id = :'B' and d.status = 'pending'));

-- Tap av tilgang: A trekker delingen; tikket stopper B sin påminnelse.
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.revoke_share('group', :'AG', :'B');
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select public.t_check('senderen leverer ikke en forfalt påminnelse når tilgangen er borte',
  not exists (select 1 from jsonb_array_elements(public.push_claim(50, 0)) x
               where (x ->> 'endpoint') = 'https://push.example.com/rem-b'));
select set_config('request.jwt.claims', '', false);
select public.t_check('… leveringen er avsluttet som no_access, historikken står',
  (select count(*) = 1 and bool_and(d.status = 'failed' and d.error = 'no_access')
     from public.push_deliveries d join public.notifications n on n.id = d.notification_id
    where n.user_id = :'B')
  and (select count(*) = 1 from public.t_rem_rows(:'B')));
delete from public.notifications where user_id = :'B' and key like '%|r' || :'RB' || '.%';
delete from public.push_subscriptions where endpoint = 'https://push.example.com/rem-b';
select public.reminder_tick();
select public.t_check('B mistet tilgangen: forekomsten er avlyst',
  (select count(*) from public.t_rem_rows(:'B') where at > :naa) = 0);
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_check('… og reminder_list sier no_access uten å røpe navnet',
  (select j ->> 'reason' = 'no_access' and j ->> 'name' is null
     from jsonb_array_elements(public.reminder_list()) j));
reset role;

-- ---------- 10b. planens sone byttes innenfor horisonten ----------
-- Samme veggtid, ny sone → nytt øyeblikk med SAMME nøkkel. Raden og den
-- ventende leveringen skal flyttes, ikke ringe på det gamle tidspunktet.
insert into public.notification_prefs (user_id, tz, tz_at) values (:'A', 'Asia/Kathmandu', 0)
on conflict (user_id) do update set tz = excluded.tz;
select to_char((now() at time zone 'Asia/Kathmandu') + interval '10 minutes', 'YYYY-MM-DD"T"HH24:MI') as ktm \gset
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.reminder_upsert(:'RZ', 'item', :'AI2', 'at', :'ktm', 0, null, 1000) ->> 'status' as sz \gset
reset role;
select at as for_bytte from public.t_rem_rows(:'A') where key like '%|r' || :'RZ' || '.%' \gset
update public.notification_prefs set tz = 'Asia/Kolkata' where user_id = :'A';
select public.reminder_tick();
select public.t_check('sonebytte innenfor horisonten: raden er flyttet 15 minutter (Kathmandu +05:45 → Kolkata +05:30)',
  (select count(*) = 1 and bool_and(at - :for_bytte = 15 * 60000)
     from public.t_rem_rows(:'A') where key like '%|r' || :'RZ' || '.%'));
select public.t_check('… og den ventende leveringen med den',
  (select count(*) >= 1 and bool_and(d.due_at = n.at)
     from public.push_deliveries d join public.notifications n on n.id = d.notification_id
    where n.key like '%|r' || :'RZ' || '.%'));
update public.notification_prefs set tz = null where user_id = :'A';
delete from public.reminders where id = :'RZ';
delete from public.notifications where key like '%|r' || :'RZ' || '.%';

-- ---------- 11. sletting ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('sletting svarer ok', (public.reminder_delete(:'R1') ->> 'status') = 'ok');
select public.t_check('… også andre gang (idempotent)', (public.reminder_delete(:'R1') ->> 'status') = 'ok');
select public.t_check('en forsinket skriving gjenoppliver ikke en slettet påminnelse',
  (public.reminder_upsert(:'R1', 'item', :'AI', 'at', :'om10', 0, null, 999999) ->> 'status') = 'deleted');
reset role;
select public.t_check('den slettede påminnelsens forekomst er avlyst',
  (select count(*) from public.t_rem_rows(:'A') where key like '%|r' || :'R1' || '.%') = 0);

-- ---------- 12. historikk røres aldri ----------
insert into public.notifications (user_id, key, type, obj_type, obj_id, name, path, value, at)
values (:'A', 'remindAt|item|' || :'AI' || '|x|r' || :'R5' || '.1', 'remindAt', 'item', :'AI', 'Gammel', '', 'x', :naa - 60000);
select public.reminder_tick();
select public.t_check('en forekomst som har ringt (historikk) blir stående',
  (select count(*) from public.notifications where user_id = :'A' and name = 'Gammel') = 1);

-- ---------- 13. papirkurv, sletting for godt og kontosletting ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.cards set trashed = true, ts = 30, org = 'a' where id = :'AC';
reset role;
select public.t_check('listen i papirkurven: forekomstene er avlyst',
  (select count(*) from public.t_rem_rows(:'A') where at > :naa) = 0);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.cards set trashed = false, ts = 31, org = 'a' where id = :'AC';
reset role;
select public.t_check('gjenopprettet: planlagt igjen',
  (select count(*) from public.t_rem_rows(:'A') where at > :naa) >= 1);
delete from public.items where id = :'AI2';
select public.reminder_tick();
select public.t_check('objektet slettet for godt: påminnelsene får gravstein',
  (select count(*) from public.reminders where obj_id = :'AI2' and deleted_at is null) = 0);

select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('leveringsstatus: én nettleser med web push, ingen Android, sonen',
  (select s ->> 'webPush' = '1' and s ->> 'androidApps' = '0' and (s ->> 'closedDelivery')::boolean
          and s ->> 'zone' = 'Europe/Oslo'
     from (select public.reminder_delivery_status() s) q));
reset role;
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_check('B har ingen kanal som leverer mens appen er lukket',
  not (public.reminder_delivery_status() ->> 'closedDelivery')::boolean);
select public.delete_account();
reset role;
select public.t_check('B sine påminnelser er borte med kontoen',
  (select count(*) from public.reminders where user_id = :'B') = 0);

\echo '✅ test-reminders.sql: alle sjekker grønne'
