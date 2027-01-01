/*
  Regresjonstest: HULLET STÅR I DEN KATEGORIEN SLIPPET LANDER I (#276).

  På listetavla og i idévinduet flyttet hullet seg først når raden overlappet en
  RAD i kategorien. Holdt man et punkt over et kategorihode — også en lukket
  kategori som nettopp hadde åpnet seg — viste hullet kategorien man kom fra,
  mens punktet landet der fingeren var.

  Hullet skal være med STRAKS inn i en åpen kategori, og en lukket kategori skal
  åpne seg også når den siste bevegelsen er den første inne i den.

  Fasiten er geometrien: kategorien pekeren står i (ingen = nivå 1), lest når
  alt står i ro. Hullet skal stå der, og slippet skal ikke flytte på det.

  Kjør:
    python3 -m http.server 8000                       # fra repo-roten, i egen terminal
    NODE_PATH=$(npm root -g) node tests/dnd-preview-category.test.js
*/
const { chromium } = require('playwright');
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

// Kategoriene A–E med ett punkt hver, i en liste eller som idéer.
async function seed(p, idé, lukketB) {
  await p.evaluate(({ idé, lukketB }) => {
    const H = window.__huskis, st = H.state;
    if (!st.universes.length) { H.addUniverse(); H.addGroup(); }
    if (document.activeElement) document.activeElement.blur();
    const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't', trashed: false };
    const rad = (id, pos, extra) => Object.assign({ id, text: 'Rad ' + id, cat: null, isCat: false,
      done: false, collapsed: false, pos }, stamp, idé ? {} : { home: 'liste' }, extra);
    const rader = ['A', 'B', 'C', 'D', 'E'].flatMap((id, i) => [
      rad(id, i, { isCat: true, collapsed: lukketB && id === 'B' }), rad(id + '0', 0, { cat: id })]);
    const g = st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
    if (idé) st.ideas = rader;
    else g.cards = [Object.assign({ id: 'liste', group: g.id, title: 'Liste', k: true, p: true,
      labTs: 0, labOrg: 't', collapsed: false, items: rader, pos: 0 }, stamp)];
    H.render();
    if (idé) H.openIdeasModal();
  }, { idé, lukketB });
  await p.waitForTimeout(400);
}

const boks = (p, sel) => p.evaluate((sel) => {
  const r = document.querySelector(sel).getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, topp: r.top, bunn: r.bottom };
}, sel);
// «kategori: rekkefølge», med * for den flyttede, slik hullet viser det.
const hull = (p, rot) => p.evaluate((rot) => {
  const h = document.querySelector(rot + ' [data-dnd-placeholder]'), k = h.closest('.category');
  return (k ? k.dataset.id : 'nivå 1') + ': ' + [...h.parentNode.children]
    .filter((e) => e.matches('.item, .category') && !e.hasAttribute('data-dnd-dragging'))
    .map((e) => (e === h ? '*' : e.dataset.id)).join(' ');
}, rot);
// Den samme skrivemåten, lest av det som ble lagret.
const lagret = (p, idé) => p.evaluate((idé) => {
  const st = window.__huskis.state;
  const alle = idé ? st.ideas : st.universes.flatMap((u) => u.groups).flatMap((g) => g.cards)
    .find((c) => c.id === 'liste').items;
  const a = alle.find((i) => i.id === 'A0');
  return (a.cat || 'nivå 1') + ': ' + alle.filter((i) => (i.cat || null) === (a.cat || null))
    .sort((x, y) => (x.pos - y.pos) || (x.id < y.id ? -1 : 1)).map((i) => (i === a ? '*' : i.id)).join(' ');
}, idé);
// FASITEN: kategorien punktet ligger i.
const under = (p, rot, y) => p.evaluate(([rot, y]) => {
  const k = [...document.querySelectorAll(rot + ' .category')].find((e) => {
    const r = e.getBoundingClientRect(); return y >= r.top && y <= r.bottom;
  });
  return k ? k.dataset.id : 'nivå 1';
}, [rot, y]);

/* Vent til hullet og kategoriene har ligget stille i 700 ms: lengre enn peek
   (200) og rundene etterpå, også når maskinen er travel. */
async function iRo(p, rot) {
  const bilde = () => p.evaluate((rot) => [...document.querySelectorAll(rot + ' .category, ' + rot + ' [data-dnd-placeholder]')]
    .map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.top) + ',' + Math.round(r.bottom); }).join(' '), rot);
  let sist = await bilde(), siden = Date.now();
  for (const slutt = Date.now() + 8000; Date.now() < slutt && Date.now() - siden < 700;) {
    await p.waitForTimeout(50);
    const nå = await bilde();
    if (nå !== sist) { sist = nå; siden = Date.now(); }
  }
}

async function prøv(p, navn, touch, { idé, lukketB, via, mål, sprang, hvile = 700 }) {
  const rot = idé ? '#ideas-body' : '#board';
  await seed(p, idé, lukketB);
  const kat = (id) => rot + ' .category[data-id="' + id + '"]';
  const s = await boks(p, rot + ' .item[data-id="A0"]');
  await G.lift(p, s, touch);
  if (via) {
    await G.travel(p, { x: s.x, y: (await boks(p, kat(via) + ' .cat-head')).y }, touch);
    await iRo(p, rot);
  }
  let y = mål === 'mellom C og D' ? ((await boks(p, kat('C'))).bunn + (await boks(p, kat('D'))).topp) / 2
    : (await boks(p, kat(mål) + ' .cat-head')).y;
  if (sprang) {
    // Til like over målet, og så inn i ÉN siste bevegelse.
    await G.travel(p, { x: s.x, y: (await boks(p, kat(mål))).topp - 6 }, touch);
    await iRo(p, rot);                         // hullet legger seg i mellomrommet, og det flytter målet
    y = (await boks(p, kat(mål) + ' .cat-head')).y;
    if (touch) await G.touchMove(p, s.x, y); else await p.mouse.move(s.x, y);
  } else await G.travel(p, { x: s.x, y }, touch, hvile < 100 ? { settle: 0 } : {});
  await p.waitForTimeout(hvile);
  if (hvile >= 700) await iRo(p, rot);         // peek har åpnet, og radene ligger i ro
  const vist = await hull(p, rot), fasit = await under(p, rot, y);
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(400);
  const endte = await lagret(p, idé);
  log(navn, vist.startsWith(fasit + ':') && vist === endte, JSON.stringify({ fasit, vist, endte }));
}

/* Siden ruller under en finger som står stille nederst på en lav skjerm. Punktet
   skal lande der hullet sto eller fingeren er — ikke der de var før rullingen. */
async function rulling(navn) {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true })).newPage();
  await register(p);
  const feil = []; let rullet = 0;
  for (const hold of [400, 600, 800, 1000, 1200, 1400, 1600, 1800]) {
    await p.evaluate(() => window.scrollTo(0, 0));
    await seed(p, false, false);
    const s = await boks(p, '#board .item[data-id="A0"]'), y = 560;
    await G.lift(p, s, true);
    await G.travel(p, { x: s.x, y }, true, { settle: 0 });
    const før = (await boks(p, '#board .card')).topp;
    await p.waitForTimeout(hold);
    if (før - (await boks(p, '#board .card')).topp > 20) rullet++;
    const vist = await hull(p, '#board'), finger = await under(p, '#board', y);
    await G.drop(p, undefined, true);
    const etter = await under(p, '#board', y);
    await p.waitForTimeout(400);
    const endte = await lagret(p, false);
    if (![vist.split(':')[0], finger, etter].includes(endte.split(':')[0])) feil.push({ hold, vist, finger, etter, endte });
  }
  log(navn + ': siden rullet i alle forsøkene', rullet === 8, rullet + '/8');
  log(navn + ': slipp mens siden ruller', !feil.length, JSON.stringify(feil));
  await browser.close();
}

async function kjør(touch, idé) {
  const navn = (touch ? 'mobil' : 'desktop') + (idé ? ', idéer' : ', liste');
  const browser = await chromium.launch();
  // Høy skjerm: siden skal ikke rulle av seg selv, så fasiten er ren geometri.
  const p = await (await browser.newContext(touch
    ? { viewport: { width: 390, height: 1500 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1200, height: 1500 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await register(p);
  await prøv(p, navn + ': lukket kategori som åpner seg', touch, { idé, lukketB: true, mål: 'B' });
  await prøv(p, navn + ': ett sprang inn i en lukket kategori', touch, { idé, lukketB: true, mål: 'B', sprang: true });
  await prøv(p, navn + ': hodet til en åpen kategori, straks', touch, { idé, mål: 'D', hvile: 30 });
  await prøv(p, navn + ': hodet til en åpen kategori', touch, { idé, mål: 'D' });
  await prøv(p, navn + ': videre fra én kategori til en annen', touch, { idé, via: 'B', mål: 'D' });
  await prøv(p, navn + ': ro i én kategori, så rett videre', touch, { idé, via: 'C', mål: 'D', hvile: 30 });
  await prøv(p, navn + ': mellomrommet mellom to kategorier', touch, { idé, mål: 'mellom C og D' });
  log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  await Promise.all([kjør(false, false), kjør(true, false), kjør(false, true), kjør(true, true),
    rulling('mobil, liste')]);
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
