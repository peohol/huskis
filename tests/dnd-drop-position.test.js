/*
  Regresjonstest: SLIPPET LANDER DER DET LOVER, også i to tilfeller som før gikk
  galt av og til (#276):

    1. NABOENE HAR LIK POSISJON (to enheter la til hver sin rad samtidig). Det
       finnes ikke noe tall mellom dem, så raden falt tilbake dit den kom fra.
    2. DEN SISTE BEVEGELSEN går inn i en kategori rett før fingeren løftes.
       Appen svarte for forrige punkt, og raden landet utenfor kategorien.

  Fasiten er skjermen: rekkefølgen etter en ny rendring skal være den hullet
  viste, og et punkt sluppet på en kategori skal ligge i den.

  Kjør:
    python3 -m http.server 8000                       # fra repo-roten, i egen terminal
    NODE_PATH=$(npm root -g) node tests/dnd-drop-position.test.js
*/
const { chromium, devices } = require('playwright');
const G = require('./dnd-gestures.js');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };

async function register(p) {
  await p.goto(BASE + '/?mock=1');
  await p.waitForTimeout(500);
  const email = 'u' + Math.floor(Math.random() * 1e9) + '@test.no';
  await p.getByText('Registrer deg').click(); await p.waitForTimeout(300);
  await p.locator('#auth-first-name').fill('Test');
  await p.locator('#auth-last-name').fill('Bruker');
  await p.locator('#auth-email').fill(email);
  await p.locator('#auth-submit').click(); await p.waitForTimeout(700);
  await p.locator('#auth-code').fill(await p.evaluate((e) => window.HK_MOCK.otp(e), email));
  await p.locator('#auth-submit').click();
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy,
    null, { timeout: 20000, polling: 200 });
  await p.evaluate(() => window.__huskis.tour.skipAll());
  await p.waitForTimeout(150);
}

// Kategoriene A–D (B og C på SAMME posisjon), hver med ett punkt, og tre løse
// punkter L1–L3 (L2 og L3 likt).
async function seed(p, { lukketB = false, løse = true } = {}) {
  await p.evaluate(({ lukketB, løse }) => {
    const H = window.__huskis, st = H.state;
    if (!st.universes.length) { H.addUniverse(); H.addGroup(); }
    if (document.activeElement) document.activeElement.blur();
    const u = st.universes.find((x) => x.id === st.activeUniverse);
    const g = u.groups.find((x) => x.id === st.activeGroup);
    const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't' };
    const rad = (id, pos, extra) => Object.assign({ id, text: 'Rad ' + id, home: 'liste', cat: null, isCat: false,
      trashed: false, done: false, collapsed: false, pos }, stamp, extra);
    const items = [];
    if (løse) items.push(rad('L1', -5), rad('L2', -4), rad('L3', -4));
    [['A', 0], ['B', 1], ['C', 1], ['D', 2]].forEach(([id, pos]) => {
      items.push(rad(id, pos, { isCat: true, collapsed: lukketB && id === 'B' }), rad(id + '0', 0, { cat: id }));
    });
    g.cards = [Object.assign({ id: 'liste', group: g.id, title: 'Liste', trashed: false, k: true, p: true,
      labTs: 0, labOrg: 't', collapsed: false, items, pos: 0 }, stamp)];
    H.render();
  }, { lukketB, løse });
  await p.waitForTimeout(400);
}
async function seedNav(p) {
  await p.evaluate(() => {
    const H = window.__huskis, st = H.state;
    const u = st.universes.find((x) => x.id === st.activeUniverse);
    const mal = u.groups.find((x) => !x.isCat);
    // Stemplet nå, så en synk-runde ikke henter tilbake den gamle plassen.
    Object.assign(mal, { pos: 9, posTs: Date.now() });
    u.groups = [mal].concat([['A', 0], ['B', 1], ['C', 1], ['D', 2]].map(([id, pos]) =>
      Object.assign({}, mal, { id, name: 'Kategori ' + id, pos, cards: [], cat: null, isCat: true })));
    H.render(); H.openNavModal();
  });
  await p.waitForTimeout(500);
}

const punkt = (p, sel) => p.evaluate((sel) => {
  const r = document.querySelector(sel).getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, bunn: r.bottom };
}, sel);
// Nivå-1-radene i `rot`: hullet står for den løftede.
const rekke = (p, rot, id) => p.evaluate(([rot, id]) => [...document.querySelector(rot).children]
  .filter((e) => e.matches('.item, .category') && !e.hasAttribute('data-dnd-dragging'))
  .map((e) => (e.hasAttribute('data-dnd-placeholder') ? id : e.dataset.id)).join(' '), [rot, id]);

/* Slipp `id` rett under `over`, som står likt med raden under seg. */
async function mellomLike(p, navn, touch, rot, id, over) {
  const sel = (x) => rot + ' > [data-id="' + x + '"]';
  const grep = (await p.locator(sel(id) + ' .cat-head').count()) ? sel(id) + ' .cat-head' : sel(id);
  await G.lift(p, await punkt(p, grep), touch);
  // Lest ÉN gang: naboen flytter seg når hullet passerer den.
  const m = await punkt(p, sel(over));
  await G.travel(p, { x: m.x, y: m.y + 4 }, touch);
  await p.waitForTimeout(250);
  const lovet = await rekke(p, rot, id);
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(600);
  // En ny rendring leser posisjonene, ikke det DOM-en tilfeldigvis viste.
  await p.evaluate(() => window.__huskis.render());
  await p.waitForTimeout(200);
  const etter = await rekke(p, rot, id);
  const rett = lovet.includes(over + ' ' + id);
  log(navn + ': slipp mellom to naboer med lik posisjon blir stående der', rett && etter === lovet,
    JSON.stringify({ lovet, etter }));
}

/* Punktet A0 føres til like utenfor `mål`, og så inn i ÉN siste bevegelse. */
async function sisteBevegelse(p, navn, touch, mål) {
  const flytt = (x, y) => (touch ? G.touchMove(p, x, y) : p.mouse.move(x, y));
  const s = await punkt(p, '#board .item[data-id="A0"]');
  await G.lift(p, s, touch);
  const før = await punkt(p, '#board .category[data-id="A"]');
  await G.travel(p, { x: s.x, y: før.bunn - 6 }, touch);
  await p.waitForTimeout(150);
  const m = await punkt(p, mål);
  await flytt(s.x, m.y);
  await p.waitForTimeout(30);
  if (touch) await G.touchEnd(p); else await p.mouse.up();
  await p.waitForTimeout(700);
  const cat = await p.evaluate(() => window.__huskis.state.universes[0].groups
    .flatMap((g) => g.cards)[0].items.find((i) => i.id === 'A0').cat);
  log(navn, cat === 'B', 'havnet i ' + cat);
}

async function kjør(touch) {
  const navn = touch ? 'iPhone 13' : 'desktop';
  const browser = await chromium.launch();
  const p = await (await browser.newContext(touch ? devices['iPhone 13']
    : { viewport: { width: 1200, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await register(p);
  const LISTE = '#board .items-container';

  await seed(p);
  await mellomLike(p, navn + ', listepunkt', touch, LISTE, 'L1', 'L2');
  await seed(p, { løse: false });
  await mellomLike(p, navn + ', kategori', touch, LISTE, 'A', 'B');
  await seed(p, { løse: false, lukketB: true });
  await sisteBevegelse(p, navn + ': siste bevegelse inn på en LUKKET kategori', touch, '#board .category[data-id="B"] .cat-head');
  await seed(p, { løse: false });
  await sisteBevegelse(p, navn + ': siste bevegelse inn i en ÅPEN kategori', touch, '#board .item[data-id="B0"]');
  await seedNav(p);
  await mellomLike(p, navn + ', mappekategori', touch, '#nav-board .items-container', 'A', 'B');

  log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  await Promise.all([kjør(false), kjør(true)]);
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
