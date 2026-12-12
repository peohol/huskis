#!/usr/bin/env bash
# ============================================================
# Måler kjøretiden til hver testfil og skriver tests/durations.json — tallene
# tests/run-all.sh fordeler shardene etter.
#
# Den beste kilden er CI-rundene: de kjører på runnerne fordelingen gjelder
# for. `--ci` henter loggene fra de siste vellykkede rundene på GitHub (via
# `gh api`) og skriver MEDIANEN per fil — én treg runde flytter ingenting.
# Filer som ikke kjørte i noen av rundene, beholder tallet de hadde. Uten
# `--ci` kjøres suiten serielt lokalt, og det tar like lang tid som en ushardet
# runde.
#
# Uansett kilde er tallene RELATIVE: fordelingen trenger forholdet mellom
# filene, ikke absolutt veggklokke.
#
#   tests/measure.sh --ci          # de siste 5 rundene på GitHub
#   tests/measure.sh --ci 10       # de siste 10
#   tests/measure.sh               # lokalt, serielt
#   HUSKIS_URL=http://localhost:8000 tests/measure.sh
#
# Filene som feiler tas med som normalt — det er kjøretiden som måles, ikke
# resultatet. En rød runde her er likevel verdt å se på før tallene sjekkes inn.
# ============================================================
set -uo pipefail
cd "$(dirname "$0")/.."

OUT=${HUSKIS_DURATIONS:-tests/durations.json}

LOGG=$(mktemp /tmp/huskis-measure.XXXXXX)
trap 'rm -f "$LOGG"' EXIT

if [ "${1:-}" = "--ci" ]; then
  ANTALL=${2:-5}
  case "$ANTALL" in ''|*[!0-9]*) echo "✗ Antall runder må være et tall: $ANTALL" >&2; exit 2 ;; esac
  command -v gh >/dev/null || { echo "✗ --ci trenger GitHub-CLI-en (gh)" >&2; exit 2; }
  # owner/repo fra origin, med REPO som overstyring.
  REPO=${REPO:-$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')}
  # Testjobbene heter «Nettleser (shard i/n)» (før: «JS (shard i/n)») og
  # «Hurtigsjekker (node)».
  RUNDER=$(gh api "repos/$REPO/actions/workflows/ci.yml/runs?status=success&per_page=$ANTALL" --jq '.workflow_runs[].id') \
    || { echo "✗ Klarte ikke å hente rundene fra GitHub" >&2; exit 1; }
  [ -n "$RUNDER" ] || { echo "✗ Fant ingen vellykkede CI-runder" >&2; exit 1; }
  for RUNDE in $RUNDER; do
    JOBBER=$(gh api "repos/$REPO/actions/runs/$RUNDE/jobs?per_page=100" \
      --jq '.jobs[] | select(.conclusion == "success" and (.name | test("shard|Hurtigsjekker"))) | .id') || exit 1
    for JOBB in $JOBBER; do
      echo "  henter runde $RUNDE, jobb $JOBB"
      # Hver logglinje starter med et tidsstempel; det skrelles av så linjene
      # ser ut som en lokal run-all.sh-utskrift.
      gh api "repos/$REPO/actions/jobs/$JOBB/logs" \
        | sed -E 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z ?//' >> "$LOGG" || exit 1
    done
  done
else
  # Én full, ushardet runde. Timing-linjene («  ⏱  12s») kommer fra run-all.sh.
  SHARD_INDEX=1 SHARD_TOTAL=1 tests/run-all.sh | tee "$LOGG"
fi
echo

node - "$LOGG" "$OUT" <<'NODE'
const fs = require('fs');
const [log, out] = process.argv.slice(2);

// run-all.sh skriver «──────── tests/x.test.js ────────» og senere «  ⏱  12s».
const lines = fs.readFileSync(log, 'utf8').split('\n');
const maalt = {};
let current = null;
for (const line of lines) {
  const header = line.match(/^─+ (tests\/\S+\.test\.js) ─+$/);
  if (header) { current = header[1]; continue; }
  const timed = line.match(/^\s*⏱\s+(\d+)s$/);
  if (timed && current) { (maalt[current] = maalt[current] || []).push(Number(timed[1])); current = null; }
}
if (!Object.keys(maalt).length) { console.error('✗ Fant ingen timing-linjer i ' + log); process.exit(1); }

// Medianen per fil (én måling lokalt, flere fra CI). Filer som ikke ble målt
// nå, men som finnes, beholder det gamle tallet; slettede filer faller ut.
let gamle = {};
try { gamle = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {}
const durations = {};
for (const [f, v] of Object.entries(maalt)) {
  const s = v.slice().sort((a, b) => a - b);
  durations[f] = s[Math.floor(s.length / 2)];
}
for (const [f, v] of Object.entries(gamle)) if (!(f in durations) && fs.existsSync(f)) durations[f] = v;

const keys = Object.keys(durations).sort();
const ordered = {};
for (const k of keys) ordered[k] = durations[k];
fs.writeFileSync(out, JSON.stringify(ordered, null, 2) + '\n');

const total = keys.reduce((s, k) => s + durations[k], 0);
console.log(`✅ Skrev ${out}: ${keys.length} filer, ${total}s til sammen.`);
NODE
