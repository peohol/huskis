/*
  Regresjonstest: FAVORITTER (docs/favoritter.md).

     1. Stjerneknappen står mellom søk og idéer; på telefon er toppkontrollene to
        rader à tre. Tomt vindu forklarer hvordan man legger til.
     2. Alle ni typene merkes fra objektmenyen (raden rett under «Endre navn») og
        får stjerne ved navnet. Kategorier, listepunkter og idéer får ikke valget.
     3. Vinduet viser dem i den rekkefølgen de ble lagt til, med plasseringen.
     4. Alle ni åpnes fra en ANNEN fane og lander riktig; en sammenfoldet liste,
        bokhylle og kokebok foldes ut, og den aktive bokhyllen flyttes ikke.
     5. Rekkefølgen endres med dra-og-slipp og med tastaturet, og bare den
        flyttede raden skrives. Skjulte favoritter beholder plassen sin.
     6. Fjerning fra vinduet navigerer ikke; «Angre» gir plassen tilbake, også
        fra tastaturet.
     7. Søket: stjernen merker uten å lukke, tømme eller rulle; ingen stjerne på
        kategorier og listepunkter; Tab og piltaster virker.
     8. Filterfeltet kommer ved flere enn ti, filtrerer på navn og sti, bevarer
        rekkefølgen, slår av draget og tar aldri fokus selv.
     9. Arkiv, søppelkasse og gjenoppretting skjuler og viser på samme plass, også
        via forelderen; permanent sletting fjerner raden.
    10. Favorittene er personlige, og tapt tilgang fjerner dem for godt — også
        når tilgangen kommer tilbake.
    11. Uten nett: legge til, sortere og fjerne overlever en omlasting og synkes.
    12. Flettingen: to registre, ingen gjenoppliving, ingen sletting fra en klient
        som mangler raden, og en eldre server uten favoritter.
    13. Utlogging etterlater ingen navn i DOM-en.

  Databasereglene prøves mot ekte Postgres i supabase/tests/test-favorites*.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/favorites.test.js
*/
const { chromium } = require('playwright');
const { centre, lift, travel, drop } = require('./dnd-gestures');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const results = [];
const log = (n, ok, x = '') => { results.push(!!ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x !== '' ? '  [' + x + ']' : '')); };
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ID = { A: id(1), B: id(2), U1: id(11), U2: id(12), G1: id(21), G2: id(22), GC: id(23), C1: id(31), C2: id(32),
  I1: id(41), IC: id(42), P1: id(51), P2: id(52), F1: id(61), N1: id(71), N2: id(72), B1: id(53), K1: id(62), R1: id(73), D1: id(81) };
const SEEN = { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } };

function buildDB(extraCards = 0) {
  const base = (x) => Object.assign({ owner_id: ID.A, trashed: false, archived: false, locked: false, unlocked: false,
    invite_policy: 'inherit', collapsed: false, is_cat: false, cat_id: null,
    ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a' }, x);
  const mem = (user, on, role, pos) => Object.assign({ id: id(900 + Math.floor(Math.random() * 1e8)), user_id: user,
    universe_id: null, group_id: null, note_project_id: null, note_folder_id: null, note_id: null,
    role, pos: pos || 0, created_at: 1 }, on);
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hei' }] }] };
  const recipe = { v: 1, desc: '', serv: null, ing: { items: [], subs: [] }, step: { items: [], subs: [] } };
  const cards = [
    base({ id: ID.C1, group_id: ID.G2, title: 'Ukeshandel', k: true, p: true, lab_ts: 0, lab_org: '', collapsed: true }),
    base({ id: ID.C2, group_id: ID.G1, title: 'Annen liste', k: true, p: true, lab_ts: 0, lab_org: '' }),
  ];
  for (let i = 0; i < extraCards; i++) {
    cards.push(base({ id: id(300 + i), group_id: ID.G1, title: 'Ekstra ' + (i + 1), pos: i + 1, k: true, p: true, lab_ts: 0, lab_org: '' }));
  }
  return {
    _rolesBackfilled: true,
    profiles: [{ id: ID.A, email: 'a@x.no', display_name: 'Ada', user_metadata: {} },
      { id: ID.B, email: 'b@x.no', display_name: 'Bo', user_metadata: {} }],
    universes: [base({ id: ID.U1, name: 'Hjemme', collapsed: true }), base({ id: ID.U2, owner_id: ID.B, name: 'Hos Bo' })],
    groups: [base({ id: ID.G1, universe_id: ID.U1, name: 'Mappe en' }), base({ id: ID.G2, universe_id: ID.U1, name: 'Innkjøp', pos: 1 }),
      base({ id: ID.GC, universe_id: ID.U1, name: 'Mappekategori', is_cat: true, pos: 2 })],
    cards,
    items: [base({ id: ID.I1, card_id: ID.C2, text: 'Punktet' }), base({ id: ID.IC, card_id: ID.C2, text: 'Kategorien', is_cat: true, pos: 1 })],
    ideas: [base({ id: ID.D1, text: 'Idéen' })],
    note_projects: [base({ id: ID.P1, name: 'Hylla', kind: 'note', collapsed: true }), base({ id: ID.P2, name: 'Andre hylle', kind: 'note', pos: 1 }),
      base({ id: ID.B1, name: 'Kokeboka', kind: 'recipe', collapsed: true })],
    note_folders: [base({ id: ID.F1, project_id: ID.P1, name: 'Notatboka', kind: 'note' }), base({ id: ID.K1, project_id: ID.B1, name: 'Supper', kind: 'recipe' })],
    notes: [base({ id: ID.N1, project_id: ID.P1, folder_id: ID.F1, title: 'Notatet', body: doc, kind: 'note' }),
      base({ id: ID.N2, project_id: ID.P2, folder_id: null, title: 'Annet notat', body: doc, kind: 'note' }),
      base({ id: ID.R1, project_id: ID.B1, folder_id: ID.K1, title: 'Tomatsuppe', body: '', kind: 'recipe', recipe })],
    memberships: [mem(ID.A, { universe_id: ID.U1 }, 'owner'), mem(ID.B, { universe_id: ID.U2 }, 'owner'),
      mem(ID.A, { note_project_id: ID.P1 }, 'owner'), mem(ID.A, { note_project_id: ID.P2 }, 'owner', 1), mem(ID.A, { note_project_id: ID.B1 }, 'owner'),
      // Bo har innkjøpsmappen og notatboken DIREKTE, ikke det over dem.
      mem(ID.B, { group_id: ID.G2 }, 'member'), mem(ID.B, { note_folder_id: ID.F1 }, 'member')],
    share_invites: [], tombstones: [],
  };
}
const NI = [['universe', ID.U1, 'Hjemme', ''], ['group', ID.G2, 'Innkjøp', 'Hjemme'], ['card', ID.C1, 'Ukeshandel', 'Hjemme › Innkjøp'],
  ['noteProject', ID.P1, 'Hylla', ''], ['noteFolder', ID.F1, 'Notatboka', 'Hylla'], ['note', ID.N1, 'Notatet', 'Hylla › Notatboka'],
  ['recipeBook', ID.B1, 'Kokeboka', ''], ['recipeChapter', ID.K1, 'Supper', 'Kokeboka'], ['recipe', ID.R1, 'Tomatsuppe', 'Kokeboka › Supper']];

async function login(p, uid, email) {
  await p.evaluate(({ uid, email, meta }) => {
    sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email, user_metadata: meta }));
  }, { uid, email, meta: SEEN });
  await p.goto(BASE + '/?mock=1');
  await klar(p);
}
const klar = (p) => p.waitForFunction(() => { const H = window.__huskis; return H && H.authUser && H.lastMy; }, null, { timeout: 20000, polling: 100 });
async function start(p, db) {
  await p.goto(BASE + '/?mock=1');
  await p.evaluate((d) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(d)); }, db);
  await login(p, ID.A, 'a@x.no');
}
const synket = (p) => p.waitForFunction(() => {
  const s = window.__huskis.syncStatus.snapshot(); return s.state === 'saved';
}, null, { timeout: 15000, polling: 100 });
const favDb = (p, uid) => p.evaluate((u) => JSON.parse(localStorage.getItem('hk-mock-db')).favorites
  .filter((f) => f.user_id === u && f.active).sort((a, b) => a.pos - b.pos).map((f) => f.id), uid);
const vis = (p) => p.evaluate(() => window.__huskis.shownFavorites().map((r) => r.id));
const rader = (p) => p.$$eval('#fav-list > li:not([data-dnd-placeholder])', (els) => els.map((e) => e.querySelector('.search-result-name').textContent));
const apne = async (p) => { await p.click('#favorites-btn'); await p.waitForSelector('#favorites-modal:not([hidden])'); };
const lukk = (p) => p.evaluate(() => { for (let i = 0; i < 8 && window.__huskis.systemBack(); i++) { /* lukk alt */ } });
const merk = (p, liste) => p.evaluate((l) => { const H = window.__huskis; l.forEach(([t, i]) => H.setFavorite(H.favIdOf(t, i), true)); }, liste);
const radSel = (navn) => `#fav-list > li:has(.search-result-name:text-is("${navn}"))`;
const edit = (p, fn, arg) => p.evaluate(`window.HK_MOCK._edit((db) => (${fn})(db, ${JSON.stringify(arg)}))`);   // tekst: CSP-en tillater ikke eval

// Objektets menyknapp slik en bruker når den.
async function visObjekt(p, type, oid) {
  await lukk(p);
  await p.evaluate(({ type, oid }) => {
    const H = window.__huskis;
    H.navigateToObject({ type, id: oid }, { announce: false });
  }, { type, oid });
  await p.waitForTimeout(250);
  if (type === 'group') await p.click('#nav-crumb');
  if (type === 'noteFolder') await p.click('#notes-crumb');
  if (type === 'recipeChapter') await p.click('#recipes-crumb');
  if (type === 'note' || type === 'recipe') await lukk(p);
  await p.waitForTimeout(150);
}
const menyKnapp = (p, oid) => p.locator(`[data-id="${oid}"] .obj-menu-btn:visible`).first();

async function hoved(label, opts, touch) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext(opts);
  const p = await ctx.newPage();
  const feil = [];
  p.on('pageerror', (e) => feil.push(String(e)));
  p.on('console', (m) => { if (m.type() === 'error' && /huskis/.test(m.text())) feil.push(m.text()); });
  const L = (n, ok, x) => log(label + ': ' + n, ok, x);
  await start(p, buildDB());

  /* ---- 1 ---- */
  const knapper = await p.$$eval('#corner-controls .corner-btn', (els) => els.map((e) => ({ id: e.id, y: Math.round(e.getBoundingClientRect().top) })));
  L('rekkefølgen er varsler, kalender, søk, favoritter, idéer, innstillinger',
    knapper.map((k) => k.id).join() === 'notif-btn,events-btn,search-btn,favorites-btn,ideas-btn,account-btn', knapper.map((k) => k.id).join());
  const perRad = Object.values(knapper.reduce((o, k) => { o[k.y] = (o[k.y] || 0) + 1; return o; }, {})).join();
  L('toppkontrollene står i ' + (touch ? 'to rader à tre' : 'én rad'), perRad === (touch ? '3,3' : '6'), perRad);
  L('knappen har navn, hjelpetekst og ingen teller', await p.$eval('#favorites-btn', (b) =>
    b.getAttribute('aria-label') === 'Åpne favorittene' && b.title === 'Favoritter' && !b.querySelector('.menu-badge')));
  await apne(p);
  L('tomt vindu forklarer hvordan man legger til', (await p.innerText('#fav-empty')).trim() ===
    'Du har ingen favoritter ennå. Åpne menyen på et objekt og velg «Legg til i favoritter».');
  await p.keyboard.press('Escape');
  L('Escape lukker, og fokus går tilbake til knappen', await p.evaluate(() =>
    document.getElementById('favorites-modal').hidden && document.activeElement.id === 'favorites-btn'));
  await apne(p);
  L('Androids tilbakeknapp lukker', await p.evaluate(() => window.__huskis.systemBack() && document.getElementById('favorites-modal').hidden));
  await apne(p);
  await p.mouse.click(4, 4);
  L('klikk utenfor lukker', await p.$eval('#favorites-modal', (m) => m.hidden));

  /* ---- 2 ---- */
  const før = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('hk-mock-db')); return JSON.stringify([d.universes, d.groups, d.cards, d.note_projects, d.note_folders, d.notes].map((t) => t.map((r) => [r.id, r.ts, r.pos_ts]))); });
  for (const [type, oid, navn] of NI) {
    await visObjekt(p, type, oid);
    await menyKnapp(p, oid).click();
    await p.waitForSelector('#obj-menu .obj-menu-row[data-key="favorite"]');
    const m = await p.evaluate(() => {
      const r = [...document.querySelectorAll('#obj-menu .obj-menu-row')].map((e) => e.dataset.key);
      const f = document.querySelector('#obj-menu .obj-menu-row[data-key="favorite"]');
      return { plass: r.indexOf('favorite') - r.indexOf('rename'), tekst: f.querySelector('.obj-menu-label').textContent,
        fylt: !!f.querySelector('path').getAttribute('fill') };
    });
    await p.evaluate(() => { const t = document.getElementById('toast'); if (t) t.classList.remove('show'); });
    await p.click('#obj-menu .obj-menu-row[data-key="favorite"]');
    await p.waitForSelector('#toast.show');
    const etter = await p.evaluate((oid) => ({
      toast: document.querySelector('#toast .toast-msg').textContent,
      meny: !document.getElementById('obj-menu').hidden,
      merke: [...document.querySelectorAll('[data-id="' + oid + '"] .fav-mark')].some((e) => !e.hidden && e.offsetWidth > 8 && e.dataset.favId.endsWith(oid)),
    }), oid);
    L(type + ': «Legg til i favoritter» rett under navnet, menyen lukkes, stjernen kommer',
      m.plass === 1 && m.tekst === 'Legg til i favoritter' && !m.fylt && etter.toast === 'Lagt til i favoritter' && etter.merke && !etter.meny,
      JSON.stringify([m, etter]));
    if (type === 'card') {
      await menyKnapp(p, oid).click();
      const r = await p.evaluate(() => { const f = document.querySelector('#obj-menu .obj-menu-row[data-key="favorite"]'); return f.querySelector('.obj-menu-label').textContent + !!f.querySelector('path').getAttribute('fill'); });
      L('på en favoritt sier raden «Fjern fra favoritter» med fylt stjerne', r === 'Fjern fra favorittertrue', r);
    }
  }
  await lukk(p);
  for (const [type, oid] of [['item', ID.I1], ['category', ID.IC], ['groupcat', ID.GC]]) {
    if (type === 'groupcat') {
      await p.evaluate(() => window.__huskis.setMainTab && window.__huskis.setMainTab('lists'));
      await visObjekt(p, 'universe', ID.U1);
    } else await visObjekt(p, type, oid);
    await menyKnapp(p, oid).click();
    await p.waitForSelector('#obj-menu .obj-menu-row');
    L(type + ' får ikke valget', !(await p.$('#obj-menu .obj-menu-row[data-key="favorite"]')));
    await lukk(p);
  }
  await synket(p);
  L('alle ni ligger i databasen i rekkefølge', (await favDb(p, ID.A)).map((x) => x.split(':')[1]).join() === NI.map((n) => n[1]).join());
  const etterMerking = await p.evaluate(() => { const d = JSON.parse(localStorage.getItem('hk-mock-db')); return JSON.stringify([d.universes, d.groups, d.cards, d.note_projects, d.note_folders, d.notes].map((t) => t.map((r) => [r.id, r.ts, r.pos_ts]))); });
  const utenKollaps = (s) => JSON.parse(s).flat().filter((r) => ![ID.U1, ID.C1, ID.P1, ID.B1].includes(r[0])).join('|');
  L('merkingen rører ikke objektenes egne tidsstempler', utenKollaps(før) === utenKollaps(etterMerking));

  /* ---- 3 og 4 ---- */
  await apne(p);
  const liste = await p.$$eval('#fav-list > li', (els) => els.map((e) => [e.querySelector('.search-result-name').textContent,
    [...e.querySelector('.search-result-meta').childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('')]));
  L('vinduet viser navn og plassering i rekkefølge', JSON.stringify(liste) === JSON.stringify(NI.map((n) => [n[2], n[3]])), JSON.stringify(liste));
  await p.waitForTimeout(250);   // dra-motoren setter sine egne attributter på et tikk
  await p.focus('#favorites-close');
  const stopp = [];
  for (let i = 0; i < 4; i++) { await p.keyboard.press('Tab'); stopp.push(await p.evaluate(() => document.activeElement.className.split(' ').pop())); }
  const radRolle = await p.$$eval('#fav-list > li', (els) => els.map((e) => [e.getAttribute('role'), e.getAttribute('aria-roledescription'), e.tabIndex, e.getAttribute('aria-describedby')].join()));
  L('to tabstopp per rad: åpne og stjerne', stopp.join() === 'fav-open,fav-star,fav-open,fav-star', stopp.join());
  L('raden selv er et listepunkt, ikke en knapp', radRolle.every((x) => x === 'listitem,,-1,'), radRolle[0]);
  L('filterfeltet er skjult ved ti eller færre', await p.$eval('#fav-filter-wrap', (e) => e.hidden));
  await lukk(p);
  // Fold sammen igjen det testen har åpnet, og stå i den ANDRE hylla.
  await p.evaluate((ID) => {
    const H = window.__huskis, s = H.state;
    [s.universes.find((u) => u.id === ID.U1), s.noteProjects.find((x) => x.id === ID.P1), s.noteProjects.find((x) => x.id === ID.B1)]
      .concat(s.universes.flatMap((u) => u.groups.flatMap((g) => g.cards)).filter((c) => c.id === ID.C1))
      .forEach((o) => { o.collapsed = true; o.ts = Date.now(); });
    s.activeProject = ID.P2; s.activeFolder = null;
    H.save();
  }, ID);
  const forventet = {
    universe: () => !document.getElementById('nav-modal').hidden,
    group: (o) => document.getElementById('nav-modal').hidden && window.__huskis.state.activeGroup === o,
    card: (o) => !!document.querySelector('#board .card[data-id="' + o + '"]:not(.collapsed)') && !window.__huskis.state.universes[0].groups.flatMap((g) => g.cards).find((c) => c.id === o).collapsed,
    noteProject: () => !document.getElementById('notes-nav-modal').hidden && window.__huskis.state.activeProject === '00000000-0000-4000-8000-000000000052',
    noteFolder: (o) => document.getElementById('notes-nav-modal').hidden && window.__huskis.state.activeFolder === o,
    note: () => !document.getElementById('note-editor').hidden,
    recipeBook: () => !document.getElementById('recipes-nav-modal').hidden,
    recipeChapter: (o) => window.__huskis.state.activeChapter === o,
    recipe: () => !document.getElementById('recipe-view').hidden,
  };
  for (const [type, oid, navn] of NI) {
    const side = /^note/.test(type) ? 'notes' : /^recipe/.test(type) ? 'recipes' : 'lists';
    await lukk(p);
    await p.click('#main-tabs [data-tab="' + (side === 'lists' ? 'notes' : 'lists') + '"]');
    await apne(p);
    await p.click(radSel(navn) + ' .fav-open');
    let ok = false;
    try {
      await p.waitForFunction(`(${forventet[type]})('${oid}') && document.getElementById('favorites-modal').hidden
        && document.querySelector('#main-tabs [data-tab="${side}"]').getAttribute('aria-selected') === 'true'`,
      null, { timeout: 4000, polling: 100 });
      ok = true;
    } catch (e) { /* tidsavbrudd = feil */ }
    let flash = true, ute = true;
    if (['universe', 'card', 'noteProject', 'recipeBook'].includes(type)) {
      flash = await p.waitForFunction((oid) => { const e = document.querySelector('.nav-flash'); return e && e.closest('[data-id="' + oid + '"]'); }, oid, { timeout: 3000 }).then(() => true, () => false);
      ute = await p.evaluate((oid) => { const s = window.__huskis.state; return ![].concat(s.universes, s.noteProjects, s.universes.flatMap((u) => u.groups.flatMap((g) => g.cards))).find((o) => o.id === oid).collapsed; }, oid);
    }
    L(type + ': åpnes fra en annen fane', ok && flash && ute, [ok, flash, ute].join());
  }
  await lukk(p);

  /* ---- 5 ---- */
  await synket(p);
  await apne(p);
  await p.waitForTimeout(200);
  const førPos = await p.evaluate(() => Object.fromEntries(window.__huskis.state.favorites.map((f) => [f.id, f.posTs])));
  const midt = (favId) => centre(p, `#fav-list > [data-id="${favId}"] .fav-open`);
  const fra = await midt('card:' + ID.C1), til = await midt('universe:' + ID.U1);
  await lift(p, fra, touch);
  await travel(p, { x: fra.x, y: til.y - 6 }, touch);
  await drop(p, undefined, touch);
  await p.waitForTimeout(500);
  let r = await rader(p);
  L('dra-og-slipp flytter raden øverst', r[0] === 'Ukeshandel' && r[1] === 'Hjemme' && r.length === 9, r.join());
  L('slippet åpner ikke objektet', await p.$eval('#favorites-modal', (m) => !m.hidden));
  const endret = await p.evaluate((f) => window.__huskis.state.favorites.filter((x) => x.posTs !== f[x.id]).map((x) => x.id), førPos);
  L('bare den flyttede raden fikk ny posisjon', endret.length === 1 && endret[0] === 'card:' + ID.C1, endret.join());
  await p.focus(radSel('Ukeshandel') + ' .fav-open');
  await p.keyboard.press('Alt+ArrowDown');
  await p.keyboard.press('Alt+ArrowDown');
  await p.waitForTimeout(80);
  r = await rader(p);
  const fokus = await p.evaluate(() => document.activeElement.closest('li').querySelector('.search-result-name').textContent);
  const live = await p.$eval('#a11y-live', (e) => e.textContent);
  L('Alt+pil flytter, beholder fokus og leser opp plassen', r[2] === 'Ukeshandel' && fokus === 'Ukeshandel' && /plass 3 av 9/.test(live), r.join() + ' / ' + live);
  await synket(p);
  L('rekkefølgen er lagret', (await favDb(p, ID.A))[2] === 'card:' + ID.C1);

  /* ---- 6 ---- */
  await p.click(radSel('Notatboka') + ' .fav-star');
  L('stjernen fjerner uten å navigere', await p.$eval('#favorites-modal', (m) => !m.hidden) && !(await rader(p)).includes('Notatboka'));
  L('fokus går til neste stjerne', await p.evaluate(() => document.activeElement.classList.contains('fav-star')));
  await p.click('#toast .toast-action');
  L('«Angre» setter den tilbake på plassen', (await rader(p)).join() === r.join(), (await rader(p)).join());
  await p.focus(radSel('Tomatsuppe') + ' .fav-star');
  await p.keyboard.press('Enter');
  await p.keyboard.press('Tab');
  if (!(await p.evaluate(() => document.activeElement.classList.contains('toast-action')))) await p.keyboard.press('Tab');
  await p.keyboard.press('Enter');
  L('«Angre» nås med tastaturet, og fokus går tilbake til raden', (await rader(p)).join() === r.join()
    && await p.evaluate(() => (document.activeElement.closest('li') || document.body).textContent.includes('Tomatsuppe')));
  await lukk(p);

  /* ---- 7 ---- */
  await p.click('#search-btn');
  await p.fill('#search-input', 'e');
  await p.waitForTimeout(100);
  const typer = await p.$$eval('#search-results > li', (els) => els.map((e) => [e.dataset.type, !!e.querySelector('.fav-star')]));
  L('stjerne på de ni typene og ingen andre', typer.every(([t, s]) => s === !['item', 'category'].includes(t)) && typer.some(([t]) => t === 'item'), JSON.stringify(typer));
  const sr = '#search-results > li[data-id="' + ID.C2 + '"] .fav-star', sr2 = '#search-results > li[data-id="' + ID.P2 + '"] .fav-star';
  await p.evaluate(() => { document.getElementById('search-results').scrollTop = 40; });
  await p.locator(sr).scrollIntoViewIfNeeded();
  const rull = await p.$eval('#search-results', (e) => e.scrollTop);
  // Trykk på et PUNKT når stjernen ligger øverst der: `p.click` ruller selv lista
  // hvis noe dekker målet et øyeblikk, og da måles verktøyet, ikke appen.
  const punkt = await (await p.waitForFunction((sel) => {
    const el = document.querySelector(sel), r = el.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return el.contains(document.elementFromPoint(x, y)) && { x, y };
  }, sr)).jsonValue();
  await (touch ? p.touchscreen.tap(punkt.x, punkt.y) : p.mouse.click(punkt.x, punkt.y));
  await p.waitForFunction((sel) => document.querySelector(sel).getAttribute('aria-pressed') === 'true', sr);
  const s1 = await p.evaluate(({ sr }) => ({ åpen: !document.getElementById('search-modal').hidden, q: document.getElementById('search-input').value,
    fokus: document.activeElement.id, trykt: document.querySelector(sr).getAttribute('aria-pressed'), rull: document.getElementById('search-results').scrollTop }), { sr });
  L('trykk på stjernen merker uten å lukke, tømme, rulle eller ta fokus', s1.åpen && s1.q === 'e' && s1.fokus === 'search-input' && s1.trykt === 'true' && s1.rull === rull, JSON.stringify([s1, rull]));
  await p.click(sr2);
  L('flere kan merkes etter hverandre', (await vis(p)).slice(-2).join() === [ID.C2, ID.P2].join());
  await p.click(sr); await p.click(sr2);
  L('… og slås av igjen', !(await vis(p)).includes(ID.C2) && !(await vis(p)).includes(ID.P2));
  const runde = async (tast, n) => { const ut = []; for (let i = 0; i < n; i++) { await p.keyboard.press(tast);
    ut.push(await p.evaluate(() => { const a = document.activeElement; return a.id || (a.classList.contains('fav-star') ? (a.closest('li').classList.contains('is-active') ? 'stjerne' : 'FEIL stjerne') : a.dataset.scope || a.tagName); })); } return ut.join(); };
  await p.focus('#search-input');
  const fram = await runde('Tab', 4), bak = await runde('Shift+Tab', 4);
  L('Tab går feltet → omfang → aktiv stjerne → Lukk, uten tomme stopp', fram === 'all,stjerne,search-close,search-input', fram);
  L('Shift+Tab går den samme veien tilbake', bak === 'search-close,stjerne,all,search-input', bak);
  await p.fill('#search-input', 'mappe');
  const sem = await p.evaluate(() => { const i = document.getElementById('search-input'); return [i.getAttribute('aria-haspopup'), document.getElementById('search-results').getAttribute('role'),
    [...document.querySelectorAll('#search-results > li')].every((e) => e.getAttribute('role') === 'row' && e.querySelector('[role=gridcell]')), document.querySelectorAll('#search-results [tabindex="0"]').length].join(); });
  L('resultatene er et rutenett med ÉN stjerne i Tab-rekken', sem === 'grid,grid,true,1', sem);
  await p.evaluate(() => { let n = 0; const s = document.querySelector('#search-results .is-active .fav-star'); s.focus(); return n; });
  await p.keyboard.press('Space');
  L('stjernen virker fra tastaturet', await p.evaluate(() => document.activeElement.getAttribute('aria-pressed') === 'true' && !document.getElementById('search-modal').hidden));
  await p.keyboard.press('Space');
  await p.fill('#search-input', 'annen');
  await p.keyboard.press('Enter');
  L('Enter i søkefeltet åpner fortsatt treffet', await p.$eval('#search-modal', (m) => m.hidden));

  /* ---- 9 ---- */
  await lukk(p);
  const rekke = (await vis(p)).join();
  const skjult = async (navn, gjør, tilbake, borte) => {
    await p.evaluate(gjør, ID);
    const mens = await vis(p);
    await synket(p);
    const db = await favDb(p, ID.A);
    await p.evaluate(tilbake, ID);
    const etter = (await vis(p)).join();
    L(navn, borte.every((x) => !mens.includes(x)) && db.length === 9 && etter === rekke, 'mens: ' + mens.length + ', db: ' + db.length + ', lik: ' + (etter === rekke));
    await synket(p);
  };
  const settC = (sett) => new Function('ID', `const H = window.__huskis; const o = (${sett}); H.save(); H.render && H.render();`);
  await skjult('listen i søppelkassen skjules og kommer tilbake på plassen',
    settC(`(() => { const c = H.state.universes[0].groups.flatMap((g) => g.cards).find((c) => c.id === ID.C1); c.trashed = true; c.ts = Date.now() + 5; })()`),
    settC(`(() => { const c = H.state.universes[0].groups.flatMap((g) => g.cards).find((c) => c.id === ID.C1); c.trashed = false; c.ts = Date.now() + 10; })()`), [ID.C1]);
  await skjult('området i søppelkassen skjuler mappen og listen under det',
    settC(`(() => { const u = H.state.universes.find((u) => u.id === ID.U1); u.trashed = true; u.ts = Date.now() + 5; })()`),
    settC(`(() => { const u = H.state.universes.find((u) => u.id === ID.U1); u.trashed = false; u.ts = Date.now() + 10; })()`), [ID.U1, ID.G2, ID.C1]);
  await skjult('en arkivert notatbok skjuler notatet i den',
    settC(`(() => { const f = H.state.noteProjects.find((x) => x.id === ID.P1).folders[0]; f.archived = true; f.ts = Date.now() + 5; })()`),
    settC(`(() => { const f = H.state.noteProjects.find((x) => x.id === ID.P1).folders[0]; f.archived = false; f.ts = Date.now() + 10; })()`), [ID.F1, ID.N1]);
  await edit(p, (db, ID) => { const g = db.groups.find((x) => x.id === ID.G2); g.name = 'Butikken'; g.ts = Date.now() + 50; }, ID);
  await p.waitForFunction(() => window.__huskis.shownFavorites().some((x) => x.name === 'Butikken' ), null, { timeout: 9000 });
  L('omdøping følger med i navn og plassering', await p.evaluate((ID) => window.__huskis.shownFavorites().find((x) => x.id === ID.C1).path.join('/'), ID) === 'Hjemme/Butikken');
  await edit(p, (db, ID) => { db.notes = db.notes.filter((n) => n.id !== ID.R1); db.tombstones.push({ resource_type: 'note', resource_id: ID.R1, ts: Date.now() }); }, ID);
  await p.waitForFunction((x) => !window.__huskis.state.favorites.some((f) => f.id.endsWith(x)), ID.R1, { timeout: 9000 });
  L('permanent sletting fjerner favoritten', (await favDb(p, ID.A)).length === 8);

  /* ---- 13 ---- */
  await apne(p);
  await p.click('#favorites-close');
  L('lukket vindu har ingen navn i DOM-en', await p.$eval('#fav-list', (e) => e.childElementCount === 0));
  L('ingen feil i konsollen', !feil.length, feil.join(' | '));
  await browser.close();
}

/* ---- 8, 10, 11 og 12 ---- */
async function resten() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  const feil = [];
  p.on('pageerror', (e) => feil.push(String(e)));
  await start(p, buildDB(12));

  /* En ny enhet: serveren har ikke svart ennå, så «ingen favoritter» er ikke sant. */
  await p.goto(BASE + '/?mock=1&lag=1500');
  await p.evaluate(() => { const db = localStorage.getItem('hk-mock-db'); localStorage.clear(); localStorage.setItem('hk-mock-db', db); });
  await p.reload();
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser);
  await p.evaluate(() => document.getElementById('favorites-btn').click());
  const venter = await p.evaluate(() => [!window.__huskis.lastMy, document.getElementById('fav-empty').innerText.trim()].join('|'));
  await klar(p);
  await p.waitForTimeout(50);
  const svart = await p.evaluate(() => document.getElementById('fav-empty').innerText.trim());
  log('før serveren har svart, sier vinduet at det henter', venter === 'true|Henter favorittene …' && /^Du har ingen favoritter ennå/.test(svart), venter + ' → ' + svart);
  // … men uten nett henter det ingenting, og teksten retter seg mens vinduet står åpent.
  await p.evaluate(() => { const db = localStorage.getItem('hk-mock-db'); localStorage.clear(); localStorage.setItem('hk-mock-db', db); });
  await p.goto(BASE + '/?mock=1&lag=6000');
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser);
  await p.evaluate(() => document.getElementById('favorites-btn').click());
  const tekst = () => p.evaluate(() => document.getElementById('fav-empty').innerText.trim());
  const først = await tekst();
  await ctx.setOffline(true);
  const rettet = await p.waitForFunction(() => !window.__huskis.lastMy
    && /^Du har ingen/.test(document.getElementById('fav-empty').innerText.trim()), null, { timeout: 4000 }).then(() => true, () => false);
  log('… og slutter å si det når enheten er uten nett', først === 'Henter favorittene …' && rettet, først + ' → ' + await tekst());
  await ctx.setOffline(false);
  await p.goto(BASE + '/?mock=1');
  await klar(p);
  await merk(p, Array.from({ length: 11 }, (_, i) => ['card', id(300 + i)]));
  await apne(p);
  await p.waitForTimeout(150);
  log('filter: feltet vises ved flere enn ti, uten fokus', await p.evaluate(() => !document.getElementById('fav-filter-wrap').hidden && document.activeElement.id !== 'fav-filter'));
  await p.fill('#fav-filter', '  EKSTRA 1 ');
  log('filter: navn, uten hensyn til store bokstaver og mellomrom', (await rader(p)).join() === 'Ekstra 1,Ekstra 10,Ekstra 11', (await rader(p)).join());
  log('filter: draget er av', await p.$$eval('#fav-list > li', (els) => els.every((e) => 'dndIgnore' in e.dataset)));
  await p.fill('#fav-filter', 'mappe en');
  log('filter: plasseringen er med, og rekkefølgen står', (await rader(p)).length === 11 && (await rader(p))[0] === 'Ekstra 1');
  await p.fill('#fav-filter', 'Ekstra 11');
  await p.click('#fav-list .fav-star');
  log('filter: feltet står mens det er i bruk, også under grensen', await p.evaluate(() => !document.getElementById('fav-filter-wrap').hidden && !document.getElementById('fav-no-hits').hidden));
  await p.click('#toast .toast-action');
  await p.fill('#fav-filter', 'finnes ikke');
  log('filter: ingen treff sies rett ut', /Ingen treff/.test(await p.innerText('#fav-no-hits')));
  await p.click('#fav-filter-clear');
  log('filter: tømmeknappen viser alt igjen', (await rader(p)).length === 11 && await p.$eval('#fav-filter', (e) => e.value === ''));
  await lukk(p);

  // Skjulte favoritter beholder plassen sin når en synlig flyttes forbi.
  const skjultPlass = await p.evaluate(({ a, b, c }) => {
    const H = window.__huskis, kort = (x) => H.state.universes[0].groups.flatMap((g) => g.cards).find((k) => k.id === x);
    const alle = () => H.state.favorites.filter((f) => f.active).sort((x, y) => x.pos - y.pos).map((f) => f.id.split(':')[1]);
    kort(b).trashed = true;
    H.moveFavorite('card:' + c, 'card:' + a, 'card:' + a);
    const ut = alle().slice(0, 3).join() === [a, c, b].join();
    kort(b).trashed = false;
    return ut;
  }, { a: id(300), b: id(301), c: id(302) });
  log('skjulte favoritter beholder plassen sin under sortering', skjultPlass);
  const like = await p.evaluate(({ a, b, c }) => {
    const H = window.__huskis; H.state.favorites.forEach((f) => { f.pos = 1; });
    H.moveFavorite('card:' + c, 'card:' + a, 'card:' + b);
    const s = H.shownFavorites().map((x) => x.id); return s[0] === a && s[1] === c && s[2] === b && s.length === 11;
  }, { a: id(300), b: id(301), c: id(302) });
  log('like posisjoner telles opp på nytt', like);

  /* 11: uten nett */
  await synket(p);
  await p.evaluate(() => window.HK_MOCK.setOffline(true));
  await p.evaluate(({ ID, x, y }) => { const H = window.__huskis; H.setFavorite('group:' + ID.G2, true); H.setFavorite('card:' + x, false); H.moveFavorite('group:' + ID.G2, null, 'card:' + y); }, { ID, x: id(305), y: id(300) });
  const uten = (await vis(p)).join();
  await p.waitForTimeout(700);
  await p.goto(BASE + '/?mock=1');
  await klar(p);
  log('uten nett: endringene overlever en omlasting', (await vis(p)).join() === uten);
  await synket(p);
  const db = await favDb(p, ID.A);
  log('… og kommer fram til serveren', db[0] === 'group:' + ID.G2 && !db.includes('card:' + id(305)) && db.length === 11, db.length);

  /* Klienten FINNER IKKE objektet: skjult, aldri slått av eller fjernet. Svaret
     fra serveren har favorittene, men mangler listene, gjennom hele synken. */
  await p.addInitScript(() => {
    let ekte;
    Object.defineProperty(window, 'HK_MOCK', { configurable: true, get: () => ekte, set: (v) => {
      const lag = v.createClient;
      v.createClient = () => {
        const c = lag(), rpc = c.rpc.bind(c);
        c.rpc = (navn, a) => (navn !== 'get_my_doc' || !window.__utenLister ? rpc(navn, a)
          : rpc(navn, a).then((r) => { window.__ufullstendig = (window.__ufullstendig || 0) + 1; return Object.assign({}, r, { data: Object.assign({}, r.data, { cards: [], items: [] }) }); }));
        return c;
      };
      ekte = v;
    } });
  });
  await p.goto(BASE + '/?mock=1');
  await klar(p);
  await synket(p);
  const favRader = () => p.evaluate(() => [window.__huskis.state.favorites, JSON.parse(localStorage.getItem('hk-mock-db')).favorites]
    .map((l) => JSON.stringify(l.map((f) => [f.id, f.active, f.pos, f.ts]).sort())).join('|'));
  const helt = (await vis(p)).join(), radene = await favRader();
  await p.evaluate(() => { window.__utenLister = true; return window.__huskis.cloudCycle(); });
  await p.waitForFunction(() => window.__huskis.shownFavorites().length === 1, null, { timeout: 9000 }).catch(() => {});
  await apne(p);                       // også mens vinduet tegnes
  await p.evaluate(() => { window.__huskis.save(); window.__ufullstendig = 0; });
  await p.waitForFunction(() => window.__ufullstendig >= 2, null, { timeout: 15000 });   // to hele runder til
  await synket(p);
  const mens = (await rader(p)).length;
  log('mangler objektet her, skjules favoritten bare — raden er urørt her og på serveren', mens === 1 && await favRader() === radene, mens);
  await lukk(p);
  await p.evaluate(() => { window.__utenLister = false; return window.__huskis.cloudCycle(); });
  await p.waitForFunction(() => window.__huskis.shownFavorites().length > 1, null, { timeout: 9000 }).catch(() => {});
  log('… og alle er tilbake på plassen når objektene kommer', (await vis(p)).join() === helt && await favRader() === radene);

  /* Avslag på en ny favoritt (`dropDeadFavorite`): bare et endelig nei til et
     objekt som heller ikke finnes her, fjerner raden. */
  const avslag = await p.evaluate(({ finnes, borte }) => {
    const H = window.__huskis, ut = {};
    const prøv = (navn, favId, code) => {
      H.state.favorites = H.state.favorites.filter((f) => f.id !== favId);
      H.state.favorites.push({ id: favId, active: true, ts: 1, org: 'x', pos: 99, posTs: 1, posOrg: 'x' });
      ut[navn] = [H.dropDeadFavorite(favId, code && { code }), H.state.favorites.some((f) => f.id === favId)].join();
      H.state.favorites = H.state.favorites.filter((f) => f.id !== favId);
    };
    const kopi = H.state.favorites;
    for (const c of ['40P01', '40001', '57014', '', '42501', '23503', '23514']) prøv('borte ' + c, 'card:' + borte, c);
    for (const c of ['42501', '23503', '23514']) prøv('finnes ' + c, 'card:' + finnes, c);
    H.state.favorites = kopi;
    return ut;
  }, { finnes: ID.C2, borte: id(777) });
  const nei = 'false,true', ja = 'true,false';
  log('en forbigående feil fjerner aldri en ny favoritt', ['40P01', '40001', '57014', ''].every((c) => avslag['borte ' + c] === nei), JSON.stringify(avslag));
  log('et endelig avslag fjerner den bare når objektet ikke finnes her', ['42501', '23503', '23514'].every((c) => avslag['borte ' + c] === ja && avslag['finnes ' + c] === nei));

  /* 10: Bo */
  const q = await ctx.newPage();
  await q.goto(BASE + '/?mock=1');
  await login(q, ID.B, 'b@x.no');
  log('en annen bruker ser ingen av favorittene', (await vis(q)).length === 0 && !JSON.stringify(await q.evaluate(() => window.__huskis.lastMy)).includes('card:' + id(300)));
  await merk(q, [['card', ID.C1], ['note', ID.N1], ['group', ID.G2]]);
  await synket(q);
  await apne(q);
  await q.click(radSel('Notatet') + ' .fav-open');
  log('delt direkte: notatet åpnes selv om bokhyllen ikke er lesbar', await q.waitForFunction(() => !document.getElementById('note-editor').hidden, null, { timeout: 4000 }).then(() => true, () => false));
  await lukk(q);
  await apne(q);
  await q.click(radSel('Ukeshandel') + ' .fav-open');
  log('delt direkte: listen åpnes i mappen den ligger i', await q.waitForFunction((c) => !!document.querySelector('#board .card[data-id="' + c + '"]'), ID.C1, { timeout: 4000 }).then(() => true, () => false));
  await edit(q, (db, a) => { db.memberships = db.memberships.filter((m) => !(m.user_id === a.B && m.group_id === a.G2)); }, ID);
  await q.waitForFunction(() => window.__huskis.state.favorites.length === 1, null, { timeout: 9000 }).catch(() => {});
  log('tapt tilgang til mappen fjerner mappen og listen', (await favDb(q, ID.B)).join() === 'note:' + ID.N1, (await favDb(q, ID.B)).join());
  const mockNei = await q.evaluate(async ({ g, b }) => {
    const rad = JSON.parse(localStorage.getItem('hk-mock-db')).favorites.find((f) => f.user_id === b && f.group_id === g);
    const { error } = await window.HK_MOCK.createClient().from('favorites').upsert(Object.assign({}, rad, { active: false, ts: rad.ts + 1 }), { onConflict: 'user_id,id' });
    return [rad.active, error && error.code].join();
  }, { g: ID.G2, b: ID.B });
  log('mocken avviser en upsert uten lesetilgang, som databasen', mockNei === 'false,42501', mockNei);
  await edit(q, (db, a) => { db.memberships.push({ id: 'ny', user_id: a.B, universe_id: null, group_id: a.G2, note_project_id: null, note_folder_id: null, note_id: null, role: 'member', pos: 0, created_at: 1 }); }, ID);
  await q.waitForFunction((c) => window.__huskis.lastMy.cards.some((x) => x.id === c), ID.C1, { timeout: 9000 });
  await q.waitForTimeout(300);
  await synket(q);
  log('ny tilgang gir ikke favorittene tilbake', (await vis(q)).join() === ID.N1, (await vis(q)).join());
  log('… men de kan merkes på nytt', await (async () => { await merk(q, [['card', ID.C1]]); await synket(q); return (await favDb(q, ID.B)).includes('card:' + ID.C1); })());

  /* 12: flettingen, regnet for hånd */
  const f = await p.evaluate(() => {
    const H = window.__huskis, F = (o) => Object.assign({ id: 'card:x', active: true, ts: 10, org: 'a', pos: 1, posTs: 10, posOrg: 'a' }, o);
    const kjør = (b, l, r) => {
      const D = (x) => Object.assign(H.emptyDoc(), { favorites: x });
      const ut = H.reconcile(D(b), D(l), D(r)); return { m: ut.merged.favorites, ops: ut.ops.map((o) => o.op) };
    };
    return {
      avOgSortert: kjør([F()], [F({ pos: 5, posTs: 20 })], [F({ active: false, ts: 15 })]),
      manglerHer: kjør([F()], [], [F()]),
      nyBegge: kjør([], [F({ ts: 12 })], [F({ ts: 11, pos: 9, posTs: 30 })]),
      borte: kjør([F()], [F()], []),
      eldreServer: kjør([F()], [F(), F({ id: 'card:y' })], undefined),
    };
  });
  log('fletting: slått av der, sortert her → av, med den nye plassen', f.avOgSortert.m.length === 1 && !f.avOgSortert.m[0].active && f.avOgSortert.m[0].pos === 5 && f.avOgSortert.ops.join() === 'update', JSON.stringify(f.avOgSortert));
  log('fletting: mangler raden her, slettes den ikke der', f.manglerHer.m.length === 1 && !f.manglerHer.ops.length);
  log('fletting: merket på to enheter gir én rad, nyeste per register', f.nyBegge.m.length === 1 && f.nyBegge.m[0].ts === 12 && f.nyBegge.m[0].pos === 9);
  log('fletting: borte fra serveren → borte her', !f.borte.m.length && !f.borte.ops.length);
  log('fletting: en server uten favoritter rører ingenting', f.eldreServer.m.length === 2 && !f.eldreServer.ops.length);
  log('ingen sidefeil', !feil.length, feil.join(' | '));
  await browser.close();
}

(async () => {
  await hoved('desktop', { viewport: { width: 1280, height: 900 } }, false);
  await hoved('mobil', { viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true }, true);
  await resten();
  const ok = results.filter(Boolean).length;
  console.log(`\n==== ${ok}/${results.length} PASS ====`);
  process.exit(ok === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
