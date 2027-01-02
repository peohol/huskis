#!/usr/bin/env bash
# SAMTIDIGHET I QR-INNLOGGINGEN: takene per konto og per avsender holder også
# når kallene kommer på en gang. Kan ikke bevises fra én databaseøkt.
# Kjøres av run-tests.sh. Autoritativt: docs/innlogging.md.
set -euo pipefail
cd "$(dirname "$0")/.."

PSQL="psql -X -v ON_ERROR_STOP=1 --quiet --no-psqlrc -t -A"
K='10610000-0000-0000-0000-0000000000aa'
UT=$(mktemp -d); trap 'rm -rf "$UT"' EXIT
feil() { echo "FAIL: $1" >&2; exit 1; }

# samtidig <antall> <oppsett> <uttrykk med :i>: hver i sin økt, og alle holder
# transaksjonen åpen litt, så de overlapper. Å bli avvist av taket er lov.
samtidig() {
  local i p=()
  for i in $(seq 1 "$1"); do
    $PSQL -v i="$i" > "$UT/$i.out" 2>&1 <<SQL & p+=($!)
begin; $2; select $3; select pg_sleep(0.05); commit;
SQL
  done
  for i in "${p[@]}"; do wait "$i" || true; done
  if grep -h ERROR "$UT"/*.out | grep -v 'for mange innloggingsforespørsler'; then feil 'uventet feil i et av kallene'; fi
}

$PSQL >/dev/null <<SQL
insert into auth.users (id, email) values ('$K', 'loginrace@example.com') on conflict (id) do nothing;
delete from public.login_requests;
insert into public.login_requests (code, secret_hash, expires_at)
select 'RACEAA' || translate(lpad(i::text, 2, '0'), '01', 'XY'), repeat('d', 64), now() + interval '2 minutes' from generate_series(1, 30) i;
SQL
samtidig 30 "select set_config('request.jwt.claim.sub', '$K', true)" \
  "public.login_request_approve('RACEAA' || translate(lpad(:'i', 2, '0'), '01', 'XY'))"
n=$($PSQL -c "select count(*) from public.login_requests where approved_by = '$K'")
[ "$n" = 20 ] || feil "30 samtidige godkjenninger fra én konto ga $n, ventet 20"
echo 'PASS: 30 samtidige godkjenninger fra én konto stopper på 20'

$PSQL -c 'delete from public.login_requests'
samtidig 30 "select set_config('request.headers', '{\"cf-connecting-ip\":\"203.0.113.77\"}', true)" \
  "public.login_request_start(lpad(:'i', 64, 'e'), 'x')"
n=$($PSQL -c "select count(*) from public.login_requests")
[ "$n" = 20 ] || feil "30 samtidige koder fra én adresse ga $n, ventet 20"
echo 'PASS: 30 samtidige koder fra én adresse stopper på 20'

# Hver i sitt /64, men i samme /48: ti plasser igjen til de tretti.
$PSQL >/dev/null <<SQL
delete from public.login_requests;
select set_config('request.headers', '{"cf-connecting-ip":"2001:db8:77::1"}', false);
insert into public.login_requests (code, secret_hash, expires_at, sender, sender_net)
select 'NETT' || translate(lpad(i::text, 4, '0'), '01', 'XY'), repeat('d', 64), now() + interval '2 minutes', 's' || i, public.login_request_sender(48)
  from generate_series(1, public.login_request_max_open_net() - 10) i;
SQL
samtidig 30 "select set_config('request.headers', '{\"cf-connecting-ip\":\"2001:db8:77:' || :'i' || '::1\"}', true)" \
  "public.login_request_start(lpad(:'i', 64, 'f'), 'x')"
n=$($PSQL -c "select count(*) from public.login_requests")
[ "$n" = 200 ] || feil "samtidige koder fra ett /48 ga $n, ventet 200"
echo 'PASS: samtidige koder fra hvert sitt /64 i samme /48 stopper på 200'
$PSQL -c "delete from public.login_requests; delete from auth.users where id = '$K'"
