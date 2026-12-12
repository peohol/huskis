-- ============================================================
-- Driftsstempelet: hva som SIST ble installert og verifisert i produksjonen.
--
-- `.github/workflows/release.yml` skriver én rad per komponent ETTER at den er
-- installert og verifisert:
--
--   database   setup.sql + users-and-sharing.sql, når migreringen OG
--              smoke-testen er grønne
--   push-send  web push-senderen, når `supabase functions deploy` er grønn
--
-- Releaseplanen (.github/scripts/ci-omfang.js) leser radene og sammenligner
-- fingeravtrykket med filene i commiten som skal ut. Er de like, er akkurat
-- disse filene allerede installert, og migreringen/publiseringen hoppes over.
-- Alt annet — ingen rad, en tabell som ikke finnes, en lesing som feiler, en
-- release som stoppet før stempelet ble skrevet — gir en ny migrering. Fordi
-- stempelet ligger I databasen, følger det med en gjenoppretting fra backup:
-- en database rullet tilbake får det gamle stempelet, og migreres på nytt.
--
-- Databasen er to steg, fordi migreringen og verifiseringen er to jobber:
--
--   paabegynt  FØR migreringen: databasestempelet slettes (en halv migrering
--              er ikke det gamle skjemaet lenger), og kjøringen som migrerer
--              (`<run_id>-<run_attempt>`) registreres som påbegynt.
--   bekreft    ETTER en grønn smoke-test: den påbegynte raden fremmes til
--              stempel — men BARE hvis den fortsatt tilhører samme kjøring og
--              samme filer. Har en annen kjøring migrert imellom (f.eks. når en
--              eldre release kjøres på nytt med «Re-run failed jobs»), feiler
--              bekreftelsen, og intet stempel skrives. Neste release migrerer.
--   installert ett steg, for push-send: publiseringen og stempelet er i samme jobb.
--
-- Ikke en del av appens skjema: eget skjema, ikke eksponert gjennom API-et,
-- ingen tilgang for `anon`/`authenticated`. Idempotent.
--
-- Bruk (release.yml):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v handling=paabegynt|bekreft|installert \
--     -v komponent=database -v fingeravtrykk=<sha256> -v commit=<git-sha> \
--     -v kjoring=<run_id>-<run_attempt> -f supabase/drift-stempel.sql
-- ============================================================
begin;

create schema if not exists huskis_drift;
revoke all on schema huskis_drift from public;

create table if not exists huskis_drift.installert (
  komponent     text primary key check (komponent ~ '^[a-z][a-z-]*$'),
  fingeravtrykk text not null check (fingeravtrykk ~ '^[0-9a-f]{64}$'),
  commit_sha    text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  kjoring       text not null check (kjoring ~ '^[0-9]+-[0-9]+$'),
  installert_at timestamptz not null default now()
);
alter table huskis_drift.installert enable row level security;
revoke all on huskis_drift.installert from public;

create table if not exists huskis_drift.paabegynt (
  komponent     text primary key check (komponent ~ '^[a-z][a-z-]*$'),
  fingeravtrykk text not null check (fingeravtrykk ~ '^[0-9a-f]{64}$'),
  commit_sha    text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  kjoring       text not null check (kjoring ~ '^[0-9]+-[0-9]+$'),
  paabegynt_at  timestamptz not null default now()
);
alter table huskis_drift.paabegynt enable row level security;
revoke all on huskis_drift.paabegynt from public;

-- Supabase-rollene finnes ikke i enhver Postgres (testsuiten stubber dem).
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema huskis_drift from %I', r);
      execute format('revoke all on all tables in schema huskis_drift from %I', r);
    end if;
  end loop;
end $$;

-- psql-variablene kan ikke brukes inne i en $$-blokk; de går inn som
-- transaksjonslokale innstillinger.
select set_config('huskis_drift.handling',      :'handling',      true),
       set_config('huskis_drift.komponent',     :'komponent',     true),
       set_config('huskis_drift.fingeravtrykk', :'fingeravtrykk', true),
       set_config('huskis_drift.commit',        :'commit',        true),
       set_config('huskis_drift.kjoring',       :'kjoring',       true);

do $$
declare
  h  text := current_setting('huskis_drift.handling');
  k  text := current_setting('huskis_drift.komponent');
  fp text := current_setting('huskis_drift.fingeravtrykk');
  c  text := current_setting('huskis_drift.commit');
  kj text := current_setting('huskis_drift.kjoring');
begin
  if h = 'installert' then
    insert into huskis_drift.installert (komponent, fingeravtrykk, commit_sha, kjoring)
    values (k, fp, c, kj)
    on conflict (komponent) do update
      set fingeravtrykk = excluded.fingeravtrykk, commit_sha = excluded.commit_sha,
          kjoring = excluded.kjoring, installert_at = now();

  elsif h = 'paabegynt' then
    delete from huskis_drift.installert where komponent = k;
    insert into huskis_drift.paabegynt (komponent, fingeravtrykk, commit_sha, kjoring)
    values (k, fp, c, kj)
    on conflict (komponent) do update
      set fingeravtrykk = excluded.fingeravtrykk, commit_sha = excluded.commit_sha,
          kjoring = excluded.kjoring, paabegynt_at = now();

  elsif h = 'bekreft' then
    with fremmet as (
      delete from huskis_drift.paabegynt
       where komponent = k and kjoring = kj and fingeravtrykk = fp
      returning komponent, fingeravtrykk, commit_sha, kjoring
    )
    insert into huskis_drift.installert (komponent, fingeravtrykk, commit_sha, kjoring)
    select komponent, fingeravtrykk, commit_sha, kjoring from fremmet
    on conflict (komponent) do update
      set fingeravtrykk = excluded.fingeravtrykk, commit_sha = excluded.commit_sha,
          kjoring = excluded.kjoring, installert_at = now();
    if not found then
      raise exception 'Ingen påbegynt migrering av % fra kjøring % med disse filene — en annen kjøring har migrert siden. Intet stempel skrevet; start en ny release.', k, kj;
    end if;

  else
    raise exception 'Ukjent handling «%» (paabegynt, bekreft eller installert).', h;
  end if;
end $$;

commit;
