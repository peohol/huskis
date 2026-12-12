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
-- Ikke en del av appens skjema: eget skjema, ikke eksponert gjennom API-et,
-- ingen tilgang for `anon`/`authenticated`. Idempotent.
--
-- Bruk (release.yml):
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v komponent=database \
--     -v fingeravtrykk=<sha256> -v commit=<git-sha> -f supabase/drift-stempel.sql
-- ============================================================
begin;

create schema if not exists huskis_drift;
revoke all on schema huskis_drift from public;

create table if not exists huskis_drift.installert (
  komponent     text primary key check (komponent ~ '^[a-z][a-z-]*$'),
  fingeravtrykk text not null check (fingeravtrykk ~ '^[0-9a-f]{64}$'),
  commit_sha    text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  installert_at timestamptz not null default now()
);
alter table huskis_drift.installert enable row level security;
revoke all on huskis_drift.installert from public;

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

insert into huskis_drift.installert (komponent, fingeravtrykk, commit_sha)
values (:'komponent', :'fingeravtrykk', :'commit')
on conflict (komponent) do update
  set fingeravtrykk = excluded.fingeravtrykk,
      commit_sha    = excluded.commit_sha,
      installert_at = now();

commit;
