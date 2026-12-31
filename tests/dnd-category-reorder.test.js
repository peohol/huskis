/*
  Regresjonstest: EN KATEGORI KAN DRAS FORBI EN HØY KATEGORI, BEGGE VEIER.

  Den løftede kategorien foldes sammen til overskriften, mens naboene står i
  full høyde. Overlapp-terskelen (20 % av NABOEN) var da uoppnåelig straks en
  nabo hadde omtrent fire punkter: hullet ble stående, og kategorien kunne ikke
  legges øverst. Hvilke kategorier som virket, avhang av hvor mange punkter de
  hadde.

  Fasiten regnes av skjermen, ikke av appens egen terskel: når midten av det
  løftede har passert midten av en høy nabo, skal hullet stå på den siden. Og
  en jevn bevegelse én vei skal aldri flytte hullet den andre veien.

  Kjøres for lister (nabo med 1–10 punkter, og en lukket) og for mappekategorier i
  navigasjonen, med mus og finger.

  Kjør:
    python3 -m http.server 8000                       # fra repo-roten, i egen terminal
    NODE_PATH=$(npm root -g) node tests/dnd-category-reorder.test.js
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

/* Tre kategorier: A (2 punkter), B (`antall` punkter), C (1 punkt). */
async function seedList(p, antall, lukket) {
  await p.evaluate(({ antall, lukket }) => {
    const H = window.__huskis, st = H.state;
    if (!st.universes.length) { H.addUniverse(); H.addGroup(); }
    document.activeElement && document.activeElement.blur();
    const u = st.universes.find((x) => x.id === st.activeUniverse);
    const g = u.groups.find((x) => x.id === st.activeGroup);
    const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't' };
    const rad = (id, text, home, pos, extra) => Object.assign({ id, text, home, cat: null, isCat: false,
      trashed: false, done: false, collapsed: false, pos }, stamp, extra);
    const id = 'liste-' + antall;
    const kort = Object.assign({ id, group: g.id, title: 'Handleliste', trashed: false, k: true, p: true,
      labTs: 0, labOrg: 't', collapsed: false, items: [], pos: 0 }, stamp);
    [['A', 2], ['B', antall], ['C', 1]].forEach(([navn, n], i) => {
      kort.items.push(rad(navn, 'Kategori ' + navn, id, i, { isCat: true, collapsed: lukket && navn === 'B' }));
      for (let k = 0; k < n; k++) kort.items.push(rad(navn + k, 'Punkt ' + navn + k, id, k, { cat: navn }));
    });
    g.cards = [kort];
    H.render();
  }, { antall, lukket });
  await p.waitForTimeout(300);
}

/* De samme tre, som mappekategorier i navigasjonen (B med fire mapper). */
async function seedNav(p) {
  await p.evaluate(() => {
    const H = window.__huskis, st = H.state;
    const u = st.universes.find((x) => x.id === st.activeUniverse);
    const mal = u.groups.find((x) => !x.isCat);
    const ny = (id, name, pos, extra) => Object.assign({}, mal, { id, name, pos, cards: [], cat: null, isCat: false }, extra);
    u.groups = [Object.assign(mal, { cat: null, pos: 9 })];
    [['A', 2], ['B', 4], ['C', 1]].forEach(([navn, n], i) => {
      u.groups.push(ny(navn, 'Kategori ' + navn, i, { isCat: true }));
      for (let k = 0; k < n; k++) u.groups.push(ny(navn + k, 'Mappe ' + navn + k, k, { cat: navn }));
    });
    H.render(); H.openNavModal();
  });
  await p.waitForTimeout(500);
}

/* Rekkefølgen på skjermen (hullet = den løftede), og midtpunktene. */
const lesAv = (p, rot) => p.evaluate((rot) => {
  const løftet = document.querySelector('[data-dnd-dragging]');
  const midt = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
  const kat = [...document.querySelector(rot).children]
    .filter((e) => e.classList.contains('category') && e !== løftet);
  return {
    rekke: kat.map((e) => (e.hasAttribute('data-dnd-placeholder') ? '*' : e.dataset.id)).join(''),
    midt: løftet ? midt(løftet) : null,
    naboer: kat.filter((e) => !e.hasAttribute('data-dnd-placeholder'))
      .map((e) => ({ id: e.dataset.id, midt: midt(e) })),
  };
}, rot);

/* Én jevn bevegelse. Returnerer hullets plass for hvert steg, og stegene der
   hullet står på feil side av en nabo hvis midte er passert med god margin. */
async function gli(p, x, fra, til, touch, rot) {
  const steg = [], feil = [];
  const d = Math.sign(til - fra) * 12;
  for (let y = fra; d > 0 ? y <= til : y >= til; y += d) {
    await G.travel(p, { x, y }, touch, { steps: 1, settle: 16 });
    const s = await lesAv(p, rot);
    const hull = s.rekke.indexOf('*');
    steg.push(hull);
    for (const n of s.naboer) {
      const forbi = d > 0 ? s.midt - n.midt : n.midt - s.midt;
      const rett = d > 0 ? hull > s.rekke.indexOf(n.id) : hull < s.rekke.indexOf(n.id);
      // Margin: ett steg pluss litt, så testen ikke måler på selve grensen.
      if (forbi > 16 && !rett) feil.push(n.id + '@' + Math.round(y));
    }
  }
  const tilbake = steg.some((h, i) => i && (d > 0 ? h < steg[i - 1] : h > steg[i - 1]));
  return { steg: steg.join(''), feil, tilbake };
}

async function prøv(p, navn, touch, rot, lagret) {
  const hode = (id) => p.evaluate(([rot, id]) => {
    const r = document.querySelector(rot + ' > .category[data-id="' + id + '"] .cat-head').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, [rot, id]);
  const slutt = () => p.evaluate((rot) => {
    const r = document.querySelector(rot).getBoundingClientRect(); return r.bottom - 6;
  }, rot);

  // Fra øverst til nederst, og helt opp igjen, i ett drag.
  const a = await hode('A');
  await G.lift(p, a, touch);
  const ned = await gli(p, a.x, a.y, await slutt(), touch, rot);
  const nederst = (await lesAv(p, rot)).rekke;
  log(navn + ': hullet følger med ned forbi begge naboene', !ned.feil.length && nederst === 'BC*',
    JSON.stringify({ nederst, ned }));
  log(navn + ': … uten å hoppe tilbake på veien', !ned.tilbake, ned.steg);
  await p.waitForTimeout(350);
  const opp = await gli(p, a.x, await slutt(), a.y, touch, rot);
  const øverst = (await lesAv(p, rot)).rekke;
  log(navn + ': hullet følger med opp igjen i samme drag', !opp.feil.length && øverst === '*BC',
    JSON.stringify({ øverst, opp }));
  log(navn + ': … uten å hoppe tilbake på veien', !opp.tilbake, opp.steg);
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(700);

  // Det Peder ikke fikk til: kategorien UNDER den høye skal kunne legges øverst.
  const c = await hode('C');
  const mål = await hode('A');
  await G.lift(p, c, touch);
  await gli(p, c.x, c.y, mål.y, touch, rot);
  const lovet = (await lesAv(p, rot)).rekke.replace('*', 'C');
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(700);
  const etter = await lagret();
  log(navn + ': nederste kategori kan legges øverst, og lander der hullet sto',
    lovet === 'CAB' && etter === 'CAB', JSON.stringify({ lovet, etter }));
}

const sorter = (rader) => rader.slice().sort((x, y) => x.pos - y.pos).map((x) => x.id).join('');

(async () => {
  const browser = await chromium.launch();
  // Høy skjerm med vilje: siden skal ikke rulle av seg selv, så fasiten er ren
  // geometri. Auto-rulling har egne tester (`dnd-mobile-autoscroll`).
  for (const [navn, viewport, touch] of [
    ['mobil', { width: 390, height: 1400 }, true],
    ['desktop', { width: 1200, height: 1400 }, false],
  ]) {
    const ctx = await browser.newContext(Object.assign({ viewport }, touch ? { isMobile: true, hasTouch: true } : {}));
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(e.message));
    await register(p);

    for (const [antall, lukket] of (touch ? [[1], [4], [10], [4, true]] : [[4]])) {
      await seedList(p, antall, !!lukket);
      await prøv(p, navn + ', nabo med ' + antall + ' punkter' + (lukket ? ' (lukket)' : ''), touch, '#board .items-container',
        async () => sorter(await p.evaluate(() => {
          const st = window.__huskis.state;
          const g = st.universes.find((u) => u.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
          return g.cards[0].items.filter((i) => i.isCat).map((i) => ({ id: i.id, pos: i.pos }));
        })));
    }
    await seedNav(p);
    await prøv(p, navn + ', mappekategorier', touch, '#nav-board .items-container',
      async () => sorter(await p.evaluate(() => {
        const st = window.__huskis.state;
        return st.universes.find((u) => u.id === st.activeUniverse).groups
          .filter((x) => x.isCat).map((x) => ({ id: x.id, pos: x.pos }));
      })));
    log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
    await ctx.close();
  }
  await browser.close();
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
