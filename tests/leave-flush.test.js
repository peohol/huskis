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
  recipe: '00000000-0000-4000-8000-000000000007',
};
function buildDB() {
  const base = (extra) => Object.assign({ owner_id: UID, trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' }, extra);
  return {
    profiles: [{ id: UID, email: 'me@x.no', display_name: 'Meg Selv', user_metadata: {} }],
    universes: [base({ id: ID.uni, name: 'Område' })],
    groups: [base({ id: ID.group, universe_id: ID.uni, name: 'Mappe' })],
    cards: [base({ id: ID.card, group_id: ID.group, title: 'Liste', k: true, p: true, lab_ts: 0, lab_org: '' })],
    items: [base({ id: ID.a, card_id: ID.card, text: 'Melk', done: false }),
      base({ id: ID.b, card_id: ID.card, text: 'Brød', done: false, pos: 1 })],
    note_projects: [base({ id: ID.book, name: 'Kokebok', kind: 'recipe', archived: false })],
    note_folders: [], object_links: [], note_updates: [], note_mark: 1, note_versions: [], recipe_links: [],
    notes: [base({ id: ID.recipe, project_id: ID.book, folder_id: null, kind: 'recipe', archived: false,
      title: 'Vafler', body: '', recipe: { v: 1, desc: '', serv: 4, ing: { items: [], subs: [] }, step: { items: [], subs: [] } } })],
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
  return { done: item ? !!item.done : null, title: recipe ? recipe.title : null };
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

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log('==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
