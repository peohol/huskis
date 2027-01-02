/*
  Regresjonstest: EN KATEGORI KAN DRAS FORBI EN HØY KATEGORI, BEGGE VEIER.

  Den løftede kategorien foldes sammen til overskriften, mens naboene står i
  full høyde. Overlapp-terskelen (20 % av NABOEN) var da uoppnåelig straks en
  nabo hadde omtrent fire punkter: hullet ble stående, og kategorien kunne ikke
  legges øverst. Hvilke kategorier som virket, avhang av hvor mange punkter de
  hadde.

  Fasiten regnes av skjermen, ikke av appens egen terskel. Slippet legger raden
  før den første naboen med midten under pekeren, så i HVERT steg skal hullet stå
  nettopp der: naboene over hullet har midten over pekeren, og de under har den
  under. Og en jevn bevegelse én vei skal aldri flytte hullet den andre veien.

  Kjøres for lister (nabo med 0–10 punkter, og en lukket), fra én liste til en
  annen, og for mappe- og idékategorier, med mus og finger. I
  idévinduet også løft og slipp i ro, og at opplesningen sier den rette plassen.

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

/* Tre idékategorier; A er tom og B har fire idéer. */
async function seedIdeas(p) {
  await p.evaluate(() => {
    const H = window.__huskis, st = H.state;
    const stamp = { ts: 0, org: 't', posTs: 0, posOrg: 't', trashed: false, collapsed: false };
    const ny = (id, text, pos, extra) => Object.assign({ id, text, pos, cat: null, isCat: false }, stamp, extra);
    st.ideas = [];
    [['A', 0], ['B', 4], ['C', 1]].forEach(([navn, n], i) => {
      st.ideas.push(ny(navn, 'Kategori ' + navn, i, { isCat: true }));
      for (let k = 0; k < n; k++) st.ideas.push(ny(navn + k, 'Idé ' + navn + k, k, { cat: navn }));
    });
    H.render(); H.openIdeasModal();
  });
  await p.waitForTimeout(500);
}

/* Fra én liste til den under: hullet skal komme etter inn i den nye lista
   allerede over den høye kategorien der, ikke først ved slippet. */
async function mellomLister(p, navn, sprett) {
  await seedList(p, 6);
  await p.evaluate(() => {
    const st = window.__huskis.state;
    const g = st.universes.find((u) => u.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
    const kilde = g.cards[0], a = kilde.items.find((i) => i.id === 'A');
    const over = Object.assign({}, kilde, { id: 'over', title: 'Over', pos: -1,
      items: ['X', 'Y', 'Z'].map((id, pos) => Object.assign({}, a, { id, text: 'Kategori ' + id, home: 'over', pos })) });
    g.cards[0].items = g.cards[0].items.filter((i) => (i.cat || i.id) === 'B');
    g.cards = [over, g.cards[0]];
    window.__huskis.render();
  });
  await p.waitForTimeout(300);
  const midt = (sel) => p.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  const rot = '.card[data-id="liste-6"] .items-container';
  await G.lift(p, await midt('.category[data-id="X"] .cat-head'), true);
  const forbi = async (px) => { const m = await midt('.category[data-id="B"]'); return { x: m.x, y: m.y + px }; };
  if (sprett) { // ÉN bevegelse helt dit: naboene i den gamle lista skal ikke holde igjen
    const til = await forbi(60);
    await G.touchMove(p, til.x, til.y);
    await p.waitForTimeout(200);
    const { rekke } = await lesAv(p, rot);
    await G.drop(p, undefined, true);
    await p.waitForTimeout(700);
    log(navn + ', til en annen liste i ett rykk: hullet er med over', rekke === 'B*', rekke);
    return;
  }
  await G.travel(p, () => forbi(-60), true);
  await p.waitForTimeout(200);
  const over = (await lesAv(p, rot)).rekke;
  await G.travel(p, () => forbi(60), true);
  await p.waitForTimeout(200);
  const under = (await lesAv(p, rot)).rekke;
  await G.drop(p, undefined, true);
  await p.waitForTimeout(700);
  const etter = await p.evaluate(() => {
    const st = window.__huskis.state;
    const g = st.universes.find((u) => u.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
    return g.cards.find((c) => c.id === 'liste-6').items.filter((i) => i.isCat)
      .sort((a, b) => a.pos - b.pos).map((i) => i.id).join('');
  });
  log(navn + ', til en annen liste: hullet følger med inn, på rett side, og slippet lander der',
    over === '*B' && under === 'B*' && etter === 'BX', JSON.stringify({ over, under, etter }));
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
   hullet lover en annen plass enn slippet på det punktet ville gitt. */
async function gli(p, x, fra, til, touch, rot) {
  const steg = [], feil = [];
  const d = Math.sign(til - fra) * 12;
  for (let y = fra; d > 0 ? y <= til : y >= til; y += d) {
    await G.travel(p, { x, y }, touch, { steps: 1, settle: 16 });
    let s = await lesAv(p, rot);
    // Hvor langt pekeren er på feil side av en nabo. Litt slark for avrunding.
    const galt = () => s.naboer.filter((n) => {
      const over = s.rekke.indexOf(n.id) < s.rekke.indexOf('*');
      return (over ? n.midt - y : y - n.midt) > 3;
    });
    // dnd-kit kan ligge én bevegelse bak; en finger som hviler, henter det inn.
    if (galt().length) {
      await G.travel(p, { x, y: y + 1 }, touch, { steps: 1, settle: 60 });
      await G.travel(p, { x, y }, touch, { steps: 1, settle: 60 });
      s = await lesAv(p, rot);
    }
    steg.push(s.rekke.indexOf('*'));
    for (const n of galt()) feil.push(n.id + '@' + Math.round(y));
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

const LISTE = '#board .items-container';
const lagretListe = (p) => p.evaluate(() => {
  const st = window.__huskis.state;
  const g = st.universes.find((u) => u.id === st.activeUniverse).groups.find((x) => x.id === st.activeGroup);
  return g.cards[0].items.filter((i) => i.isCat).map((i) => ({ id: i.id, pos: i.pos }));
}).then(sorter);

const liste = (antall, lukket) => async (p, navn, touch) => {
  await seedList(p, antall, !!lukket);
  await prøv(p, navn + ', nabo med ' + antall + ' punkter' + (lukket ? ' (lukket)' : ''), touch,
    LISTE, () => lagretListe(p));
};
const mapper = async (p, navn, touch) => {
  await seedList(p, 1);
  await seedNav(p);
  await prøv(p, navn + ', mappekategorier', touch, '#nav-board .items-container',
    async () => sorter(await p.evaluate(() => {
      const st = window.__huskis.state;
      return st.universes.find((u) => u.id === st.activeUniverse).groups
        .filter((x) => x.isCat).map((x) => ({ id: x.id, pos: x.pos }));
    })));
};
const IDEER = '#ideas-body .items-container';
const lagretIdeer = async (p) => sorter(await p.evaluate(() => window.__huskis.state.ideas
  .filter((x) => x.isCat).map((x) => ({ id: x.id, pos: x.pos }))));
const ideer = async (p, navn, touch) => {
  await seedIdeas(p);
  await prøv(p, navn + ', idékategorier', touch, IDEER, () => lagretIdeer(p));
};
/* Løft og slipp uten å flytte: ingenting skal skje. Vinduet er sentrert og ble
   lavere da den løftede kategorien foldet seg sammen (#277). Og det som leses
   opp ved slippet, er plassen kategorien faktisk fikk. */
const iRo = async (p, navn, touch) => {
  await seedIdeas(p);
  await p.evaluate(() => {
    window.__sagt = [];
    new MutationObserver((l) => l.forEach((m) => { const t = m.target.textContent; if (/plass \d/.test(t)) window.__sagt.push(t); }))
      .observe(document.body, { childList: true, characterData: true, subtree: true });
  });
  const hode = (id) => p.evaluate(([rot, id]) => {
    const r = document.querySelector(rot + ' > .category[data-id="' + id + '"] .cat-head').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, [IDEER, id]);
  const slipp = async (id, til) => {
    await p.evaluate(() => { window.__sagt.length = 0; });
    await G.lift(p, await hode(id), touch);
    if (til) await G.travel(p, til, touch);
    await G.drop(p, undefined, touch);
    await p.waitForTimeout(500);
    return { rekke: await lagretIdeer(p), sagt: (await p.evaluate(() => window.__sagt)).filter((t) => /^Slapp/.test(t)).pop() || '' };
  };
  for (const [i, id] of ['A', 'B', 'C'].entries()) {
    const r = await slipp(id);
    log(navn + ', idékategorier: ' + id + ' løftet og sluppet i ro, blir stående', r.rekke === 'ABC'
      && r.sagt.includes('plass ' + (i + 1) + ' av 3'), JSON.stringify(r));
  }
  const a = await hode('A');
  const r = await slipp('C', { x: a.x, y: a.y - 4 });
  log(navn + ', idékategorier: opplesningen sier plassen den fikk', r.rekke === 'CAB' && /plass 1 av 3/.test(r.sagt), JSON.stringify(r));
  log(navn + ', idékategorier: vinduet får sin egen høyde igjen etter slippet',
    await p.evaluate(() => !document.querySelector('.ideas-modal').style.minHeight));
};

// Høy skjerm med vilje: siden skal ikke rulle av seg selv, så fasiten er ren
// geometri. Auto-rulling har egne tester (`dnd-mobile-autoscroll`).
async function kjør(touch, saker) {
  const navn = touch ? 'mobil' : 'desktop';
  // Egen nettleser: en side i bakgrunnen blir strupet, og da lyver tidene.
  const browser = await chromium.launch();
  const p = await (await browser.newContext(touch
    ? { viewport: { width: 390, height: 1400 }, isMobile: true, hasTouch: true }
    : { viewport: { width: 1200, height: 1400 } })).newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await register(p);
  for (const sak of saker) await sak(p, navn, touch);
  log(navn + ': ingen JS-feil', !errs.length, errs.slice(0, 3).join(' | '));
  await browser.close();
}

(async () => {
  await Promise.all([
    kjør(true, [liste(0), liste(4), liste(4, true), mapper]),
    kjør(true, [liste(1), liste(10), (p, navn) => mellomLister(p, navn), (p, navn) => mellomLister(p, navn, true), ideer, iRo]),
    kjør(false, [liste(0), liste(4), ideer, iRo, mapper]),
  ]);
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})();
