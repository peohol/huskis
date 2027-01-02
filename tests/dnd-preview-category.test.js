/*
  Regresjonstest: HULLET STÅR I DEN KATEGORIEN SLIPPET LANDER I (#276).

  På listetavla og i idévinduet flyttet hullet seg først når raden overlappet en
  RAD i kategorien. Holdt man et punkt over et kategorihode — også en lukket
  kategori som nettopp hadde åpnet seg — viste hullet kategorien man kom fra,
  mens punktet landet der fingeren var.

  Hullet skal være med STRAKS inn i en åpen kategori, og en lukket kategori skal
  åpne seg også når den siste bevegelsen er den første inne i den.

  Under rulling følger hullet fingeren, og en siste bevegelse inn i en kategori
  lager aldri en ny liste (#281).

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

async function prøv(p, navn, touch, { idé, lukketB, via, mål, sprang, hvile = 700, fingeren, skjelv }) {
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
  } else if (skjelv) {          // rett dit, og så står fingeren aldri helt stille
    if (touch) await G.touchMove(p, s.x, y); else await p.mouse.move(s.x, y);
  } else await G.travel(p, { x: s.x, y }, touch, hvile < 100 ? { settle: 0 } : {});
  for (let n = 0; skjelv && n < 20; n++) {
    const x = s.x + (n % 3) * 2;
    if (touch) await G.touchMove(p, x, y); else await p.mouse.move(x, y);
    await p.waitForTimeout(50);
  }
  await p.waitForTimeout(skjelv ? 0 : hvile);
  if (!skjelv && hvile >= 700) await iRo(p, rot);         // peek har åpnet, og radene ligger i ro
  const vist = await hull(p, rot), fasit = await under(p, rot, y);
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(400);
  const endte = await lagret(p, idé);
  // `fingeren`: hullet har ikke rukket etter ennå, og da er det fingeren som gjelder.
  log(navn, endte.startsWith(fasit + ':') && (fingeren || vist === endte), JSON.stringify({ fasit, vist, endte }));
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

// Til lista har stått stille i 40 bilder.
const rullFerdig = (p) => p.evaluate(() => new Promise((ok) => {
  let sist = -1, ro = 0;
  (function se() {
    const nå = document.querySelector('#board .card').getBoundingClientRect().bottom;
    ro = nå === sist ? ro + 1 : 0; sist = nå;
    if (ro > 40) ok(); else requestAnimationFrame(se);
  })();
}));

/* Fingeren venter nederst til siden har rullet helt ned, og «ny liste» eller
   søppelkassen har glidd inn under den. Det er ikke et ønske om noen av dem (#286):
   raden lander der hullet står. Å flytte fingeren videre er det. */
async function nederst(y, mål) {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true })).newPage();
  await register(p);
  const på = () => p.evaluate(() => (document.body.classList.contains('is-extracting') ? 'ny liste'
    : document.querySelector('#board .item-trash-btn.drop-target') ? 'kassen' : ''));
  for (const videre of [false, true]) {
    await seed(p, false, false);
    await p.evaluate(() => { document.scrollingElement.scrollTop = 0; });
    const s = await boks(p, '#board .item[data-id="A0"]');
    await G.lift(p, s, true);
    await G.travel(p, { x: s.x, y }, true, { settle: 0 });
    await rullFerdig(p);
    for (let n = 0; n < 8; n++) await G.touchMove(p, s.x + (n % 3) * 3, y - (n % 2) * 4);   // en hånd skjelver
    const rullet = await p.evaluate(() => document.scrollingElement.scrollTop), ventet = await på();
    if (videre) await G.travel(p, { x: s.x + 25, y }, true);
    // Skjelvingen kan ta fingeren over kanten av lista, og da flytter hullet seg.
    let vist = '', ro = 0;
    while (!videre && ro < 10) {
      const nå = await hull(p, '#board');
      ro = nå === vist ? ro + 1 : 0; vist = nå;
      await p.waitForTimeout(50);
    }
    const flyttet = await på();
    await G.drop(p, undefined, true);
    await p.waitForTimeout(400);
    const endte = await p.evaluate(() => {
      const kort = window.__huskis.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards);
      if (kort.length > 1) return 'ny liste';
      return document.querySelector('#board .item[data-id="A0"]') ? 'lista' : 'kassen';
    });
    const x = JSON.stringify({ rullet, ventet, flyttet, vist, endte });
    if (videre) log('mobil, liste: … og ' + mål + ' når fingeren flytter seg', flyttet === mål && endte === mål, x);
    else log('mobil, liste: finger i ro nederst mens siden ruller, ikke ' + mål,
      rullet > 0 && !ventet && endte === 'lista' && await lagret(p, false) === vist, x);
  }
  /* Fingeren går videre NED, til feltet rett under lista, mens hullet lukker seg
     og gjør siden kortere. Da justerer nettleseren rullingen, men det er ikke en
     rulling fingeren venter på (#286). Ny side hver gang: der er siden lengst. */
  if (mål === 'ny liste') {
    for (const steg of [2, 3, 5, 12]) {
      const q = await (await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true })).newPage();
      await register(q);
      await seed(q, false, false);
      const s = await boks(q, '#board .item[data-id="A0"]');
      await G.lift(q, s, true);
      await G.travel(q, { x: s.x, y: 585 }, true, { settle: 0 });
      await rullFerdig(q);
      // Lista skal ligge i ro, og siden skal ikke bli kortere enn den er rullet.
      const kant = () => q.evaluate(() => [document.querySelector('#board .card').getBoundingClientRect().bottom,
        document.scrollingElement.scrollTop].map(Math.round));
      const kanter = [await kant()];
      for (let n = 1; n <= steg; n++) {
        await G.touchMove(q, s.x, 585 + (y - 585) * n / steg);
        await q.waitForTimeout(16);
        kanter.push(await kant());
      }
      await q.waitForTimeout(400);
      kanter.push(await kant());
      const flyttet = await q.evaluate(() => document.body.classList.contains('is-extracting'));
      await G.drop(q, undefined, true);
      await q.waitForTimeout(400);
      const kort = await q.evaluate(() => document.querySelectorAll('#board .card').length);
      log('mobil, liste: bevisst ned under lista i ' + steg + ' steg gir ny liste, og lista står i ro',
        flyttet && kort === 2 && kanter.every(([bunn, rullet]) => Math.abs(bunn - kanter[0][0]) <= 1 && rullet >= kanter[0][1] - 1), JSON.stringify({ flyttet, kort, kanter }));
      await q.context().close();
    }
  }
  // Neste drag husker ikke hvor fingeren ventet i det forrige: i en annen mappe
  // er lista så kort at ingenting ruller, og det samme punktet er feltet under den.
  if (mål === 'ny liste') {
    const q = await (await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true })).newPage();
    await register(q);
    await seed(q, false, false);
    await G.lift(q, await boks(q, '#board .item[data-id="A0"]'), true);
    await G.travel(q, { x: 195, y }, true, { settle: 0 });
    await rullFerdig(q);
    await G.drop(q, undefined, true);
    await q.waitForTimeout(600);
    await q.evaluate(() => {
      const H = window.__huskis, st = H.state;
      H.addGroup();
      if (document.activeElement) document.activeElement.blur();
      const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't', trashed: false };
      const g = st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
      g.cards = [Object.assign({ id: 'kort', group: g.id, title: 'Kort', k: true, p: true, labTs: 0, labOrg: 't', collapsed: false, pos: 0,
        items: ['K1', 'K2'].map((id, pos) => Object.assign({ id, text: id, home: 'kort', cat: null, isCat: false, done: false, pos }, stamp)) }, stamp)];
      H.render();
    });
    await q.waitForTimeout(400);
    await G.lift(q, await boks(q, '#board .item[data-id="K1"]'), true);
    // Rett dit: på veien ville feltet vært nådd før punktet.
    for (const d of [0, 1, 2]) { await G.touchMove(q, 195 + d, y); await q.waitForTimeout(60); }
    await q.waitForTimeout(300);
    log('mobil, liste: neste drag husker ikke hvor det forrige ventet',
      await q.evaluate(() => document.body.classList.contains('is-extracting')));
    await G.drop(q, undefined, true);
  }
  await browser.close();
}

/* Siste sorteringsrunde ved `pointerup` kan legge raden et sted som gjør lista
   høyere, så fingeren plutselig står i en kategori den sto under. Slippet skal
   måles med hullet der det sto. Runden er dnd-kits og avhenger av tid, så her
   spilles den av testen, idet biblioteket gir appen slippet: raden står i E, og
   E rekker ned til fingeren. */
async function sisteRunde() {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true })).newPage();
  await register(p);
  await seed(p, false, false);
  await G.lift(p, await boks(p, '#board .item[data-id="A0"]'), true);
  await G.travel(p, { x: 195, y: 661 }, true, { settle: 0 });   // venter under lista, uten «ny liste»
  await rullFerdig(p);
  await G.touchMove(p, 204, 661);                               // rullingen er besvart
  await p.waitForTimeout(600);
  const vist = await hull(p, '#board');
  const ikke = vist.startsWith('E') ? 'D' : 'E';                // en annen kategori enn hullets
  await p.evaluate((ikke) => {
    const o = window.__huskis.boardRowBoard.opts, slipp = o.onCommit;
    o.onCommit = (...a) => {
      o.onCommit = slipp;
      const kat = document.querySelector('#board .category[data-id="' + ikke + '"]');
      kat.querySelector('.cat-items').append(document.querySelector('#board [data-dnd-dragging]'));
      const stil = new CSSStyleSheet();
      stil.replaceSync('#board .category[data-id="' + ikke + '"]:has([data-dnd-dragging]) { padding-bottom: 600px; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, stil];
      window.__bunn = kat.getBoundingClientRect().bottom;
      return slipp(...a);
    };
  }, ikke);
  await G.drop(p, undefined, true);
  await p.waitForTimeout(500);
  const bunn = await p.evaluate(() => window.__bunn), endte = await lagret(p, false);
  log('mobil, liste: siste runde gjør lista høyere, og slippet lander likevel der hullet sto',
    bunn > 661 && vist === endte, JSON.stringify({ bunn, vist, endte }));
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
  await prøv(p, navn + ': mellomrommet, med en finger som skjelver', touch, { idé, via: 'C', mål: 'mellom C og D', skjelv: true });
  await prøv(p, navn + ': ut av en kategori, og sluppet straks', touch, { idé, via: 'C', mål: 'mellom C og D', hvile: 30, fingeren: true });
  log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  // To puljer: åtte nettlesere på én gang gjør en travel maskin for treg til å dra.
  await Promise.all([kjør(false, false), kjør(true, false), kjør(false, true), kjør(true, true)]);
  await Promise.all([rulling(false), rulling(true),
    utOgInn(false).then(() => utOgInn(true)).then(slippEtAnnetSted)
      .then(() => nederst(661, 'ny liste')).then(() => nederst(610, 'kassen')).then(sisteRunde)]);
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
