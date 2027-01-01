/*
  Regresjonstest: HULLET STÅR I DEN KATEGORIEN SLIPPET LANDER I (#276).

  På listetavla og i idévinduet flyttet hullet seg først når raden overlappet en
  RAD i kategorien. Holdt man et punkt over et kategorihode — også en lukket
  kategori som nettopp hadde åpnet seg — viste hullet kategorien man kom fra,
  mens punktet landet der fingeren var.

  Hullet skal være med STRAKS inn i en åpen kategori, og en lukket kategori skal
  åpne seg også når den siste bevegelsen er den første inne i den.

  Under rulling følger hullet fingeren, og en siste bevegelse inn i en kategori
  lager aldri en ny liste (#281). Rullingen alene tar aldri punktet ut av lista:
  verken til kassen eller til en ny liste (#286).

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
   (200) og rundene etterpå. Telles i tegnede bilder også, for på en travel maskin
   kan det gå 700 ms uten at siden har fått gjort noe. */
const iRo = (p, rot) => p.evaluate((rot) => new Promise((ok) => {
  const bilde = () => [...document.querySelectorAll(rot + ' .category, ' + rot + ' [data-dnd-placeholder]')]
    .map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.top) + ',' + Math.round(r.bottom); }).join(' ');
  const slutt = performance.now() + 8000;
  let sist = bilde(), siden = performance.now(), bilder = 0;
  (function se() {
    const nå = bilde(), t = performance.now();
    if (nå !== sist) { sist = nå; siden = t; bilder = 0; } else bilder++;
    if ((t - siden >= 700 && bilder >= 35) || t > slutt) ok(); else requestAnimationFrame(se);
  })();
}), rot);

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

/* Leser skjermen i siden selv, for under rulling er et svar fra testen alltid
   for gammelt: hullet og fingerens kategori i det `pointerup` kommer (før dnd-kit
   ser den), og hvor mange bilder på rad hullet sto i en annen kategori enn
   fingeren. I et mellomrom mellom to kategorier blir hullet der det var. */
function måler() {
  let y = null, rad = 0;
  const les = () => {
    const h = [...document.querySelectorAll('[data-dnd-placeholder]')].find((e) => e.matches('.item'));
    if (!h || y === null) return null;
    const k = h.closest('.category'), rot = h.closest('#ideas-body, #board');
    const f = [...rot.querySelectorAll('.category')].find((c) => {
      const r = c.getBoundingClientRect(); return y >= r.top && y <= r.bottom;
    });
    return { finger: f ? f.dataset.id : null, hull: (k ? k.dataset.id : 'nivå 1') + ': ' + [...h.parentNode.children]
      .filter((e) => e.matches('.item, .category') && !e.hasAttribute('data-dnd-dragging'))
      .map((e) => (e === h ? '*' : e.dataset.id)).join(' ') };
  };
  window.__måler = { etterslep: 0, slipp: null };
  window.addEventListener('pointermove', (e) => { y = e.clientY; rad = 0; }, true);
  window.addEventListener('pointerup', () => { window.__måler.slipp = les(); y = null; }, true);
  (function bilde() {
    const nå = les();
    rad = nå && nå.finger && !nå.hull.startsWith(nå.finger + ':') ? rad + 1 : 0;
    window.__måler.etterslep = Math.max(window.__måler.etterslep, rad);
    requestAnimationFrame(bilde);
  })();
}

/* Siden (eller idévinduet) ruller under en finger som står stille nederst på en
   lav skjerm. Hullet skal følge fingeren inn i kategoriene som glir forbi, og
   slippet skal lande nøyaktig der hullet sto. */
async function rulling(idé) {
  const navn = 'mobil, ' + (idé ? 'idéer' : 'liste') + ' som ruller', rot = idé ? '#ideas-body' : '#board';
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: idé ? 420 : 664 }, isMobile: true, hasTouch: true })).newPage();
  await p.addInitScript(måler);
  await register(p);
  const feil = [], etterslep = []; let rullet = 0;
  for (const hold of [0, 200, 400, 600, 800, 1000, 1200, 1400]) {
    await seed(p, idé, false);
    await p.evaluate((rot) => {
      for (let e = document.querySelector(rot); e; e = e.parentElement) e.scrollTop = 0;
      window.__måler.etterslep = 0;
    }, rot);
    await p.waitForTimeout(300);
    const s = await boks(p, rot + ' .item[data-id="A0"]');
    const y = idé ? (await boks(p, rot)).bunn - 25 : 560;
    await G.lift(p, s, true);
    const før = (await boks(p, rot + ' .category')).topp;
    await G.travel(p, { x: s.x, y }, true, { settle: 0 });
    // Først når siden faktisk ruller, begynner holdet å telle.
    rullet += await p.evaluate(([rot, før]) => new Promise((ok) => {
      const slutt = performance.now() + 3000;
      (function se() {
        if (før - document.querySelector(rot + ' .category').getBoundingClientRect().top > 20) ok(1);
        else if (performance.now() > slutt) ok(0);
        else requestAnimationFrame(se);
      })();
    }), [rot, før]);
    await p.waitForTimeout(hold);
    await G.drop(p, undefined, true);
    await p.waitForTimeout(400);
    const m = await p.evaluate(() => window.__måler), endte = await lagret(p, idé);
    etterslep.push(m.etterslep);
    if (!m.slipp || m.slipp.hull !== endte) feil.push({ hold, ...m.slipp, endte });
  }
  log(navn + ': rullet i alle forsøkene', rullet === 8, rullet + '/8');
  log(navn + ': slippet lander der hullet sto', !feil.length, JSON.stringify(feil));
  log(navn + ': hullet følger fingeren', Math.max(...etterslep) <= 3, 'bilder bak: ' + etterslep.join(' '));
  await browser.close();
}

/* Ut av lista, og tilbake inn i en kategori i ÉN siste bevegelse: punktet hører
   til kategorien, ikke til en ny liste. */
async function utOgInn(touch) {
  const browser = await chromium.launch();
  const p = await (await browser.newContext(touch
    ? { viewport: { width: 390, height: 1500 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1200, height: 1500 } })).newPage();
  await register(p);
  await seed(p, false, false);
  const s = await boks(p, '#board .item[data-id="A0"]'), kort = await boks(p, '#board .card');
  await G.lift(p, s, touch);
  await G.travel(p, { x: s.x, y: kort.bunn + 150 }, touch);
  const ute = await p.evaluate(() => document.body.classList.contains('is-extracting'));
  const y = (await boks(p, '#board .category[data-id="D"] .cat-head')).y;
  if (touch) await G.touchMove(p, s.x, y); else await p.mouse.move(s.x, y);
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(400);
  const r = await p.evaluate(() => {
    const kort = window.__huskis.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards);
    return { lister: kort.length, kat: kort.flatMap((c) => c.items).find((i) => i.id === 'A0').cat };
  });
  log((touch ? 'mobil' : 'desktop') + ', liste: ut av lista og rett inn i en kategori',
    ute && r.lister === 1 && r.kat === 'D', JSON.stringify({ ute, ...r }));
  await browser.close();
}

/* Et slipp et annet sted enn der fingeren sist ble sett, uten en siste bevegelse:
   da er det fingeren som gjelder, ikke plassen hullet viste. */
async function slippEtAnnetSted() {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: 1500 }, isMobile: true, hasTouch: true })).newPage();
  await register(p);
  await seed(p, false, false);
  const s = await boks(p, '#board .item[data-id="A0"]');
  await G.lift(p, s, true);
  await G.travel(p, { x: s.x, y: (await boks(p, '#board .category[data-id="C"] .cat-head')).y }, true);
  await iRo(p, '#board');
  const vist = await hull(p, '#board');
  await G.touchEnd(p, s.x, (await boks(p, '#board .item[data-id="C0"]')).bunn - 4);
  await p.waitForTimeout(400);
  const endte = await lagret(p, false);
  log('mobil, liste: slipp et annet sted uten en siste bevegelse',
    vist === 'C: * C0' && endte === 'C: C0 *', JSON.stringify({ vist, endte }));
  await browser.close();
}

/* Fingeren holdes nederst til siden ikke ruller lenger. Kassen, eller lufta under
   lista, har da rullet inn under den — men punktet skal bli i lista, der hullet
   står, også med litt fingerskjelv. Flytter fingeren seg selv, gjelder det den
   peker på: da sletter kassen som før. */
async function bunnen() {
  const browser = await chromium.launch();
  const ut = async (y, { skjelv, flytt } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    await p.addInitScript(måler);
    await register(p);
    await seed(p, false, false);
    const s = await boks(p, '#board .item[data-id="A0"]');
    await G.lift(p, s, true);
    await G.travel(p, { x: s.x, y }, true, { settle: 0 });
    // Helt ned: samme rulling åtte målinger på rad.
    let sist = -1, like = 0;
    for (let n = 0; n < 80 && like < 8; n++) {
      await p.waitForTimeout(100);
      if (skjelv) await G.touchMove(p, s.x + (n % 3) * 2, y - (n % 2) * 3);
      const nå = await p.evaluate(() => window.scrollY);
      like = nå === sist && nå > 100 ? like + 1 : 0;
      sist = nå;
    }
    if (flytt) {
      const k = await boks(p, '#board .item-trash-btn.drag-trash');
      await G.touchMove(p, s.x + 40, k.y); await p.waitForTimeout(60);
      await G.touchMove(p, s.x + 42, k.y); await p.waitForTimeout(100);
    }
    const kasse = await p.evaluate(() => document.body.classList.contains('is-over-trash'));
    await G.drop(p, undefined, true);
    await p.waitForTimeout(500);
    const r = await p.evaluate(() => {
      const kort = window.__huskis.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards);
      const a = kort.flatMap((c) => c.items).find((i) => i.id === 'A0');
      return { lister: kort.length, slettet: !a || !!(a.trashed || a._pendingDelete),
        hull: window.__måler.slipp && window.__måler.slipp.hull };
    });
    const endte = r.lister === 1 ? await lagret(p, false) : 'ny liste';
    await ctx.close();
    return { rullet: like >= 8, kasse, ...r, endte };
  };
  const iLista = (r) => r.rullet && !r.kasse && !r.slettet && r.lister === 1 && r.hull === r.endte;
  for (const [navn, y, valg] of [['kassen', 560, {}], ['kassen, med skjelv', 560, { skjelv: true }],
    ['lufta under lista', 658, {}], ['lufta under lista, med skjelv', 658, { skjelv: true }]]) {
    const r = await ut(y, valg);
    log('mobil, liste: ' + navn + ': rullet inn under fingeren, punktet blir i lista', iLista(r), JSON.stringify(r));
  }
  const r = await ut(560, { flytt: true });
  log('mobil, liste: fingeren går selv til kassen, og punktet slettes', r.rullet && r.kasse && r.slettet, JSON.stringify(r));
  await browser.close();
}

/* Uten rulling er det fingeren som gjelder i et mellomrom mellom to kategorier,
   også før hullet har rukket ut av den forrige. */
async function mellomromStraks() {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: 1500 }, isMobile: true, hasTouch: true })).newPage();
  await register(p);
  await seed(p, false, false);
  const s = await boks(p, '#board .item[data-id="A0"]');
  await G.lift(p, s, true);
  await G.travel(p, { x: s.x, y: (await boks(p, '#board .category[data-id="C"] .cat-head')).y }, true);
  await iRo(p, '#board');
  const y = ((await boks(p, '#board .category[data-id="C"]')).bunn + (await boks(p, '#board .category[data-id="D"]')).topp) / 2;
  await G.touchMove(p, s.x, y);
  await G.touchEnd(p, s.x, y);
  await p.waitForTimeout(400);
  const endte = await lagret(p, false);
  log('mobil, liste: mellomrommet, sluppet straks', endte === 'nivå 1: A B C * D E', endte);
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
  // To puljer: åtte nettlesere på én gang gjør en travel maskin for treg til å dra.
  await Promise.all([kjør(false, false), kjør(true, false), kjør(false, true), kjør(true, true)]);
  await Promise.all([rulling(false), rulling(true),
    utOgInn(false).then(() => utOgInn(true)).then(slippEtAnnetSted).then(mellomromStraks),
    bunnen()]);
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
