-- ============================================================
-- Testsuite for FAVORITTENE (docs/favoritter.md): `public.favorites`.
-- Kjøres mot en LOKAL PostgreSQL med tests/local-stub.sql +
-- users-and-sharing.sql lastet først (IKKE mot Supabase). Se run-tests.sh.
--
-- Det som må bevises her, og som mock-backenden ikke kan bevise:
--   * bare de ni typene kan merkes, og bare det brukeren kan LESE;
--   * en favoritt er helt privat og endrer aldri objektet;
--   * av/på og rekkefølge er hvert sitt register (ingen gjenoppliving);
--   * tapt tilgang — også lenger opp i treet — slår favoritten av for godt.
-- Samtidigheten bevises i test-favorites-race.sh.
--
-- A = eier alt · B = medlem · C = utenforstående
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
create or replace function public.t_fails_with(name text, code text, cmd text)
returns text language plpgsql as $$
begin
  begin execute cmd; exception when others then
    if sqlstate is distinct from code then
      raise exception 'FAIL (feil SQLSTATE for %): fikk % (%), ventet %', name, sqlstate, sqlerrm, code;
    end if;
    return 'PASS (blokkert med ' || code || '): ' || name;
  end;
  raise exception 'FAIL (skulle vært blokkert): %', name;
end $$;
grant execute on function public.t_check(text, boolean) to public;
grant execute on function public.t_fails(text, text) to public;
grant execute on function public.t_fails_with(text, text, text) to public;

\set A  'fa0a1111-0000-0000-0000-00000000aa11'
\set B  'fa0b2222-0000-0000-0000-00000000bb22'
\set C  'fa0c3333-0000-0000-0000-00000000cc33'
\set U  'fa000000-0000-0000-0000-000000000001'
\set U2 'fa000000-0000-0000-0000-000000000002'
\set G  'fa000000-0000-0000-0000-000000000003'
\set GK 'fa000000-0000-0000-0000-000000000004'
\set K  'fa000000-0000-0000-0000-000000000005'
\set I  'fa000000-0000-0000-0000-000000000006'
\set P  'fa000000-0000-0000-0000-000000000007'
\set P2 'fa000000-0000-0000-0000-000000000008'
\set F  'fa000000-0000-0000-0000-000000000009'
\set N  'fa000000-0000-0000-0000-00000000000a'
\set RP 'fa000000-0000-0000-0000-00000000000b'
\set RF 'fa000000-0000-0000-0000-00000000000c'
\set RN 'fa000000-0000-0000-0000-00000000000d'
\set G2 'fa000000-0000-0000-0000-00000000000e'
\set K2 'fa000000-0000-0000-0000-00000000000f'

-- Hjelpere: merk/slå av som klienten gjør det (upsert), og les tilstanden forbi RLS.
create or replace function public.t_fav(p_type text, p_id uuid, p_active boolean, p_ts bigint,
                                        p_pos double precision default 0, p_org text default 'k')
returns void language plpgsql as $$
declare kol text := case p_type when 'noteProject' then 'note_project_id' when 'noteFolder' then 'note_folder_id'
                                else p_type || '_id' end;
begin
  execute format('insert into public.favorites as f (user_id, id, %1$I, active, ts, org, pos, pos_ts, pos_org)
    values (current_setting(''request.jwt.claim.sub'')::uuid, $1, $2, $3, $4, $6, $5, $4, $6)
    on conflict (user_id, id) do update set active = excluded.active, ts = excluded.ts, org = excluded.org,
      pos = excluded.pos, pos_ts = excluded.pos_ts, pos_org = excluded.pos_org', kol)
    using p_type || ':' || p_id, p_id, p_active, p_ts, p_pos, p_org;
end $$;
create or replace function public.t_on(p_user uuid, p_id uuid)
returns boolean language sql security definer as $$
  select active from public.favorites where user_id = p_user and split_part(id, ':', 2) = p_id::text;
$$;
grant execute on function public.t_fav(text, uuid, boolean, bigint, double precision, text) to public;
grant execute on function public.t_on(uuid, uuid) to public;

insert into auth.users (id, email) values
  (:'A', 'fav-a@example.com'), (:'B', 'fav-b@example.com'), (:'C', 'fav-c@example.com')
on conflict (id) do nothing;

reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values (:'U', :'A', 'Område', 1, 'a'), (:'U2', :'A', 'Privat', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, is_cat, ts, org) values
  (:'G', :'A', :'U', 'Mappe', false, 1, 'a'), (:'GK', :'A', :'U', 'Mappekategori', true, 1, 'a'),
  (:'G2', :'A', :'U2', 'Privat mappe', false, 1, 'a');
insert into public.cards (id, owner_id, group_id, title, ts, org) values
  (:'K', :'A', :'G', 'Liste', 1, 'a'), (:'K2', :'A', :'G', 'Liste 2', 1, 'a');
insert into public.items (id, owner_id, card_id, text, ts, org) values (:'I', :'A', :'K', 'Punkt', 1, 'a');
insert into public.note_projects (id, owner_id, name, kind, ts, org) values
  (:'P', :'A', 'Bokhylle', 'note', 1, 'a'), (:'P2', :'A', 'Privat hylle', 'note', 1, 'a'),
  (:'RP', :'A', 'Kokebok', 'recipe', 1, 'a');
insert into public.note_folders (id, owner_id, project_id, name, ts, org) values
  (:'F', :'A', :'P', 'Notatbok', 1, 'a'), (:'RF', :'A', :'RP', 'Kapittel', 1, 'a');
insert into public.notes (id, owner_id, project_id, folder_id, title, ts, org) values
  (:'N', :'A', :'P', :'F', 'Notat', 1, 'a'), (:'RN', :'A', :'RP', :'RF', 'Oppskrift', 1, 'a');

-- ---------- 1. Alle ni typene, og bare dem ----------
create temp table for_merking as select
  (select row(ts, updated_at, owner_id)::text from public.cards where id = :'K') as k,
  (select row(ts, updated_at, owner_id)::text from public.notes where id = :'N') as n;
select public.t_fav(t, i::uuid, true, 10, p) from (values
  ('universe', :'U', 1), ('group', :'G', 2), ('card', :'K', 3), ('noteProject', :'P', 4), ('noteFolder', :'F', 5),
  ('note', :'N', 6), ('noteProject', :'RP', 7), ('noteFolder', :'RF', 8), ('note', :'RN', 9)) v(t, i, p);
select public.t_check('alle ni typene kan merkes', (select count(*) from public.favorites where active) = 9);
select public.t_check('get_my_doc() leverer dem', jsonb_array_length(public.get_my_doc() -> 'favorites') = 9);
select public.t_check('å merke endrer ikke objektet', (select k from for_merking) =
    (select row(ts, updated_at, owner_id)::text from public.cards where id = :'K')
  and (select n from for_merking) = (select row(ts, updated_at, owner_id)::text from public.notes where id = :'N'));
select public.t_fails_with('en mappekategori kan ikke merkes', '42501',
  format('select public.t_fav(''group'', %L, true, 1)', :'GK'));
select public.t_fails_with('et listepunkt kan ikke gi seg ut for å være en liste', '42501',
  format('select public.t_fav(''card'', %L, true, 1)', :'I'));
select public.t_fails('det finnes ingen kolonne for listepunkter',
  format('select public.t_fav(''item'', %L, true, 1)', :'I'));
select public.t_fails_with('id-en må stemme med målet', '23514',
  format('insert into public.favorites (user_id, id, card_id) values (%L, %L, %L)', :'A', 'card:' || :'G', :'K'));
select public.t_fails_with('nøyaktig ett mål', '23514',
  format('insert into public.favorites (user_id, id, card_id, group_id) values (%L, %L, %L, %L)', :'A', 'card:' || :'K2', :'K2', :'G'));
select public.t_fails_with('en ukjent id avvises som «ikke tilgjengelig»', '42501',
  'select public.t_fav(''card'', gen_random_uuid(), true, 1)');

-- ---------- 2. Unikhet og registrene ----------
select public.t_fav('card', :'K', true, 11, 3);
select public.t_check('å merke to ganger gir ikke to rader',
  (select count(*) from public.favorites where card_id = :'K') = 1);
select public.t_fails('en ren dublett avvises', format(
  'insert into public.favorites (user_id, id, card_id) values (%L, %L, %L)', :'A', 'card:' || :'K', :'K'));
update public.favorites set active = false, ts = 20, org = 'a' where card_id = :'K';
select public.t_fav('card', :'K', true, 15, 3);
select public.t_check('en eldre enhet gjenoppliver ikke en fjernet favoritt', not public.t_on(:'A', :'K'));
update public.favorites set pos = 99, pos_ts = 30, pos_org = 'a', active = true, ts = 12 where card_id = :'K';
select public.t_check('en sortering slår ikke på en fjernet favoritt', not public.t_on(:'A', :'K')
  and (select pos from public.favorites where card_id = :'K') = 99);
update public.favorites set active = true, ts = 21, org = 'a', pos = 1, pos_ts = 5 where card_id = :'K';
select public.t_check('angring slår på igjen, og beholder den nyeste plassen', public.t_on(:'A', :'K')
  and (select pos from public.favorites where card_id = :'K') = 99);
select public.t_fails('en favoritt kan ikke peke om',
  format('update public.favorites set card_id = %L, id = %L where card_id = %L', :'K2', 'card:' || :'K2', :'K'));
select public.t_fails_with('klienten kan ikke slette', '42501', 'delete from public.favorites');

-- ---------- 3. Privat ----------
reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
select public.t_check('andre ser ingenting', (select count(*) from public.favorites) = 0
  and jsonb_array_length(public.get_my_doc() -> 'favorites') = 0);
select public.t_fails_with('uten lesetilgang kan ingenting merkes', '42501',
  format('select public.t_fav(''universe'', %L, true, 1)', :'U'));
select public.t_fails_with('… heller ikke som avslått rad', '42501',
  format('select public.t_fav(''note'', %L, false, 1)', :'N'));
-- K2 er lesbar for A og ikke merket fra før: bare policyen kan stoppe dette.
select public.t_fails_with('ingen kan skrive for en annen', '42501',
  format('insert into public.favorites (user_id, id, card_id) values (%L, %L, %L)', :'A', 'card:' || :'K2', :'K2'));
update public.favorites set active = false, ts = 999;
select public.t_check('… eller endre en annens', public.t_on(:'A', :'U'));

-- ---------- 4. Delt og låst: lesetilgang er nok ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.create_share_invite('universe', :'U', 'fav-b@example.com') ->> 'id' as inv \gset
select public.create_share_invite('note_project', :'P', 'fav-b@example.com') ->> 'id' as invp \gset
select public.set_locked('universe', :'U', true);
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.accept_share_invite(:'inv'::uuid), public.accept_share_invite(:'invp'::uuid);
select public.t_fav(t, i::uuid, true, 10, p) from (values
  ('universe', :'U', 5), ('group', :'G', 4), ('card', :'K', 3), ('noteProject', :'P', 2), ('noteFolder', :'F', 1), ('note', :'N', 0)) v(t, i, p);
select public.t_check('et medlem kan merke det som er låst', (select count(*) from public.favorites where active) = 6);
select public.t_check('rekkefølgene er uavhengige',
  (select pos from public.favorites where universe_id = :'U') = 5);
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('… og A sin er urørt', (select pos from public.favorites where universe_id = :'U') = 1
  and (select count(*) from public.favorites) = 9);
select public.set_locked('universe', :'U', false);

-- ---------- 5. Arkiv og søppelkasse rører ikke raden ----------
update public.universes set trashed = true, ts = 50, org = 'a' where id = :'U';
update public.notes set archived = true, ts = 50, org = 'a' where id = :'N';
select public.t_check('søppelkasse og arkiv beholder favoritten', public.t_on(:'A', :'U') and public.t_on(:'A', :'N')
  and public.t_on(:'B', :'K') and public.t_on(:'B', :'N'));
-- … også når oppryddingen går mens de ligger der.
reset role;
select public.favorites_sweep('universe', :'U'), public.favorites_sweep('note', :'N'), public.favorites_sweep('note_project', :'P');
select public.t_check('oppryddingen rører ikke det som ligger i søppelkassen eller arkivet',
  (select count(*) from public.favorites where user_id = :'A' and active) = 9
  and (select count(*) from public.favorites where user_id = :'B' and active) = 6);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.universes set trashed = false, ts = 51, org = 'a' where id = :'U';
update public.notes set archived = false, ts = 51, org = 'a' where id = :'N';

-- ---------- 6. Tapt tilgang via en forelder ----------
-- 6a. Listen flyttes til en mappe B ikke ser.
update public.cards set group_id = :'G2', pos_ts = 60, pos_org = 'a' where id = :'K';
select public.t_check('listen flyttet ut av Bs rekkevidde: av for B, på for A',
  not public.t_on(:'B', :'K') and public.t_on(:'A', :'K') and public.t_on(:'B', :'G'));
update public.cards set group_id = :'G', pos_ts = 61, pos_org = 'a' where id = :'K';
select public.t_check('ny tilgang gir ikke favoritten tilbake', not public.t_on(:'B', :'K'));
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('card', :'K', true, (extract(epoch from now()) * 1000)::bigint + 5000, 3);
select public.t_check('… men B kan merke den på nytt', public.t_on(:'B', :'K'));
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
-- 6b. Notatboken (med notatet) flyttes til en privat bokhylle.
update public.note_folders set project_id = :'P2', pos_ts = 60, pos_org = 'a' where id = :'F';
select public.t_check('notatboken flyttet: både den og notatet i den er av for B',
  not public.t_on(:'B', :'F') and not public.t_on(:'B', :'N') and public.t_on(:'B', :'P'));
select public.t_check('… og begge står for A', public.t_on(:'A', :'F') and public.t_on(:'A', :'N'));
-- En vanlig oppdatering av raden som finnes, slår den heller ikke på uten tilgang.
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fails_with('en bortfalt favoritt kan ikke slås på igjen uten lesetilgang', '42501', format(
  'update public.favorites set active = true, ts = ts + 100000, org = ''b'' where note_folder_id = %L', :'F'));
select public.t_fails_with('… og en upsert avvises også når den er avslått', '42501', format('select public.t_fav(''noteFolder'', %L, false, 1)', :'F'));
-- 6b-2. Ett notat flyttes til en annen bokhylle, uten notatboken.
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.notes (id, owner_id, project_id, title, ts, org) values ('fa000000-0000-0000-0000-0000000000e1', :'A', :'P', 'Løst', 1, 'a');
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('note', 'fa000000-0000-0000-0000-0000000000e1', true, 1);
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
update public.notes set project_id = :'P2', pos_ts = 60, pos_org = 'a' where id = 'fa000000-0000-0000-0000-0000000000e1';
select public.t_check('notatet flyttet til en privat bokhylle: av for B', not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e1'));
-- 6b-3. En mappe flyttes til et område med de samme eierne (id-en består).
insert into public.groups (id, owner_id, universe_id, name, ts, org) values ('fa000000-0000-0000-0000-0000000000e2', :'A', :'U', 'Flyttes', 1, 'a');
insert into public.cards (id, owner_id, group_id, title, ts, org) values ('fa000000-0000-0000-0000-0000000000e3', :'A', 'fa000000-0000-0000-0000-0000000000e2', 'I den', 1, 'a');
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('group', 'fa000000-0000-0000-0000-0000000000e2', true, 1), public.t_fav('card', 'fa000000-0000-0000-0000-0000000000e3', true, 1);
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('flyttingen beholdt id-en', public.move_group('fa000000-0000-0000-0000-0000000000e2', :'U2') ->> 'mode' = 'reparent');
select public.t_check('mappen flyttet til et privat område: den og listen i den er av for B',
  not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e2') and not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e3'));
-- 6b-4. Notatboken B er medlem av, slettes direkte, uten at notatene løsnes først.
insert into public.note_folders (id, owner_id, project_id, name, ts, org) values ('fa000000-0000-0000-0000-0000000000e4', :'A', :'P2', 'Slettes', 1, 'a');
insert into public.notes (id, owner_id, project_id, folder_id, title, ts, org) values ('fa000000-0000-0000-0000-0000000000e5', :'A', :'P2', 'fa000000-0000-0000-0000-0000000000e4', 'I den', 1, 'a');
reset role;
insert into public.memberships (user_id, note_folder_id, role) values (:'B', 'fa000000-0000-0000-0000-0000000000e4', 'member');
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('note', 'fa000000-0000-0000-0000-0000000000e5', true, 1), public.t_fav('noteFolder', 'fa000000-0000-0000-0000-0000000000e4', true, 1);
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
delete from public.note_folders where id = 'fa000000-0000-0000-0000-0000000000e4';
reset role;
select public.t_check('notatet består, og B kan ikke lese det', exists (select 1 from public.notes where id = 'fa000000-0000-0000-0000-0000000000e5')
  and not public.can_read('note', 'fa000000-0000-0000-0000-0000000000e5', :'B'));
select public.t_check('… og favoritten på det er av', not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e5'));
insert into public.memberships (user_id, note_project_id, role) values (:'B', :'P2', 'member');
select public.t_check('… også når B får se bokhyllen etterpå', public.can_read('note', 'fa000000-0000-0000-0000-0000000000e5', :'B')
  and not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e5'));
delete from public.memberships where user_id = :'B' and note_project_id = :'P2';
-- … og det samme for en oppskrift i et kapittel som slettes.
insert into public.note_folders (id, owner_id, project_id, name, ts, org) values ('fa000000-0000-0000-0000-0000000000e6', :'A', :'RP', 'Slettes', 1, 'a');
insert into public.notes (id, owner_id, project_id, folder_id, title, ts, org) values ('fa000000-0000-0000-0000-0000000000e7', :'A', :'RP', 'fa000000-0000-0000-0000-0000000000e6', 'I det', 1, 'a');
insert into public.memberships (user_id, note_folder_id, role) values (:'B', 'fa000000-0000-0000-0000-0000000000e6', 'member');
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('note', 'fa000000-0000-0000-0000-0000000000e7', true, 1);
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
delete from public.note_folders where id = 'fa000000-0000-0000-0000-0000000000e6';
reset role;
select public.t_check('oppskriften i et slettet kapittel består, og favoritten på den er av',
  (select kind from public.notes where id = 'fa000000-0000-0000-0000-0000000000e7') = 'recipe'
  and not public.t_on(:'B', 'fa000000-0000-0000-0000-0000000000e7'));
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
-- 6c. En mappe blir en mappekategori.
insert into public.groups (id, owner_id, universe_id, name, ts, org) values ('fa000000-0000-0000-0000-0000000000f0', :'A', :'U', 'Blir kategori', 1, 'a');
select public.t_fav('group', 'fa000000-0000-0000-0000-0000000000f0', true, 1);
reset role;
update public.groups set is_cat = true, ts = 5 where id = 'fa000000-0000-0000-0000-0000000000f0';
select public.t_check('en mappe som blir kategori, er ikke lenger favoritt',
  not public.t_on(:'A', 'fa000000-0000-0000-0000-0000000000f0'));

-- 6d. Tilgangen fjernes og gis tilbake i SAMME transaksjon: ingen skal miste noe.
begin;
delete from public.memberships where user_id = :'B' and universe_id = :'U';
insert into public.memberships (user_id, universe_id, role) values (:'B', :'U', 'member');
commit;
select public.t_check('en rolle som byttes, koster ingen favoritt', public.t_on(:'B', :'U') and public.t_on(:'B', :'G'));
-- 6e. B forlater området: alt under det er av.
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.leave_share('universe', :'U');
select public.t_check('forlatt område: området, mappen og listen er av for B',
  not public.t_on(:'B', :'U') and not public.t_on(:'B', :'G') and not public.t_on(:'B', :'K'));
select public.t_check('… men bokhyllen er urørt', public.t_on(:'B', :'P'));
select public.t_check('get_my_doc() røper ikke de tapte', (select string_agg(e ->> 'id', ',')
  from jsonb_array_elements(public.get_my_doc() -> 'favorites') e) = 'noteProject:' || :'P');
select public.t_check('As favoritter er urørt', public.t_on(:'A', :'U') and public.t_on(:'A', :'G') and public.t_on(:'A', :'K'));

-- ---------- 7. Mappen flyttes til et annet eierskapsdomene (kopi med nye id-er) ----------
reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values ('fa000000-0000-0000-0000-0000000000f1', :'C', 'Cs', 1, 'c');
select public.create_share_invite('universe', 'fa000000-0000-0000-0000-0000000000f1', 'fav-a@example.com') ->> 'id' as invu \gset
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.accept_share_invite(:'invu'::uuid);
select pos as gpos from public.favorites where group_id = :'G' \gset
-- B kan lese mappen her, men ikke i Cs område.
reset role;
insert into public.memberships (user_id, universe_id, role) values (:'B', :'U', 'member');
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fav('group', :'G', true, (extract(epoch from now()) * 1000)::bigint + 9000), public.t_fav('card', :'K', true, (extract(epoch from now()) * 1000)::bigint + 9000);
select public.t_check('B har merket mappen og listen', public.t_on(:'B', :'G') and public.t_on(:'B', :'K'));
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.move_group(:'G', 'fa000000-0000-0000-0000-0000000000f1') as flytt \gset
select public.t_check('flyttingen var en kopi', (:'flytt'::jsonb ->> 'mode') = 'copy');
select public.t_check('favorittene fulgte med til de nye id-ene, på samme plass',
  (select active and pos = :gpos from public.favorites where group_id = (:'flytt'::jsonb ->> 'group')::uuid)
  and (select active from public.favorites where card_id = (:'flytt'::jsonb #>> array['mapping', :'K'])::uuid)
  and (select count(*) from public.favorites where group_id = :'G' or card_id = :'K') = 0);

reset role;
select public.t_check('… men ikke for den som ikke kan lese det nye stedet', (select count(*) from public.favorites
  where user_id = :'B' and (group_id is not null or card_id is not null) and active) = 0
  and (select count(*) from public.favorites where user_id = :'B' and group_id = (:'flytt'::jsonb ->> 'group')::uuid) = 0);
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;

-- ---------- 8. Permanent sletting og kontosletting ----------
delete from public.note_folders where id = :'F';
select public.t_check('permanent sletting tar favoritten, også under forelderen',
  (select count(*) from public.favorites where note_folder_id = :'F') = 0);
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.delete_account();
reset role;
select public.t_check('kontosletting fjerner favorittene',
  (select count(*) from public.favorites where user_id = :'B') = 0
  and (select count(*) from public.favorites where user_id = :'A') > 0);

-- ---------- 9. Rettigheter ----------
select public.t_check('klienten har SELECT/INSERT/UPDATE, aldri DELETE',
  has_table_privilege('authenticated', 'public.favorites', 'SELECT')
  and has_table_privilege('authenticated', 'public.favorites', 'INSERT')
  and has_table_privilege('authenticated', 'public.favorites', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.favorites', 'DELETE'));
set role anon;
select public.t_fails('anon kan ikke lese favoritter', 'select count(*) from public.favorites');
reset role;
drop function public.t_fav(text, uuid, boolean, bigint, double precision, text);
drop function public.t_on(uuid, uuid);
\echo '✅ Favoritter: alle sjekker grønne'
