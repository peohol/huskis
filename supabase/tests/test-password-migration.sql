-- ============================================================
-- Migreringen av FASTE PASSORD (users-and-sharing.sql, seksjon 8i).
--
-- Forutsetter tests/legacy-share-fixture.sql lastet FØR migreringen (se
-- run-tests.sh). Setningen tømmer passordhasher i produksjon og kan ikke
-- angres, så testen låser at den treffer NØYAKTIG hashen og ikke noe annet.
-- ============================================================

\set ON_ERROR_STOP on
reset role;

create or replace function pg_temp.t_check(name text, cond boolean)
returns text language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL: %', name; end if;
  return 'PASS: ' || name;
end $$;

select pg_temp.t_check('passordhashen fra før migreringen er tømt til ''''',
  (select encrypted_password = '' from auth.users where id = '01000000-4444-0000-0000-0000000000a1'));
select pg_temp.t_check('en konto uten passord (NULL) står fortsatt med NULL',
  (select encrypted_password is null from auth.users where id = '01000000-4444-0000-0000-0000000000a2'));
select pg_temp.t_check('en konto med tomt passord står med tomt passord',
  (select encrypted_password = '' from auth.users where id = '01000000-4444-0000-0000-0000000000a3'));
select pg_temp.t_check('id, e-post og metadata er uendret på alle tre',
  (select count(*) = 3 from auth.users u
     join (values
       ('01000000-4444-0000-0000-0000000000a1'::uuid, 'pw-hash@example.com', '{"display_name": "Hash"}'::jsonb),
       ('01000000-4444-0000-0000-0000000000a2'::uuid, 'pw-null@example.com', '{"display_name": "Null"}'::jsonb),
       ('01000000-4444-0000-0000-0000000000a3'::uuid, 'pw-tom@example.com',  '{"display_name": "Tom"}'::jsonb))
       as f(id, email, meta)
       on u.id = f.id and u.email = f.email and u.raw_user_meta_data = f.meta));
select pg_temp.t_check('den innloggede økten står',
  exists (select 1 from auth.sessions
           where id = '01000000-4444-0000-0000-0000000000b1'
             and user_id = '01000000-4444-0000-0000-0000000000a1'));
select pg_temp.t_check('… og refresh-tokenet dens står',
  exists (select 1 from auth.refresh_tokens
           where session_id = '01000000-4444-0000-0000-0000000000b1' and token = 'pw-hash-refresh'));

select 'PASSORDMIGRERINGEN PASSERT' as resultat;
