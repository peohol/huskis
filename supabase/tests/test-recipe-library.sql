-- ============================================================
-- Testsuite for KOKEBOKBIBLIOTEKET (docs/oppskrifter.md, «Hele biblioteket»;
-- users-and-sharing.sql seksjon 9h). Kjøres mot en LOKAL PostgreSQL med
-- tests/local-stub.sql + users-and-sharing.sql lastet først. Se run-tests.sh.
--
--   1. invitasjonen: hvem som ser hva før svaret (ingen navn lekker), og at
--      bare mottakeren kan godta
--   2. vanlig deling: mottakeren blir MEDLEM av alle eierens kokebøker — ikke
--      av bokhyllene på notatsiden — og kan lese, redigere og slette
--      oppskrifter
--   3. en NY kokebok deles i det den lages
--   4. merket på rollen kan ikke viskes ut av mottakeren
--   5. avslutning tar bort nøyaktig det biblioteket ga
--   6. felles bibliotek: begge blir eiere av hverandres kokebøker, også nye,
--      og én avslutning tar begge retninger
--   7. den siste eieren av en kokebok fjernes aldri
--   8. vanlig deling → felles løses inn i ett bibliotek
--   9. en rolle godtatt ved en vanlig invitasjon er ikke bibliotekets å ta
--  10. feilene: seg selv, allerede delt, allerede felles, utenforstående
--  11. ingen direkte vei til tabellen eller hjelperne
--  12. kontosletting: partneren i et felles bibliotek beholder kokebøkene, og
--      en kokebok som arves, følger arvingens eget bibliotek
--  13. en kokebok oppretteren er KASTET UT av, gis aldri videre av
--      oppretterens bibliotek
--
-- Samtidigheten (en kokebok som lages mens biblioteket godtas) bevises i
-- tests/test-recipe-library-race.sh.
--
-- Tre brukere:
--   A = deler biblioteket sitt
--   B = mottakeren (og senere partneren i et felles bibliotek)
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
grant execute on function public.t_check(text, boolean) to public;
grant execute on function public.t_fails(text, text) to public;

-- Rollen en bruker har på en kokebok, og om den er bibliotekets.
create or replace function public.t_lib_role(p_book uuid, p_user uuid)
returns text language sql security definer set search_path = public as $$
  select m.role || case when m.library_share_id is not null then '+lib' else '' end
    from public.memberships m where m.note_project_id = p_book and m.user_id = p_user;
$$;
grant execute on function public.t_lib_role(uuid, uuid) to public;

\set A 'a1000000-8888-0000-0000-0000000000a1'
\set B 'b1000000-8888-0000-0000-0000000000b1'
\set C 'c1000000-8888-0000-0000-0000000000c1'
-- K1 = As kokebok (kapittel KA, oppskrift R1). NP = As BOKHYLLE (notater).
\set K1 '8b000000-8888-0000-0000-000000000001'
\set KA '8b000000-8888-0000-0000-000000000002'
\set R1 '8b000000-8888-0000-0000-000000000003'
\set NP '8b000000-8888-0000-0000-000000000004'
-- K2 = As kokebok laget ETTER delingen. KB/KB2 = Bs kokebøker.
\set K2 '8b000000-8888-0000-0000-000000000005'
\set KB '8b000000-8888-0000-0000-000000000006'
\set KB2 '8b000000-8888-0000-0000-000000000007'
\set R2 '8b000000-8888-0000-0000-000000000008'
-- D = sletter kontoen sin underveis; KD = Ds kokebok. E = har Bs bibliotek.
\set D 'd1000000-8888-0000-0000-0000000000d1'
\set E 'e1000000-8888-0000-0000-0000000000e1'
\set KD '8b000000-8888-0000-0000-000000000009'
-- KX = Cs kokebok som C blir kastet ut av; F = Cs partner i et felles bibliotek.
\set KX '8b000000-8888-0000-0000-00000000000a'
\set F 'f1000000-8888-0000-0000-0000000000f1'

insert into auth.users (id, email) values
  (:'A', 'bib-a@example.com'), (:'B', 'bib-b@example.com'), (:'C', 'bib-c@example.com'),
  (:'D', 'bib-d@example.com'), (:'E', 'bib-e@example.com'), (:'F', 'bib-f@example.com')
on conflict (id) do nothing;

reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'K1', :'A', 'Middag', 'recipe', 1, 'a', 1, 1, 'a');
insert into public.note_folders (id, owner_id, project_id, name, ts, org, pos, pos_ts, pos_org)
  values (:'KA', :'A', :'K1', 'Supper', 1, 'a', 1, 1, 'a');
insert into public.notes (id, owner_id, project_id, folder_id, title, recipe, ts, org, pos, pos_ts, pos_org)
  values (:'R1', :'A', :'K1', :'KA', 'Tomatsuppe', '{"v":1}'::jsonb, 1, 'a', 1, 1, 'a');
insert into public.note_projects (id, owner_id, name, ts, org, pos, pos_ts, pos_org)
  values (:'NP', :'A', 'Dagbok', 1, 'a', 2, 1, 'a');

reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'KB', :'B', 'Bos kaker', 'recipe', 1, 'b', 1, 1, 'b');

-- ---------- 1. Invitasjonen ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.recipe_library_invite('BIB-B@example.com', false) ->> 'id' as s1 \gset
select public.t_check('1a. inviterende ser den ventende invitasjonen — med adressen, uten navn',
  (select e->>'dir' = 'out' and e->>'status' = 'pending' and e->>'email' = 'bib-b@example.com'
          and e->'name' = 'null'::jsonb
     from jsonb_array_elements(public.get_my_doc()->'library_shares') e where e->>'id' = :'s1'));
select public.t_check('1b. ingen tilgang før svaret',
  not public.can_read('note_project', :'K1', :'B'));

reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
select public.t_check('1c. en utenforstående ser ikke invitasjonen',
  jsonb_array_length(public.get_my_doc()->'library_shares') = 0);
select public.t_fails('1d. en utenforstående kan ikke godta',
  format('select public.recipe_library_accept(%L)', :'s1'));
select public.t_fails('1e. en utenforstående kan ikke avslutte',
  format('select public.recipe_library_end(%L)', :'s1'));

reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_check('1f. mottakeren ser invitasjonen, med avsenderens navn og adresse',
  (select e->>'dir' = 'in' and e->>'status' = 'pending' and e->>'email' = 'bib-a@example.com'
     from jsonb_array_elements(public.get_my_doc()->'library_shares') e where e->>'id' = :'s1'));

-- ---------- 2. Vanlig deling ----------
select public.recipe_library_accept(:'s1');
select public.t_check('2a. mottakeren er MEDLEM av kokeboken, merket som bibliotekets',
  public.t_lib_role(:'K1', :'B') = 'member+lib');
select public.t_check('2b. bokhyllene på notatsiden følger IKKE med',
  public.t_lib_role(:'NP', :'B') is null and not public.can_read('note_project', :'NP', :'B'));
select public.t_check('2c. mottakerens egne kokebøker deles ikke tilbake',
  public.t_lib_role(:'KB', :'A') is null);
select public.t_check('2d. mottakeren kan redigere og slette oppskrifter',
  (public.note_caps(:'R1', :'B')->>'editContent')::boolean
  and (public.note_caps(:'R1', :'B')->>'delete')::boolean);
select public.t_check('2e. … men ikke slette selve kokeboken',
  not (public.note_project_caps(:'K1', :'B')->>'delete')::boolean);
update public.notes set title = 'Tomatsuppe med basilikum', ts = 2, org = 'b' where id = :'R1';
select public.t_check('2f. redigeringen lander',
  (select title from public.notes where id = :'R1') = 'Tomatsuppe med basilikum');
select public.t_check('2g. kokeboken står i mottakerens doc',
  exists (select 1 from jsonb_array_elements(public.get_my_doc()->'noteProjects') e
           where e->>'id' = :'K1'));
select public.t_check('2h. begge ser biblioteket som godtatt, med navnet nå',
  (select e->>'status' = 'accepted' and e->>'dir' = 'in'
     from jsonb_array_elements(public.get_my_doc()->'library_shares') e where e->>'id' = :'s1'));

-- ---------- 3. En ny kokebok deles i det den lages ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'K2', :'A', 'Bakst', 'recipe', 1, 'a', 3, 1, 'a');
select public.t_check('3a. den nye kokeboken er delt med mottakeren',
  public.t_lib_role(:'K2', :'B') = 'member+lib');
select public.t_check('3b. oppretteren er eier som før',
  public.t_lib_role(:'K2', :'A') = 'owner');

-- ---------- 4. Merket kan ikke viskes ut ----------
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_fails('4. mottakeren kan ikke fjerne bibliotekmerket fra sin egen rolle',
  format('update public.memberships set library_share_id = null where note_project_id = %L and user_id = %L',
         :'K1', :'B'));
-- Den personlige plasseringen er fortsatt hans egen.
update public.memberships set pos = 42 where note_project_id = :'K1' and user_id = :'B';
select public.t_check('4b. men flytter fortsatt kokeboken i sin egen rekkefølge',
  public.t_lib_role(:'K1', :'B') = 'member+lib');

-- ---------- 5. Avslutning ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.recipe_library_end(:'s1');
select public.t_check('5a. mottakeren mister alle kokebøkene biblioteket ga',
  public.t_lib_role(:'K1', :'B') is null and public.t_lib_role(:'K2', :'B') is null
  and not public.can_read('note', :'R1', :'B'));
select public.t_check('5b. eieren og innholdet er urørt',
  public.t_lib_role(:'K1', :'A') = 'owner'
  and (select title from public.notes where id = :'R1') = 'Tomatsuppe med basilikum');
select public.t_check('5c. biblioteket er borte fra listen',
  jsonb_array_length(public.get_my_doc()->'library_shares') = 0);

-- ---------- 6. Felles bibliotek ----------
select public.recipe_library_invite('bib-b@example.com', true) ->> 'id' as s2 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s2');
select public.t_check('6a. B er eier av As kokebøker',
  public.t_lib_role(:'K1', :'B') = 'owner+lib' and public.t_lib_role(:'K2', :'B') = 'owner+lib');
select public.t_check('6b. A er eier av Bs kokebok',
  public.t_lib_role(:'KB', :'A') = 'owner+lib');
select public.t_check('6c. B kan slette As kokebok',
  (public.note_project_caps(:'K1', :'B')->>'delete')::boolean);
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'KB2', :'B', 'Bos brød', 'recipe', 1, 'b', 2, 1, 'b');
select public.t_check('6d. Bs NYE kokebok deles med A',
  public.t_lib_role(:'KB2', :'A') = 'owner+lib');
-- B lager en oppskrift i As kokebok; A ser den.
insert into public.notes (id, owner_id, project_id, title, recipe, ts, org, pos, pos_ts, pos_org)
  values (:'R2', :'B', :'K1', 'Pannekaker', '{"v":1}'::jsonb, 1, 'b', 2, 1, 'b');
select public.t_check('6e. en oppskrift B lager i As kokebok, er As også',
  public.can_read('note', :'R2', :'A') and (public.note_caps(:'R2', :'A')->>'delete')::boolean);
select public.t_fails('6f. et felles bibliotek kan ikke «nedgraderes» med en vanlig invitasjon',
  'select public.recipe_library_invite(''bib-a@example.com'', false)');

select public.recipe_library_end(:'s2');
select public.t_check('6g. én avslutning tar begge retninger',
  public.t_lib_role(:'K1', :'B') is null and public.t_lib_role(:'KB', :'A') is null
  and public.t_lib_role(:'KB2', :'A') is null);
reset role;   -- B kan ikke lenger lese den, så sjekken går forbi RLS
select public.t_check('6h. oppskriften B laget i As kokebok, blir værende der',
  exists (select 1 from public.notes where id = :'R2' and project_id = :'K1'));

-- ---------- 7. Den siste eieren fjernes aldri ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.recipe_library_invite('bib-b@example.com', true) ->> 'id' as s3 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s3');
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.leave_share('note_project', :'K2');   -- A går selv ut av sin egen kokebok
select public.recipe_library_end(:'s3');
select public.t_check('7a. B, nå eneste eier av K2, beholder den — som en vanlig rolle',
  public.t_lib_role(:'K2', :'B') = 'owner');
select public.t_check('7b. resten er tatt tilbake',
  public.t_lib_role(:'K1', :'B') is null and public.t_lib_role(:'KB', :'A') is null);

-- ---------- 8. Vanlig deling → felles blir ETT bibliotek ----------
select public.recipe_library_invite('bib-b@example.com', false) ->> 'id' as s4 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s4');
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('8a. samme vanlige deling to ganger avvises',
  'select public.recipe_library_invite(''bib-b@example.com'', false)');
select public.recipe_library_invite('bib-b@example.com', true) ->> 'id' as s5 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s5');
select public.t_check('8b. B er løftet til eier, under det nye biblioteket',
  (select m.role = 'owner' and m.library_share_id = :'s5'::uuid
     from public.memberships m where m.note_project_id = :'K1' and m.user_id = :'B'));
select public.t_check('8c. det gamle biblioteket er løst inn',
  (select count(*) from jsonb_array_elements(public.get_my_doc()->'library_shares')) = 1);

-- ---------- 9. En rolle godtatt ved en vanlig invitasjon består ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.recipe_library_end(:'s5');
select public.recipe_library_invite('bib-b@example.com', false) ->> 'id' as s6 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s6');
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select (public.create_share_invite('note_project', :'K1', 'bib-b@example.com', 'owner')) ->> 'id' as inv \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.accept_share_invite(:'inv');
select public.t_check('9a. eierskapet B godtok selv, er ikke lenger merket',
  public.t_lib_role(:'K1', :'B') = 'owner');
select public.recipe_library_end(:'s6');   -- B går ut av biblioteket
select public.t_check('9b. B beholder K1, men mister resten',
  public.t_lib_role(:'K1', :'B') = 'owner' and public.t_lib_role(:'K2', :'B') = 'owner'
  and public.t_lib_role(:'NP', :'B') is null);

-- ---------- 10. Feilene ----------
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('10a. kan ikke dele med seg selv',
  'select public.recipe_library_invite(''BIB-A@example.com'', false)');
select public.t_fails('10b. ugyldig adresse',
  'select public.recipe_library_invite(''ikke-en-adresse'', false)');
select public.recipe_library_invite('ny@example.com', false) ->> 'id' as s7 \gset
select public.t_check('10c. en ventende invitasjon til samme adresse oppdateres i stedet for å feile',
  public.recipe_library_invite('ny@example.com', true) ->> 'id' = :'s7');
select public.recipe_library_end(:'s7');
select public.t_check('10d. en trukket invitasjon er borte',
  not exists (select 1 from jsonb_array_elements(public.get_my_doc()->'library_shares') e
               where e->>'id' = :'s7'));
reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
select public.recipe_library_invite('bib-a@example.com', false) ->> 'id' as s8 \gset
reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.recipe_library_decline(:'s8');
select public.t_fails('10e. en avslått invitasjon kan ikke godtas etterpå',
  format('select public.recipe_library_accept(%L)', :'s8'));

-- ---------- 11. Ingen direkte vei ----------
select public.t_fails('11a. tabellen kan ikke leses direkte',
  'select 1 from public.recipe_library_shares limit 1');
select public.t_fails('11b. tabellen kan ikke skrives direkte',
  format('insert into public.recipe_library_shares (owner_id, invitee_email) values (%L, ''x@y.no'')', :'A'));
select public.t_fails('11c. hjelperen som gir roller kan ikke kalles',
  format('select public.recipe_library_grant_book(%L, %L, ''owner'', null)', :'KB', :'A'));
select public.t_fails('11d. listen for en ANNEN bruker kan ikke hentes',
  format('select public.recipe_library_list(%L)', :'B'));

-- ---------- 12. Kontosletting ----------
-- D og B har felles bibliotek; B deler i tillegg sitt med E (vanlig deling).
reset role; select set_config('request.jwt.claim.sub', :'D', false); set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'KD', :'D', 'Ds supper', 'recipe', 1, 'd', 1, 1, 'd');
select public.recipe_library_invite('bib-b@example.com', true) ->> 'id' as s9 \gset
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.recipe_library_accept(:'s9');
select public.recipe_library_invite('bib-e@example.com', false) ->> 'id' as s10 \gset
reset role; select set_config('request.jwt.claim.sub', :'E', false); set role authenticated;
select public.recipe_library_accept(:'s10');
select public.t_check('12a. før: E har ikke Ds kokebok (den er ikke Bs)',
  public.t_lib_role(:'KD', :'E') is null);
reset role; select set_config('request.jwt.claim.sub', :'D', false); set role authenticated;
select public.delete_account();
reset role;
select public.t_check('12b. B beholder Ds kokebok som eier, og er nå oppretteren',
  public.t_lib_role(:'KD', :'B') like 'owner%'
  and (select owner_id from public.note_projects where id = :'KD') = :'B'::uuid);
select public.t_check('12c. Ds biblioteksrader er borte med kontoen',
  not exists (select 1 from public.recipe_library_shares where owner_id = :'D' or member_id = :'D'));
select public.t_check('12d. kokeboken B arvet, følger Bs eget bibliotek til E',
  public.t_lib_role(:'KD', :'E') = 'member+lib');

-- ---------- 13. Kastet ut av sin egen kokebok ----------
-- C lager KX og gjør E til medeier; E kaster C ut. C står fortsatt som
-- oppretter (`owner_id`), men skal ikke kunne gi KX videre.
reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
insert into public.note_projects (id, owner_id, name, kind, ts, org, pos, pos_ts, pos_org)
  values (:'KX', :'C', 'Cs gryter', 'recipe', 1, 'c', 1, 1, 'c');
select (public.create_share_invite('note_project', :'KX', 'bib-e@example.com', 'owner')) ->> 'id' as inv2 \gset
reset role; select set_config('request.jwt.claim.sub', :'E', false); set role authenticated;
select public.accept_share_invite(:'inv2');
select public.revoke_share('note_project', :'KX', :'C');
reset role; select set_config('request.jwt.claim.sub', :'C', false); set role authenticated;
select public.recipe_library_invite('bib-f@example.com', true) ->> 'id' as s11 \gset
reset role; select set_config('request.jwt.claim.sub', :'F', false); set role authenticated;
select public.recipe_library_accept(:'s11');
select public.t_check('13a. et felles bibliotek gir ikke videre en kokebok oppretteren er kastet ut av',
  public.t_lib_role(:'KX', :'F') is null and not public.can_read('note_project', :'KX', :'F'));
select public.t_check('13b. … og gir ikke oppretteren den tilbake gjennom partneren',
  public.t_lib_role(:'KX', :'C') is null);
-- Heller ikke når kokeboken «endres» etterpå: triggeren har den samme grensen.
reset role;
select set_config('huskis.privileged_op', '1', false);   -- oppretteren endres bare av serveren
update public.note_projects set owner_id = :'E' where id = :'KX';
update public.note_projects set owner_id = :'C' where id = :'KX';
select set_config('huskis.privileged_op', '', false);
select public.t_check('13c. triggeren har den samme grensen',
  public.t_lib_role(:'KX', :'F') is null);

reset role;
\echo 'test-recipe-library: alle sjekker PASS'
