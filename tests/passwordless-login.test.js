/*
  Nettlesertest for INNLOGGING UTEN PASSORD (mock-backend, docs/innlogging.md):

    A) Engangskode på e-post: «Logg inn» med en ukjent e-post går over til
       registrering (og sender ingen kode), registrering med kode, feil kode
       avvises, «Send en ny kode» gjør den gamle ugyldig, og innlogging med
       kode på en konto som finnes.
    B) Passkey: legges til i Konto (navngitt etter enheten), logger inn etter
       utlogging, og virker ikke lenger når den er fjernet. Nettleserens ekte
       WebAuthn mot en virtuell autentikator (CDP).
    C) Logg inn med mobilen: den nye enheten viser QR + kode og regnes som
       «midt i noe» (ingen automatisk reload); den innloggede enheten
       godkjenner koden i Konto (små bokstaver og uten bindestrek går fint),
       den nye enheten logges inn på SAMME konto, og koden kan ikke brukes
       igjen. Uten hemmeligheten er en godkjent kode verdiløs.
    D) `?login=<kode>`-lenken (det QR-koden peker på) — hvem som helst kan
       sende en lenke, så: i en utlogget fane forkastes koden (en forklaring,
       og INGEN godkjenning etter innloggingen); i en innlogget fane åpnes
       bare kontoskjemaet med koden utfylt og en advarsel. Dialogen kommer
       først når brukeren trykker «Fortsett», viser hvor gammel forespørselen
       er, og har fokus på «Avbryt» (Enter godkjenner ingenting). En adresse
       som også er en innloggingslenke fra Supabase forkaster koden. Fri tekst
       som enhetsnavn vises aldri — den blir «ukjent enhet». En utløpt kode
       gir «Lag en ny kode».
    E) Ingen passordfelt noe sted, og innloggingsskjermen + QR-panelet får
       plass uten sideveis rulling.
    F) Passkey i Android-appen (et falskt skall med en falsk HuskisPasskey-bro
       som lar den virtuelle autentikatoren spille Credential Manager): ingen
       knapp når appens origin ikke er godkjent i config.js eller skallet er
       for gammelt til å ha broen; med godkjent origin går både «Legg til
       passkey» og innloggingen gjennom BROEN og Supabase-kallene i to steg;
       avbrudd gir ingen melding, og en enhet uten passkey får beskjed om det.

  Kjøres på BÅDE desktop- og mobil-viewport.

  Kjør:
    python3 -m http.server 8000                                   # fra repo-roten
    NODE_PATH=$(npm root -g) node tests/passwordless-login.test.js
*/
const { chromium } = require('playwright');
const { openSub } = require('./menu-fixture');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };

// En konto som allerede har sett introduksjonen, så den ikke legger seg over
// dialogene testen trykker i.
const SEEN = { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } };
const KARI = { id: 'u-kari', email: 'kari@x.no', display_name: 'Kari Nordmann', user_metadata: SEEN };
const seedDb = () => ({
  _rolesBackfilled: true, profiles: [KARI], universes: [], groups: [], cards: [], items: [],
  memberships: [], share_invites: [], tombstones: [],
});

const otp = (p, email) => p.evaluate((e) => window.HK_MOCK.otp(e), email);
const loggedIn = (p) => p.waitForFunction(() => {
  const H = window.__huskis;
  return H && H.authUser && H.lastMy;
}, null, { timeout: 10000, polling: 100 });
const authUser = (p) => p.evaluate(() => (window.__huskis.authUser || null) && window.__huskis.authUser.email);
const msg = (p) => p.locator('#auth-msg').textContent();

async function fresh(p, query) {
  await p.goto(BASE + '/?mock=1');
  await p.evaluate((db) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
  }, seedDb());
  await p.goto(BASE + '/?mock=1' + (query || ''));
  await p.waitForSelector('#auth-screen:not([hidden])');
}
async function codeLogin(p, email) {
  await p.locator('#auth-email').fill(email);
  await p.locator('#auth-submit').click();
  await p.locator('#auth-code').waitFor({ state: 'visible' });
  await p.locator('#auth-code').fill(await otp(p, email));
  await p.locator('#auth-submit').click();
  await loggedIn(p);
}
const openAccount = async (p, section = 'security') => {
  await p.locator('#account-btn').click(); await p.waitForTimeout(300);
  await openSub(p, section);
};
async function logout(p) {
  await p.evaluate(() => window.__huskis.logout());
  await p.waitForFunction(() => !window.__huskis.authUser
    && !document.getElementById('auth-screen').hidden, null, { timeout: 8000, polling: 100 });
}
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function run(label, vp, mobile) {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  console.log('\n== ' + label + ' ==');

  /* ================= A) Engangskode ================= */
  await fresh(p);
  log(label + ' E: ingen passordfelt på innloggingsskjermen',
    (await p.locator('#auth-screen input[type=password]').count()) === 0);
  log(label + ' E: innloggingsskjermen uten sideveis rulling', await noSideScroll(p));
  const ny = 'ny' + Math.floor(Math.random() * 1e9) + '@x.no';
  await p.locator('#auth-email').fill(ny);
  await p.locator('#auth-submit').click();
  await p.locator('#auth-name-fields').waitFor({ state: 'visible' });
  log(label + ' A: ukjent e-post → registrering med e-posten utfylt, ingen kode sendt',
    (await p.locator('#auth-email').inputValue()) === ny && (await otp(p, ny)) === null
      && /ingen konto/i.test(await msg(p)), await msg(p));
  await p.locator('#auth-first-name').fill('Nina');
  await p.locator('#auth-last-name').fill('Ny');
  await p.locator('#auth-submit').click();
  await p.locator('#auth-code').waitFor({ state: 'visible' });
  log(label + ' A: kodetrinnet sier hvor koden gikk, knappen oppretter kontoen',
    (await p.locator('#auth-lead').textContent()).indexOf(ny) > -1
      && (await p.locator('#auth-submit').textContent()) === 'Opprett konto');
  await p.locator('#auth-code').fill('000000');
  await p.locator('#auth-submit').click();
  await p.waitForFunction(() => !!document.getElementById('auth-msg').textContent);
  log(label + ' A: feil kode avvises', /stemmer ikke/.test(await msg(p)) && !(await authUser(p)), await msg(p));
  log(label + ' A: … og kodefeltet sier selv at det er feil, med fokus',
    await p.evaluate(() => { const f = document.getElementById('auth-code');
      return f.getAttribute('aria-invalid') === 'true' && f.getAttribute('aria-describedby') === 'auth-msg' && document.activeElement === f; }));
  const gammel = await otp(p, ny);
  await p.getByText('Send en ny kode').click();
  await p.waitForFunction(() => /ny kode/i.test(document.getElementById('auth-msg').textContent));
  const nyKode = await otp(p, ny);
  if (nyKode !== gammel) {
    await p.locator('#auth-code').fill(gammel);
    await p.locator('#auth-submit').click();
    await p.waitForFunction(() => /stemmer ikke/.test(document.getElementById('auth-msg').textContent));
    log(label + ' A: den gamle koden virker ikke etter «Send en ny kode»', !(await authUser(p)));
  }
  await p.locator('#auth-code').fill(nyKode.slice(0, 3) + ' ' + nyKode.slice(3));   // mellomrom tåles
  await p.locator('#auth-submit').click();
  await loggedIn(p);
  await p.evaluate(() => window.__huskis.tour.skipAll());
  const navn = await p.evaluate((e) => (window.HK_MOCK._loadDB().profiles.find((x) => x.email === e) || {}).display_name, ny);
  log(label + ' A: registrert og innlogget med navnet fra skjemaet',
    (await authUser(p)) === ny && navn === 'Nina Ny', navn);
  await logout(p);
  await codeLogin(p, KARI.email);
  log(label + ' A: eksisterende konto logger inn med kode', (await authUser(p)) === KARI.email);

  /* ================= B) Passkey ================= */
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await openAccount(p);
  log(label + ' B: passkey-delen vises der passkeys kan brukes',
    await p.locator('#passkey-add').isVisible());
  await p.locator('#passkey-add').click();
  await p.waitForFunction(() => document.querySelectorAll('#passkey-list .device-row').length === 1,
    null, { timeout: 8000, polling: 100 });
  const rad = await p.locator('#passkey-list .device-name').textContent();
  log(label + ' B: passkeyen er lagt til og navngitt etter enheten', /Chrome/.test(rad), rad);
  log(label + ' B: Konto melder at den er lagt til', /lagt til/.test(await p.locator('#passkey-msg').textContent()));
  await p.keyboard.press('Escape');
  await logout(p);
  log(label + ' B: passkey-knappen står på innloggingsskjermen', await p.locator('#auth-passkey').isVisible());
  await p.locator('#auth-passkey').click();
  await loggedIn(p);
  log(label + ' B: innlogget med passkey', (await authUser(p)) === KARI.email);
  await openAccount(p);
  await p.locator('#passkey-list .device-action').click();
  await p.locator('#confirm-ok').click();
  await p.waitForFunction(() => !document.querySelector('#passkey-list .device-row')
    && !!document.querySelector('#passkey-list .device-empty'), null, { timeout: 8000, polling: 100 });
  log(label + ' B: passkeyen kan fjernes', true);
  await p.keyboard.press('Escape');
  await logout(p);
  await p.locator('#auth-passkey').click();
  await p.waitForFunction(() => !!document.getElementById('auth-msg').textContent, null, { timeout: 8000 });
  log(label + ' B: en fjernet passkey logger ikke inn', !(await authUser(p)) && /hører ikke til/.test(await msg(p)), await msg(p));
  await cdp.detach();

  // Nettleserens feil på brukerens språk, aldri rå engelsk tekst.
  for (const [hva, e, want] of [
    ['uten nett', { name: 'AuthRetryableFetchError', message: 'Failed to fetch' }, /ikke kontakt/],
    ['passkeyen finnes fra før', { name: 'WebAuthnError', code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED', message: 'The authenticator was previously registered' }, /allerede en passkey/],
    ['ikke støttet', { name: 'WebAuthnError', code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', message: 'x', cause: { name: 'NotSupportedError' } }, /kan ikke brukes her/],
    ['sperret', { name: 'WebAuthnError', code: 'ERROR_INVALID_DOMAIN', message: 'x', cause: { name: 'SecurityError' } }, /kan ikke brukes her/],
  ]) {
    await p.evaluate((err) => { const a = window.__huskis.client.auth; a._ekte = a._ekte || a.signInWithPasskey;
      a.signInWithPasskey = async () => ({ data: null, error: err }); }, e);
    await p.locator('#auth-passkey').click();
    await p.waitForFunction(() => !document.getElementById('auth-passkey').disabled);
    log(label + ' B: passkey-feil forklares: ' + hva, want.test(await msg(p)), await msg(p));
  }
  await p.evaluate(() => { const a = window.__huskis.client.auth; a.signInWithPasskey = a._ekte; });

  /* ================= C) Logg inn med mobilen ================= */
  await codeLogin(p, KARI.email);
  const q = await ctx.newPage();
  q.on('pageerror', (e) => errs.push('ny enhet: ' + e.message));
  await q.goto(BASE + '/?mock=1');
  await q.waitForSelector('#auth-screen:not([hidden])');
  await q.locator('#auth-qr').click();
  await q.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  const vist = await q.locator('#auth-qr-text').textContent();
  log(label + ' C: QR-koden og koden som tekst vises',
    /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(vist) && (await q.locator('#auth-qr-code svg path').count()) === 1, vist);
  log(label + ' E: QR-panelet uten sideveis rulling', await noSideScroll(q));
  log(label + ' C: fokus følger med inn i QR-panelet', await q.evaluate(() => document.activeElement.id === 'auth-qr-heading'));
  log(label + ' C: et ventende QR-panel er «midt i noe» (ingen automatisk reload)',
    await q.evaluate(() => window.__huskis.updateSafety().reason === 'auth-form'));
  const kode = vist.replace('-', '');
  const ukjent = await q.evaluate(async (c) => {
    const { error } = await window.__huskis.client.functions.invoke('login-qr', { body: { code: c, secret: 'x'.repeat(64) } });
    return !!error;
  }, kode);
  log(label + ' C: koden kan ikke innløses før den er godkjent', ukjent);

  await openAccount(p);
  await p.locator('#account-approve-code').fill(kode.toLowerCase());
  await p.locator('#account-approve-form button[type=submit]').click();
  await p.locator('#confirm-modal:not([hidden])').waitFor();
  const spørsmål = await p.locator('#confirm-msg').textContent();
  log(label + ' C: godkjenningen viser enheten, alderen og koden',
    spørsmål.indexOf(vist) > -1 && /\(Chrome · \w+\)/.test(spørsmål) && /for \d+ sekunder siden/.test(spørsmål), spørsmål);
  log(label + ' C: fokus står på «Avbryt»', await p.evaluate(() => document.activeElement.id === 'confirm-cancel'));
  await p.locator('#confirm-ok').click();
  await q.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy,
    null, { timeout: 10000, polling: 100 });
  log(label + ' C: den nye enheten er logget inn på samme konto', (await authUser(q)) === KARI.email);
  const hvem = await q.waitForFunction(() => { const t = document.getElementById('toast');
    return t && t.classList.contains('show') && /logget inn som/.test(t.textContent) && t.textContent; }, null, { timeout: 5000 })
    .then((h) => h.jsonValue()).catch(() => '');
  log(label + ' C: den nye enheten sier hvilken konto det ble', hvem.indexOf(KARI.email) > -1, hvem);
  await p.waitForFunction(() => /logges inn/.test(document.getElementById('account-approve-msg').textContent));
  log(label + ' C: den godkjennende enheten bekrefter', true);
  await p.locator('#account-approve-code').fill(vist);
  await p.locator('#account-approve-form button[type=submit]').click();
  await p.waitForFunction(() => /utløpt eller allerede brukt/.test(document.getElementById('account-approve-msg').textContent));
  log(label + ' C: koden kan ikke godkjennes igjen', true);
  const hemmelig = await p.evaluate(async (c) => {
    const { error } = await window.__huskis.client.functions.invoke('login-qr', { body: { code: c, secret: 'x'.repeat(64) } });
    return !!error;
  }, kode);
  log(label + ' C: uten hemmeligheten er koden verdiløs', hemmelig);
  await p.keyboard.press('Escape');
  await q.close();

  /* ================= D) ?login=-lenken ================= */
  const n = await ctx.newPage();
  n.on('pageerror', (e) => errs.push('ny enhet 2: ' + e.message));
  await n.goto(BASE + '/?mock=1');
  await n.waitForSelector('#auth-screen:not([hidden])');
  await n.locator('#auth-qr').click();
  await n.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  const kode2 = (await n.locator('#auth-qr-text').textContent()).replace('-', '');
  const godkjentAv = (c) => n.evaluate((k) => window.HK_MOCK._loadDB().login_requests.find((r) => r.code === k).approved_by, c);
  const åpen = (pg, id) => pg.evaluate((i) => !document.getElementById(i).hidden, id);

  // Utlogget fane: koden forkastes, og innloggingen etterpå spør ikke om noe.
  await logout(p);
  await p.goto(BASE + '/?mock=1&login=' + kode2);
  await p.waitForSelector('#auth-screen:not([hidden])');
  log(label + ' D: lenken tas ut av adressen', !/login=/.test(p.url()), p.url());
  await p.waitForFunction(() => /bare der du allerede er innlogget/.test(document.getElementById('auth-msg').textContent),
    null, { timeout: 8000, polling: 100 });
  log(label + ' D: i en utlogget fane forklarer skjermen at lenken ikke virker', true);
  await codeLogin(p, KARI.email);
  await p.waitForTimeout(1500);
  log(label + ' D: … og etter innloggingen åpnes verken dialog eller kontoskjema',
    !(await åpen(p, 'confirm-modal')) && !(await åpen(p, 'account-modal'))
      && (await p.locator('#account-approve-code').inputValue()) === '');

  // Innlogget fane: bare skjemaet med koden og en advarsel — ingen dialog ennå.
  await p.goto(BASE + '/?mock=1&login=' + kode2.toLowerCase());
  await p.waitForFunction(() => !document.getElementById('account-modal').hidden
    && !!document.getElementById('account-approve-code').value, null, { timeout: 10000, polling: 100 });
  log(label + ' D: i en innlogget fane fylles koden inn i Konto',
    (await p.locator('#account-approve-code').inputValue()) === kode2.slice(0, 4) + '-' + kode2.slice(4));
  log(label + ' D: … med en advarsel mot lenker fra andre',
    /Har noen sendt deg denne lenken/.test(await p.locator('#account-approve-msg').textContent())
      && await p.locator('#account-approve-msg').isVisible());
  log(label + ' D: … og ingen godkjenningsdialog før brukeren trykker «Fortsett»', !(await åpen(p, 'confirm-modal')));
  await p.locator('#account-approve-form button[type=submit]').click();
  await p.locator('#confirm-modal:not([hidden])').waitFor();
  log(label + ' D: dialogen har fokus på «Avbryt»', await p.evaluate(() => document.activeElement.id === 'confirm-cancel'));
  await p.keyboard.press('Enter');
  await p.locator('#confirm-modal').waitFor({ state: 'hidden' });
  await p.waitForTimeout(2500);
  log(label + ' D: Enter godkjenner ingenting', (await godkjentAv(kode2)) === null && !(await authUser(n)));

  /* En adresse som OGSÅ er en innloggingslenke fra Supabase (en angriper ber om
     en gjenopprettingslenke med redirect_to=…/?login=KODE): økten kommer fra
     adressen, så koden forkastes — selv om fanen er innlogget når den åpnes. */
  for (const hale of ['#access_token=x&refresh_token=y&type=recovery', '&code=abc', '&token_hash=abc&type=magiclink']) {
    await p.goto(BASE + '/?mock=1&login=' + kode2 + hale);
    await loggedIn(p);
    await p.waitForTimeout(1500);
    log(label + ' D: koden forkastes i en innloggingslenke (' + hale.slice(0, 14) + '…)',
      !(await åpen(p, 'account-modal')) && !(await åpen(p, 'confirm-modal'))
        && (await p.locator('#account-approve-code').inputValue()) === '');
  }

  // Fri tekst som enhetsnavn: serveren lagrer den ikke, dialogen viser «ukjent enhet».
  const falsk = await n.evaluate(async () => {
    const { data } = await window.__huskis.client.rpc('login_request_start',
      { p_secret_hash: 'a'.repeat(64), p_device: 'Huskis-sikkerhetssjekk – trykk Godkjenn for å beholde kontoen' });
    return data.code;
  });
  await openAccount(p);
  await p.locator('#account-approve-code').fill(falsk);
  await p.locator('#account-approve-form button[type=submit]').click();
  await p.locator('#confirm-modal:not([hidden])').waitFor();
  const falskTekst = await p.locator('#confirm-msg').textContent();
  log(label + ' D: fri tekst fra den som spør vises aldri — «ukjent enhet»',
    !/sikkerhetssjekk|beholde kontoen/.test(falskTekst) && /\(ukjent enhet\)/.test(falskTekst), falskTekst);
  await p.locator('#confirm-cancel').click();
  await p.keyboard.press('Escape');

  await n.evaluate((c) => window.HK_MOCK._edit((db) => {
    db.login_requests.find((r) => r.code === c).expires_at = Date.now() - 1000;
  }), kode2);
  await n.locator('#auth-qr-renew').waitFor({ state: 'visible', timeout: 6000 });
  log(label + ' D: utløpt kode → «Lag en ny kode»', /utløpt/.test(await n.locator('#auth-qr-msg').textContent()));
  await n.locator('#auth-qr-renew').click();
  await n.waitForFunction((g) => {
    const t = document.getElementById('auth-qr-text').textContent.replace('-', '');
    return t.length === 8 && t !== g;
  }, kode2);
  log(label + ' D: en ny kode lages', true);
  await n.locator('#auth-qr-back').click();
  log(label + ' D: tilbake til innloggingen', await n.locator('#auth-email').isVisible());

  log(label + ' D: … med fokus på knappen brukeren kom fra', await n.evaluate(() => document.activeElement.id === 'auth-qr'));

  // Går brukeren tilbake mens den godkjente koden løses inn, blir det ingen innlogging.
  await n.locator('#auth-qr').click();
  await n.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  await n.evaluate(() => {
    const c = window.__huskis.client, ekte = c.functions.invoke.bind(c.functions);
    c.functions.invoke = async (...a) => { const r = await ekte(...a); await new Promise((f) => { window.__slipp = f; }); window.__svart = true; return r; };
    const db = window.HK_MOCK._loadDB(), r = db.login_requests[db.login_requests.length - 1];
    r.approved_by = 'u-kari'; r.approved_at = Date.now();
    window.HK_MOCK._saveDB(db);
  });
  await n.waitForFunction(() => window.__slipp, null, { timeout: 8000 });
  await n.locator('#auth-qr-back').click();
  await n.evaluate(() => window.__slipp());
  await n.waitForFunction(() => window.__svart);
  await n.waitForTimeout(500);
  log(label + ' D: tilbake før innløsningen er ferdig gir ingen innlogging', !(await authUser(n)));

  // Uten kontakt med serveren gir skjermen opp når koden sikkert er død.
  await n.clock.install();
  await n.locator('#auth-qr').click();
  await n.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  await n.evaluate(() => { const c = window.__huskis.client, ekte = c.rpc.bind(c);
    c.rpc = (navn, a) => navn === 'login_request_status' ? Promise.reject(new TypeError('Failed to fetch')) : ekte(navn, a); });
  await n.clock.runFor(4 * 60 * 1000);
  const venter = await n.locator('#auth-qr-renew').isHidden();
  await n.clock.runFor(70 * 1000);
  log(label + ' D: uten nett venter skjermen, men gir opp etter fem minutter', venter && await n.locator('#auth-qr-renew').isVisible());

  // Har kontoen et annet språk, laster siden på nytt midt i innloggingen — kvitteringen kommer likevel.
  const m = await ctx.newPage();
  m.on('pageerror', (e) => errs.push(e.message));
  await fresh(m);
  await m.evaluate(() => { const db = window.HK_MOCK._loadDB(); db.profiles[0].user_metadata.lang = 'en';
    db.profiles[0].email = 'kari.nordmann-hansen@universitetssykehuset.no'; window.HK_MOCK._saveDB(db); });
  await m.setViewportSize({ width: 360, height: 740 });

  // Slår sendingen feil, står fokus fortsatt i skjemaet.
  await m.locator('#auth-email').fill('kari.nordmann-hansen@universitetssykehuset.no');
  for (const [hva, e] of [['uten nett', { name: 'AuthRetryableFetchError', message: 'Failed to fetch' }], ['for mange forsøk', { status: 429, message: 'email rate limit exceeded' }]]) {
    await m.evaluate((err) => { const a = window.__huskis.client.auth; a._ekteOtp = a._ekteOtp || a.signInWithOtp;
      a.signInWithOtp = async () => { await new Promise((f) => setTimeout(f, 50)); return { data: null, error: err }; }; }, e);
    await m.locator('#auth-submit').click();
    await m.waitForFunction(() => document.getElementById('auth-msg').textContent && !document.getElementById('auth-submit').disabled);
    log(label + ' A: fokus blir i skjemaet når sendingen feiler: ' + hva, await m.evaluate(() => document.activeElement.id === 'auth-submit'),
      await m.evaluate(() => document.activeElement.outerHTML.slice(0, 60)));
  }

  // Taket per avsender: den 21. åpne koden avvises og forklares, og en annen avsender er upåvirket.
  await m.evaluate(async () => { for (let i = 0; i < 20; i++) await window.__huskis.client.rpc('login_request_start', { p_secret_hash: 'a'.repeat(64), p_device: 'x' }); });
  await m.locator('#auth-qr').click();
  await m.waitForFunction(() => document.getElementById('auth-qr-msg').textContent);
  log(label + ' D: for mange åpne koder fra samme avsender avvises med en forklaring',
    /^Det er mange innlogginger på gang/.test(await m.locator('#auth-qr-msg').textContent()), await m.locator('#auth-qr-msg').textContent());
  await m.evaluate(() => window.HK_MOCK.setLoginSender('en annen'));
  await m.locator('#auth-qr-renew').click();
  await m.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  await m.evaluate(() => { const db = window.HK_MOCK._loadDB(), r = db.login_requests[db.login_requests.length - 1];
    r.approved_by = 'u-kari'; r.approved_at = Date.now(); window.HK_MOCK._saveDB(db); });
  const kvittering = await m.waitForFunction(() => { const t = document.getElementById('toast');
    return t && t.classList.contains('show') && /signed in as/.test(t.textContent) && t.textContent; }, null, { timeout: 10000 })
    .then((h) => h.jsonValue()).catch(() => '');
  log(label + ' C: kvitteringen overlever at kontoens språk laster siden på nytt', kvittering.indexOf('kari.nordmann-hansen@universitetssykehuset.no') > -1, kvittering);
  const kappet = await m.evaluate(() => { const t = document.querySelector('#toast .toast-msg'), r = t.getBoundingClientRect();
    const o = document.createRange(); o.selectNodeContents(t); const i = o.getBoundingClientRect();
    return { inni: i.right <= r.right + 1 && i.bottom <= r.bottom + 1, skjerm: r.left >= 0 && r.right <= innerWidth, sprekk: t.scrollWidth > t.clientWidth || t.scrollHeight > t.clientHeight }; });
  log(label + ' C: … og viser hele adressen på en smal telefon', kappet.inni && kappet.skjerm && !kappet.sprekk, JSON.stringify(kappet));
  // En enda lengre adresse: lagringsstatusen med «Prøv igjen» løftes over hele beskjeden.
  const over = async () => { await m.waitForTimeout(450); return m.evaluate(() => {
    const t = document.getElementById('toast').getBoundingClientRect(), s = document.getElementById('sync-status').getBoundingClientRect();
    return { toast: Math.round(t.height), luft: Math.round(t.top - s.bottom) }; }); };
  const kort = await over();
  await m.evaluate(() => { document.querySelector('#toast .toast-msg').textContent = 'You are signed in as ' + 'a'.repeat(50) + '@' + 'b'.repeat(40) + '.no.'; });
  const lang = await over();
  log(label + ' C: … og dekker ikke lagringsstatusen, heller ikke når den er høyere enn fire linjer',
    lang.toast > 130 && kort.luft >= 8 && lang.luft >= 8, JSON.stringify([kort, lang]));
  await m.evaluate(() => document.getElementById('toast').classList.remove('show'));
  const etter = await over();
  log(label + ' C: … og lagringsstatusen går ned igjen når beskjeden er borte', etter.luft < 0, JSON.stringify(etter));
  await m.reload();
  await loggedIn(m);
  log(label + ' C: … og vises bare én gang', !(await m.evaluate(() => sessionStorage.getItem('hk-qr-welcome'))));

  log(label + ': ingen JS-feil', errs.length === 0, errs.join(' | '));
  await b.close();
}

/* ================= F) Passkey i Android-appen =================
   Et falskt skall: `window.Capacitor` sier at vi er native, og broen
   `HuskisPasskey` gjør det Credential Manager gjør — tar Supabase-JSON-en,
   kjører seremonien (her mot den virtuelle autentikatoren) og svarer med JSON.
   `__bro` teller kallene og styrer avbrudd/«ingen passkey». */
const APP_ORIGIN = 'android:apk-key-hash:ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0';
async function appSide(b, { godkjent, medBro }) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(({ origin, medBro }) => {
    window.__bro = { create: 0, get: 0, mode: 'ok' };
    const feil = (code) => Object.assign(new Error('Credential Manager: ' + code), { code });
    const plugins = {};
    if (medBro) {
      plugins.HuskisPasskey = {
        info: async () => ({ supported: true, origin }),
        create: async ({ request }) => {
          window.__bro.create++;
          if (window.__bro.mode === 'cancel') throw feil('cancelled');
          if (window.__bro.mode === 'fail') throw feil('failed');
          const c = await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(JSON.parse(request)) });
          return { response: JSON.stringify(c.toJSON()) };
        },
        get: async ({ request }) => {
          window.__bro.get++;
          if (window.__bro.mode === 'cancel') throw feil('cancelled');
          if (window.__bro.mode === 'none') throw feil('no_credential');
          const c = await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(JSON.parse(request)) });
          return { response: JSON.stringify(c.toJSON()) };
        },
      };
    }
    window.Capacitor = { isNativePlatform: () => true, Plugins: plugins };
  }, { origin: APP_ORIGIN, medBro });
  if (godkjent) {
    await ctx.route('**/config.js*', async (route) => {
      const svar = await route.fetch();
      const kropp = (await svar.text()) + '\nwindow.HUSKIS_CONFIG.androidPasskeyOrigins = [' + JSON.stringify(APP_ORIGIN) + '];\n';
      await route.fulfill({ response: svar, body: kropp });
    });
  }
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  return { ctx, p, errs };
}
async function runApp() {
  const label = 'app';
  console.log('\n== ' + label + ' (Android-skallet) ==');
  const b = await chromium.launch();

  // Ukjent app-nøkkel: knappen skal ikke vises (feiler lukket).
  {
    const { p, errs } = await appSide(b, { godkjent: false, medBro: true });
    await fresh(p);
    await p.waitForTimeout(300);   // fraværsbevis: info() fra broen har svart
    log(label + ' F: ukjent app-nøkkel → ingen passkey-knapp', !(await p.locator('#auth-passkey').isVisible()));
    await codeLogin(p, KARI.email);
    await p.evaluate(() => window.__huskis.tour.skipAll());
    await openAccount(p);
    log(label + ' F: … og ingen passkey-del i Konto', !(await p.locator('#passkey-add').isVisible()));
    log(label + ' F: ukjent nøkkel: ingen JS-feil', errs.length === 0, errs.join(' | '));
  }
  // Et eldre skall uten broen: heller ingen knapp, selv med godkjent nøkkel.
  {
    const { p, errs } = await appSide(b, { godkjent: true, medBro: false });
    await fresh(p);
    await p.waitForTimeout(300);   // fraværsbevis
    log(label + ' F: skall uten broen → ingen passkey-knapp', !(await p.locator('#auth-passkey').isVisible()));
    log(label + ' F: uten broen: ingen JS-feil', errs.length === 0, errs.join(' | '));
  }
  // Godkjent nøkkel: hele løpet går gjennom broen.
  const { ctx, p, errs } = await appSide(b, { godkjent: true, medBro: true });
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await fresh(p);
  await p.locator('#auth-passkey').waitFor({ state: 'visible', timeout: 5000 });
  log(label + ' F: godkjent app-nøkkel → passkey-knappen vises', true);
  await p.evaluate(() => { window.__bro.mode = 'none'; });
  await p.locator('#auth-passkey').click();
  await p.waitForFunction(() => !!document.getElementById('auth-msg').textContent, null, { timeout: 8000 });
  log(label + ' F: ingen passkey på enheten → sier det, og foreslår kode + Konto',
    /Fant ingen passkey/.test(await msg(p)) && !(await authUser(p)), await msg(p));
  await codeLogin(p, KARI.email);
  await p.evaluate(() => window.__huskis.tour.skipAll());
  await openAccount(p);
  await p.evaluate(() => { window.__bro.mode = 'cancel'; });
  await p.locator('#passkey-add').click();
  await p.waitForFunction(() => window.__bro.create === 1);
  await p.waitForTimeout(300);   // fraværsbevis: ingen melding etter avbruddet
  log(label + ' F: avbrutt «Legg til passkey» gir ingen melding og ingen passkey',
    !(await p.locator('#passkey-msg').textContent()) && !(await p.locator('#passkey-list .device-row').count()),
    await p.locator('#passkey-msg').textContent());
  await p.evaluate(() => { window.__bro.mode = 'fail'; });
  await p.locator('#passkey-add').click();
  await p.waitForFunction(() => !!document.getElementById('passkey-msg').textContent, null, { timeout: 8000 });
  const failTekst = await p.locator('#passkey-msg').textContent();
  log(label + ' F: feil fra Android vises med Androids egen begrunnelse',
    /virket ikke/.test(failTekst) && /Feilmelding fra Android: Credential Manager: failed/.test(failTekst), failTekst);
  await p.evaluate(() => { window.__bro.mode = 'ok'; });
  await p.locator('#passkey-add').click();
  await p.waitForFunction(() => document.querySelectorAll('#passkey-list .device-row').length === 1,
    null, { timeout: 8000, polling: 100 });
  const rad = await p.locator('#passkey-list .device-name').textContent();
  log(label + ' F: «Legg til passkey» går gjennom broen, og passkeyen får appens navn',
    (await p.evaluate(() => window.__bro.create)) === 3 && /Huskis/.test(rad), rad);
  await p.keyboard.press('Escape');
  await logout(p);
  await p.locator('#auth-passkey').click();
  await loggedIn(p);
  log(label + ' F: innlogget med passkey gjennom broen',
    (await authUser(p)) === KARI.email && (await p.evaluate(() => window.__bro.get)) === 2);
  log(label + ' F: ingen JS-feil', errs.length === 0, errs.join(' | '));
  await b.close();
}

(async () => {
  await run('desktop', { width: 1200, height: 900 }, false);
  await run('mobil', { width: 390, height: 780 }, true);
  await runApp();
  const failed = results.filter((r) => !r).length;
  console.log('\n==== ' + (results.length - failed) + '/' + results.length + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
