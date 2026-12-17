#!/usr/bin/env node
/* ============================================================
   Vakt for det risikobaserte kontrollomfanget (.github/scripts/ci-omfang.js,
   docs/ci-og-testomfang.md).

   Planen er det som avgjør hva som IKKE kjøres — testene på en PR, testene
   etter merge, migreringen, pushfunksjonen og deployen. En feil her er derfor
   usynlig: en kontroll som ble hoppet over, er grønn. Testen kjører planen med
   SYNTETISKE endringer og produksjonstilstander og krever:

     1. representative endringer får riktig omfang — ren dokumentasjon, en
        avgrenset CSS-endring som PR #206, en vanlig funksjonsendring, felles
        kode med usikker påvirkning, database/tilgangskontroll, pushfunksjonen
     2. ukjent eller uklar påvirkning gir ALLTID mer, aldri mindre — og planen
        er monoton: flere endrede filer gir aldri færre kontroller
     3. releasen migrerer, publiserer og deployer når noe er endret, når en
        tidligere utrulling feilet, og når tilstanden ikke kan leses
     4. testene etter merge gjenbrukes BARE når PR-runden dekket alt som nå
        skal ut
     5. «Tester – samlet» er rød når en planlagt kontroll ikke ble grønn
     6. stemplene og fingeravtrykkene tåler søppel og endrer seg med innholdet

   Ren node-test — ingen server, ingen nettleser, ingen nettverk.

   Kjør:
     node tests/ci-omfang.test.js
   ============================================================ */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const O = require(path.join(ROOT, '.github', 'scripts', 'ci-omfang.js'));

let pass = 0, fail = 0;
function check(navn, ok, evidens) {
  if (ok) { pass++; console.log('PASS — ' + navn + (evidens ? '  [' + evidens + ']' : '')); }
  else { fail++; console.log('FAIL — ' + navn + (evidens ? '  [' + evidens + ']' : '')); }
}

const ktx = O.repoKontekst();
const ALLE_NETT = ktx.tester.filter((t) => t.nettleser).map((t) => t.fil);
const plan = (filer) => O.klassifiser(filer, ktx);
const kort = (p) => `hurtig=${p.hurtig} nettleser=${p.nettleser.length}/${ALLE_NETT.length} sql=${p.sql} bygg=${p.bygg} deploy=${p.deploy}`;
const alleNettleser = (p) => p.nettleser.length === ALLE_NETT.length;

/* ---- 0. Grunnlaget planen leser ---- */
check('nettlesertestene finnes av seg selv (de starter en nettleser)',
  ALLE_NETT.length > 50 && ktx.tester.length - ALLE_NETT.length >= 10,
  `${ALLE_NETT.length} nettleser, ${ktx.tester.length - ALLE_NETT.length} node`);
check('denne testen er en node-test (den kjøres i hurtigsjekkene)',
  ktx.tester.some((t) => t.fil === 'tests/ci-omfang.test.js' && !t.nettleser));
check('SKIP-lista leses fra build.js', ktx.skip && ktx.skip.has('docs') && ktx.skip.has('supabase'),
  ktx.skip ? [...ktx.skip].join(' ') : 'null');
check('sidekartet ser hovedappen og den offentlige oppskriftssiden',
  ktx.sider['index.html'] && ktx.sider['index.html'].has('app.js') &&
  ktx.sider['oppskrift.html'] && ktx.sider['oppskrift.html'].has('recipe-public.js') &&
  !ktx.sider['index.html'].has('recipe-public.js'));

/* ---- 1. Representative endringer ---- */
{
  const p = plan(['docs/oppskrifter.md', 'README.md', 'supabase/CLAUDE.md']);
  check('ren dokumentasjon: bare hurtigsjekkene — ingen apptester, bygg eller deploy',
    p.hurtig && !p.nettleser.length && !p.sql && !p.bygg && !p.deploy, kort(p));
}
{
  // En nettlesertest som leser et dokument, plukkes opp av navnet.
  const p = plan(['docs/mobilapp-plan.md']);
  check('… men et dokument en nettlesertest leser, tar med nettopp den testen',
    p.nettleser.includes('tests/sync-foreground.test.js') && p.nettleser.length < 5 && !p.bygg && !p.deploy,
    p.nettleser.join(', '));
}
{
  // PR #206: styles.css + testen + dokumentasjonen.
  const p = plan(['styles.css', 'tests/recipes.test.js', 'docs/oppskrifter.md']);
  check('avgrenset CSS-endring (som PR #206): nettleser + bygg, ingen SQL',
    p.hurtig && alleNettleser(p) && p.bygg && !p.sql && p.deploy && !p.full, kort(p));
}
{
  const p = plan(['recipe-public.js']);
  check('endring bare på den offentlige oppskriftssiden: bare testene som åpner den',
    p.nettleser.includes('tests/recipes.test.js') && p.nettleser.length < 10 && p.bygg && !p.sql,
    p.nettleser.join(', '));
}
{
  const p = plan(['tests/notes-tab.test.js']);
  check('endring i én nettlesertest: testen selv, ikke hele suiten',
    JSON.stringify(p.nettleser) === JSON.stringify(['tests/notes-tab.test.js']) && !p.bygg && !p.deploy, kort(p));
}
{
  const p = plan(['app.js', 'i18n.js', 'tests/notes-tab.test.js']);
  check('vanlig funksjonsendring (app.js): hele nettleserrunden + bygg, ingen SQL',
    alleNettleser(p) && p.bygg && p.hurtig && !p.sql && p.deploy, kort(p));
}
{
  const p = plan(['vendor/yjs-13.6.32.js']);
  check('felles kode med usikker påvirkning (vendor): hele nettleserrunden',
    alleNettleser(p) && p.bygg, kort(p));
  const q = plan(['ny-ukjent-mappe/.oppsett']);
  check('ukjent fil: FULL kontroll (også SQL) og deploy',
    q.full && alleNettleser(q) && q.sql && q.bygg && q.deploy, kort(q));
}
{
  for (const f of ['supabase/users-and-sharing.sql', 'supabase/setup.sql']) {
    const p = plan([f]);
    check(`database/tilgangskontroll (${path.basename(f)}): FULL kontroll`,
      p.full && p.sql && alleNettleser(p) && p.bygg && p.hurtig, kort(p));
  }
  const p = plan(['supabase/tests/test-push.sql']);
  check('bare SQL-testene: SQL-suiten, ikke nettleseren', p.sql && !p.nettleser.length && !p.deploy, kort(p));
}
{
  const p = plan(['supabase/functions/push-send/index.ts']);
  check('pushfunksjonen: hurtigsjekkene (push-auth, push-crypto) — ikke nettleser, ikke deploy av appen',
    p.hurtig && !p.nettleser.length && !p.sql && !p.deploy, kort(p));
}
{
  const p = plan(['supabase/functions/mcp/lib/tools/write.ts']);
  check('MCP-serveren: hurtigsjekkene og SQL-jobben (der Deno-testene kjører) — ikke nettleser, ikke deploy av appen',
    p.hurtig && p.sql && !p.nettleser.length && !p.deploy, kort(p));
  for (const f of O.MCP_DELT) {
    const q = plan([f]);
    check(`delt regel (${f}): appens tester OG MCP-serverens (SQL-jobben)`, q.sql && q.deploy && q.hurtig, kort(q));
  }
  const q = plan(['app.js']);
  check('app.js alene røres ikke av MCP-serveren: ingen SQL-jobb', !q.sql, kort(q));
}
{
  for (const f of ['.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/scripts/ci-omfang.js',
    'tests/run-all.sh', 'tests/shard.js', 'supabase/drift-stempel.sql']) {
    const p = plan([f]);
    check(`test-/utrullingsløpet selv (${f}): FULL kontroll`, p.full && p.sql && alleNettleser(p), kort(p));
  }
  const p = plan(['.github/workflows/android-debug.yml']);
  check('en Android-workflow: hurtigsjekkene (den har egne stifiltre)', p.hurtig && !p.nettleser.length && !p.deploy, kort(p));
}
{
  const p = plan(['tests/durations.json']);
  check('kjøretidsmålingene: bare hurtigsjekkene (fordelingen vaktes der)', p.hurtig && !p.nettleser.length && !p.bygg, kort(p));
  const q = plan(['tests/dnd-gestures.js']);
  check('en testhjelper: testene som bruker den', q.nettleser.length > 3 && !alleNettleser(q), `${q.nettleser.length} tester`);
  const brukere = ktx.tester.filter((t) => t.nettleser && /require\(['"]\.\/dnd-gestures/.test(t.kilde)).map((t) => t.fil);
  check('… også de som krever den uten .js-endelsen',
    brukere.length > 0 && brukere.every((t) => q.nettleser.includes(t)), brukere.filter((t) => !q.nettleser.includes(t)).join(', ') || `${brukere.length} brukere`);
}
{
  const p = plan([]);
  check('ingen endringer: ingen kontroller', !p.hurtig && !p.nettleser.length && !p.sql && !p.bygg && !p.deploy, kort(p));
}

/* ---- 2. Monotont, og fail closed ---- */
{
  const utvalg = ['docs/a.md', 'styles.css', 'recipe-public.js', 'tests/notes-tab.test.js', 'app.js',
    'supabase/users-and-sharing.sql', 'supabase/functions/push-send/index.ts', 'supabase/tests/test-push.sql',
    'android/app/build.gradle', 'vercel.json', 'tests/durations.json', '.gitignore', 'docs/mobilapp-plan.md'];
  const brudd = [];
  for (const a of utvalg) for (const b of utvalg) {
    const pa = plan([a]), pab = plan([a, b]);
    if (!O.dekker(pab, pa) || (pa.deploy && !pab.deploy) || (pa.full && !pab.full)) brudd.push(a + ' + ' + b);
  }
  check('flere endrede filer gir aldri færre kontroller', brudd.length === 0, brudd.slice(0, 3).join('; ') || `${utvalg.length ** 2} par`);

  // Hver fil i repoet får et svar uten å kaste, og de publiserte filene
  // krever alltid bygg + deploy.
  const filer = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const feil = [];
  for (const f of filer) {
    try {
      const b = O.vurderFil(f, ktx);
      if (!b.grunn) feil.push(f + ': ingen grunn');
      if (!b.hurtig) feil.push(f + ': ingen hurtigsjekker');
    } catch (e) { feil.push(f + ': ' + e.message); }
  }
  check('hver fil i repoet klassifiseres, med en grunn', feil.length === 0, feil.slice(0, 3).join('; ') || `${filer.length} filer`);

  const utenSkip = Object.assign({}, ktx, { skip: null });
  const p = O.klassifiser(['styles.css'], utenSkip);
  check('kan ikke build.js leses, behandles appfiler som ukjente: FULL', p.full && p.sql, kort(p));
}

/* ---- 3. Release: hva må ut? ---- */
const A = 'a'.repeat(64), B = 'b'.repeat(64), C = 'c'.repeat(64);
const LIVE = '1'.repeat(40);
const D = 'd'.repeat(64), E = 'e'.repeat(64);
const fp = { database: A, push: B, mcp: D };
const installert = { database: A, 'push-send': B, mcp: D };
const release = (o) => O.planleggRelease(Object.assign({ tving: false, fp, gjenbruk: null, forrigeDiff: null }, o), ktx);
const prod = (liveDiff, stempler = installert) => ({ liveCommit: LIVE, liveDiff, stempler });
const sjekkSmoke = [];
function rel(navn, o, forventet) {
  const r = release(o);
  sjekkSmoke.push(r);
  const avvik = Object.entries(forventet).filter(([k, v]) => (k === 'test' ? r.test.modus : r[k]) !== v);
  check(navn, avvik.length === 0,
    `migrer=${r.migrer} push=${r.push} mcp=${r.mcp} deploy=${r.deploy} smoke=${r.smoke} test=${r.test.modus}${r.test.base ? '@' + r.test.base.slice(0, 7) : ''}` +
    (avvik.length ? ' — forventet ' + JSON.stringify(Object.fromEntries(avvik)) : ''));
  return r;
}

rel('release, ren dokumentasjon: ingenting kjøres utover planen',
  { prod: prod(['docs/a.md', 'CLAUDE.md']) },
  { migrer: false, push: false, deploy: false, smoke: false, test: 'hopp' });
rel('release, CSS (PR #206) testet grønt i PR-en: deploy uten migrering, pushfunksjon eller nye tester',
  { prod: prod(['styles.css', 'tests/recipes.test.js']), gjenbruk: { ok: true, grunn: 'PR #206' },
    forrigeDiff: ['styles.css', 'tests/recipes.test.js'] },
  { migrer: false, push: false, deploy: true, smoke: true, test: 'hopp' });
rel('release, CSS men PR-runden kan ikke gjenbrukes: risikobasert testing fra produksjonens commit',
  { prod: prod(['styles.css']), gjenbruk: { ok: false, grunn: 'ikke oppdatert mot main' } },
  { migrer: false, deploy: true, test: 'base' });
rel('release, vanlig funksjonsendring: deploy og risikobasert testing',
  { prod: prod(['app.js', 'i18n.js']) },
  { migrer: false, push: false, deploy: true, smoke: true, test: 'base' });
rel('release, skjemaendring testet fullt i PR-en: migrering, gjenbrukt testrunde',
  { prod: prod(['supabase/users-and-sharing.sql', 'app.js']), fp: { database: C, push: B, mcp: D },
    gjenbruk: { ok: true, grunn: 'PR' }, forrigeDiff: ['supabase/users-and-sharing.sql', 'app.js'] },
  { migrer: true, push: false, deploy: true, smoke: true, test: 'hopp' });
rel('release, skjemaendring uten gjenbrukbar PR-runde: migrering og FULL testing',
  { prod: prod(['supabase/users-and-sharing.sql']), fp: { database: C, push: B, mcp: D } },
  { migrer: true, smoke: true, test: 'full' });
rel('release, pushfunksjonen endret: publiseres, appen deployes ikke, ingen migrering',
  { prod: prod(['supabase/functions/push-send/index.ts']), fp: { database: A, push: C, mcp: D } },
  { migrer: false, push: true, mcp: false, deploy: false, smoke: true, test: 'base' });
rel('release, MCP-serveren endret: publiseres, appen deployes ikke, ingen migrering',
  { prod: prod(['supabase/functions/mcp/lib/mcp.ts']), fp: { database: A, push: B, mcp: E } },
  { migrer: false, push: false, mcp: true, deploy: false, smoke: true, test: 'base' });
rel('release, delt oppskriftsregel endret: både appen og MCP-serveren ut',
  { prod: prod(['recipe-core.js']), fp: { database: A, push: B, mcp: E } },
  { migrer: false, push: false, mcp: true, deploy: true, smoke: true, test: 'base' });
rel('release etter en mislykket publisering av MCP-serveren: publiserer igjen',
  { prod: prod(['docs/a.md'], { database: A, 'push-send': B }) },
  { migrer: false, push: false, mcp: true, smoke: true });

/* Tidligere mislykkede utrullinger. Stempelet skrives først ETTER en
   verifisert installasjon, så en feilet migrering etterlater det gamle. */
rel('release etter en mislykket produksjonsmigrering (bare dokumentasjon siden): migrerer igjen, fullt testet',
  { prod: { liveCommit: LIVE, liveDiff: ['supabase/users-and-sharing.sql', 'app.js', 'docs/a.md'], stempler: { database: A, 'push-send': B, mcp: D } },
    fp: { database: C, push: B, mcp: D }, gjenbruk: { ok: true, grunn: 'docs-PR' }, forrigeDiff: ['docs/a.md'] },
  { migrer: true, deploy: true, smoke: true, test: 'full' });
rel('release der migreringen lyktes men stempelet aldri ble skrevet: migrerer igjen (trygt — idempotent)',
  { prod: prod(['docs/a.md'], { 'push-send': B, mcp: D }) },
  { migrer: true, smoke: true, test: 'full' });
rel('release etter en mislykket publisering av pushfunksjonen: publiserer igjen',
  { prod: prod(['docs/a.md'], { database: A, mcp: D }) },
  { migrer: false, push: true, mcp: false, smoke: true });
rel('release der stemplene ikke kunne leses: migrerer og publiserer, fullt testet',
  { prod: { liveCommit: LIVE, liveDiff: ['docs/a.md'], stempler: null } },
  { migrer: true, push: true, mcp: true, smoke: true, test: 'full' });
rel('release der produksjonens commit er ukjent: deployer, fullt testet',
  { prod: { liveCommit: null, liveDiff: null, stempler: installert } },
  { migrer: false, deploy: true, smoke: true, test: 'full' });
rel('release der produksjonens commit ikke er i historikken: deployer, fullt testet',
  { prod: { liveCommit: LIVE, liveDiff: null, stempler: installert } },
  { deploy: true, test: 'full' });
rel('manuell release: alt kjøres og alt testes, uansett stempler',
  { tving: true, prod: prod([]) },
  { migrer: true, push: true, mcp: true, deploy: true, smoke: true, test: 'full' });

/* Gjenbruk av PR-runden krever at den DEKKET alt som nå skal ut. */
rel('gjenbruk avslås når produksjonen henger etter med en utestet appendring',
  { prod: prod(['app.js', 'docs/a.md']), gjenbruk: { ok: true, grunn: 'docs-PR' }, forrigeDiff: ['docs/a.md'] },
  { deploy: true, test: 'base' });
rel('gjenbruk avslås når PR-runden er «ok» men endringene ikke kunne leses',
  { prod: prod(['app.js']), gjenbruk: { ok: true, grunn: 'PR' }, forrigeDiff: null },
  { test: 'base' });
rel('gjenbruk godtas når produksjonen bare henger etter med dokumentasjon',
  { prod: prod(['styles.css', 'docs/a.md']), gjenbruk: { ok: true, grunn: 'PR' }, forrigeDiff: ['styles.css'] },
  { deploy: true, test: 'hopp' });

check('smoke-testen kjører hver gang noe skal ut (smoke = migrer ∨ push ∨ mcp ∨ deploy)',
  sjekkSmoke.every((r) => r.smoke === (r.migrer || r.push || r.mcp || r.deploy)), `${sjekkSmoke.length} planer`);
check('ingen plan hopper over testene når noe skal ut, uten en grunn',
  sjekkSmoke.every((r) => !r.smoke || r.test.modus !== 'hopp' || /PR/.test(r.test.grunn)));

/* ---- 5. «Tester – samlet» ---- */
{
  const ja = { hurtig: 'true', nettleser: 'true', sql: 'false', bygg: 'true' };
  const ok = { hurtig: 'success', nettleser: 'success', sql: 'skipped', bygg: 'success' };
  check('samlet: grønn når planlagte jobber er grønne og resten hoppet over',
    O.vurderSamlet('success', ja, ok).length === 0);
  check('samlet: rød når en planlagt jobb feilet',
    O.vurderSamlet('success', ja, Object.assign({}, ok, { nettleser: 'failure' })).length === 1);
  check('samlet: rød når en planlagt jobb ble hoppet over',
    O.vurderSamlet('success', ja, Object.assign({}, ok, { bygg: 'skipped' })).length === 1);
  check('samlet: rød når en planlagt jobb ble avbrutt',
    O.vurderSamlet('success', ja, Object.assign({}, ok, { hurtig: 'cancelled' })).length === 1);
  check('samlet: rød når planen feilet (da er alt hoppet over)',
    O.vurderSamlet('failure', {}, { hurtig: 'skipped', nettleser: 'skipped', sql: 'skipped', bygg: 'skipped' }).length > 0);
  check('samlet: rød når planen ga et uventet svar',
    O.vurderSamlet('success', Object.assign({}, ja, { sql: '' }), ok).length === 1);
  check('samlet: rød når en jobb kjørte uten å være planlagt (plan og workflow i utakt)',
    O.vurderSamlet('success', ja, Object.assign({}, ok, { sql: 'success' })).length === 1);
}

/* ---- 6. Stempler og fingeravtrykk ---- */
{
  check('stempler: en feilet lesing gir null («vet ikke»)', O.lesStempler('FEIL') === null && O.lesStempler('') === null && O.lesStempler(undefined) === null);
  const s = O.lesStempler(`database|${A}\npush-send|${B}\nsøppel\nnoe|${'A'.repeat(64)}\n`);
  check('stempler: gyldige linjer leses, søppel ignoreres',
    s && s.database === A && s['push-send'] === B && Object.keys(s).length === 2, JSON.stringify(s));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-omfang-'));
  try {
    fs.writeFileSync(path.join(tmp, 'a.sql'), 'select 1;');
    fs.writeFileSync(path.join(tmp, 'b.sql'), 'select 2;');
    const f1 = O.fingeravtrykk(['a.sql', 'b.sql'], tmp);
    check('fingeravtrykket er uavhengig av rekkefølgen filene oppgis i', f1 === O.fingeravtrykk(['b.sql', 'a.sql'], tmp));
    fs.writeFileSync(path.join(tmp, 'b.sql'), 'select 3;');
    check('… og endres når én byte endres', f1 !== O.fingeravtrykk(['a.sql', 'b.sql'], tmp));
    fs.writeFileSync(path.join(tmp, 'ab.sql'), 'select 1;select 3;');
    fs.writeFileSync(path.join(tmp, 'tom.sql'), '');
    check('… og kan ikke lures ved å flytte innhold mellom filer',
      O.fingeravtrykk(['a.sql', 'b.sql'], tmp) !== O.fingeravtrykk(['ab.sql', 'tom.sql'], tmp));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  const ekte = O.fingeravtrykkene();
  check('fingeravtrykkene av repoets skjema og funksjoner er sha256 og ulike',
    ['database', 'push', 'mcp', 'innlogging'].every((k) => /^[0-9a-f]{64}$/.test(ekte[k])) &&
    new Set([ekte.database, ekte.push, ekte.mcp, ekte.innlogging]).size === 4);
  /* MCP-serverens fingeravtrykk: det som publiseres (ikke testene, ikke den
     genererte shared/), pluss NØYAKTIG appfilene bygg-delt.mjs pakker inn. */
  const bygg = fs.readFileSync(path.join(ROOT, O.MCP_DIR, 'bygg-delt.mjs'), 'utf8');
  const lest = [...bygg.matchAll(/(?:commonjs\(|join\(ROT, )'([^']+)'/g)].map((m) => m[1]).sort();
  check('MCP_DELT er nøyaktig filene bygg-delt.mjs pakker inn',
    JSON.stringify(lest) === JSON.stringify([...O.MCP_DELT].sort()), lest.join(', '));
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-mcp-'));
  try {
    const skriv = (f, t) => { fs.mkdirSync(path.dirname(path.join(tmp2, f)), { recursive: true }); fs.writeFileSync(path.join(tmp2, f), t); };
    for (const f of [...O.DB_FILER, ...O.MCP_DELT, ...O.INNLOGGING_FILER]) skriv(f, f);
    skriv('supabase/functions/push-send/index.ts', 'p');
    skriv(O.MCP_DIR + '/index.ts', 'm');
    skriv(O.LOGIN_DIR + '/index.ts', 'l');
    skriv(O.AUTH_DIR + '/config.mjs', 'a');
    const f0 = O.fingeravtrykkene(tmp2).mcp;
    skriv(O.MCP_DIR + '/test/x.test.ts', 't');
    skriv(O.MCP_DIR + '/shared/recipe-core.mjs', 'generert');
    check('… endres ikke av serverens tester eller den genererte shared/', f0 === O.fingeravtrykkene(tmp2).mcp);
    skriv(O.MCP_DIR + '/lib/ny.ts', 'n');
    const f1 = O.fingeravtrykkene(tmp2).mcp;
    skriv('note-core.js', 'endret');
    check('… men av serverkoden og av en delt regel', f1 !== f0 && O.fingeravtrykkene(tmp2).mcp !== f1);
    /* Innloggingen: funksjonen, oppsettet, malene det sender og adressen det
       leser rp-id-en fra. En endret mal SKAL gi en ny publisering. */
    const i0 = O.fingeravtrykkene(tmp2).innlogging;
    skriv('supabase/email-templates/magic-link.html', 'ny mal');
    const i1 = O.fingeravtrykkene(tmp2).innlogging;
    skriv('config.js', 'ny adresse');
    const i2 = O.fingeravtrykkene(tmp2).innlogging;
    skriv(O.AUTH_DIR + '/config.mjs', 'nytt oppsett');
    check('innloggingens fingeravtrykk endres av malen, adressen og oppsettet',
      i0 !== i1 && i1 !== i2 && i2 !== O.fingeravtrykkene(tmp2).innlogging);
  } finally { fs.rmSync(tmp2, { recursive: true, force: true }); }
  check('INNLOGGING_FILER er nøyaktig malene config.mjs sender, pluss adressen og hjelperen',
    (() => {
      const k = fs.readFileSync(path.join(ROOT, O.AUTH_DIR, 'config.mjs'), 'utf8');
      const maler = [...k.matchAll(/mal\('([^']+)'\)/g)].map((m) => 'supabase/email-templates/' + m[1]);
      const idx = fs.readFileSync(path.join(ROOT, O.LOGIN_DIR, 'index.ts'), 'utf8');
      const imp = [...idx.matchAll(/from '\.\.\/([^']+)'/g)].map((m) => 'supabase/functions/' + m[1]);
      return JSON.stringify([...maler, ...imp, 'config.js'].sort()) === JSON.stringify([...O.INNLOGGING_FILER].sort());
    })(), O.INNLOGGING_FILER.join(', '));
  check('databasens fingeravtrykk dekker nøyaktig filene migreringen kjører',
    O.DB_FILER.every((f) => fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8').includes('run_sql ' + f)),
    O.DB_FILER.join(', '));
}

/* ---- 7. Kommentarer er ikke avhengigheter ---- */
{
  const k = O.utenKommentarer("// se docs/a.md\nconst x = 'http://h/oppskrift.html'; /* docs/b.md */ les('docs', \"c.md\");");
  check('nevner-regelen ser strenger, ikke kommentarer',
    k.includes('oppskrift.html') && k.includes('c.md') && !k.includes('a.md') && !k.includes('b.md'), JSON.stringify(k));
}

/* ---- 8. Antall shards ---- */
{
  const v = { 'tests/a.test.js': 200, 'tests/b.test.js': 100, 'tests/c.test.js': 10 };
  check('shards: små utvalg får én', O.antallShards(['tests/c.test.js'], v, 8, 300) === 1);
  check('shards: store utvalg deles, men aldri over taket',
    O.antallShards(Object.keys(v), v, 8, 100) === 3 && O.antallShards(Object.keys(v), v, 2, 10) === 2);
}

console.log('\n==== ' + pass + '/' + (pass + fail) + ' PASS ====');
process.exit(fail === 0 ? 0 : 1);
