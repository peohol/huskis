/*
  Delt oppsett for testene av visningsinnstillingene (`display-size`,
  `autohide-menu`). Ikke en testfil — en modul, som `dnd-gestures.js`.

  `open` gir en innlogget side med to mapper og fire lister, der de lokale
  innstillingene er satt FØR appen lastes. `box`/`at` måler i SKJERMENS piksler
  (Playwrights egen måling), aldri gjennom appens koordinatlag: det er nettopp
  det laget testene skal kunne ta i en feil.
*/
const { chromium } = require('playwright');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const LONG = 'Et ganske langt listepunkt som brekker over flere linjer på en liten mobilskjerm';

const results = [];
function log(n, ok, x = '') {
  results.push(!!ok);
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x === '' ? '' : '  [' + (typeof x === 'string' ? x : JSON.stringify(x)) + ']'));
}
function finish() {
  const ok = results.filter(Boolean).length;
  console.log(`==== ${ok}/${results.length} PASS ====`);
  process.exit(ok === results.length ? 0 : 1);
}

async function open(browser, { viewport, mobile = false, settings = {}, context = {}, init }) {
  const ctx = await browser.newContext(Object.assign(
    { viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: 'no-preference' }, context));
  await ctx.addInitScript((s) => {
    for (const k in s) if (localStorage.getItem(k) === null) localStorage.setItem(k, s[k]);
  }, settings);
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push(e.message));
  await p.goto(BASE + '/?mock=1');
  await login(p);
  await seed(p);
  return p;
}
async function login(p, email = 'u' + Math.floor(Math.random() * 1e9) + '@test.no') {
  const klar = () => p.waitForFunction(
    () => window.__huskis && __huskis.authUser && __huskis.lastMy, null, { timeout: 15000, polling: 100 });
  await p.getByText('Registrer deg').click();
  await p.locator('#auth-first-name').fill('Test');
  await p.locator('#auth-last-name').fill('Bruker');
  await p.locator('#auth-email').fill(email);
  await p.locator('#auth-submit').click();
  await p.locator('#auth-code').waitFor({ state: 'visible' });
  await p.waitForFunction((e) => !!window.HK_MOCK.otp(e), email, { polling: 100 });
  await p.locator('#auth-code').fill(await p.evaluate((e) => window.HK_MOCK.otp(e), email));
  await p.locator('#auth-submit').click();
  await klar();
  await p.evaluate(() => window.__huskis.tour.skipAll());
}
async function seed(p) {
  await p.evaluate((LONG) => {
    const H = window.__huskis, st = H.state;
    const mk = (o) => Object.assign({ ts: 1, org: 't', pos: 0, posTs: 1, posOrg: 't', trashed: false, _role: 'owner' }, o);
    st.universes.length = 0;
    const u = mk({ id: 'UNI', name: 'Hjemme', collapsed: false, groups: [] });
    ['Ukesplan', 'Hytta'].forEach((name, i) => u.groups.push(mk({
      id: 'GRP' + i, uni: 'UNI', name, cat: null, isCat: false, collapsed: false, cards: [], pos: i })));
    ['Handleliste for hele helgen på hytta', 'Husarbeid', 'Pakkeliste', 'Gaver'].forEach((title, i) => {
      const c = mk({ id: 'L' + i, group: 'GRP0', title, collapsed: false, items: [], pos: i });
      for (let j = 0; j < 12; j++) {
        c.items.push(mk({ id: 'I' + i + '-' + j, home: 'L' + i, text: j === 5 ? LONG : 'Punkt ' + (j + 1),
          cat: null, isCat: false, pos: j }));
      }
      u.groups[0].cards.push(c);
    });
    st.universes.push(u);
    st.activeUniverse = 'UNI'; st.activeGroup = 'GRP0';
    H.render();
  }, LONG);
  await p.waitForTimeout(250);          // ResizeObserver-runden etter rendringen
}

// Boksen i skjermpiksler, og midtpunktet av den.
// En bakgrunnssynk kan bygge brettet på nytt mellom oppslaget og målingen; da er
// noden borte (null), og den nye måles i stedet.
async function box(p, sel) {
  for (let i = 0; i < 40; i++) {
    const b = await p.locator(sel).first().boundingBox();
    if (b) return b;
    await p.waitForTimeout(50);
  }
  throw new Error('fant ikke noe synlig å måle: ' + sel);
}
async function at(p, sel) {
  const b = await box(p, sel);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
// Synlige HELE listepunkter på skjermen, under det som dekker toppen.
async function wholeItems(p, vh) {
  const top = await p.evaluate(() => getComputedStyle(document.getElementById('topbar')).visibility === 'hidden')
    ? 0 : await box(p, '#topbar').then((b) => b.y + b.height);
  let n = 0;
  for (const el of await p.locator('#board .item').all()) {
    const b = await el.boundingBox();
    if (b && b.height && b.y >= top - 0.5 && b.y + b.height <= vh + 0.5) n++;
  }
  return n;
}
const openAppearance = async (p) => {
  await p.locator('#account-btn').click();
  await p.locator('#acc-display-head').click();
  await p.waitForTimeout(260);          // skuffens høydeanimasjon
};

module.exports = { chromium, BASE, open, login, seed, box, at, wholeItems, openAppearance, log, finish };
