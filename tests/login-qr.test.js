/*
  Hurtigsjekk for KONTRAKTEN til edge-funksjonen `login-qr` (docs/innlogging.md,
  «Logg inn med mobilen»): funksjonen selv kjøres, med databasen og Auth byttet
  ut med svar testen bestemmer.

    400  mangler kode eller hemmelighet — databasen spørres aldri
    409  koden er ikke godkjent (eller feil hemmelighet, utløpt, brukt)
    200  én engangsnøkkel for brukeren som godkjente
    500  noe svikter bak — uten at årsaken røpes til kalleren

  Og at releasens tilbakelesing av Auth-oppsettet venter på et sent svar.

  Kjør: node tests/login-qr.test.js      (Node 22.18+ leser TypeScript selv)
*/
'use strict';
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
function check(navn, ok, evidens) {
  if (ok) pass++; else fail++;
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + navn + (evidens ? '  [' + evidens + ']' : ''));
}

const NØKKEL = 'hemmelig-tjenestenokkel';
const MILJØ = { SUPABASE_URL: 'https://prosjekt.test', SUPABASE_SECRET_KEYS: JSON.stringify({ default: NØKKEL }) };
const KODE = 'ABCDEFGH', HEMMELIG = 's'.repeat(64);
let funksjon = null;
let kall = [];
let svar = {};   // sti → [status, kropp]
globalThis.Deno = { env: { get: (n) => MILJØ[n] }, serve: (f) => { funksjon = f; } };
globalThis.fetch = async (url, init) => {
  const sti = new URL(url).pathname;
  kall.push({ sti, body: init.body ? JSON.parse(init.body) : null, headers: new Headers(init.headers) });
  const [status, kropp] = svar[Object.keys(svar).find((s) => sti.startsWith(s))] || [404, 'ukjent sti'];
  return new Response(JSON.stringify(kropp), { status });
};
const CLAIM = '/rest/v1/rpc/login_request_claim', BRUKER = '/auth/v1/admin/users/', LENKE = '/auth/v1/admin/generate_link';
const alt = { [CLAIM]: [200, 'u-1'], [BRUKER]: [200, { email: 'kari@x.no' }], [LENKE]: [200, { hashed_token: 'th-1' }] };

async function spør(body, medSvar, method = 'POST') {
  kall = [];
  svar = medSvar || {};
  const r = await funksjon(new Request('https://x/login-qr', {
    method, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }));
  const tekst = await r.text();
  return { status: r.status, tekst, body: tekst ? JSON.parse(tekst) : null, headers: r.headers };
}

(async () => {
  const feil = console.error;
  console.error = () => {};   // 500-veien logger med vilje
  await import(pathToFileURL(path.join(__dirname, '..', 'supabase/functions/login-qr/index.ts')).href);

  for (const [navn, body] of [['ikke JSON', 'tull'], ['uten kode', { secret: HEMMELIG }], ['uten hemmelighet', { code: KODE }],
    ['for kort hemmelighet', { code: KODE, secret: 'kort' }], ['feil typer', { code: 1, secret: [] }]]) {
    const r = await spør(body, alt);
    check('400 ' + navn + ', uten å spørre databasen', r.status === 400 && r.body.error === 'bad_request' && !kall.length, r.status + ' ' + kall.length);
  }
  check('405 på GET', (await spør(null, alt, 'GET')).status === 405);

  let r = await spør({ code: KODE, secret: HEMMELIG }, { ...alt, [CLAIM]: [200, null] });
  check('409 når databasen ikke løser inn koden — og ingen innlogging lages',
    r.status === 409 && r.body.error === 'not_approved' && kall.length === 1, r.status + ' ' + kall.map((k) => k.sti));
  r = await spør({ code: KODE, secret: HEMMELIG }, { ...alt, [BRUKER]: [200, {}] });
  check('409 når kontoen ikke har e-post', r.status === 409 && !kall.some((k) => k.sti === LENKE));

  r = await spør({ code: KODE, secret: HEMMELIG }, alt);
  check('200 gir engangsnøkkelen, og bare den',
    r.status === 200 && JSON.stringify(r.body) === '{"token_hash":"th-1","type":"magiclink"}', r.tekst);
  check('… kode og hemmelighet går uendret til databasen', JSON.stringify(kall[0].body) === JSON.stringify({ p_code: KODE, p_secret: HEMMELIG }));
  check('… og innloggingen gjelder brukeren som godkjente',
    kall[1].sti === BRUKER + 'u-1' && kall[2].body.email === 'kari@x.no' && kall[2].body.type === 'magiclink');
  check('… med tjenestenøkkelen, og svaret lagres ikke',
    kall.every((k) => k.headers.get('apikey') === NØKKEL) && r.headers.get('cache-control') === 'no-store');
  r = await spør({ code: KODE, secret: HEMMELIG }, { ...alt, [LENKE]: [200, { properties: { hashed_token: 'th-2' } }] });
  check('… også når Auth legger nøkkelen under properties', r.body.token_hash === 'th-2');

  for (const [navn, s] of [['databasen', { ...alt, [CLAIM]: [500, 'intern detalj'] }], ['Auth', { ...alt, [LENKE]: [500, 'intern detalj'] }],
    ['et svar uten nøkkel fra Auth', { ...alt, [LENKE]: [200, {}] }]]) {
    r = await spør({ code: KODE, secret: HEMMELIG }, s);
    check('500 ved feil i ' + navn + ', uten detaljer', r.status === 500 && r.tekst === '{"error":"server_error"}', r.tekst);
  }
  console.error = feil;

  /* Auth-oppsettet (supabase/auth/config.mjs): Supabase kan vise de gamle
     verdiene en stund etter at de nye er lagret. Det skal ikke felle releasen;
     et avvik som blir stående, skal det. */
  const { bekreft } = await import(pathToFileURL(path.join(__dirname, '..', 'supabase/auth/config.mjs')).href);
  const logg = console.log;
  console.log = () => {};
  const prøv = async (...verdier) => {
    let n = 0;
    const igjen = await bekreft({ passkey_enabled: true }, async () => ({ passkey_enabled: verdier[Math.min(n++, verdier.length - 1)] }),
      { forsøk: 4, pauseMs: 1 });
    return igjen.join() + '/' + n;
  };
  const [sen, straks, aldri] = [await prøv(false, false, true), await prøv(true), await prøv(false)];
  console.log = logg;
  check('Auth-oppsettet: et svar som henger etter, leses på nytt til det stemmer', sen === '/3', sen);
  check('… et riktig svar godtas med en gang', straks === '/1', straks);
  check('… og et avvik som blir stående, meldes', aldri === 'passkey_enabled/4', aldri);
  console.log('\n==== ' + pass + '/' + (pass + fail) + ' PASS ====');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL', e); process.exit(1); });
