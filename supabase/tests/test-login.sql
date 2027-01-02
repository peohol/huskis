-- ============================================================
-- Testsuite for INNLOGGING UTEN PASSORD (seksjon 8i, docs/innlogging.md).
-- Kjøres mot en LOKAL PostgreSQL med tests/local-stub.sql +
-- users-and-sharing.sql lastet først (run-tests.sh).
--
-- Det som må være vanntett, siden QR-innloggingen er en NY vei inn:
--   * bare enheten som spurte (den med hemmeligheten) kan se svaret og løse
--     det inn — koden alene gir ingenting;
--   * serveren lagrer bare hashen av hemmeligheten;
--   * en kode kan godkjennes ÉN gang, av én bruker, og løses inn ÉN gang;
--   * en utløpt kode kan verken godkjennes eller løses inn;
--   * innløsningen er bare for service_role (edge-funksjonen);
--   * anon når ingen andre veier;
--   * godkjenneren ser bare enhetsnavn fra et fast vokabular, aldri fri tekst;
--   * ingen konto har et fast passord — heller ikke ett som skrives etterpå.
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

\set A 'aaaa0030-0000-0000-0000-0000000000a1'
\set B 'bbbb0030-0000-0000-0000-0000000000b1'
\set HEMMELIG 'dette-er-den-nye-enhetens-hemmelighet-0123456789'

insert into auth.users (id, email) values
  (:'A', 'qr-a@example.com'), (:'B', 'qr-b@example.com') on conflict (id) do nothing;

select encode(sha256(convert_to(:'HEMMELIG', 'UTF8')), 'hex') as hash \gset

-- ---------- 1. den nye enheten ber om en kode (anon) ----------
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claims', '', false);
set role anon;
select public.login_request_start(:'hash', 'Firefox · Linux') as s1 \gset
select (:'s1')::jsonb ->> 'code' as kode \gset
select public.t_check('koden er 8 tegn uten tegn som kan forveksles (I, O, 0, 1)',
  :'kode' ~ '^[A-HJ-NP-Z2-9]{8}$');
select public.t_check('… og utløper om tre minutter',
  abs(extract(epoch from ((:'s1')::jsonb ->> 'expiresAt')::timestamptz - now()) - 180) < 5);
select public.t_fails('en hash som ikke er sha256-hex avvises',
  'select public.login_request_start(''abc'', ''x'')');
select public.t_check('uten svar: pending', public.login_request_status(:'kode', :'HEMMELIG') = 'pending');
select public.t_check('… med feil hemmelighet: unknown (som en kode som ikke finnes)',
  public.login_request_status(:'kode', 'gjett') = 'unknown');
select public.t_check('… koden kan skrives med bindestrek og små bokstaver',
  public.login_request_status(lower(left(:'kode', 4) || '-' || right(:'kode', 4)), :'HEMMELIG') = 'pending');
select public.t_fails('anon kan ikke lese forespørselen', 'select public.login_request_info(''' || :'kode' || ''')');
select public.t_fails('anon kan ikke godkjenne', 'select public.login_request_approve(''' || :'kode' || ''')');
select public.t_fails('anon kan ikke løse inn', 'select public.login_request_claim(''' || :'kode' || ''', ''' || :'HEMMELIG' || ''')');
select public.t_fails('anon når ikke tabellen', 'select * from public.login_requests');
select public.t_fails('anon når ikke get_my_doc', 'select public.get_my_doc()');
reset role;
select public.t_check('serveren lagrer bare hashen, aldri hemmeligheten',
  (select secret_hash = :'hash' and position(:'HEMMELIG' in to_jsonb(r)::text) = 0
     from public.login_requests r where code = :'kode'));
select public.t_check('enhetsnavnet lagres',
  (select device = 'Firefox · Linux' from public.login_requests where code = :'kode'));

-- ---------- 2. innløsning før godkjenning: ingenting ----------
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select public.t_check('uten godkjenning gir innløsningen ingen bruker',
  public.login_request_claim(:'kode', :'HEMMELIG') is null);
select set_config('request.jwt.claims', '', false);

-- ---------- 3. den innloggede enheten (B) ser og godkjenner ----------
select set_config('request.jwt.claim.sub', :'B', false);
set role authenticated;
select public.t_check('B ser hvem som spør',
  (select i ->> 'status' = 'pending' and i ->> 'device' = 'Firefox · Linux' and i ->> 'code' = :'kode'
          and (i ->> 'ageSeconds')::int between 0 and 5
     from public.login_request_info(:'kode') i));
select public.t_fails('B kan ikke lese tabellen direkte', 'select * from public.login_requests');
select public.t_check('en ukjent kode: gone', public.login_request_info('ZZZZZZZZ') ->> 'status' = 'gone');
select public.t_check('B godkjenner', public.login_request_approve(:'kode'));
select public.t_check('… bare én gang', not public.login_request_approve(:'kode'));
reset role;
select public.t_check('godkjenningen gir to nye minutter til innløsningen',
  (select abs(extract(epoch from expires_at - now()) - 120) < 5 and approved_by = :'B'
     from public.login_requests where code = :'kode'));
select set_config('request.jwt.claim.sub', :'A', false);
set role authenticated;
select public.t_check('A ser ikke Bs godkjente forespørsel', public.login_request_info(:'kode') ->> 'status' = 'gone');
select public.t_check('… og kan ikke godkjenne den over', not public.login_request_approve(:'kode'));
reset role;
select public.t_check('godkjenneren er fortsatt B',
  (select approved_by = :'B' from public.login_requests where code = :'kode'));

-- ---------- 4. den nye enheten løser inn ----------
set role anon;
select public.t_check('den nye enheten ser «approved»', public.login_request_status(:'kode', :'HEMMELIG') = 'approved');
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select public.t_check('innløsning med feil hemmelighet: ingen bruker',
  public.login_request_claim(:'kode', 'gjett') is null);
select public.t_check('innløsning med riktig hemmelighet: B',
  public.login_request_claim(:'kode', :'HEMMELIG') = :'B'::uuid);
select public.t_check('… og bare ÉN gang', public.login_request_claim(:'kode', :'HEMMELIG') is null);
select set_config('request.jwt.claims', '', false);
select public.t_fails('innløsning uten service_role-claim avvises i funksjonen selv',
  'select public.login_request_claim(''' || :'kode' || ''', ''' || :'HEMMELIG' || ''')');
set role anon;
select public.t_check('etter innløsningen: claimed', public.login_request_status(:'kode', :'HEMMELIG') = 'claimed');
reset role;

-- ---------- 5. utløp ----------
set role anon;
select public.login_request_start(:'hash', 'Safari') ->> 'code' as kode2 \gset
reset role;
update public.login_requests set expires_at = now() - interval '1 second' where code = :'kode2';
select set_config('request.jwt.claim.sub', :'B', false);
set role authenticated;
select public.t_check('en utløpt kode: gone', public.login_request_info(:'kode2') ->> 'status' = 'gone');
select public.t_check('… kan ikke godkjennes', not public.login_request_approve(:'kode2'));
reset role;
-- Godkjent like før utløp, men løst inn etter: for sent.
update public.login_requests set approved_by = :'B', expires_at = now() - interval '1 second' where code = :'kode2';
select set_config('request.jwt.claims', '{"role":"service_role"}', false);
select public.t_check('en godkjent, men utløpt kode kan ikke løses inn',
  public.login_request_claim(:'kode2', :'HEMMELIG') is null);
select set_config('request.jwt.claims', '', false);
set role anon;
select public.t_check('… og den nye enheten ser «expired»', public.login_request_status(:'kode2', :'HEMMELIG') = 'expired');
reset role;

-- ---------- 6. opprydding og tak ----------
update public.login_requests set expires_at = now() - interval '2 hours' where code = :'kode2';
set role anon;
select public.login_request_start(:'hash', 'x') ->> 'code' as kode3 \gset
reset role;
select public.t_check('gamle forespørsler ryddes bort ved neste start',
  not exists (select 1 from public.login_requests where code = :'kode2'));
-- Ett tak per avsender, så én ikke kan fylle det felles taket for alle.
create or replace function public.t_start_fra(ip text, n integer) returns integer language plpgsql as $$
declare i integer;
begin
  perform set_config('request.headers', case when ip is null then '' else jsonb_build_object('cf-connecting-ip', ip, 'x-forwarded-for', gen_random_uuid())::text end, true);
  for i in 1..n loop
    begin perform public.login_request_start(repeat('a', 64), 'x'); exception when configuration_limit_exceeded then return i - 1; end;
  end loop;
  return n;
end $$;
begin;
select public.t_check('én adresse får høyst 20 åpne koder', public.t_start_fra('203.0.113.9', 25) = 20);
select public.t_check('… en annen adresse er upåvirket', public.t_start_fra('203.0.113.10', 3) = 3);
select public.t_check('IPv6 telles per /64-nett', public.t_start_fra('2001:db8:0:1::1', 15) = 15
  and public.t_start_fra('2001:db8:0:1:ffff::2', 15) = 5 and public.t_start_fra('2001:db8:0:2::1', 1) = 1);
select public.t_check('IPv4 skrevet som IPv6 telles som den samme adressen, ikke som ett nett',
  public.t_start_fra('::ffff:203.0.113.9', 1) = 0 and public.t_start_fra('::ffff:203.0.113.10', 18) = 17 and public.t_start_fra('::ffff:203.0.113.11', 1) = 1);
select public.t_check('ett IPv6-nett (/48) får til sammen 200',
  (select sum(public.t_start_fra('2001:db8:5:' || to_hex(i) || '::1', 5)) from generate_series(1, 60) i) = 200);
select public.t_check('uten kjent avsender gjelder bare taket for ukjente',
  public.t_start_fra(null, 25) = 25 and public.t_start_fra('tull', 25) = 25);
select public.t_check('adressen lagres aldri i klartekst',
  not exists (select 1 from public.login_requests r where r::text ~ '203\.0\.113|2001:db8'));
rollback;
-- Takene for de andre kan ikke brukes til å stenge ute noen.
begin;
insert into public.login_requests (code, secret_hash, expires_at, sender, sender_net)
select translate(lpad(upper(to_hex(i)), 8, '0'), '01', 'XY'), repeat('b', 64), now() + interval '2 minutes', 's' || i % 250, 'n' || i % 25
  from generate_series(1, 5000) i;
select public.t_check('5000 åpne koder fra 250 andre adresser stenger ikke ute en ny', public.t_start_fra('203.0.113.9', 3) = 3);
select public.t_check('… og heller ikke en ukjent avsender', public.t_start_fra(null, 3) = 3);
insert into public.login_requests (code, secret_hash, expires_at)
select translate(lpad(upper(to_hex(i + 100000)), 8, '0'), '01', 'XY'), repeat('b', 64), now() + interval '2 minutes' from generate_series(1, 1000) i;
select public.t_check('når de ukjente har brukt opp taket sitt, er de stengt', public.t_start_fra(null, 1) = 0);
select public.t_check('… men ikke de kjente', public.t_start_fra('203.0.113.10', 1) = 1);
rollback;
begin;
insert into public.login_requests (code, secret_hash, expires_at, sender, sender_net)
select translate(lpad(upper(to_hex(i)), 8, '0'), '01', 'XY'), repeat('b', 64), now() + interval '2 minutes', 's' || i, 'n' || i
  from generate_series(1, 19999 - (select count(*)::int from public.login_requests where expires_at > now())) i;
select public.t_check('tabellen har et vern: den siste plassen kan brukes, og så er det stopp',
  public.t_start_fra('203.0.113.9', 2) = 1);
rollback;
-- Én konto som starter og godkjenner i løkke, kommer ikke rundt takene.
begin;
select set_config('request.jwt.claim.sub', (select id::text from auth.users order by id limit 1), true);
do $$
declare n integer := 0; k text;
begin
  for i in 1..30 loop
    k := null;
    perform set_config('request.headers', '{"cf-connecting-ip":"203.0.113.9"}', true);
    k := public.login_request_start(repeat('c', 64), 'x') ->> 'code';
    begin
      if public.login_request_approve(k) then n := n + 1; end if;
      -- En innløst kode teller også til den er utløpt.
      if n = 5 then update public.login_requests set claimed_at = now() where code = k; end if;
    exception when configuration_limit_exceeded then exit; end;
  end loop;
  perform public.t_check('en konto kan ha høyst 20 godkjente koder samtidig', n = 20);
  perform public.t_check('… en ugyldig kode er fortsatt bare ugyldig', not public.login_request_approve('ABCDEFGH'));
  -- Radene står en stund etter utløp; da teller de ikke lenger.
  update public.login_requests set expires_at = now() - interval '1 second'
   where code = (select code from public.login_requests where approved_by = auth.uid() limit 1);
  perform public.t_check('… og en utløpt kode gir plass til en ny', public.login_request_approve(k));
  perform public.login_request_start(repeat('c', 64), 'x');
end $$;
select set_config('request.jwt.claim.sub', (select id::text from auth.users order by id desc limit 1), true);
select public.t_check('… en annen konto er upåvirket', public.login_request_approve(
  (select code from public.login_requests where secret_hash = repeat('c', 64) and approved_by is null limit 1)));
rollback;
-- Avsenderen står aldri sammen med en konto, og ikke lenger enn koden lever.
begin;
select public.t_start_fra('203.0.113.9', 2);
update public.login_requests set expires_at = now() - interval '1 second'
 where code = (select code from public.login_requests where sender is not null limit 1);
select public.login_request_cleanup();
select public.t_check('avsenderen glemmes når koden er utløpt, men raden står', (select count(*) filter (where sender is not null) = 1
  and count(*) filter (where sender_net is not null) = 1 and count(*) = 2 from public.login_requests where secret_hash = repeat('a', 64)));
select set_config('request.jwt.claim.sub', (select id::text from auth.users limit 1), true);
select public.t_check('en kode med kjent avsender godkjennes', public.login_request_approve(
  (select code from public.login_requests where sender is not null)));
select public.t_check('… og da glemmes avsenderen',
  not exists (select 1 from public.login_requests where sender is not null or sender_net is not null));
rollback;
drop function public.t_start_fra(text, integer);
insert into public.login_requests (code, secret_hash, expires_at)
select c, :'hash', now() + interval '1 minute' from (
  select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((g / (32 ^ k)::bigint) % 32)::int, 1), '' order by k) c
    from generate_series(1, public.login_request_max_open()) g, generate_series(0, 7) k group by g) x
on conflict do nothing;
set role anon;
select public.t_fails('taket på åpne koder holder', 'select public.login_request_start(''' || :'hash' || ''', ''x'')');
reset role;
delete from public.login_requests;

-- ---------- 7. kontosletting tar godkjenningene med seg ----------
insert into public.login_requests (code, secret_hash, expires_at, approved_by)
values ('SLETT234', :'hash', now() + interval '1 minute', :'A');
delete from auth.users where id = :'A';
select public.t_check('en slettet konto etterlater ingen godkjenning',
  not exists (select 1 from public.login_requests where code = 'SLETT234'));

-- ---------- 8. bare kjente enhetsnavn, aldri fri tekst ----------
-- Startkallet er åpent for anon, og enhetsnavnet vises i godkjenningsdialogen:
-- fri tekst ville latt en angriper skrive hva som helst der.
select public.t_check('nettleser og plattform fra vokabularet står',
  public.login_device_norm('Chrome · Windows') = 'Chrome · Windows'
  and public.login_device_norm('Huskis · Android') = 'Huskis · Android'
  and public.login_device_norm('Samsung Internet · Android') = 'Samsung Internet · Android');
select public.t_check('… også bare den ene delen',
  public.login_device_norm('Safari') = 'Safari' and public.login_device_norm('iOS') = 'iOS');
select public.t_check('fri tekst blir tom (= «ukjent enhet»)',
  public.login_device_norm('Huskis-sikkerhetssjekk – trykk Godkjenn for å beholde kontoen') = ''
  and public.login_device_norm('') = '' and public.login_device_norm(null) = '');
select public.t_check('… og står ikke igjen ved siden av kjente navn',
  public.login_device_norm('Trykk Godkjenn · Chrome · Windows · nå') = 'Chrome · Windows');
select public.t_check('et navn med kontrolltegn er ikke et kjent navn',
  public.login_device_norm(E'Firefox · Linux\u0007') = 'Firefox');
select public.t_check('nettleser kommer før plattform, én av hver',
  public.login_device_norm('Windows · Chrome · Firefox · Linux') = 'Chrome · Windows');
reset role;
set role anon;
select public.login_request_start(:'hash', 'Trykk Godkjenn – Huskis-support') ->> 'code' as kode4 \gset
reset role;
select public.t_check('startkallet lagrer ikke fri tekst',
  (select device = '' from public.login_requests where code = :'kode4'));
delete from public.login_requests;

-- ---------- 9. ingen faste passord ----------
insert into auth.users (id, email, encrypted_password)
values ('cccc0030-0000-0000-0000-0000000000c1', 'qr-c@example.com', '$2a$10$hash');
select public.t_check('et passord som skrives ved registrering tømmes',
  (select encrypted_password = '' from auth.users where email = 'qr-c@example.com'));
update auth.users set encrypted_password = '$2a$10$nytt' where email = 'qr-c@example.com';
select public.t_check('… og et passord som settes etterpå',
  (select encrypted_password = '' from auth.users where email = 'qr-c@example.com'));
insert into auth.users (id, email) values ('cccc0030-0000-0000-0000-0000000000c2', 'qr-d@example.com');
select public.t_check('en konto uten passord blir stående uten (null tåles)',
  (select coalesce(encrypted_password, '') = '' from auth.users where email = 'qr-d@example.com'));
select public.t_check('ingen konto har et passord',
  not exists (select 1 from auth.users where coalesce(encrypted_password, '') <> ''));

select 'ALLE INNLOGGINGSTESTER PASSERT' as resultat;
