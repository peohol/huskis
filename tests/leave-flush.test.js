/*
  Nettlesertest for at en endring OVERLEVER at siden forsvinner rett etterpå
  (mot mock-backend, ?mock=1).

  Den lokale bufferen skrives debouncet (120 ms). Lastes siden på nytt, lukkes
  den eller logges kontoen ut inne i det vinduet, må den ventende skrivingen
  fullføres først — ellers er endringen borte (docs/accounts.md,
  «Bufferen skrives ferdig før siden forsvinner»).

  Handlingen og omlastingen skjer i samme `evaluate`, så ingen timer rekker å
  fyre imellom: testen avhenger ikke av hvor rask maskinen er.

  Verifiserer:
    1. Avkryssing + omlasting i samme øyeblikk: punktet er fortsatt utført, og
       endringen når serveren etterpå.
    2. Avkryssing + lukket fane: en ny fane viser punktet som utført.
    3. Skjult side: bufferen er skrevet idet siden skjules (en app OS-et
       avslutter i bakgrunnen får aldri noen `pagehide`).
    4. Rekkefølgen: en oppskrift lagrer selv først når siden forlates, og den
       endringen skal med i den samme skrivingen.
    5. Utlogging inne i vinduet: kontoens post på enheten beholder endringen
       og innholdet, i stedet for å bli overskrevet av det tømte treet.
    6. Utlogging mens demonstrasjonen kjører: avviklingen av den bestiller en
       ny skriving, og heller ikke den får lagre det tømte treet.
    7. Utlogging rett etter skriving i et notat og i en oppskrift: teksten er
       med, selv om editorens egen pause ikke er over.
    8. Rett fra en konto til en annen, uten utlogging: den forriges endring og
       åpne oppskrift ligger i den forriges post — og ikke i den nyes.
    9. Det samme byttet mens demonstrasjonen kjører: treet den la til side,
       tilhører den forrige og skal ikke dukke opp hos den nye.
   10. Notattekst skrevet før serveren har svart første gang, på en enhet uten
       egen kopi av notatet: lukkes fanen eller logges kontoen ut, finnes den
       i historikken etterpå.
   11. Skjules siden flere ganger i samme vindu, ligger det ett utkast, og det
       forsvinner når teksten har nådd notatet på vanlig vis. Imens sendes det
       ikke til historikken, og et notat som bare er åpnet, gir ikke noe utkast.
   12. Er lagringen full når serveren svarer, blir utkastet liggende til teksten
       er levert.
   13. Navnet på et nytt listepunkt, uten at feltet får `blur` (som på iPhone):
       siden skjules og avsluttes, lastes på nytt, eller kontoen logges ut.
       Teksten er med, og ingen blank rad står igjen, heller ikke på serveren.
   15. Et TØMT navnefelt når siden forlates gir ikke et reservenavn, og et
       uendret navn stemples ikke på nytt.
   16. En blank rad noen andre har navngitt i mellomtiden, slettes ikke.
   14. Det samme når kortet bygges om, og når notat- og oppskriftsmenyen lukkes.

  I 1–3 når endringen ikke serveren før siden er borte: synken er stengt til
  omlastingen, så det er bufferen som måles.

  Ett viewport: ren lagringslogikk, uten avhengighet av layout eller pekertype.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/leave-flush.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH || require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  if (cond) { passed++; console.log('PASS', name); return; }
  failed++;
  console.log('FAIL', name, evidence === undefined ? '' : '→ ' + JSON.stringify(evidence));
}

const UID = 'uMe';
const ID = {
  uni: '00000000-0000-4000-8000-000000000001', group: '00000000-0000-4000-8000-000000000002',
  card: '00000000-0000-4000-8000-000000000003', a: '00000000-0000-4000-8000-000000000004',
  b: '00000000-0000-4000-8000-000000000005', book: '00000000-0000-4000-8000-000000000006',
  recipe: '00000000-0000-4000-8000-000000000007', shelf: '00000000-0000-4000-8000-000000000008',
  note: '00000000-0000-4000-8000-000000000009',
};
function buildDB() {
  const base = (extra) => Object.assign({ owner_id: UID, trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' }, extra);
  return {
    profiles: [{ id: UID, email: 'me@x.no', display_name: 'Meg Selv', user_metadata: {} },
      { id: 'uB', email: 'b@x.no', display_name: 'Bo', user_metadata: SESSION.user_metadata }],
    universes: [base({ id: ID.uni, name: 'Område' })],
    groups: [base({ id: ID.group, universe_id: ID.uni, name: 'Mappe' })],
    cards: [base({ id: ID.card, group_id: ID.group, title: 'Liste', k: true, p: true, lab_ts: 0, lab_org: '' })],
    items: [base({ id: ID.a, card_id: ID.card, text: 'Melk', done: false }),
      base({ id: ID.b, card_id: ID.card, text: 'Brød', done: false, pos: 1 })],
    note_projects: [base({ id: ID.book, name: 'Kokebok', kind: 'recipe', archived: false }),
      base({ id: ID.shelf, name: 'Bokhylle', kind: 'note', archived: false, pos: 1 })],
    note_folders: [], object_links: [], note_updates: [], note_mark: 1, note_versions: [], recipe_links: [],
    notes: [base({ id: ID.recipe, project_id: ID.book, folder_id: null, kind: 'recipe', archived: false,
      title: 'Vafler', body: '', recipe: { v: 1, desc: '', serv: 4, ing: { items: [], subs: [] }, step: { items: [], subs: [] } } }),
    base({ id: ID.note, project_id: ID.shelf, folder_id: null, kind: 'note', archived: false, title: 'Notat', body: '' })],
    memberships: [], share_invites: [], tombstones: [],
  };
}
const SESSION = { id: UID, email: 'me@x.no', user_metadata: { onboarding: { v: 3, status: 'done' },
  tips: { drag: true, trash: true, moveList: true, dragTrash: true } } };

const errors = [];
const ready = (page) => page.waitForFunction(() => window.__huskis && window.__huskis.authUser
  && window.__huskis.lastMy && document.getElementById('sync-status').dataset.state === 'saved', null, { timeout: 10000 });

async function open(ctx, seed) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(BASE + '/?mock=1');
  await page.evaluate(([db, s]) => {
    if (db) { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(db)); }
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [seed || null, SESSION]);
  await page.goto(BASE + '/?mock=1');
  await ready(page);
  // Ro i bufferen også, så det bare er testens egen skriving som venter.
  await page.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 10000 });
  return page;
}
const localItem = (page, id) => page.evaluate((id) => {
  for (const u of window.__huskis.state.universes) for (const g of u.groups) for (const c of g.cards)
    for (const i of c.items) if (i.id === id) return { done: !!i.done, trashed: !!i.trashed };
  return null;
}, id);
// Kontoens post slik den ligger på disken: er punktet utført, og hva heter oppskriften?
const readCache = `(() => {
  const s = JSON.parse(localStorage.getItem(window.__cacheKey));
  const item = s.universes.flatMap((u) => u.groups).flatMap((g) => g.cards)
    .flatMap((c) => c.items).find((i) => i.id === '${ID.a}');
  const recipe = (s.notes || []).find((n) => n.id === '${ID.recipe}');
  const note = (s.notes || []).find((n) => n.id === '${ID.note}');
  return { done: item ? !!item.done : null, title: recipe ? recipe.title : null, note: note ? note.title : null };
})()`;
const findCacheKey = (page) => page.evaluate((uid) => {
  window.__cacheKey = Object.keys(localStorage).find((k) => k.endsWith(':' + uid)
    && /^\{.*"universes":/.test(localStorage.getItem(k)));
  return window.__cacheKey;
}, UID);
const serverDone = (page, id) => page.waitForFunction((id) =>
  JSON.parse(localStorage.getItem('hk-mock-db')).items.find((i) => i.id === id).done === true,
id, { timeout: 8000 }).then(() => true).catch(() => false);
const checkSel = (id) => '.item[data-id="' + id + '"] .item-check';

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });

  // 1) Omlasting i samme øyeblikk.
  let page = await open(ctx, buildDB());
  await Promise.all([
    page.waitForEvent('load'),
    page.evaluate((sel) => {
      window.HK_MOCK.setOffline(true);
      document.querySelector(sel).click();
      location.reload();
    }, checkSel(ID.a)),
  ]);
  await ready(page);
  check('1: avkryssingen overlever en omlasting i samme øyeblikk',
    (await localItem(page, ID.a)).done === true, await localItem(page, ID.a));
  check('1: … og når serveren etterpå', await serverDone(page, ID.a));
  await page.close();

  // 2) Lukket fane.
  page = await open(ctx, buildDB());
  await page.evaluate((sel) => {
    window.HK_MOCK.setOffline(true);
    document.querySelector(sel).click();
    // Venter ikke på debouncen: lukkingen bestilles i samme oppgave.
    window.close();
  }, checkSel(ID.a)).catch(() => {});
  if (!page.isClosed()) await page.close({ runBeforeUnload: false });
  page = await open(ctx);
  check('2: avkryssingen overlever at fanen lukkes', (await localItem(page, ID.a)).done === true,
    await localItem(page, ID.a));
  await page.close();

  // 3) Skjult side. Bufferen leses i samme oppgave, altså før debouncen kan fyre.
  const hide = `Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));`;
  page = await open(ctx, buildDB());
  check('oppsett: kontoens post på enheten er funnet', !!(await findCacheKey(page)));
  let r = await page.evaluate(`(() => { document.querySelector('${checkSel(ID.a)}').click(); ${hide} return ${readCache}; })()`);
  check('3: bufferen er skrevet idet siden skjules', r.done === true, r);
  await page.close();

  // 4) Oppskriften bestiller skrivingen først i sin egen lytter.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate((id) => {
    window.__huskis.setMainTab('recipes');
    window.__huskis.openRecipe(id, { edit: true });
  }, ID.recipe);
  r = await page.evaluate(`(() => {
    const t = document.getElementById('recipe-title-input');
    t.value = 'Vafler med rømme';
    t.dispatchEvent(new Event('input', { bubbles: true }));
    ${hide} return ${readCache}; })()`);
  check('4: en åpen oppskrift kommer med i skrivingen', r.title === 'Vafler med rømme', r);
  await page.close();

  // 5) Utlogging inne i vinduet, frakoblet: posten på enheten er da eneste kopi.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate((sel) => {
    window.HK_MOCK.setOffline(true);
    document.querySelector(sel).click();
    window.__huskis.logout();
  }, checkSel(ID.a));
  await page.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 8000 });
  await page.waitForTimeout(300); // fraværsbevis: en glemt debounce (120 ms) ville overskrevet posten
  r = await page.evaluate(readCache);
  check('5: posten beholder endringen gjennom en utlogging', r.done === true, r);
  await page.close();

  // 6) Demonstrasjonen legger brukerens tre tilbake idet den avvikles.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate((sel) => { window.HK_MOCK.setOffline(true); document.querySelector(sel).click(); }, checkSel(ID.a));
  await page.waitForTimeout(300); // posten skal være skrevet på vanlig vis FØR demoen
  check('oppsett: endringen ligger i posten før demoen', (await page.evaluate(readCache)).done === true);
  await page.evaluate(() => { window.__huskis.tour.start(); });
  await page.waitForFunction(() => window.__huskis.tour.sim, null, { timeout: 5000 });
  await page.evaluate(() => { window.__huskis.logout(); });
  await page.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 8000 });
  await page.waitForTimeout(300); // fraværsbevis, som i 5
  r = await page.evaluate(readCache);
  check('6: posten overlever en utlogging midt i demonstrasjonen', r.done === true, r);
  await page.close();

  // 7) Editorens egen pause (400–500 ms) er lengre enn utloggingen tar.
  const skriv = `(id, text) => { const t = document.getElementById(id); t.value = text;
    t.dispatchEvent(new Event('input', { bubbles: true })); }`;
  for (const e of [
    { navn: 'notat', tab: 'notes', open: 'openNoteEditor', id: ID.note, felt: 'note-title-input', nokkel: 'note' },
    { navn: 'oppskrift', tab: 'recipes', open: 'openRecipe', id: ID.recipe, felt: 'recipe-title-input', nokkel: 'title' },
  ]) {
    page = await open(ctx, buildDB());
    await findCacheKey(page);
    await page.evaluate((e) => {
      window.__huskis.setMainTab(e.tab);
      window.__huskis[e.open](e.id, { edit: true });
    }, e);
    await page.waitForTimeout(700); // åpningens egne lagringer skal være ute av bildet
    await page.evaluate(`(${skriv})('${e.felt}', 'Skrevet sist'); window.HK_MOCK.setOffline(true); window.__huskis.logout(); 0`);
    await page.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 8000 });
    await page.waitForTimeout(300); // fraværsbevis, som i 5
    r = await page.evaluate(readCache);
    check('7: ' + e.navn + ' – teksten er med gjennom en utlogging', r[e.nokkel] === 'Skrevet sist', r);
    await page.close();
  }

  // 8) Direkte kontobytte. Hendelsen leveres av den ekte innloggingsveien
  //    (`verifyOtp`), og endringene gjøres i det A fortsatt er innlogget.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate(async (id) => {
    await window.HK_MOCK._edit((db) => {
      db.otp = db.otp || {};
      db.otp['b@x.no'] = { code: '123456', expires: Date.now() + 60000 };
    });
    window.__huskis.setMainTab('recipes');
    window.__huskis.openRecipe(id, { edit: true });
  }, ID.recipe);
  await page.evaluate(`(async () => {
    const c = window.__huskis.client;
    c.auth.onAuthStateChange(() => {});
    await c.auth.verifyOtp({ email: 'b@x.no', token: '123456', type: 'email' });
    // Hendelsen kommer i en egen oppgave etter svaret: dette er siste sjanse før den.
    document.querySelector('${checkSel(ID.a)}').click();
    (${skriv})('recipe-title-input', 'Skrevet sist');
  })()`);
  await page.waitForFunction(() => window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
    && window.__huskis.lastMy, null, { timeout: 8000 });
  await page.waitForTimeout(700); // fraværsbevis: editorens egen pause (400 ms) + debouncen
  r = await page.evaluate(readCache);
  check('8: den forrige kontoens avkryssing er i dens egen post', r.done === true, r);
  check('8: … og den åpne oppskriften', r.title === 'Skrevet sist', r);
  const lekket = await page.evaluate(() => Object.keys(localStorage)
    .filter((k) => k.endsWith(':uB') && localStorage.getItem(k).includes('Skrevet sist')));
  check('8: ingenting av det ligger i den nye kontoens post', lekket.length === 0, lekket);
  await page.close();

  // 8b) Det samme uten annet som venter: bare editoren bærer endringen.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate(async (id) => {
    await window.HK_MOCK._edit((db) => { db.otp = { 'b@x.no': { code: '123456', expires: Date.now() + 60000 } }; });
    window.__huskis.setMainTab('recipes');
    window.__huskis.openRecipe(id, { edit: true });
  }, ID.recipe);
  await page.evaluate(`(async () => {
    await window.__huskis.client.auth.verifyOtp({ email: 'b@x.no', token: '123456', type: 'email' });
    (${skriv})('recipe-title-input', 'Skrevet sist');
  })()`);
  await page.waitForFunction(() => window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
    && window.__huskis.lastMy, null, { timeout: 8000 });
  r = await page.evaluate(readCache);
  check('8: … også når bare editoren hadde noe som ventet', r.title === 'Skrevet sist', r);
  await page.close();

  // 9) Direkte kontobytte midt i demonstrasjonen.
  page = await open(ctx, buildDB());
  await findCacheKey(page);
  await page.evaluate(async () => {
    await window.HK_MOCK._edit((db) => {
      db.otp = db.otp || {};
      db.otp['b@x.no'] = { code: '123456', expires: Date.now() + 60000 };
    });
    window.__huskis.tour.start();
  });
  await page.waitForFunction(() => window.__huskis.tour.sim, null, { timeout: 5000 });
  await page.evaluate(() => window.__huskis.client.auth.verifyOtp({ email: 'b@x.no', token: '123456', type: 'email' }).then(() => 0));
  await page.waitForFunction(() => window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
    && window.__huskis.lastMy, null, { timeout: 8000 });
  await page.evaluate(() => { window.__huskis.tour.end('done'); });
  await page.waitForTimeout(300); // fraværsbevis, som i 5
  r = await page.evaluate(readCache);
  check('9: den forriges post er hel', r.done === false && r.title === 'Vafler', r);
  const hosB = await page.evaluate(() => window.__huskis.state.universes.map((u) => u.name));
  check('9: den forriges innhold følger ikke med til den nye kontoen', !hosB.includes('Område'), hosB);
  await page.close();

  // 10) + 11) Notatet er samskrevet før, men enheten har ingen kopi av samskrivingen.
  const utkast = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('hk-note-draft:uMe') || '[]').map((d) => JSON.stringify(d.doc)));
  const server = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.map((v) => JSON.stringify(v.doc)));
  const foreløpig = async (text) => {
    const db = buildDB();
    const doc = (s) => ({ v: 1, blocks: [{ t: 'p', c: [{ s }] }] });
    db.notes.find((n) => n.id === ID.note).body = doc('Fra før');
    let p = await open(ctx, db);
    const åpne = () => p.evaluate((id) => { window.__huskis.setMainTab('notes'); window.__huskis.openNoteEditor(id); }, ID.note);
    await åpne();
    await p.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return !i.seedPending && !i.ops && i.rows; }, null, { timeout: 8000 });
    await p.close();
    p = await open(ctx);
    await p.evaluate(() => { localStorage.removeItem('hk-note-crdt:uMe'); window.HK_MOCK.setOffline(true); });
    await åpne();
    await p.click('#note-doc');
    await p.keyboard.press('Control+End');
    await p.keyboard.type(text);
    return p;
  };
  for (const vei of ['lukket fane', 'utlogging']) {
    page = await foreløpig(' UTEN NETT');
    if (vei === 'utlogging') {
      await page.evaluate(() => window.__huskis.logout());
      await page.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 8000 });
    }
    await page.close({ runBeforeUnload: false });
    page = await open(ctx);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('hk-note-draft:uMe') || '[]').length === 0
      && JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.some((v) => JSON.stringify(v.doc).includes('UTEN NETT')),
    null, { timeout: 8000 }).catch(() => {});
    r = await server(page);
    check('10: ' + vei + ' – teksten ligger i historikken', r.filter((x) => x.includes('Fra før UTEN NETT')).length === 1, r);
    await page.close();
  }
  page = await foreløpig(' EN');
  const skjul = (v) => page.evaluate(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${v} });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); 0`);
  await skjul(true); await skjul(false);
  await page.keyboard.type(' TO');
  await skjul(true); await skjul(false);
  r = await utkast(page);
  check('11: ett utkast, med det siste', r.length === 1 && r[0].includes('Fra før EN TO'), r);
  // Nettet er tilbake, men samskrivingen svarer ikke ennå: økten eier utkastet.
  await page.evaluate(() => {
    const c = window.__huskis.client, rpc = c.rpc.bind(c);
    window.__slipp = () => { c.rpc = rpc; };
    c.rpc = (n, p) => (/^note_crdt/.test(n) ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
    window.HK_MOCK.setOffline(false);
  });
  await page.evaluate(() => window.__huskis.cloudCycle());
  await page.waitForTimeout(300);
  check('11: utkastet sendes ikke til historikken mens notatet står åpent', (await utkast(page)).length === 1
    && !(await server(page)).some((x) => x.includes('EN TO')));
  await page.evaluate(() => window.__slipp());
  await page.evaluate(() => window.HK_MOCK.setOffline(false));
  await page.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return !i.seedPending && !i.ops && i.rows > 1; },
    null, { timeout: 8000 }).catch(() => {});
  r = await page.evaluate(() => window.__huskis.noteLiveInfo.text);
  check('11: teksten står i notatet når serveren har svart', r === 'Fra før EN TO', r);
  r = await utkast(page);
  check('11: … og utkastet er fjernet', r.length === 0, r);
  r = await server(page);
  check('11: … uten å havne i historikken', !r.some((x) => x.includes(' EN')), r);
  await page.close();

  // 11b) Åpnet, men ikke skrevet i.
  page = await foreløpig('');
  await skjul(true); await skjul(false);
  r = await utkast(page);
  check('11b: et notat som bare er åpnet, gir ikke noe utkast', r.length === 0, r);
  await page.close();

  // 12) Samskrivingskøen får ikke plass, og leveringen holdes tilbake.
  page = await foreløpig(' FULL');
  await skjul(true); await skjul(false);
  await page.evaluate(() => {
    const set = window.__set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k.startsWith('hk-note-ops:') && v !== '[]') throw new Error('QuotaExceededError');
      return set.call(this, k, v);
    };
    const c = window.__huskis.client, rpc = c.rpc.bind(c);
    c.rpc = (n, p) => (n === 'note_crdt_push' && !window.__slipp ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
    window.HK_MOCK.setOffline(false);
  });
  await page.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return !i.seedPending && i.ops; }, null, { timeout: 8000 });
  await page.evaluate(() => window.__huskis.pushNoteOps());
  r = await utkast(page);
  check('12: utkastet blir liggende mens endringen bare finnes i minnet', r.length === 1 && r[0].includes('Fra før FULL'), r);
  r = await page.evaluate(() => window.__huskis.syncStatus.onlyInMemory());
  check('12: … og utloggingen vet at den ikke ligger på enheten', r === true, r);
  r = await page.evaluate(() => {
    const full = Storage.prototype.setItem;
    Storage.prototype.setItem = window.__set;
    const svar = [window.__huskis.syncStatus.onlyInMemory(), window.__huskis.noteLiveInfo.ops > 0];
    Storage.prototype.setItem = full;
    return svar;
  });
  check('12: … men legger den der når det er blitt plass', r[0] === false && r[1], r);
  await page.evaluate(async () => { window.__slipp = true; await window.__huskis.pushNoteOps(); });
  r = await page.evaluate(() => window.__huskis.syncStatus.onlyInMemory());
  check('12: … men ikke lenger når den er levert', r === false, r);
  r = [await utkast(page), await page.evaluate(() => window.__huskis.noteLiveInfo.ops)];
  check('12: … og fjernes når den er levert', !r[0].length && r[1] === 0, r);
  await page.close();

  // 13) + 14) Navnefeltet får aldri `blur`, så bare den eksplisitte lagringen kan redde teksten.
  const utenBlur = () => page.evaluate(() => {
    const lytt = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, ...rest) {
      if (type === 'blur' && this.classList && this.classList.contains('edit-input')) return;
      lytt.call(this, type, ...rest);
    };
  });
  const nyttPunkt = async (tekst) => {
    await utenBlur();
    await page.click('.card[data-id="' + ID.card + '"] .add-item-btn');
    // Den blanke raden er synket før teksten kommer, som når man skriver i ro.
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('hk-mock-db')).items.length === 3, null, { timeout: 8000 });
    await page.keyboard.type(tekst);
  };
  const FASIT = '["Brød","Melk","Yoghurt"]';
  const punkter = async () => {
    const lokalt = await page.evaluate((id) => JSON.stringify(window.__huskis.state.universes.flatMap((u) => u.groups)
      .flatMap((g) => g.cards).find((c) => c.id === id).items.map((i) => i.text).sort()), ID.card);
    const paServer = (fasit) => {
      const t = JSON.stringify(JSON.parse(localStorage.getItem('hk-mock-db')).items.map((i) => i.text).sort());
      return fasit ? t === fasit : t;
    };
    await page.waitForFunction(paServer, FASIT, { timeout: 8000 }).catch(() => {});
    return { lokalt, server: await page.evaluate(paServer) };
  };
  const erFasit = (x) => x.lokalt === FASIT && x.server === FASIT;
  for (const [navn, forlat] of [
    ['siden skjules og avsluttes', async () => {
      // Avsluttet i bakgrunnen: ingen `pagehide` og ingen flere skrivinger.
      await page.evaluate(`(() => { ${hide} Storage.prototype.setItem = () => {};
        window.addEventListener('pagehide', (e) => e.stopImmediatePropagation(), true); })()`);
      await page.close();
      page = await open(ctx);
    }],
    ['omlasting', async () => {
      await Promise.all([page.waitForEvent('load'), page.evaluate(() => location.reload())]);
      await ready(page);
    }],
    ['utlogging', async () => {
      await page.evaluate(() => window.__huskis.logout());
      await page.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 8000 });
      await page.close();
      page = await open(ctx);
    }],
  ]) {
    page = await open(ctx, buildDB());
    await nyttPunkt('Yoghurt');
    await forlat();
    r = await punkter();
    check('13: navnet på et nytt punkt overlever ' + navn, erFasit(r), r);
    await page.close();
  }

  page = await open(ctx, buildDB());
  await nyttPunkt('Yoghurt');
  await page.evaluate((id) => {
    const H = window.__huskis;
    H.deleteItem(H.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards)
      .flatMap((c) => c.items).find((i) => i.id === id));
  }, ID.a);
  r = await punkter();
  check('14: … og at kortet bygges om', erFasit(r), r);
  await page.close();

  for (const [navn, apne, legg, lukk] of [
    ['notatmenyen', 'openNotesNav', 'addNoteProject', 'closeNotesNav'],
    ['oppskriftsmenyen', 'openRecipesNav', 'addRecipeBook', 'closeRecipesNav'],
  ]) {
    page = await open(ctx, buildDB());
    await utenBlur();
    await page.evaluate(([a, l]) => { window.__huskis[a](); window.__huskis[l](); }, [apne, legg]);
    await page.waitForSelector('.edit-input');
    await page.keyboard.type('Nytt navn');
    // Leses i samme oppgave: en senere synk-runde ville også ha lagret feltet.
    r = await page.evaluate((l) => {
      window.__huskis[l]();
      return window.__huskis.state.noteProjects.map((x) => x.name);
    }, lukk);
    check('14: navnet er lagret idet ' + navn + ' lukkes', r.includes('Nytt navn'), r);
    await page.close();
  }

  // 15) Navnefeltet når brukeren går fra siden uten å ha skrevet noe navn.
  const kort = () => page.evaluate((id) => {
    const c = window.__huskis.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards).find((x) => x.id === id);
    return { title: c.title, ts: c.ts };
  }, ID.card);
  const apneNavn = async (verdi) => {
    await page.evaluate((id) => document.querySelector('.card[data-id="' + id + '"] .card-title').__rename(), ID.card);
    if (verdi !== null) await page.fill('.edit-input', verdi);
  };
  page = await open(ctx, buildDB());
  const for15 = await kort();
  await apneNavn('');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  r = await kort();
  check('15: et tømt navn blir stående når siden forlates', r.title === 'Liste' && r.ts === for15.ts, r);
  await apneNavn('Nytt');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  r = await kort();
  check('15: et skrevet navn lagres av `pagehide` alene', r.title === 'Nytt', r);
  await apneNavn(null);
  await page.keyboard.press('Enter');
  check('15: et uendret navn stemples ikke på nytt', (await kort()).ts === r.ts, [await kort(), r]);
  await page.close();

  // 16) En blank rad noen andre navnga imens, slettes ikke for dem.
  page = await open(ctx, buildDB());
  await nyttPunkt('');
  await page.evaluate(async (id) => {
    await window.HK_MOCK._edit((db) => {
      const it = db.items.find((i) => i.text === '' && i.card_id === id);
      it.text = 'Fra en annen'; it.ts = Date.now() + 1000; it.org = 'z';
    });
    await window.__huskis.cloudCycle();
  }, ID.card);
  await page.focus('.edit-input');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__huskis.cloudCycle());
  await page.waitForTimeout(600);
  r = await page.evaluate(() => [JSON.parse(localStorage.getItem('hk-mock-db')).items.map((i) => i.text).sort().join(),
    window.__huskis.state.universes[0].groups[0].cards[0].items.map((i) => i.text).sort().join()]);
  check('16: raden står med navnet den fikk', r.every((t) => t === 'Brød,Fra en annen,Melk'), r);
  await page.close();

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log('==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
