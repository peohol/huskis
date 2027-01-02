/*
  Regresjonstest: SLIPPET LANDER DER DET LOVER, også i to tilfeller som før gikk
  galt av og til (#276):

    1. NABOENE HAR LIK POSISJON (to enheter la til hver sin rad samtidig). Det
       finnes ikke noe tall mellom dem, så raden falt tilbake dit den kom fra.
    2. DEN SISTE BEVEGELSEN går inn i en kategori rett før fingeren løftes.
       Appen svarte for forrige punkt, og raden landet utenfor kategorien.

       Det samme gjelder en LISTE og en KATEGORI: fingeren har ligget stille, og
       hullet står på plass. Da lander slippet der, hvor på naboen fingeren er.

    3. EN RAD SOM BARE VIKER PLASS er ikke flyttet av brukeren. Rader med egen
       plass skrives ikke, en låst nabo røres ikke, og flyttet en annen bruker
       raden imens, vinner den flyttingen.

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
  return email;
}

// Kategoriene A–D (B og C på SAMME posisjon), hver med ett punkt, og tre løse
// punkter L1–L3 (L2 og L3 likt).
async function seed(p, { lukketB = false, løse = true } = {}) {
  await p.evaluate(({ lukketB, løse }) => {
    const H = window.__huskis, st = H.state;
    if (!st.universes.length) { H.addUniverse(); H.addGroup(); }
    if (document.activeElement) document.activeElement.blur();
    const g = st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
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

// Listene K1–K4 i én mappe (K2 og K3 likt), med ett punkt hver.
async function seedLister(p) {
  await p.evaluate(() => {
    const H = window.__huskis, st = H.state;
    const g = st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
    const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't', trashed: false };
    g.cards = [['K1', 0], ['K2', 1], ['K3', 1], ['K4', 2]].map(([id, pos]) => Object.assign({ id, group: g.id,
      title: 'Liste ' + id, k: true, p: true, labTs: 0, labOrg: 't', collapsed: false, pos,
      items: [Object.assign({ id: id + 'x', text: 'Punkt', home: id, cat: null, isCat: false, done: false, pos: 0 }, stamp)] },
    stamp));
    H.render();
  });
  await p.waitForTimeout(400);
}
const lister = (p) => p.evaluate(() => {
  const st = window.__huskis.state;
  return st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup)
    .cards.filter((c) => !c.trashed).sort((a, b) => (a.pos - b.pos) || (a.id < b.id ? -1 : 1))
    .map((c) => ({ id: /^K\d$/.test(c.id) ? c.id : 'NY', pos: c.pos }));
});
const posisjoner = (p) => p.evaluate(() => Object.fromEntries(window.__huskis.state.universes
  .flatMap((u) => u.groups).flatMap((g) => g.cards || []).flatMap((c) => c.items).map((i) => [i.id, i.pos])));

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

/* Lista K1 slippes mellom K2 og K3, som står likt. */
async function listeMellomLike(p, navn, touch, låst) {
  await seedLister(p);
  // En låst liste har merket på hodet.
  if (låst) await p.evaluate((h) => { document.querySelector(h).dataset.dndIgnore = ''; }, '#board .card[data-id="K3"] .card-head');
  const hode = (id) => '#board .card[data-id="' + id + '"] .card-head';
  await G.lift(p, await punkt(p, hode('K1')), touch);
  const m = await punkt(p, '#board .card[data-id="K2"]');
  await G.travel(p, { x: m.x, y: m.bunn - 3 }, touch);
  await p.waitForTimeout(250);
  const lovet = await p.evaluate(() => [...document.querySelectorAll('#board .card')]
    .filter((e) => !e.hasAttribute('data-dnd-dragging')).map((e) => (e.hasAttribute('data-dnd-placeholder') ? 'K1' : e.dataset.id)).join(' '));
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(500);
  const etter = await lister(p), pos = Object.fromEntries(etter.map((c) => [c.id, c.pos]));
  if (låst) {
    log(navn + ', liste: en LÅST nabo røres ikke', lovet === 'K2 K1 K3 K4' && pos.K2 === 1 && pos.K3 === 1 && pos.K4 === 2,
      JSON.stringify({ lovet, etter }));
    return;
  }
  log(navn + ', liste: slipp mellom to like lister blir stående der, og resten er urørt',
    lovet === 'K2 K1 K3 K4' && etter.map((c) => c.id).join(' ') === lovet && pos.K2 === 1 && pos.K4 === 2,
    JSON.stringify({ lovet, etter }));
}

/* Punktet i K1 trekkes ut til en ny liste mellom K2 og K3, som står likt. */
async function uttrekkMellomLike(p, navn, touch) {
  await seedLister(p);
  await G.lift(p, await punkt(p, '#board .item[data-id="K1x"]'), touch);
  const stripe = () => p.evaluate(() => [...document.querySelectorAll('#board .card, #board .new-list-placeholder')]
    .map((e) => (e.matches('.new-list-placeholder') ? 'NY' : e.dataset.id)).join(' '));
  // Rundt underkanten av K2, målt på nytt hver gang: listene flytter seg når
  // stripa kommer, og terskelen følger grepet.
  for (const dy of [8, 0, -8, -16, -24, -32, 16, 24]) {
    await G.travel(p, async () => {
      const m = await punkt(p, '#board .card[data-id="K2"]');
      return { x: m.x, y: m.bunn + dy };
    }, touch);
    if (await stripe() === 'K1 K2 NY K3 K4') break;
  }
  const lovet = await stripe();
  await G.drop(p, undefined, touch);
  await p.waitForTimeout(500);
  const etter = (await lister(p)).map((c) => c.id).join(' ');
  log(navn + ', uttrekk til ny liste mellom to like lister', lovet === 'K1 K2 NY K3 K4' && etter === lovet,
    JSON.stringify({ lovet, etter }));
}

/* To brukere i samme liste. A er frakoblet og slipper X mellom C1 og C2 (likt),
   mens B flytter C2 øverst og Z til en annen liste. Bs flyttinger skal stå. */
const FL = { g: 'c1000000-0000-4000-8000-000000000001', l1: 'c1000000-0000-4000-8000-000000000002',
  l2: 'c1000000-0000-4000-8000-000000000003', X: 'c1000000-0000-4000-8000-000000000010',
  C1: 'c1000000-0000-4000-8000-000000000011', C2: 'c1000000-0000-4000-8000-000000000012',
  Y: 'c1000000-0000-4000-8000-000000000013', Z: 'c1000000-0000-4000-8000-000000000014' };
/* `hva`: hva B gjør mens A er frakoblet. «likt» = Bs flytting har nøyaktig det
   stempelet raden som viker, får hos A; en ekte flytting vinner også da.
   «viker» = C2 vek også hos B, til en annen plass: samme stempel og avsender. */
async function flerbruker(hva) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 600, height: 900 } });
  const a = await ctx.newPage(); await register(a);
  const b = await ctx.newPage(); const epost = await register(b);
  const til = async (p, fn) => {
    for (let i = 0; i < 40; i++) {
      if (await p.evaluate(fn, FL)) return true;
      await p.evaluate(() => window.__huskis.cloudCycle()); await p.waitForTimeout(250);
    }
    return false;
  };
  await a.evaluate((FL) => {
    const H = window.__huskis, now = Date.now();
    if (!H.state.universes.length) H.addUniverse();
    const u = H.state.universes[0];
    const mk = (o) => Object.assign({ ts: now, org: 't', pos: 0, posTs: now, posOrg: 't', trashed: false, _role: 'owner' }, o);
    const liste = (id, pos) => mk({ id, group: FL.g, title: 'L' + pos, pos, collapsed: false, k: true, p: true, items: [] });
    const l1 = liste(FL.l1, 0), l2 = liste(FL.l2, 1);
    [['X', 0], ['C1', 1], ['C2', 1], ['Y', 2], ['Z', 3]].forEach(([n, pos]) =>
      l1.items.push(mk({ id: FL[n], home: FL.l1, text: n, done: false, cat: null, isCat: false, pos })));
    u.groups.push(mk({ id: FL.g, uni: u.id, name: 'Delt', cat: null, isCat: false, collapsed: false, cards: [l1, l2] }));
    H.state.activeUniverse = u.id; H.state.activeGroup = FL.g; H.render();
  }, FL);
  await til(a, (FL) => (window.HK_MOCK._loadDB().items || []).filter((i) => i.card_id === FL.l1).length === 5);
  const inv = await a.evaluate(async ([g, e]) => (await window.__huskis.client.rpc('create_share_invite',
    { p_type: 'group', p_id: g, p_email: e })).data.id, [FL.g, epost]);
  await b.evaluate((i) => window.__huskis.client.rpc('accept_share_invite', { p_invite: i }), inv);
  const klar = await til(b, (FL) => window.__huskis.docFromMyState().items.filter((i) => i.home === FL.l1).length === 5);

  await a.bringToFront();
  await a.evaluate(() => { document.activeElement && document.activeElement.blur(); window.HK_MOCK.setOffline(true); });
  if (hva !== 'ingenting') await b.evaluate(([FL, hva]) => {
    const H = window.__huskis;
    const cs = H.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards);
    const l1 = cs.find((c) => c.id === FL.l1), l2 = cs.find((c) => c.id === FL.l2);
    const finn = (id) => l1.items.find((i) => i.id === id);
    const stemple = (i) => { i.posTs = Date.now(); i.posOrg = 'b'; };
    const c2 = finn(FL.C2), z = finn(FL.Z);
    const likt = (c2.posTs || 0) + 1;
    c2.pos = -5; stemple(c2);
    if (hva === 'likt') c2.posTs = likt;
    if (hva === 'viker') { Object.assign(c2, { pos: 1.1, posTs: likt, posOrg: '-' }); H.render(); return; }
    l1.items = l1.items.filter((i) => i !== z); l2.items.push(z); z.home = FL.l2; stemple(z);
    H.render();
  }, [FL, hva]);
  if (hva === 'viker') await til(b, (FL) => window.HK_MOCK._loadDB().items.find((i) => i.id === FL.C2).pos === 1.1);
  else if (hva !== 'ingenting') await til(b, (FL) => window.HK_MOCK._loadDB().items.some((i) => i.id === FL.Z && i.card_id === FL.l2));

  const sel = (n) => '#board .item[data-id="' + FL[n] + '"]';
  await G.lift(a, await punkt(a, sel('X')), false);
  const m = await punkt(a, sel('C1'));
  await G.travel(a, { x: m.x, y: m.y + 4 }, false);
  await G.drop(a, undefined, false);
  const lokalt = await a.evaluate((FL) => {
    const d = window.__huskis.docFromMyState().items; const v = (n) => d.find((i) => i.id === FL[n]).pos;
    return v('C1') < v('X') && v('X') < v('C2') && v('C2') < v('Y') && v('Y') === 2 && v('Z') === 3;
  }, FL);
  await a.evaluate(() => window.HK_MOCK.setOffline(false));
  await til(a, (FL) => window.HK_MOCK._loadDB().items.find((i) => i.id === FL.X).pos > 1);
  for (const p of [a, b, a, b]) { await p.evaluate(() => window.__huskis.cloudCycle()); await p.waitForTimeout(400); }
  const se = (p) => p.evaluate((FL) => {
    const d = window.__huskis.docFromMyState().items; const navn = (i) => Object.keys(FL).find((k) => FL[k] === i.id);
    return [FL.l1, FL.l2].map((l) => d.filter((i) => i.home === l).sort((x, y) => x.pos - y.pos).map(navn).join(' ')).join(' | ');
  }, FL);
  if (hva === 'ingenting' || hva === 'viker') {   // raden som viker, må NÅ serveren: en omlasting hos begge ser det samme
    for (const p of [a, b]) {
      await p.reload();
      await p.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy, null, { timeout: 20000 });
    }
  }
  if (hva === 'viker') {
    const plass = (p) => p.evaluate((FL) => [window.__huskis.docFromMyState().items, window.HK_MOCK._loadDB().items]
      .map((d) => d.find((i) => i.id === FL.C2).pos).join(' '), FL);
    const A = await plass(a), B = await plass(b);
    log('to brukere (viker): vek C2 hos begge med likt stempel, ender alle på serverens plass',
      klar && lokalt && A === B && A.split(' ')[0] === A.split(' ')[1], JSON.stringify({ A, B }));
    await browser.close();
    return;
  }
  const hosA = await se(a), hosB = await se(b), fasit = hva === 'ingenting' ? 'C1 X C2 Y Z | ' : 'C2 C1 X Y | Z';
  log('to brukere (' + hva + '): As slipp står riktig hos A mens A er frakoblet', klar && lokalt);
  log('to brukere (' + hva + '): begge ser det samme, og en ekte flytting vinner over en rad som bare vek',
    hosA === fasit && hosB === hosA, JSON.stringify({ hosA, hosB }));
  await browser.close();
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

/* Hullet har lagt seg, og slippet flytter det ikke: samme container og samme
   rekkefølge. Fingeren føres til flere høyder på naboen, for det var på den ene
   halvdelen det gikk galt. */
async function derHulletStår(touch, hva) {
  const navn = (touch ? 'iPhone 13' : 'desktop') + ', ' + hva;
  const browser = await chromium.launch();
  const p = await (await browser.newContext(touch ? devices['iPhone 13']
    : { viewport: { width: 1200, height: 900 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await register(p);
  const rot = hva === 'kategori i idévinduet' ? '#ideas-body' : '#board';
  const [id, hode, mål] = { liste: ['K1', '.card-head', ['K2', 'K3']],
    'kategori i idévinduet': ['C0', '.cat-head', ['I0', 'I1', 'C1']],
    'kategori til en annen liste': ['C0', '.cat-head', ['M0', 'D1', 'M1']] }[hva];
  // «beholder: rekkefølge», med * for det som flyttes.
  // Nye id-er hver runde (`·n`), så en synk ikke henter tilbake forrige plass.
  let n = 0;
  const les = () => p.evaluate(([rot, id]) => {
    const el = document.querySelector(rot + ' [data-dnd-placeholder]') || document.querySelector(rot + ' [data-id="' + id + '"]');
    if (!el || document.body.classList.contains('is-extracting')) return 'ny liste';
    const kort = el.parentNode.closest('.card');
    return (kort ? kort.dataset.id : '') + ': ' + [...el.parentNode.children]
      .filter((e) => e.matches('.card, .item, .category') && !e.hasAttribute('data-dnd-dragging'))
      .map((e) => (e === el ? '*' : e.dataset.id)).join(' ');
  }, [rot, id + '·' + n]).then((t) => t.replace(/·\d+/g, ''));
  const feil = [], flyttet = new Set();
  for (const over of mål) {
    for (const del of [0.15, 0.35, 0.65, 0.85]) {
      n++;
      await p.evaluate(([hva, n]) => {
        const H = window.__huskis, st = H.state;
        if (!st.universes.length) { H.addUniverse(); H.addGroup(); }
        if (document.activeElement) document.activeElement.blur();
        const g = st.universes.find((x) => x.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
        const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't', trashed: false };
        const rad = (id, pos, home, extra) => Object.assign({ id: id + '·' + n, text: 'Rad ' + id, cat: null, isCat: false,
          done: false, collapsed: false, pos }, stamp, home ? { home: home + '·' + n } : {}, extra);
        const kategori = (id, pos, home) => [rad(id, pos, home, { isCat: true }), rad(id + 'a', 0, home, { cat: id + '·' + n })];
        const liste = (id, pos, items) => Object.assign({ id: id + '·' + n, group: g.id, title: 'Liste ' + id, k: true, p: true,
          labTs: 0, labOrg: 't', collapsed: false, pos, items }, stamp);
        if (hva === 'liste') g.cards = ['K1', 'K2', 'K3', 'K4'].map((id, n) => liste(id, n, [rad(id + 'x', 0, id), rad(id + 'y', 1, id)]));
        else if (hva === 'kategori til en annen liste') g.cards = [liste('L1', 0, kategori('C0', 0, 'L1')),
          liste('L2', 1, [rad('M0', 0, 'L2'), ...kategori('D1', 1, 'L2'), rad('M1', 2, 'L2')])];
        else { g.cards = []; st.ideas = [...kategori('C0', 0), rad('I0', 1), rad('I1', 2), ...kategori('C1', 3)]; }
        H.render();
        if (st.ideas && hva === 'kategori i idévinduet') H.openIdeasModal();
      }, [hva, n]);
      await p.evaluate(() => { document.scrollingElement.scrollTop = 0; });
      await p.waitForTimeout(300);
      await p.evaluate((rot) => { document.querySelector(rot).scrollTop = 0; }, rot);
      const sel = rot + ' [data-id="' + id + '·' + n + '"] ' + hode;
      await G.lift(p, await punkt(p, sel), touch);
      // Målt ÉN gang: naboen flytter seg når hullet passerer den.
      const m = await p.evaluate(([sel, del]) => {
        const r = document.querySelector(sel).getBoundingClientRect();
        return { x: r.left + Math.min(r.width / 2, 120), y: r.top + r.height * del };
      }, [rot + ' [data-id="' + over + '·' + n + '"]', del]);
      await G.travel(p, m, touch);
      await p.waitForTimeout(500);
      const lovet = await les();
      await G.drop(p, undefined, touch);
      await p.waitForTimeout(700);
      await p.evaluate(() => window.__huskis.render());
      await p.waitForTimeout(150);
      // Listene fordeles på nytt i kolonnene etterpå, så der er det rekkefølgen
      // mot naboene hullet hadde i kolonnen, som skal stemme.
      const etter = hva !== 'liste' ? await les() : await p.evaluate((lovet) => {
        const pos = Object.fromEntries(window.__huskis.state.universes.flatMap((u) => u.groups)
          .flatMap((g) => g.cards).map((c) => [c.id.split('·')[0], c.pos]));
        return ': ' + lovet.slice(2).split(' ').sort((a, b) => pos[a === '*' ? 'K1' : a] - pos[b === '*' ? 'K1' : b]).join(' ');
      }, lovet);
      flyttet.add(lovet);
      if (lovet !== etter) feil.push({ over, del, lovet, etter });
    }
  }
  log(navn + ': slippet lander der hullet står', !feil.length && flyttet.size > 1 && !errs.length,
    JSON.stringify({ plasser: [...flyttet], feil, errs: errs.slice(0, 2) }));
  await browser.close();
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
  const før = await posisjoner(p);
  await mellomLike(p, navn + ', listepunkt', touch, LISTE, 'L1', 'L2');
  const nå = await posisjoner(p), skrevet = Object.keys(før).filter((id) => før[id] !== nå[id]).join(' ');
  log(navn + ', listepunkt: bare det flyttede og den like naboen er skrevet', skrevet === 'L1 L3', skrevet);
  await seed(p, { løse: false });
  await mellomLike(p, navn + ', kategori', touch, LISTE, 'A', 'B');
  await seed(p, { løse: false, lukketB: true });
  await sisteBevegelse(p, navn + ': siste bevegelse inn på en LUKKET kategori', touch, '#board .category[data-id="B"] .cat-head');
  await seed(p, { løse: false });
  await sisteBevegelse(p, navn + ': siste bevegelse inn i en ÅPEN kategori', touch, '#board .item[data-id="B0"]');
  await seedNav(p);
  await mellomLike(p, navn + ', mappekategori', touch, '#nav-board .items-container', 'A', 'B');

  await p.evaluate(() => window.__huskis.closeNavModal && window.__huskis.closeNavModal());
  if (!touch) await p.setViewportSize({ width: 600, height: 1000 }); // én kolonne
  await listeMellomLike(p, navn, touch, false);
  await listeMellomLike(p, navn, touch, true);
  await uttrekkMellomLike(p, navn, touch);

  log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  await Promise.all([kjør(false), kjør(true), ...['ingenting', 'flytter', 'likt', 'viker'].map(flerbruker)]);
  for (const hva of ['liste', 'kategori i idévinduet', 'kategori til en annen liste']) {
    await Promise.all([derHulletStår(false, hva), derHulletStår(true, hva)]);
  }
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
