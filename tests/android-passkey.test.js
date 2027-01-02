/*
  Hurtigsjekk for PASSKEYS I ANDROID-APPEN (docs/innlogging.md, «Passkeys i
  Android-appen»).

  Én passkey i appen virker bare når FIRE steder er enige om hvilken nøkkel
  appen er signert med:

    1. config.js           — `androidPasskeyOrigins`, den ene kilden;
    2. Auth-oppsettet      — `webauthn_rp_origins` (supabase/auth/config.mjs),
                             så Supabase godtar signaturen;
    3. assetlinks.json     — `get_login_creds` for appen, så Android utleverer
                             passkeyen for huskis.no til den;
    4. appen selv          — regner ut sitt eget origin (HuskisPasskeyOrigin)
                             og viser knappen bare når det står i (1).

  Er to av dem uenige, feiler ingenting før en telefon prøver — og da som en
  stille «virket ikke». Sjekkene her holder dem like, og regner originet mot en
  fasit som er regnet UAVHENGIG av koden (FIPS 180-2-vektoren for "abc", samme
  som i HuskisPasskeyOriginTest.java).

  Kjør: node tests/android-passkey.test.js
*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const les = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const finnes = (rel) => fs.existsSync(path.join(ROOT, rel));
const kode = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

let pass = 0, fail = 0;
function check(navn, ok, evidens) {
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + navn + (evidens ? '  [' + evidens + ']' : ''));
}

/* Fingeravtrykket slik keytool og Play viser det (AA:BB:…) → originet
   Credential Manager setter. Bare i testen: produksjonskoden får originene
   ferdige fra config.js og regner aldri om. */
function originFraAvtrykk(avtrykk) {
  const hex = String(avtrykk).replace(/:/g, '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return 'android:apk-key-hash:' + Buffer.from(hex, 'hex').toString('base64url');
}
/* Fasiten: SHA-256("abc") fra FIPS 180-2, og base64url-formen av de samme
   32 bytene. Den samme strengen står i HuskisPasskeyOriginTest.java. */
const ABC_AVTRYKK = 'BA:78:16:BF:8F:01:CF:EA:41:41:40:DE:5D:AE:22:23:B0:03:61:A3:96:17:7A:9C:B4:10:FF:61:F2:00:15:AD';
const ABC_ORIGIN = 'android:apk-key-hash:ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0';
check('omregningen i testen treffer den uavhengige fasiten',
  originFraAvtrykk(ABC_AVTRYKK) === ABC_ORIGIN, originFraAvtrykk(ABC_AVTRYKK));
check('… og den samme fasiten står i den native JVM-testen',
  les('android/app/src/test/java/no/huskis/app/HuskisPasskeyOriginTest.java').indexOf(ABC_ORIGIN) > -1);

/* ---- 1. config.js ---- */
const vindu = {};
vm.runInNewContext(les('config.js'), { window: vindu });
const cfg = vindu.HUSKIS_CONFIG || {};
const originer = cfg.androidPasskeyOrigins;
const FORM = /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/;
check('config.js har androidPasskeyOrigins som en liste',
  Array.isArray(originer), JSON.stringify(originer));
const liste = Array.isArray(originer) ? originer : [];
check('hvert origin har formen android:apk-key-hash:<43 tegn base64url>',
  liste.every((o) => typeof o === 'string' && FORM.test(o)), liste.join(', ') || 'tom liste');
check('ingen duplikater', new Set(liste).size === liste.length);

/* ---- 3. assetlinks.json ---- */
const STATEMENT = '.well-known/assetlinks.json';
const appId = JSON.parse(les('capacitor.config.json')).appId;
const LOGIN_CREDS = 'delegate_permission/common.get_login_creds';
let oppf = [];
if (finnes(STATEMENT)) {
  try { oppf = JSON.parse(les(STATEMENT)); } catch (e) { oppf = null; }
  check(STATEMENT + ' er gyldig JSON (en liste)', Array.isArray(oppf));
  if (!Array.isArray(oppf)) oppf = [];
}
const passkeyOppf = oppf.filter((o) => o && o.target && o.target.namespace === 'android_app'
  && o.target.package_name === appId && Array.isArray(o.relation) && o.relation.indexOf(LOGIN_CREDS) > -1);
/* Hver oppføring gir en app rett til å åpne lenker eller bruke passkeyer for
   huskis.no. Bare vår egen app skal stå der, og bare med de to kjente rettene. */
const KJENTE = ['delegate_permission/common.handle_all_urls', LOGIN_CREDS];
check('assetlinks.json gir bare VÅR app rettigheter, og bare de to kjente',
  oppf.every((o) => o && o.target && o.target.namespace === 'android_app' && o.target.package_name === appId
    && Object.keys(o).every((k) => k === 'relation' || k === 'target')
    && Array.isArray(o.relation) && o.relation.length > 0 && o.relation.every((r) => KJENTE.indexOf(r) > -1)),
  oppf.map((o) => o && o.target && o.target.package_name).join(', ') || 'ingen');
const avtrykk = passkeyOppf.flatMap((o) => (Array.isArray(o.target.sha256_cert_fingerprints)
  ? o.target.sha256_cert_fingerprints : []));
const fraStatement = [...new Set(avtrykk.map(originFraAvtrykk))];
const like = fraStatement.length === liste.length && liste.every((o) => fraStatement.indexOf(o) > -1)
  && avtrykk.every((a) => originFraAvtrykk(a) !== null);
check('assetlinks.json godkjenner NØYAKTIG de samme nøklene for passkeys som config.js',
  like,
  'config.js: ' + (liste.join(', ') || 'ingen') + ' | ' + STATEMENT + ': '
    + (fraStatement.map(String).join(', ') || (finnes(STATEMENT) ? 'ingen get_login_creds for ' + appId : 'fila finnes ikke')));
/* Google Play-tjenestene validerer passkeyens RP ID mot `handle_all_urls`, ikke
   bare `get_login_creds`: uten den avviser telefonen med «RP ID cannot be
   validated», selv om Digital Asset Links-API-et svarer linked for
   get_login_creds (målt på Peders telefon, 2026-12-17). Begge kreves derfor i
   hver passkey-oppføring. */
const HANDLE_ALL = 'delegate_permission/common.handle_all_urls';
check('hver passkey-oppføring har både get_login_creds og handle_all_urls',
  passkeyOppf.every((o) => o.relation.indexOf(HANDLE_ALL) > -1),
  passkeyOppf.map((o) => o.relation.join('+')).join(' | ') || 'ingen');
check('… med fingeravtrykket i formen Android leser (AA:BB:…, store bokstaver)',
  avtrykk.every((a) => /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(a)), avtrykk.join(', ') || 'ingen');
/* Fila må nå fram til huskis.no: build.js publiserer `.well-known/` som det
   ENE skjulte navnet (byte for byte-sjekken står i capacitor-android del 13). */
check('build.js publiserer .well-known/ (og bare den) av de skjulte navnene',
  /PUBLISERT_SKJULT\s*=\s*new Set\(\['\.well-known'\]\)/.test(les('build.js')));

{
  // KJØRT, ikke lest: bare den øverste .well-known/ kopieres, aldri en nestet.
  const os = require('os');
  const fra = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-')), til = path.join(fra, 'dist');
  const legg = (rel) => { fs.mkdirSync(path.dirname(path.join(fra, rel)), { recursive: true }); fs.writeFileSync(path.join(fra, rel), 'x'); };
  ['.well-known/a.json', '.well-known/.skjult', 'vendor/.well-known/a.json', '.annet/a.json', 'vendor/b.js'].forEach(legg);
  require('../build.js').copyDir(fra, til, true, til, new Set());
  const ut = fs.readdirSync(til, { recursive: true }).map(String)
    .filter((f) => fs.statSync(path.join(til, f)).isFile()).sort().join(' ');
  fs.rmSync(fra, { recursive: true });
  check('… og et bygg tar med den øverste, men aldri en nestet .well-known/', ut === '.well-known/a.json vendor/b.js', ut);
}

/* ---- 2. Auth-oppsettet ---- */
(async () => {
  const auth = await import(pathToFileURL(path.join(ROOT, 'supabase', 'auth', 'config.mjs')).href);
  const ønsket = auth.ønsket();
  const rp = String(ønsket.webauthn_rp_origins).split(',');
  check('Auth godtar nettsiden først, så nøyaktig appnøklene fra config.js',
    rp[0] === new URL(cfg.canonicalAppUrl).origin && rp.length === liste.length + 1
      && liste.every((o) => rp.indexOf(o) > -1),
    ønsket.webauthn_rp_origins);
  // Uavhengig av hva lista i config.js tilfeldigvis er nå, også tom og med flere.
  const B = 'android:apk-key-hash:' + 'B'.repeat(43), nett = new URL(cfg.canonicalAppUrl).origin;
  for (const l of [[], [ABC_ORIGIN], [ABC_ORIGIN, B]]) {
    check('… og med ' + l.length + ' nøkler i lista følger alle med',
      auth.ønsket(l).webauthn_rp_origins === [nett, ...l].join(','), auth.ønsket(l).webauthn_rp_origins);
  }
  check('RP-ID-en er fortsatt huskis.no (passkeyene er bundet til den)',
    ønsket.webauthn_rp_id === new URL(cfg.canonicalAppUrl).hostname, ønsket.webauthn_rp_id);
  /* Formen kreves FØR noe sendes til produksjon. */
  let kastet = false;
  try { auth.appOriginer("window.HUSKIS_CONFIG = { androidPasskeyOrigins: ['android:apk-key-hash:for-kort'] };"); }
  catch (e) { kastet = true; }
  check('et origin med feil form stopper Auth-oppsettet (sendes aldri)', kastet);
  check('… og et gyldig origin går gjennom',
    auth.appOriginer("window.HUSKIS_CONFIG = { androidPasskeyOrigins: ['" + ABC_ORIGIN + "'] };")[0] === ABC_ORIGIN);
  /* API-et kan svare med en annen rekkefølge eller mellomrom: det er ikke et
     avvik. En manglende eller ekstra nøkkel er det. */
  const a = { webauthn_rp_origins: 'https://huskis.no,' + ABC_ORIGIN };
  check('Auth-sammenligningen tåler rekkefølge og mellomrom i lista',
    auth.avvik(a, { webauthn_rp_origins: ABC_ORIGIN + ', https://huskis.no' }).length === 0);
  check('… men ser en manglende app-nøkkel',
    auth.avvik(a, { webauthn_rp_origins: 'https://huskis.no' }).join() === 'webauthn_rp_origins');
  check('… og en ekstra app-nøkkel',
    auth.avvik({ webauthn_rp_origins: 'https://huskis.no' }, a).join() === 'webauthn_rp_origins');

  /* ---- 4. Appen ---- */
  const plugin = kode(les('android/app/src/main/java/no/huskis/app/HuskisPasskeyPlugin.java'));
  const navn = (plugin.match(/@CapacitorPlugin\(name\s*=\s*"(\w+)"\)/) || [])[1];
  const app = kode(les('app.js'));
  check('broen heter det samme native og i app.js',
    navn === 'HuskisPasskey' && /nativePlugins\.HuskisPasskey\b/.test(app), String(navn));
  for (const m of ['info', 'create', 'get']) {
    check('broen har metoden ' + m, new RegExp('@PluginMethod\\s+public void ' + m + '\\(').test(plugin));
  }
  /* Broen er for Huskis og ingen andre: RP-ID-en den krever, er den Auth bruker. */
  const rpKrav = (kode(les('android/app/src/main/java/no/huskis/app/HuskisPasskeyRequest.java'))
    .match(/RP_ID\s*=\s*"([^"]+)"/) || [])[1];
  check('broen krever samme RP-ID som Auth-oppsettet', rpKrav === ønsket.webauthn_rp_id, String(rpKrav));
  check('… og avviser andre før Credential Manager spørres',
    /if \(!HuskisPasskeyRequest\.gjelderHuskis\(forespørsel\)\) \{\s*call\.reject\([^;]*"failed"\);\s*return null;/.test(plugin));
  /* Feilkodene er en kontrakt mellom Java og app.js: «cancelled» skal ikke gi
     noen feilmelding, «no_credential» skal si at enheten mangler en passkey. */
  check('broen melder avbrudd som «cancelled», og app.js tier om det',
    /"cancelled"/.test(plugin) && /e\.code === 'cancelled'/.test(app));
  check('broen melder manglende passkey som «no_credential», og app.js forklarer det',
    /"no_credential"/.test(plugin) && /code === 'no_credential'/.test(app));
  check('appen sammenligner sitt eget origin med androidPasskeyOrigins (feiler lukket)',
    /androidPasskeyOrigins/.test(app) && /info\.origin/.test(app));
  check('originet regnes av HuskisPasskeyOrigin, med prefikset Credential Manager bruker',
    /PREFIKS\s*=\s*"android:apk-key-hash:"/.test(kode(les('android/app/src/main/java/no/huskis/app/HuskisPasskeyOrigin.java'))));

  console.log('\n==== ' + pass + '/' + (pass + fail) + ' PASS ====');
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
