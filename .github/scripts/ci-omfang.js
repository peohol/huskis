#!/usr/bin/env node
/* ============================================================
   Risikobasert kontrollomfang for CI og release — docs/ci-og-testomfang.md.

   ÉN fil bestemmer hva som kjøres, både på en pull request og etter merge:

     · hvilke kontroller en endring trenger (hurtigsjekkene, nettlesertestene,
       SQL-suiten, bygget), ut fra de SAMLEDE endrede filene — aldri ut fra én
       commit eller trådens egen vurdering
     · i release: om databasen må migreres, om pushfunksjonen må publiseres og
       om frontenden må deployes — sammenlignet med det som faktisk er
       installert i produksjon, ikke med forrige commit
     · om testene etter merge kan gjenbrukes fra PR-en, fordi NØYAKTIG den samme
       koden allerede er testet med minst like stort omfang

   Grunnregelen er FAIL CLOSED: ukjent fil, ukjent produksjonstilstand,
   manglende svar fra GitHub eller databasen → bredere kontroll, aldri smalere.

   Avgjørelsene er rene funksjoner (eksportert for tests/ci-omfang.test.js, som
   kjører dem med syntetiske endringer). Alt som snakker med git, GitHub og
   produksjon står samlet nederst, i kommandoene.

   Kommandoer (brukes av .github/workflows/ci.yml og release.yml):
     node .github/scripts/ci-omfang.js ci        # planen for én testrunde
     node .github/scripts/ci-omfang.js release   # planen for én release
     node .github/scripts/ci-omfang.js samlet    # «Tester – samlet»: stemmer
                                                 # resultatene med planen?
     node .github/scripts/ci-omfang.js vis <base> [head]   # lokalt: hva ville CI
                                                 # kjørt for disse endringene?
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');

/* Kontrollene en testrunde kan bestå av. Rekkefølgen er visningsrekkefølgen. */
const KONTROLLER = {
  hurtig: 'Hurtigsjekker (node-testene: tekst, kontrakter, konfigurasjon)',
  nettleser: 'Nettlesertestene (Playwright mot mock-backenden)',
  sql: 'SQL-suiten (nytt, eldre og halvmigrert skjema + smoke-testen + MCP-serveren)',
  bygg: 'Produksjonsbygget (node build.js)',
};

/* ---- Filene i repoet ---------------------------------------------------- */

function les(rel, root = ROOT) {
  try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; }
}

/* En test er en nettlesertest hvis den starter en nettleser. Lest av kilden,
   ikke av en liste — en ny test havner i riktig gruppe av seg selv. */
function erNettlesertest(kilde) {
  return /\.launch\(/.test(kilde || '');
}

/* Koden uten kommentarer. Nevner-regelen skal se det en test faktisk BRUKER —
   en henvisning i en kommentar («se docs/varsler.md») gjør ikke dokumentet til
   en avhengighet. Strengene står igjen, for det er der stier og sider står. */
function utenKommentarer(kilde) {
  let ut = '', i = 0, streng = null;
  while (i < kilde.length) {
    const c = kilde[i], n = kilde[i + 1];
    if (streng) {
      ut += c;
      if (c === '\\') { ut += n || ''; i += 2; continue; }
      if (c === streng) streng = null;
      i++; continue;
    }
    if (c === '/' && n === '*') { const s = kilde.indexOf('*/', i + 2); i = s === -1 ? kilde.length : s + 2; continue; }
    if (c === '/' && n === '/') { const s = kilde.indexOf('\n', i); i = s === -1 ? kilde.length : s; continue; }
    if (c === '/' && /(^|[(,=:[!&|?{};+\-*%<>~^]|\breturn|\btypeof)\s*$/.test(ut.slice(-12))) {
      // Et regex-literal: kopieres som det er, så en ' eller ` i det ikke
      // åpner en «streng» som sluker resten av fila.
      let j = i + 1, klasse = false;
      while (j < kilde.length && kilde[j] !== '\n') {
        if (kilde[j] === '\\') { j += 2; continue; }
        if (kilde[j] === '[') klasse = true;
        else if (kilde[j] === ']') klasse = false;
        else if (kilde[j] === '/' && !klasse) break;
        j++;
      }
      ut += kilde.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === "'" || c === '"' || c === '`') streng = c;
    ut += c; i++;
  }
  return ut;
}

/* Repoets testfiler, med kilden lest én gang. */
function testkatalog(root = ROOT) {
  const dir = path.join(root, 'tests');
  const filer = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
  return filer.map((f) => {
    const fil = 'tests/' + f;
    const kilde = les(fil, root) || '';
    return { fil, kilde, kode: utenKommentarer(kilde), nettleser: erNettlesertest(kilde) };
  });
}

/* Hvilke filer hver HTML-side laster (`src=`/`href=` til lokale filer).
   Hovedappen er index.html; de andre sidene (i dag den offentlige
   oppskriftssiden) er egne innganger med et smalere sett tester. */
function sidekart(root = ROOT) {
  const sider = fs.readdirSync(root).filter((f) => f.endsWith('.html')).sort();
  const kart = {};
  for (const side of sider) {
    const html = les(side, root) || '';
    const refs = new Set([side]);
    for (const m of html.matchAll(/\b(?:src|href)="([^"#?:]+)"/g)) {
      const ref = m[1].replace(/^\.\//, '');
      if (ref && !ref.endsWith('/')) refs.add(ref);
    }
    kart[side] = refs;
  }
  return kart;
}

/* SKIP-lista i build.js er sannheten om hva som IKKE publiseres. */
function byggSkip(root = ROOT) {
  const kilde = les('build.js', root) || '';
  const m = kilde.match(/const SKIP = new Set\(\[([\s\S]*?)\]\)/);
  if (!m) return null; // ukjent → behandles som «alt publiseres» (bredere)
  return new Set([...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
}

function repoKontekst(root = ROOT) {
  return { tester: testkatalog(root), sider: sidekart(root), skip: byggSkip(root) };
}

/* ---- Reglene ------------------------------------------------------------- */

/* Endringer som alltid gir FULL kontroll, uansett hva annet PR-en gjør.
   Kort med vilje: alt som ikke står her og ikke er kjent nedenfor, behandles
   også som fullt — så en glemt regel gir for mye testing, ikke for lite. */
const FULL = [
  { re: /^supabase\/(setup|users-and-sharing)\.sql$/,
    grunn: 'databaseskjema, tilgangskontroll og deling', deploy: false },
  { re: /^supabase\/drift-stempel\.sql$/,
    grunn: 'stempelet som avgjør om produksjonen migreres', deploy: false },
  { re: /^\.github\/workflows\/(ci|release)\.yml$/,
    grunn: 'test- og utrullingsløpet selv', deploy: true },
  { re: /^\.github\/scripts\//,
    grunn: 'test- og utrullingsløpet selv', deploy: true },
  { re: /^tests\/(run-all\.sh|shard\.js)$/,
    grunn: 'testkjøreren selv', deploy: false },
];

function tomtBehov() {
  return { hurtig: false, nettleser: new Set(), alleNettleser: false, sql: false, bygg: false, deploy: false };
}

/* Én fil → hvilke kontroller den krever, og hvorfor. Første treff vinner. */
function vurderFil(fil, ktx) {
  const b = tomtBehov();
  const full = (grunn, deploy) => Object.assign(b, {
    hurtig: true, alleNettleser: true, sql: true, bygg: true, deploy, full: true, grunn,
  });

  for (const r of FULL) if (r.re.test(fil)) return full(r.grunn, r.deploy);

  // Selve testfilene: testen selv, ikke hele suiten.
  if (/^tests\/[^/]+\.test\.js$/.test(fil)) {
    const t = ktx.tester.find((x) => x.fil === fil);
    b.hurtig = true;
    if (t && t.nettleser) b.nettleser.add(fil);
    b.grunn = t ? 'testen selv' : 'slettet test';
    return b;
  }
  if (fil === 'tests/durations.json') {
    b.hurtig = true; b.grunn = 'kjøretidsmålingene (fordelingen på shards)';
    return b;
  }
  // Dokumentasjon: ingen apptester, ikke bygg, ikke utrulling. Node-testene
  // som leser dokumentene er med i hurtigsjekkene, og en nettlesertest som
  // leser dokumentet plukkes opp av nevner-regelen.
  if (fil.endsWith('.md') || fil.startsWith('docs/')) {
    b.hurtig = true; b.grunn = 'dokumentasjon uten driftseffekt';
    return b;
  }
  if (/^supabase\/(smoke-test\.sql|tests\/)/.test(fil)) {
    b.hurtig = true; b.sql = true; b.grunn = 'SQL-testene og deploy-porten';
    return b;
  }
  if (fil.startsWith(MCP_DIR + '/')) {
    // Serverens egne tester kjører mot den samme Postgres-en som SQL-suiten.
    b.hurtig = true; b.sql = true; b.grunn = 'MCP-serveren (Deno-testene kjøres i SQL-jobben)';
    return b;
  }
  if (fil.startsWith('supabase/functions/')) {
    b.hurtig = true; b.grunn = 'edge-funksjonene (node-testene dekker dem)';
    return b;
  }
  if (fil.startsWith('supabase/email-templates/') || fil.startsWith(AUTH_DIR + '/')) {
    b.hurtig = true; b.grunn = 'Auth-oppsettet og e-postmalene (synkes av releasen)';
    return b;
  }
  if (fil.startsWith('.github/')) {
    // Android-workflowene har egne stifiltre og kjører seg selv.
    b.hurtig = true; b.grunn = 'annen workflow (vaktes av release-pipeline-testen)';
    return b;
  }
  if (/^(android\/|capacitor\.config\.json$|package(-lock)?\.json$)/.test(fil)) {
    b.hurtig = true; b.bygg = true; b.deploy = true;
    b.grunn = 'mobilskallet (Android-workflowene kjører på egne stifiltre)';
    return b;
  }
  if (fil === 'build.js' || fil === 'vercel.json') {
    b.hurtig = true; b.bygg = true; b.deploy = true;
    b.grunn = 'bygget og leveransen (headere, CSP)';
    return b;
  }
  if (fil.startsWith('tests/')) {
    // En hjelpefil: testene som bruker den. Brukes den av ingen, vet vi ikke
    // hva den påvirker — da hele nettleserrunden.
    b.hurtig = true;
    const brukere = nevnere(fil, ktx);
    if (brukere.length) { brukere.forEach((t) => b.nettleser.add(t)); b.grunn = 'testhjelper'; }
    else { b.alleNettleser = true; b.grunn = 'testhjelper uten kjente brukere'; }
    return b;
  }

  // Det som publiseres: appens egne filer.
  const topp = fil.split('/')[0];
  // build.js hopper over SKIP-lista, .md og alt som begynner med punktum.
  const publiseres = ktx.skip && !ktx.skip.has(topp) && !fil.endsWith('.md') &&
    !fil.split('/').some((del) => del.startsWith('.'));
  if (publiseres) {
    b.hurtig = true; b.bygg = true; b.deploy = true;
    const sider = Object.entries(ktx.sider).filter(([, refs]) => refs.has(fil)).map(([s]) => s);
    if (sider.length && !sider.includes('index.html')) {
      // Bare en egen side laster den: testene som åpner den siden.
      for (const side of sider) nevnere(side, ktx).forEach((t) => b.nettleser.add(t));
      b.grunn = 'lastes bare av ' + sider.join(', ');
      if (!b.nettleser.size) { b.alleNettleser = true; b.grunn += ' (ingen test åpner siden)'; }
    } else {
      b.alleNettleser = true;
      b.grunn = sider.length ? 'felles app-kode (lastes av hovedappen)' : 'publisert fil uten kjent side — kan lastes av app.js';
    }
    if (MCP_DELT.includes(fil)) { b.sql = true; b.grunn += '; delt med MCP-serveren (testene i SQL-jobben)'; }
    return b;
  }
  return full('ukjent fil — usikker påvirkning', true);
}

/* Nettlesertestene som nevner fila (sti eller filnavn). Det er den lette,
   selvvedlikeholdende avhengighetsregelen: en test som leser et dokument,
   åpner en side eller bruker en hjelpefil, sier det i kilden sin. */
function nevnere(fil, ktx) {
  const navn = path.posix.basename(fil);
  // `require('./dnd-gestures')` nevner en .js-fil uten endelsen.
  const stamme = navn.endsWith('.js') ? navn.slice(0, -3) : null;
  const nevner = (kode) => kode.includes(fil) || kode.includes(navn) ||
    (stamme && new RegExp('[\'"/]' + stamme.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\'"]').test(kode));
  return ktx.tester
    .filter((t) => t.nettleser && nevner(t.kode))
    .map((t) => t.fil);
}

/* Hele endringen → én plan. Unionen av filenes behov: flere filer kan aldri
   gi FÆRRE kontroller (planen er monoton, og det er den gjenbruken i release
   hviler på). */
function klassifiser(filer, ktx) {
  const plan = tomtBehov();
  plan.grunner = [];
  plan.full = false;
  const alleNett = ktx.tester.filter((t) => t.nettleser).map((t) => t.fil);
  for (const fil of filer) {
    const b = vurderFil(fil, ktx);
    if (!b.alleNettleser) nevnere(fil, ktx).forEach((t) => b.nettleser.add(t));
    plan.hurtig = plan.hurtig || b.hurtig;
    plan.sql = plan.sql || b.sql;
    plan.bygg = plan.bygg || b.bygg;
    plan.deploy = plan.deploy || b.deploy;
    plan.full = plan.full || !!b.full;
    plan.alleNettleser = plan.alleNettleser || b.alleNettleser;
    b.nettleser.forEach((t) => plan.nettleser.add(t));
    plan.grunner.push({ fil, grunn: b.grunn, full: !!b.full });
  }
  if (plan.alleNettleser) alleNett.forEach((t) => plan.nettleser.add(t));
  plan.nettleser = [...plan.nettleser].filter((t) => alleNett.includes(t)).sort();
  return plan;
}

/* Full kontroll — manuell kjøring, ukentlig regresjon, ukjent grunnlag. */
function fullPlan(ktx, grunn) {
  const plan = klassifiser([], ktx);
  Object.assign(plan, { hurtig: true, sql: true, bygg: true, deploy: true, full: true, alleNettleser: true });
  plan.nettleser = ktx.tester.filter((t) => t.nettleser).map((t) => t.fil);
  plan.grunner = [{ fil: '(alle)', grunn, full: true }];
  return plan;
}

/* Dekker plan A alt plan B krever? Brukes for å gjenbruke en PR-runde. */
function dekker(a, b) {
  return (a.hurtig || !b.hurtig) && (a.sql || !b.sql) && (a.bygg || !b.bygg) &&
    b.nettleser.every((t) => a.nettleser.includes(t));
}

/* Hvor mange shards nettlesertestene skal deles på: nok til at hver får om
   lag `maalS` sekunder, aldri flere enn `maks`. Vektene er de målte. */
function antallShards(tester, vekter, maks, maalS) {
  if (!tester.length) return 1;
  const målte = Object.values(vekter).filter((n) => typeof n === 'number' && n > 0).sort((a, b) => a - b);
  const median = målte.length ? målte[Math.floor(målte.length / 2)] : 30;
  const sum = tester.reduce((s, t) => s + (typeof vekter[t] === 'number' ? vekter[t] : median), 0);
  return Math.max(1, Math.min(maks, tester.length, Math.ceil(sum / maalS)));
}

/* ---- Release: hva må ut i produksjon? ------------------------------------

   `prod` er det som FAKTISK er installert, lest rett før planen lages:
     liveCommit   commit-en i https://huskis.no/version.json (null = ukjent)
     liveDiff     filene endret fra liveCommit til HEAD (null = ukjent)
     stempler     { database, 'push-send', mcp, innlogging } fra huskis_drift.installert
                  (null = kunne ikke leses)
   `fp` er fingeravtrykkene av filene i DENNE commiten. */
function planleggRelease({ tving, prod, fp, gjenbruk, forrigeDiff }, ktx) {
  const grunner = [];
  const stempler = prod.stempler;

  const migrer = !!tving || !stempler || stempler.database !== fp.database;
  grunner.push(['Migrering', migrer,
    tving ? 'manuell kjøring: alt kjøres' :
    !stempler ? 'kunne ikke lese hva som er installert — migrerer for sikkerhets skyld' :
    !stempler.database ? 'ingen registrert vellykket migrering' :
    stempler.database !== fp.database ? 'skjemafilene er endret siden siste verifiserte migrering' :
    'skjemafilene er identiske med det som sist ble migrert og verifisert']);

  const push = !!tving || !stempler || stempler['push-send'] !== fp.push;
  grunner.push(['Pushfunksjonen', push,
    tving ? 'manuell kjøring: alt kjøres' :
    !stempler ? 'kunne ikke lese hva som er publisert — publiserer for sikkerhets skyld' :
    !stempler['push-send'] ? 'ingen registrert vellykket publisering' :
    stempler['push-send'] !== fp.push ? 'funksjonen er endret siden siste vellykkede publisering' :
    'uendret siden siste vellykkede publisering']);

  const mcp = !!tving || !stempler || stempler.mcp !== fp.mcp;
  grunner.push(['MCP-serveren', mcp,
    tving ? 'manuell kjøring: alt kjøres' :
    !stempler ? 'kunne ikke lese hva som er publisert — publiserer for sikkerhets skyld' :
    !stempler.mcp ? 'ingen registrert vellykket publisering' :
    stempler.mcp !== fp.mcp ? 'serveren eller en delt regel er endret siden siste vellykkede publisering' :
    'uendret siden siste vellykkede publisering']);

  const innlogging = !!tving || !stempler || stempler.innlogging !== fp.innlogging;
  grunner.push(['Innlogging (QR-funksjonen og Auth-oppsettet)', innlogging,
    tving ? 'manuell kjøring: alt kjøres' :
    !stempler ? 'kunne ikke lese hva som er publisert — publiserer for sikkerhets skyld' :
    !stempler.innlogging ? 'ingen registrert vellykket publisering' :
    stempler.innlogging !== fp.innlogging ? 'funksjonen, oppsettet eller e-postmalene er endret siden siste publisering' :
    'uendret siden siste vellykkede publisering']);

  const liveKjent = !!prod.liveCommit && Array.isArray(prod.liveDiff);
  const endring = liveKjent ? klassifiser(prod.liveDiff, ktx) : null;
  const deploy = !!tving || !liveKjent || endring.deploy;
  grunner.push(['Produksjonsdeploy', deploy,
    tving ? 'manuell kjøring: alt kjøres' :
    !liveKjent ? 'vet ikke hvilken commit som kjører i produksjon — deployer' :
    endring.deploy ? 'appen er endret siden ' + prod.liveCommit.slice(0, 7) + ', som kjører nå' :
    'ingen endring i den kjørende appen siden ' + prod.liveCommit.slice(0, 7)]);

  const smoke = migrer || push || mcp || innlogging || deploy;
  grunner.push(['Smoke-test', smoke, smoke ? 'porten før alt som når produksjon' : 'ingenting skal ut']);

  /* Testene. Det som skal ut, testes — med omfanget endringen siden
     produksjonens tilstand krever. En migrering krever alltid fullt. */
  let test;
  if (!smoke) {
    test = { modus: 'hopp', grunn: 'ingenting skal ut i produksjon' };
  } else {
    const trenger = (tving || migrer || !liveKjent)
      ? fullPlan(ktx, tving ? 'manuell kjøring' : migrer ? 'databasen migreres' : 'ukjent produksjonstilstand')
      : endring;
    if (gjenbruk && gjenbruk.ok && Array.isArray(forrigeDiff) && dekker(klassifiser(forrigeDiff, ktx), trenger)) {
      test = { modus: 'hopp', grunn: gjenbruk.grunn };
    } else if (trenger.full) {
      const hvorfor = trenger.grunner.find((g) => g.full) || trenger.grunner[0];
      test = { modus: 'full', grunn: hvorfor ? hvorfor.grunn + (hvorfor.fil !== '(alle)' ? ' (' + hvorfor.fil + ')' : '') : 'full kontroll',
        ikkeGjenbruk: gjenbruk && !gjenbruk.ok ? gjenbruk.grunn : null };
    } else {
      test = { modus: 'base', base: prod.liveCommit, grunn: 'endringene siden ' + prod.liveCommit.slice(0, 7),
        ikkeGjenbruk: gjenbruk && !gjenbruk.ok ? gjenbruk.grunn : (gjenbruk ? 'PR-runden dekket ikke alt som nå skal ut' : null) };
    }
  }
  return { migrer, push, mcp, innlogging, deploy, smoke, test, grunner };
}

/* ---- «Tester – samlet»: stemmer resultatene med planen? -------------------

   Den ENE kontrollen som alltid kjører, og den som kan kreves i
   grenbeskyttelsen. Rød hvis planen feilet, hvis en planlagt jobb ikke ble
   grønn, eller hvis en jobb som ikke var planlagt likevel kjørte (da er
   planen og workflowen ute av takt). */
function vurderSamlet(planResultat, plan, resultater) {
  const feil = [];
  if (planResultat !== 'success') feil.push('planen ble ikke laget (' + planResultat + ') — da vet ingen hva som er testet');
  for (const k of Object.keys(KONTROLLER)) {
    const skal = plan[k] === 'true';
    const ble = resultater[k];
    if (planResultat === 'success' && plan[k] !== 'true' && plan[k] !== 'false') {
      feil.push(k + ': planen sa verken ja eller nei («' + plan[k] + '»)');
    } else if (skal && ble !== 'success') feil.push(k + ': skulle kjøres, ble «' + ble + '»');
    else if (!skal && ble !== 'skipped' && planResultat === 'success') feil.push(k + ': var ikke planlagt, men ble «' + ble + '»');
  }
  return feil;
}

/* ---- Fingeravtrykk av det som installeres -------------------------------- */

const DB_FILER = ['supabase/setup.sql', 'supabase/users-and-sharing.sql'];
const PUSH_DIR = 'supabase/functions/push-send';
const MCP_DIR = 'supabase/functions/mcp';
/* Appens filer MCP-serveren kjører (bygg-delt.mjs pakker dem inn). */
const MCP_DELT = ['recipe-core.js', 'note-core.js', 'schedule-core.js', 'vendor/yjs-13.6.32.js'];
/* shared/ genereres ved deploy, test/ publiseres ikke. */
const MCP_UTENFOR = /^supabase\/functions\/mcp\/(shared|test)\//;
/* Innloggingen (docs/innlogging.md): edge-funksjonen `login-qr`, hjelperen den
   låner fra pushfunksjonen, og Auth-oppsettet med malene og den kanoniske
   adressen det leser. */
const LOGIN_DIR = 'supabase/functions/login-qr';
const AUTH_DIR = 'supabase/auth';
const INNLOGGING_FILER = ['supabase/functions/push-send/auth.mjs', 'config.js',
  'supabase/email-templates/magic-link.html', 'supabase/email-templates/confirm-signup.html'];

function fingeravtrykk(filer, root = ROOT) {
  const h = crypto.createHash('sha256');
  for (const f of [...filer].sort()) {
    const innhold = fs.readFileSync(path.join(root, f));
    h.update(f + '\0' + innhold.length + '\0');
    h.update(innhold);
  }
  return h.digest('hex');
}

function filerUnder(dir, root = ROOT) {
  const ut = [];
  (function gå(rel) {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel + '/' + e.name;
      if (e.isDirectory()) gå(r); else ut.push(r);
    }
  })(dir);
  return ut;
}

function fingeravtrykkene(root = ROOT) {
  return {
    database: fingeravtrykk(DB_FILER, root),
    push: fingeravtrykk(filerUnder(PUSH_DIR, root), root),
    mcp: fingeravtrykk([...filerUnder(MCP_DIR, root).filter((f) => !MCP_UTENFOR.test(f)), ...MCP_DELT], root),
    innlogging: fingeravtrykk([...filerUnder(LOGIN_DIR, root), ...filerUnder(AUTH_DIR, root), ...INNLOGGING_FILER], root),
  };
}

/* `komponent fingeravtrykk`-linjer fra psql → objekt. Alt som ikke ser ut som
   et fingeravtrykk ignoreres; en tom eller feilet lesing gir null. */
function lesStempler(tekst) {
  if (typeof tekst !== 'string' || !tekst.trim() || /^FEIL/m.test(tekst)) return null;
  const ut = {};
  for (const linje of tekst.split('\n')) {
    const m = linje.trim().match(/^([a-z][a-z-]*)\|([0-9a-f]{64})$/);
    if (m) ut[m[1]] = m[2];
  }
  return ut;
}

/* ---- Utskrift ------------------------------------------------------------ */

function ja(v) { return v ? 'ja' : 'nei'; }

function oppsummerTestplan(plan, ktx, overskrift, unntak) {
  const nett = ktx.tester.filter((t) => t.nettleser).length;
  const linjer = ['### ' + overskrift, '', '| Kontroll | Kjøres | Omfang |', '|---|---|---|'];
  linjer.push(`| ${KONTROLLER.hurtig} | ${ja(plan.hurtig)} | ${plan.hurtig ? ktx.tester.filter((t) => !t.nettleser).length + ' filer' : '—'} |`);
  linjer.push(`| ${KONTROLLER.nettleser} | ${ja(plan.nettleser.length)} | ${plan.nettleser.length ? (plan.nettleser.length === nett ? 'alle ' + nett : plan.nettleser.length + ' av ' + nett + ': ' + plan.nettleser.map((t) => '`' + t.replace('tests/', '') + '`').join(', ')) : '—'} |`);
  linjer.push(`| ${KONTROLLER.sql} | ${ja(plan.sql)} | |`);
  linjer.push(`| ${KONTROLLER.bygg} | ${ja(plan.bygg)} | |`);
  linjer.push('');
  if (unntak) linjer.push(unntak, '');
  if (plan.grunner.length) {
    linjer.push('<details><summary>Hvorfor — ' + plan.grunner.length + ' endrede filer</summary>', '');
    for (const g of plan.grunner) linjer.push('- `' + g.fil + '` — ' + g.grunn + (g.full ? ' **→ full kontroll**' : ''));
    linjer.push('', '</details>', '');
  }
  linjer.push('Android-runden (emulator) og debug-APK-en styres av sine egne stifiltre i `.github/workflows/android-*.yml`.');
  return linjer.join('\n') + '\n';
}

/* ---- Kommandoene (I/O) --------------------------------------------------- */

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/* Filene endret mellom to commits (tre-punkt: fra felles stamfar). null hvis
   git ikke kan svare — da vet vi ikke, og kallet faller tilbake på fullt. */
function endredeFiler(base, head = 'HEAD') {
  try {
    git('cat-file', '-e', base + '^{commit}');
    const ut = git('diff', '--name-only', '--no-renames', base + '...' + head);
    return ut ? ut.split('\n').filter(Boolean) : [];
  } catch { return null; }
}

function skrivUtdata(par) {
  const linjer = Object.entries(par).map(([k, v]) => {
    const s = String(v);
    return s.includes('\n') ? `${k}<<UTDATA_SLUTT\n${s}\nUTDATA_SLUTT` : `${k}=${s}`;
  });
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, linjer.join('\n') + '\n');
  else console.log(linjer.join('\n'));
}

function skrivSammendrag(md) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
  console.log(md);
}

async function gh(sti) {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN mangler');
  const r = await fetch('https://api.github.com' + sti, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error('GitHub svarte ' + r.status + ' på ' + sti);
  return r.json();
}

/* Kan testene etter merge gjenbrukes fra PR-en? Bare når PR-ens siste
   «Tester»-runde var grønn for et tre som er IDENTISK med det som nå skal ut,
   og PR-en inneholdt forrige main — da testet PR-runden nøyaktig den samme
   endringen som merge-commiten innfører. Alt annet → nei. */
async function finnGjenbruk(repo, sha) {
  try {
    const forrige = git('rev-parse', sha + '^1');
    const tre = git('rev-parse', sha + '^{tree}');
    const prs = await gh(`/repos/${repo}/commits/${sha}/pulls`);
    const pr = (prs || []).find((p) => p.merged_at && p.merge_commit_sha === sha);
    if (!pr) return { ok: false, grunn: 'fant ingen PR som ble merget som denne commiten' };
    const hode = pr.head.sha;
    const c = await gh(`/repos/${repo}/git/commits/${hode}`);
    if (c.tree.sha !== tre) return { ok: false, grunn: `PR #${pr.number} ble testet på en annen kode enn den som ble merget` };
    const cmp = await gh(`/repos/${repo}/compare/${forrige}...${hode}`);
    if (cmp.status !== 'ahead' && cmp.status !== 'identical') {
      return { ok: false, grunn: `PR #${pr.number} var ikke oppdatert mot main da den ble testet` };
    }
    const runs = await gh(`/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${hode}&event=pull_request&per_page=20`);
    const siste = (runs.workflow_runs || []).sort((a, b) => b.run_number - a.run_number)[0];
    if (!siste) return { ok: false, grunn: `fant ingen testrunde for PR #${pr.number}` };
    if (siste.status !== 'completed' || siste.conclusion !== 'success') {
      return { ok: false, grunn: `PR #${pr.number} sin siste testrunde var ikke grønn (${siste.conclusion || siste.status})` };
    }
    return { ok: true, grunn: `nøyaktig samme kode ble testet grønt i PR #${pr.number} (${siste.html_url})`, forrige };
  } catch (e) {
    return { ok: false, grunn: 'kunne ikke bekrefte PR-runden: ' + e.message };
  }
}

/* Ukentlig regresjon: kjør fullt bare hvis noe annet enn dokumentasjon er
   endret siden forrige fullstendige runde på main. */
async function sisteFulleRunde(repo) {
  const runder = [];
  for (const ev of ['schedule', 'workflow_dispatch']) {
    const r = await gh(`/repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=${ev}&status=success&per_page=10`);
    runder.push(...(r.workflow_runs || []));
  }
  runder.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return runder[0] || null;
}

/* Commit-en som faktisk kjører i produksjon: `commit` i /version.json på det
   kanoniske originet (`canonicalAppUrl` i config.js). Ethvert problem → null,
   og null betyr «ukjent» — som gir deploy og fullt testomfang. */
async function hentLiveCommit() {
  try {
    const m = (les('config.js') || '').match(/canonicalAppUrl:\s*'([^']+)'/);
    if (!m) throw new Error('fant ikke canonicalAppUrl i config.js');
    const r = await fetch(m[1].replace(/\/$/, '') + '/version.json?plan=' + Date.now(), {
      cache: 'no-store', signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error('version.json svarte ' + r.status);
    const v = await r.json();
    return typeof v.commit === 'string' ? v.commit : null;
  } catch (e) {
    console.log('::warning::Kunne ikke lese hvilken commit som kjører i produksjon: ' + e.message);
    return null;
  }
}

function lesVekter() {
  try { return JSON.parse(les('tests/durations.json') || '{}'); } catch { return {}; }
}

async function kommandoCi() {
  const ktx = repoKontekst();
  const e = process.env;
  const hendelse = e.HENDELSE || 'ukjent';
  let plan;
  let overskrift;
  let unntak = '';

  if (e.HOPP_OVER === 'true') {
    plan = klassifiser([], ktx);
    overskrift = 'Testomfang: ingen nye tester — ' + (e.GRUNN || 'gjenbrukt');
    unntak = '**Ingen kontroller kjøres:** ' + (e.GRUNN || 'gjenbrukt');
  } else if (hendelse === 'workflow_dispatch' || e.FULL === 'true') {
    plan = fullPlan(ktx, e.GRUNN || 'manuell, fullstendig kjøring');
    overskrift = 'Testomfang: FULLT — ' + (e.GRUNN || 'manuell kjøring');
  } else if (hendelse === 'schedule') {
    let siste = null;
    try { siste = await sisteFulleRunde(e.REPO); } catch (err) { console.log('::warning::' + err.message); }
    const filer = siste ? endredeFiler(siste.head_sha) : null;
    const endring = filer ? klassifiser(filer, ktx) : null;
    if (endring && !endring.nettleser.length && !endring.sql && !endring.bygg) {
      plan = klassifiser([], ktx);
      overskrift = 'Ukentlig regresjon: hoppet over';
      unntak = `Ingen endringer i appen siden forrige fullstendige runde (${siste.head_sha.slice(0, 7)}, ${siste.html_url}) — bare dokumentasjon eller ingenting.`;
    } else {
      plan = fullPlan(ktx, 'ukentlig fullstendig regresjon');
      overskrift = 'Ukentlig regresjon: FULLT';
      unntak = siste ? `Endringer siden forrige fullstendige runde (${siste.head_sha.slice(0, 7)}).` : 'Fant ingen tidligere fullstendig runde.';
    }
  } else {
    const base = e.BASE || '';
    const filer = base ? endredeFiler(base, e.HEAD || 'HEAD') : null;
    if (!filer) {
      plan = fullPlan(ktx, base ? 'kunne ikke sammenligne med ' + base.slice(0, 7) : 'ingen sammenligningsgrunnlag');
      overskrift = 'Testomfang: FULLT — ukjent grunnlag';
    } else {
      plan = klassifiser(filer, ktx);
      overskrift = 'Testomfang: ' + (plan.full ? 'FULLT' : 'risikobasert') + ` (${filer.length} endrede filer)`;
    }
  }

  const vekter = lesVekter();
  const maks = Number(e.SHARDS_MAKS) || 8;
  const maal = Number(e.SHARD_MAAL_S) || 300;
  const n = antallShards(plan.nettleser, vekter, maks, maal);
  skrivUtdata({
    hurtig: plan.hurtig,
    hurtig_tester: ktx.tester.filter((t) => !t.nettleser).map((t) => t.fil).join(' '),
    nettleser: plan.nettleser.length > 0,
    nettleser_tester: plan.nettleser.join(' '),
    shards: JSON.stringify(Array.from({ length: n }, (_, i) => i + 1)),
    sql: plan.sql,
    bygg: plan.bygg,
  });
  skrivSammendrag(oppsummerTestplan(plan, ktx, overskrift, unntak) +
    (plan.nettleser.length ? `\nNettlesertestene deles på ${n} shard(s).\n` : ''));
}

async function kommandoRelease() {
  const ktx = repoKontekst();
  const e = process.env;
  const sha = e.HEAD_SHA || git('rev-parse', 'HEAD');
  const tving = e.HENDELSE === 'workflow_dispatch';

  let liveCommit = (e.LIVE_COMMIT !== undefined ? e.LIVE_COMMIT : (await hentLiveCommit()) || '').trim();
  if (!/^[0-9a-f]{40}$/.test(liveCommit)) liveCommit = '';
  let liveDiff = null;
  if (liveCommit) {
    try {
      git('merge-base', '--is-ancestor', liveCommit, sha);
      liveDiff = endredeFiler(liveCommit, sha);
    } catch { liveDiff = null; } // ikke en forfar av HEAD → ukjent
  }
  const prod = { liveCommit: liveCommit || null, liveDiff, stempler: lesStempler(e.DB_STEMPLER) };
  const fp = fingeravtrykkene();

  let gjenbruk = null;
  let forrigeDiff = null;
  if (!tving) {
    gjenbruk = await finnGjenbruk(e.REPO, sha);
    if (gjenbruk.ok) forrigeDiff = endredeFiler(gjenbruk.forrige, sha);
  }
  const r = planleggRelease({ tving, prod, fp, gjenbruk, forrigeDiff }, ktx);

  skrivUtdata({
    migrer: r.migrer, push: r.push, mcp: r.mcp, innlogging: r.innlogging, deploy: r.deploy, smoke: r.smoke,
    test_hopp_over: r.test.modus === 'hopp',
    test_full: r.test.modus === 'full',
    test_base: r.test.base || '',
    test_grunn: r.test.grunn,
    fp_database: fp.database,
    fp_push: fp.push,
    fp_mcp: fp.mcp,
    fp_innlogging: fp.innlogging,
  });
  const md = ['### Releaseplan for ' + sha.slice(0, 7), '',
    '| Ledd | Kjøres | Hvorfor |', '|---|---|---|',
    ...r.grunner.map(([l, v, g]) => `| ${l} | ${ja(v)} | ${g} |`),
    `| Tester | ${r.test.modus === 'hopp' ? 'nei' : r.test.modus === 'full' ? 'ja, fullt' : 'ja, risikobasert'} | ${r.test.grunn} |`,
    '',
    r.test.ikkeGjenbruk ? 'PR-runden ble ikke gjenbrukt: ' + r.test.ikkeGjenbruk + '\n' : '',
    'Produksjonen kjører nå: ' + (prod.liveCommit ? '`' + prod.liveCommit.slice(0, 7) + '`' : '**ukjent**') +
    '. Databasestempler: ' + (prod.stempler ? Object.keys(prod.stempler).join(', ') || 'ingen' : '**kunne ikke leses**') + '.',
  ];
  skrivSammendrag(md.join('\n') + '\n');
}

function kommandoSamlet() {
  const e = process.env;
  const plan = { hurtig: e.PLAN_HURTIG, nettleser: e.PLAN_NETTLESER, sql: e.PLAN_SQL, bygg: e.PLAN_BYGG };
  const res = { hurtig: e.RES_HURTIG, nettleser: e.RES_NETTLESER, sql: e.RES_SQL, bygg: e.RES_BYGG };
  const feil = vurderSamlet(e.RES_PLAN, plan, res);
  const md = ['### Tester – samlet', '', '| Kontroll | Planlagt | Resultat |', '|---|---|---|',
    ...Object.keys(KONTROLLER).map((k) => `| ${KONTROLLER[k]} | ${plan[k] === 'true' ? 'ja' : 'nei'} | ${res[k]} |`), ''];
  if (feil.length) md.push('**Rød:**', ...feil.map((f) => '- ' + f));
  else md.push('Alle planlagte kontroller er grønne. Kontroller som ikke var planlagt, er hoppet over med begrunnelsen i «Testomfang».');
  skrivSammendrag(md.join('\n') + '\n');
  if (feil.length) { feil.forEach((f) => console.log('::error::' + f)); process.exit(1); }
}

function kommandoVis(base, head) {
  const ktx = repoKontekst();
  const filer = endredeFiler(base, head || 'HEAD');
  const plan = filer ? klassifiser(filer, ktx) : fullPlan(ktx, 'ukjent grunnlag');
  console.log(oppsummerTestplan(plan, ktx, 'Testomfang for ' + base + '...' + (head || 'HEAD'), ''));
  console.log('Deploy etter merge: ' + ja(plan.deploy));
}

module.exports = {
  KONTROLLER, utenKommentarer, FULL, erNettlesertest, testkatalog, sidekart, byggSkip, repoKontekst,
  vurderFil, klassifiser, fullPlan, dekker, antallShards, planleggRelease, vurderSamlet,
  fingeravtrykk, fingeravtrykkene, lesStempler, DB_FILER, PUSH_DIR, MCP_DIR, MCP_DELT,
  LOGIN_DIR, AUTH_DIR, INNLOGGING_FILER, finnGjenbruk,
};

if (require.main === module) {
  const [kommando, ...arg] = process.argv.slice(2);
  const kjør = { ci: kommandoCi, release: kommandoRelease, samlet: kommandoSamlet, vis: () => kommandoVis(...arg) }[kommando];
  if (!kjør) {
    console.error('Bruk: node .github/scripts/ci-omfang.js ci|release|samlet|vis <base> [head]');
    process.exit(2);
  }
  Promise.resolve(kjør()).catch((err) => { console.error('::error::' + (err && err.stack || err)); process.exit(1); });
}
