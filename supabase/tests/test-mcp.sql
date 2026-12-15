-- ============================================================
-- Testsuite for KI-ASSISTENTENE (users-and-sharing.sql seksjon 9i, docs/mcp.md):
-- RPC-ene appen bruker for godkjenning, tilkoblinger, standardplasseringer og
-- aktivitet. MCP-serveren selv testes med sine egne tester
-- (supabase/functions/mcp/test/), mot den samme fila.
-- Kjøres mot en LOKAL PostgreSQL med tests/local-stub.sql +
-- users-and-sharing.sql lastet først (IKKE mot Supabase). Se run-tests.sh.
--
--   1. tabellene er helt lukket for klientrollene; hjelpefunksjonene er interne
--   2. godkjenning: fullmakter og avgrensning valideres; en avgrensning som
--      ikke er en liste, eller som peker på andres innhold, avvises
--   3. samme klient godkjent på nytt = samme tilkobling, oppdatert
--   4. utløpt eller allerede brukt forespørsel kan ikke godkjennes
--   5. avslag sender access_denied med state og iss
--   6. tilkoblingene: bare egne; andre kan verken endre eller koble fra
--   7. frakobling sletter alle tokenene
--   8. standardplasseringer: riktig slag, lesbar, ukjente nøkler og
--      tidssoner avvises, null fjerner
--   9. aktiviteten: bare egen; et objekt slettet for godt forsvinner fra
--      historikken og angredataene
--  10. oppryddingen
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

\set A  'aaaa9101-0000-0000-0000-0000000000a1'
\set B  'bbbb9102-0000-0000-0000-0000000000b2'
\set UA '1c000000-9100-0000-0000-000000000001'
\set GA '2c000000-9100-0000-0000-000000000001'
\set GK '2c000000-9100-0000-0000-000000000002'
\set CA '3c000000-9100-0000-0000-000000000001'
\set IA '4c000000-9100-0000-0000-000000000001'
\set UB '1c000000-9100-0000-0000-000000000009'
\set NP '6c000000-9100-0000-0000-000000000001'
\set RB '6c000000-9100-0000-0000-000000000002'
\set R1 'cc000000-9100-0000-0000-000000000001'
\set R2 'cc000000-9100-0000-0000-000000000002'
\set R3 'cc000000-9100-0000-0000-000000000003'
\set R4 'cc000000-9100-0000-0000-000000000004'

-- Utstederen (iss) er app-adressen; den gamle verdien settes tilbake til slutt.
select coalesce((select value from public.app_config where key = 'app_url'), '') as old_app_url \gset
insert into public.app_config (key, value) values ('app_url', 'https://huskis.test/')
on conflict (key) do update set value = excluded.value;

-- ---------- 0. brukere, innhold, en klient og forespørsler ----------
insert into auth.users (id, email) values
  (:'A', 'mcp-a@example.com'), (:'B', 'mcp-b@example.com')
on conflict (id) do nothing;

reset role; select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values (:'UA', :'A', 'Hjem', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, ts, org) values (:'GA', :'A', :'UA', 'Mappe', 1, 'a');
insert into public.groups (id, owner_id, universe_id, name, is_cat, ts, org) values (:'GK', :'A', :'UA', 'Kategori', true, 1, 'a');
insert into public.cards (id, owner_id, group_id, title, ts, org) values (:'CA', :'A', :'GA', 'Handleliste', 1, 'a');
insert into public.items (id, owner_id, card_id, text, ts, org) values (:'IA', :'A', :'CA', 'melk', 1, 'a');
insert into public.note_projects (id, owner_id, name, ts, org) values (:'NP', :'A', 'Hylle', 1, 'a');
insert into public.note_projects (id, owner_id, name, kind, ts, org) values (:'RB', :'A', 'Kokebok', 'recipe', 1, 'a');
reset role; select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
insert into public.universes (id, owner_id, name, ts, org) values (:'UB', :'B', 'Bs område', 1, 'a');

reset role;
insert into public.mcp_clients (id, kind, name, redirect_uris)
values ('hkc_test', 'dcr', 'Testklient', array['https://klient.example/cb']);
insert into public.mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, resource) values
  (:'R1', 'hkc_test', 'https://klient.example/cb', 's1', 'x', 'https://huskis.test/mcp'),
  (:'R2', 'hkc_test', 'https://klient.example/cb', 's2', 'x', 'https://huskis.test/mcp'),
  (:'R3', 'hkc_test', 'https://klient.example/cb', 's&3', 'x', 'https://huskis.test/mcp');
insert into public.mcp_auth_requests (id, client_id, redirect_uri, code_challenge, resource, expires_at) values
  (:'R4', 'hkc_test', 'https://klient.example/cb', 'x', 'https://huskis.test/mcp', now() - interval '1 minute');

-- ---------- 1. lukket ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_fails('klienten kan ikke lese tokenene', 'select * from public.mcp_tokens');
select public.t_fails('klienten kan ikke lese tilkoblingene direkte', 'select * from public.mcp_grants');
select public.t_fails('klienten kan ikke skrive aktivitet', $q$insert into public.mcp_activity (user_id, tool) values (auth.uid(), 'x')$q$);
select public.t_fails('mcp_cleanup er intern', 'select public.mcp_cleanup()');
select public.t_fails('mcp_scope_clean er intern', format('select public.mcp_scope_clean(%L::jsonb, %L::uuid)', '[]', :'A'));
select public.t_fails('mcp_forget_object er intern', format('select public.mcp_forget_object(%L::uuid)', :'IA'));
reset role; set role anon;
select public.t_fails('anon kan ikke godkjenne', format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read}', '[]'));
reset role;

-- ---------- 2. godkjenning valideres ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('forespørselen vises med klientens navn og vertsnavn',
  (select r ->> 'status' = 'pending' and r -> 'client' ->> 'name' = 'Testklient'
          and r ->> 'redirect_host' = 'klient.example'
     from (select public.mcp_auth_request_get(:'R1') as r) x));
select public.t_fails('fullmakter uten read avvises',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{create}', '[]'));
select public.t_fails('ukjent fullmakt avvises',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read,admin}', '[]'));
select public.t_fails('en avgrensning som ikke er en liste avvises (aldri «alt»)',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read}', '"[]"'));
select public.t_fails('en avgrensning til andres område avvises',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read}',
         jsonb_build_array(jsonb_build_object('type', 'universe', 'id', :'UB'))::text));
select public.t_fails('ukjent avgrensningstype avvises',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read}',
         jsonb_build_array(jsonb_build_object('type', 'card', 'id', :'CA'))::text));
select public.mcp_auth_approve(:'R1', '{read,create,edit}',
  jsonb_build_array(jsonb_build_object('type', 'universe', 'id', :'UA'), jsonb_build_object('type', 'ideas')),
  'ChatGPT') as ok1 \gset
select public.t_check('godkjent: redirect med code, state og iss',
  (:'ok1'::jsonb ->> 'redirect') ~ '^https://klient\.example/cb\?code=[A-Za-z0-9_-]{40,}&state=s1&iss=https%3A%2F%2Fhuskis\.test$');
select public.t_check('tilkoblingen har fullmaktene og avgrensningen',
  (select (g ->> 'label') = 'ChatGPT' and (g -> 'perms') = '["read","create","edit"]'::jsonb
          and jsonb_array_length(g -> 'scope') = 2
     from jsonb_array_elements(public.mcp_grants_list()) g));

-- ---------- 3. samme klient på nytt = samme tilkobling ----------
select public.mcp_auth_approve(:'R2', '{read}', '[]'::jsonb) as ok2 \gset
select public.t_check('godkjent på nytt: samme tilkobling, nye fullmakter',
  (:'ok2'::jsonb ->> 'grant_id') = (:'ok1'::jsonb ->> 'grant_id')
  and jsonb_array_length(public.mcp_grants_list()) = 1
  and (public.mcp_grants_list() -> 0 -> 'perms') = '["read"]'::jsonb
  and (public.mcp_grants_list() -> 0 ->> 'label') = 'ChatGPT');

-- ---------- 4. utløpt / brukt ----------
select public.t_check('utløpt forespørsel vises som utløpt', (public.mcp_auth_request_get(:'R4') ->> 'status') = 'expired');
select public.t_fails('utløpt forespørsel kan ikke godkjennes',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R4', '{read}', '[]'));
select public.t_fails('en godkjent forespørsel kan ikke godkjennes igjen',
  format('select public.mcp_auth_approve(%L::uuid, %L::text[], %L::jsonb)', :'R1', '{read}', '[]'));

-- ---------- 5. avslag ----------
select public.t_check('avslag: access_denied med kodet state og iss',
  (public.mcp_auth_deny(:'R3') ->> 'redirect') = 'https://klient.example/cb?error=access_denied&state=s%263&iss=https%3A%2F%2Fhuskis.test');
select public.t_check('avslått forespørsel er ikke lenger åpen', (public.mcp_auth_request_get(:'R3') ->> 'status') = 'expired');

-- ---------- 6. bare egne tilkoblinger ----------
reset role;
insert into public.mcp_tokens (hash, grant_id, kind, family, expires_at)
values ('h1', (:'ok1'::jsonb ->> 'grant_id')::uuid, 'access', gen_random_uuid(), now() + interval '1 hour');
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_check('B ser ikke As tilkoblinger', jsonb_array_length(public.mcp_grants_list()) = 0);
select public.t_fails('B kan ikke endre As tilkobling',
  format('select public.mcp_grant_update(%L::uuid, %L::text[], %L::jsonb)', :'ok1'::jsonb ->> 'grant_id', '{read,delete}', '[]'));
select public.mcp_grant_revoke((:'ok1'::jsonb ->> 'grant_id')::uuid);
reset role;
select public.t_check('B kan ikke koble fra As tilkobling',
  exists (select 1 from public.mcp_tokens where hash = 'h1')
  and (select revoked_at is null from public.mcp_grants where id = (:'ok1'::jsonb ->> 'grant_id')::uuid));

-- ---------- 7. frakobling ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('endring: nye fullmakter',
  (public.mcp_grant_update((:'ok1'::jsonb ->> 'grant_id')::uuid, '{read,delete}', '[]'::jsonb, 'Min assistent') -> 0 ->> 'label') = 'Min assistent');
select public.t_check('frakoblet: borte fra lista', jsonb_array_length(public.mcp_grant_revoke((:'ok1'::jsonb ->> 'grant_id')::uuid)) = 0);
reset role;
select public.t_check('frakobling sletter tokenene', not exists (select 1 from public.mcp_tokens where hash = 'h1'));

-- ---------- 8. standardplasseringer ----------
select set_config('request.jwt.claim.sub', :'A', false); set role authenticated;
select public.t_check('handleliste settes', (public.mcp_prefs_set(jsonb_build_object('shopping_list', :'CA')) ->> 'shopping_list') = :'CA');
select public.t_fails('en kategori er ikke en mappe', format('select public.mcp_prefs_set(%L::jsonb)', jsonb_build_object('list_folder', :'GK')));
select public.t_fails('en kokebok er ikke en bokhylle', format('select public.mcp_prefs_set(%L::jsonb)', jsonb_build_object('note_project', :'RB')));
select public.t_check('kokebok som kokebok', (public.mcp_prefs_set(jsonb_build_object('recipe_book', :'RB')) ->> 'recipe_book') = :'RB');
select public.t_fails('andres område kan ikke bli standard', format('select public.mcp_prefs_set(%L::jsonb)', jsonb_build_object('list_folder', :'UB')));
select public.t_fails('ukjent nøkkel', format('select public.mcp_prefs_set(%L::jsonb)', '{"admin": true}'));
select public.t_fails('ukjent tidssone', format('select public.mcp_prefs_set(%L::jsonb)', '{"tz": "Mars/Olympus"}'));
select public.t_check('gyldig tidssone', (public.mcp_prefs_set('{"tz": "Europe/Oslo"}') ->> 'tz') = 'Europe/Oslo');
select public.t_check('null fjerner', (public.mcp_prefs_set('{"shopping_list": null}') ->> 'shopping_list') is null
  and (public.mcp_prefs_get() ->> 'recipe_book') = :'RB');
select set_config('request.jwt.claim.sub', :'B', false);
select public.t_check('B ser ikke As standarder', public.mcp_prefs_get() = '{}'::jsonb);

-- ---------- 9. aktivitet ----------
reset role;
insert into public.mcp_activity (user_id, tool, objects, obj_ids, undo) values
  (:'A', 'manage_list_items', jsonb_build_array(jsonb_build_object('id', :'IA', 'name', 'melk', 'role', 'created')),
   array[:'IA']::uuid[], '{"entries": [{"op": "insert"}]}');
select set_config('request.jwt.claim.sub', :'B', false); set role authenticated;
select public.t_check('B ser ikke As aktivitet', jsonb_array_length(public.mcp_activity_list(50, null)) = 0);
select set_config('request.jwt.claim.sub', :'A', false);
select public.t_check('A ser sin aktivitet, angrebar, uten angredataene',
  (select (a ->> 'undoable')::boolean and not (a ? 'undo') and a -> 'objects' -> 0 ->> 'name' = 'melk'
     from jsonb_array_elements(public.mcp_activity_list(50, null)) a));
delete from public.items where id = :'IA';
select public.t_check('slettet for godt: navnet og angredataene er borte fra historikken',
  (select not (a ->> 'undoable')::boolean and jsonb_array_length(a -> 'objects') = 0
     from jsonb_array_elements(public.mcp_activity_list(50, null)) a));
reset role;

-- ---------- 10. opprydding ----------
update public.mcp_activity set created_at = now() - interval '31 days' where user_id = :'A';
update public.mcp_grants set revoked_at = now() - interval '31 days' where user_id = :'A';
select public.mcp_cleanup();
select public.t_check('gammel aktivitet og gamle frakoblinger ryddes',
  not exists (select 1 from public.mcp_activity where user_id = :'A')
  and not exists (select 1 from public.mcp_grants where user_id = :'A'));
select public.t_check('utløpte forespørsler ryddes etter et døgn',
  exists (select 1 from public.mcp_auth_requests where id = :'R4'));
update public.mcp_auth_requests set expires_at = now() - interval '2 days' where id = :'R4';
select public.mcp_cleanup();
select public.t_check('… og da er de borte', not exists (select 1 from public.mcp_auth_requests where id = :'R4'));

delete from public.mcp_clients where id = 'hkc_test';
delete from public.app_config where key = 'app_url';
insert into public.app_config (key, value) select 'app_url', :'old_app_url' where :'old_app_url' <> '';
\echo 'test-mcp: ALLE SJEKKER GRØNNE'
