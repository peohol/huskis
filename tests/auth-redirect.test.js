/*
  Nettlesertest for BETRODD APP-URL VED AUTH-REDIRECTS (config.js →
  window.HUSKIS_CONFIG, app.js → canonicalAppUrl()/authRedirectUrl()).

  Bakgrunn: en registrering ble sendt til det pensjonerte domenet
  huskekurv.vercel.app fordi klienten brukte `location.origin +
  location.pathname` som emailRedirectTo/redirectTo — en gammel fane, et
  utdatert domene eller en ukjent host ble dermed videreført ukritisk inn i
  selve auth-lenken. Se docs/domains-and-urls.md.

  Verifiserer:
    1. authRedirectUrl(origin) — den rene funksjonen — for hvert oppgitte
       origin i kravtabellen: det kanoniske domenet, de alternative domenene
       (www.huskis.no, huskis.vercel.app), det gamle domenet (negativt
       testtilfelle) og et vilkårlig ukjent origin gir ALLE
       https://huskis.no/; den lokale utviklingsserveren (http på
       localhost/127.0.0.1 med port) beholder sin egen origin.
       Regresjon: mobilappens WebView-origin (`https://localhost`, uten port —
       docs/mobilapp-plan.md) er IKKE lokal utvikling og skal få den kanoniske
       adressen. En auth-lenke til `https://localhost/` peker på en adresse som
       bare finnes inne i appen.
    2. Trailing-slash-normalisering (med og uten avsluttende «/» inn).
    3. window.HUSKIS_CONFIG navngir KUN det kanoniske domenet — verken de
       alternative domenene (de 308-redirectes, se tests/canonical-origin.test.js)
       eller det gamle.
    4. Reell E2E-kobling: registrering og innlogging med kode
       (signInWithOtp) og e-postendring (updateUser({ email })) sender
       FAKTISK authRedirectUrl() som emailRedirectTo — ikke bare at
       hjelpefunksjonen i isolasjon regner riktig. QR-koden for «Logg inn med
       mobilen» peker også dit (`?login=<kode>`).

  Ren logikk (ingen layout-avhengighet) → kjøres i én viewport, ikke
  desktop+mobil.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/auth-redirect.test.js
*/
const { chromium } = require('playwright');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; } else { failed++; console.log('  ✗ FAIL:', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE + '/?mock=1');
  await page.waitForFunction(() => window.__huskis && typeof window.__huskis.authRedirectUrl === 'function');

  // ---------- 1) Kravtabellen: authRedirectUrl(origin) for oppgitte origins ----------
  const table = [
    ['https://huskis.no', 'https://huskis.no/'],
    ['https://www.huskis.no', 'https://huskis.no/'],
    ['https://huskis.vercel.app', 'https://huskis.no/'],
    ['https://huskekurv.vercel.app', 'https://huskis.no/'], // gammelt domene — negativt testtilfelle
    ['https://en-helt-ukjent-host.example', 'https://huskis.no/'],
    ['http://localhost:8000', 'http://localhost:8000/'],
    ['http://127.0.0.1:5500', 'http://127.0.0.1:5500/'],
    // Native runtime: Capacitor serverer de innebygde filene fra
    // https://localhost (uten port). Ingen av formene under er en
    // utviklingsserver, og ingen av dem kan ta imot en e-postlenke.
    ['https://localhost', 'https://huskis.no/'],
    ['https://localhost:8100', 'https://huskis.no/'],
    ['http://localhost', 'https://huskis.no/'],
    ['capacitor://localhost', 'https://huskis.no/'],
  ];
  for (const [origin, expected] of table) {
    const got = await page.evaluate((o) => window.__huskis.authRedirectUrl(o), origin);
    check('authRedirectUrl(' + origin + ') === ' + expected, got === expected, got);
  }

  // ---------- 2) Trailing-slash-normalisering ----------
  const already = await page.evaluate(() => window.__huskis.authRedirectUrl('https://huskis.no/'));
  check('authRedirectUrl med avsluttende «/» dobler den ikke', already === 'https://huskis.no/', already);
  const localSlash = await page.evaluate(() => window.__huskis.authRedirectUrl('http://localhost:8000/'));
  check('localhost med avsluttende «/» dobler den ikke', localSlash === 'http://localhost:8000/', localSlash);
  const canon = await page.evaluate(() => window.__huskis.canonicalAppUrl());
  check('canonicalAppUrl() === https://huskis.no/', canon === 'https://huskis.no/', canon);

  // ---------- 3) window.HUSKIS_CONFIG ----------
  const cfg = await page.evaluate(() => window.HUSKIS_CONFIG);
  check('HUSKIS_CONFIG.canonicalAppUrl === https://huskis.no', cfg && cfg.canonicalAppUrl === 'https://huskis.no', cfg);
  check('HUSKIS_CONFIG navngir INGEN andre domener enn det kanoniske',
    !!cfg && !/www\.huskis\.no|vercel\.app|huskekurv/i.test(JSON.stringify(cfg)), cfg);

  // ---------- 4) Faktisk E2E: signInWithOtp / updateUser({ email }) / QR ----------
  // Monkey-patch den mock-klientens auth-metoder for å fange de FAKTISKE
  // opsjonene appen sender — ikke bare hva den rene funksjonen regner ut i
  // isolasjon. Flere kall til updateUser skjer i bakgrunnen (nav-posisjon,
  // display_name) — vi samler ALLE kall og plukker ut den med `.email`.
  await page.waitForFunction(() => window.__huskis && window.__huskis.client && window.__huskis.client.auth);
  await page.evaluate(() => {
    const c = window.__huskis.client;
    window.__captured = { signInWithOtp: [], updateUser: [] };
    ['signInWithOtp', 'updateUser'].forEach((name) => {
      const orig = c.auth[name].bind(c.auth);
      c.auth[name] = (...args) => { window.__captured[name].push(args); return orig(...args); };
    });
  });

  const expected = await page.evaluate(() => window.__huskis.authRedirectUrl());
  check('authRedirectUrl() uten argument beholder egen origin i lokal utvikling',
    expected === BASE.replace(/\/+$/, '') + '/', expected);

  // -- QR-koden: lenken peker på den betrodde adressen --
  await page.locator('#auth-qr').click();
  await page.waitForFunction(() => document.getElementById('auth-qr-text').textContent.length === 9);
  const qrUrl = await page.evaluate(() => window.__huskis.loginApproveUrl(
    document.getElementById('auth-qr-text').textContent.replace('-', '')));
  check('QR-lenken er authRedirectUrl() + ?login=<kode>',
    /^[A-HJ-NP-Z2-9]{8}$/.test(qrUrl.slice(expected.length + '?login='.length)) && qrUrl.indexOf(expected + '?login=') === 0, qrUrl);
  await page.locator('#auth-qr-back').click();

  // -- Registrering (signInWithOtp, oppretter kontoen) --
  const email = 'u' + Math.floor(Math.random() * 1e9) + '@test.no';
  await page.getByText('Registrer deg').click();
  await page.locator('#auth-first-name').fill('Kari');
  await page.locator('#auth-last-name').fill('Nordmann');
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-code').waitFor({ state: 'visible' });
  const regCall = await page.evaluate(() => window.__captured.signInWithOtp[0]);
  check('registrering: nøyaktig ett kall', regCall !== undefined);
  check('registrering: options.emailRedirectTo === authRedirectUrl()',
    !!regCall && regCall[0].options && regCall[0].options.emailRedirectTo === expected,
    regCall && regCall[0].options);
  check('registrering: emailRedirectTo er ALDRI det gamle domenet',
    !!regCall && regCall[0].options.emailRedirectTo.indexOf('huskekurv') === -1);

  // -- E-postendring (updateUser({ email })) --
  await page.locator('#auth-code').fill(await page.evaluate((e) => window.HK_MOCK.otp(e), email));
  await page.locator('#auth-submit').click();
  // Stubbet klient: authUser er signalet her (ingen ekte doc-runde å vente på).
  await page.waitForFunction(() => window.__huskis && window.__huskis.authUser, null, { timeout: 10000 });
  // Introduksjonen (docs/introduksjon.md) møter enhver ny konto: omvisningen
  // legger seg over appen, og et gest-tips legger seg nederst på skjermen —
  // ingen av delene er det denne testen handler om.
  await page.evaluate(() => window.__huskis.tour.skipAll());
  await page.waitForTimeout(150);
  await page.locator('#account-btn').click();
  await page.waitForTimeout(300);
  // E-postfeltet ligger i «Rediger kontoopplysninger»-skuffen (docs/menus.md).
  await page.locator('#acc-profile-head').click();
  await page.waitForFunction(() => {
    const s = document.getElementById('acc-profile');
    return !!s && !s.classList.contains('is-closed') && s.style.height === '';
  }, null, { timeout: 5000, polling: 50 });
  const newEmail = 'ny' + Math.floor(Math.random() * 1e9) + '@test.no';
  await page.locator('#account-email-input').fill(newEmail);
  await page.locator('#account-email-form button[type=submit]').click();
  await page.waitForTimeout(500);
  const emailChangeCall = await page.evaluate(() => window.__captured.updateUser.find((a) => a[0] && a[0].email));
  check('updateUser({ email }): funnet blant kallene', emailChangeCall !== undefined);
  check('updateUser({ email }): options.emailRedirectTo === authRedirectUrl()',
    !!emailChangeCall && emailChangeCall[1] && emailChangeCall[1].emailRedirectTo === expected,
    emailChangeCall && emailChangeCall[1]);

  // -- Innlogging (signInWithOtp, oppretter ALDRI en konto) --
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__huskis.logout());
  await page.waitForFunction(() => !window.__huskis.authUser
    && !document.getElementById('auth-screen').hidden, null, { timeout: 8000 });
  await page.locator('#auth-email').fill(newEmail);
  await page.locator('#auth-submit').click();
  await page.locator('#auth-code').waitFor({ state: 'visible' });
  const loginCall = await page.evaluate(() => window.__captured.signInWithOtp[1]);
  check('innlogging: options.emailRedirectTo === authRedirectUrl() og shouldCreateUser: false',
    !!loginCall && loginCall[0].options.emailRedirectTo === expected && loginCall[0].options.shouldCreateUser === false,
    loginCall && loginCall[0].options);

  check('ingen ukontrollerte JS-feil på siden', pageErrors.length === 0, pageErrors);

  await browser.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
