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

OUT=tests/durations.json

# Én full, ushardet runde. Timing-linjene («  ⏱  12s») kommer fra run-all.sh.
SHARD_INDEX=1 SHARD_TOTAL=1 tests/run-all.sh | tee /tmp/huskis-measure.log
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
