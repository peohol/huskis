/*
  Nettlesertest for HVA SOM VISES MENS APPEN STARTER (mot mock-backend, ?mock=1).

  Posisjonen huskes på kontoen og i bufferen (docs/data-model.md, «Aktiv posisjon
  huskes på kontoen»). Hver maling etter at innloggingsskjermen er borte, leses av
  en MutationObserver, så også det som bare vises et øyeblikk, fanges.

  Verifiserer:
    1. Omlasting mot en treg server: hver eneste maling viser stedet man sto i,
       i Lister, Notater og Oppskrifter — aldri det første i rekken.
    2. Samme uten nett.
    3. Lukkes appen før posisjonen har nådd kontoen, åpner den likevel der man
       sto, og kontoen får posisjonen etterpå.
    4. Kontoen peker på en mappe enheten ikke kjenner: enhetens eget siste sted
       vises til svaret kommer, så mappen.
    5. Navigerer man før første svar fra serveren, blir man ikke flyttet.
    6. Mappen har byttet område siden posisjonen ble lagret: vi følger den.
    7. … også når bufferen ikke vet om flyttingen før serveren svarer.
    8. Kontobytte (rett over, og via utlogging) før en ny posisjon er sendt:
       verken posisjonen til den nye kontoen eller bufferen dens får noe av den
       forriges, og den forriges posisjon venter i hens egen buffer.

  Ett viewport: ren tilstandslogikk, uten avhengighet av layout.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/start-position.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH || require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  if (cond) { passed++; console.log('PASS', name); return; }
  failed++;
  console.log('FAIL', name, evidence === undefined ? '' : '→ ' + JSON.stringify(evidence));
}

const ME = 'uMe', BO = 'uBo';
const id = (n) => '00000000-0000-4000-8000-0000000000' + n;
const A = { uni: id(10), group: id(11), card: id(12) };
const B = { uni: id(20), group: id(21), group2: id(22), card: id(23), card2: id(24) };
const NEW = { group: id(30), card: id(31) };
const HIS = { uni: id(50), group: id(51) };
const N = { shelf: id(40), shelf2: id(41), folder2: id(42), book: id(43), book2: id(44), chapter2: id(45) };
const META = { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } };
const AT_B2 = { u: B.uni, g: B.group2, np: N.shelf2, nf: N.folder2, rb: N.book2, rc: N.chapter2 };

const row = (x) => Object.assign({ owner_id: ME, trashed: false, locked: false, unlocked: false,
  invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a' }, x);
const group = (gid, uni, name, pos) => row({ id: gid, universe_id: uni, name, pos });
const card = (cid, gid, title) => row({ id: cid, group_id: gid, title, k: true, p: true, lab_ts: 1, lab_org: 'a' });
function buildDB() {
  const own = (on, pos) => Object.assign({ id: 'm' + JSON.stringify(on), user_id: ME, universe_id: null, group_id: null,
    note_project_id: null, note_folder_id: null, note_id: null, role: 'owner', pos, created_at: 1 }, on);
  return {
    profiles: [{ id: ME, email: 'me@x.no', display_name: 'Meg', user_metadata: META }],
    universes: [row({ id: A.uni, name: 'Første' }), row({ id: B.uni, name: 'Andre', pos: 1 })],
    groups: [group(A.group, A.uni, 'Feil mappe', 0), group(B.group, B.uni, 'B1', 0), group(B.group2, B.uni, 'B2', 1)],
    cards: [card(A.card, A.group, 'Feil liste'), card(B.card, B.group, 'Liste B1'), card(B.card2, B.group2, 'Liste B2')],
    items: [],
    note_projects: [row({ id: N.shelf, name: 'Feil hylle', kind: 'note' }), row({ id: N.shelf2, name: 'Hylle 2', kind: 'note', pos: 1 }),
      row({ id: N.book, name: 'Feil bok', kind: 'recipe' }), row({ id: N.book2, name: 'Bok 2', kind: 'recipe', pos: 1 })],
    note_folders: [row({ id: N.folder2, project_id: N.shelf2, name: 'Notatbok 2', kind: 'note' }),
      row({ id: N.chapter2, project_id: N.book2, name: 'Kapittel 2', kind: 'recipe' })],
    notes: [],
    memberships: [own({ universe_id: A.uni }, 0), own({ universe_id: B.uni }, 1), own({ note_project_id: N.shelf }, 0),
      own({ note_project_id: N.shelf2 }, 1), own({ note_project_id: N.book }, 0), own({ note_project_id: N.book2 }, 1)],
    _rolesBackfilled: true, share_invites: [], tombstones: [],
  };
}

// Basen over, med Bo som ny konto ved siden av: eget område og egen mappe.
const withBo = () => ({
  profiles: [{ id: BO, email: 'bo@x.no', display_name: 'Bo', user_metadata: META }],
  universes: [Object.assign(row({ id: HIS.uni, name: 'Bos område' }), { owner_id: BO })],
  groups: [Object.assign(group(HIS.group, HIS.uni, 'Bos mappe', 0), { owner_id: BO })],
  memberships: [{ id: 'mBo', user_id: BO, universe_id: HIS.uni, group_id: null, note_project_id: null,
    note_folder_id: null, note_id: null, role: 'owner', pos: 0, created_at: 1 }],
});

const errors = [];
let browser;
// En enhet som alt har kontoens innhold i bufferen, og står i `nav`.
async function device(nav) {
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    // Alt som står på skjermen etter at innloggingsskjermen er borte.
    window.__malt = [];
    const les = () => {
      if (!document.body || document.body.classList.contains('no-auth') || !window.__huskis) return;
      const s = window.__huskis.state;
      const bilde = [document.querySelector('#board .card-title')?.textContent ?? '',
        s.activeGroup, s.activeFolder, s.activeChapter].join('|');
      if (window.__malt[window.__malt.length - 1] !== bilde) window.__malt.push(bilde);
    };
    new MutationObserver(les).observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    let mock;
    Object.defineProperty(window, 'HK_MOCK', { configurable: true, get: () => mock,
      set: (v) => { mock = v; if (sessionStorage.getItem('test-offline')) v.setOffline(true); } });
  });
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([db, s]) => {
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [buildDB(), { id: ME, email: 'me@x.no', user_metadata: Object.assign({ nav }, META) }]);
  await open(page);
  await pulled(page);
  await page.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
  return page;
}
async function open(page, query = '') {
  await page.goto(BASE + '/?mock=1' + query);
  await page.waitForFunction(() => window.__huskis && window.__huskis.authUser
    && !document.body.classList.contains('no-auth'), null, { timeout: 15000, polling: 20 });
}
const pulled = (page) => page.waitForFunction(() => window.__huskis.lastMy, null, { timeout: 15000, polling: 50 });
const painted = (page) => page.evaluate(() => window.__malt);
const place = (page) => page.evaluate(() => window.__huskis.state.activeGroup);
const shot = (title, g) => [title, g, N.folder2, N.chapter2].join('|');
// Endrer databasen og/eller posisjonen på kontoen mens appen er lukket.
async function away(page, nav, rows = {}) {
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([nav, rows]) => {
    const db = JSON.parse(localStorage.getItem('hk-mock-db'));
    Object.entries(rows).forEach(([t, list]) => list.forEach((r) => {
      db[t] = db[t].filter((x) => x.id !== r.id).concat(r);
    }));
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    const s = JSON.parse(sessionStorage.getItem('hk-mock-session'));
    s.user_metadata.nav = nav;
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [nav, rows]);
}

(async () => {
  browser = await chromium.launch();
  const B2 = shot('Liste B2', B.group2);

  { // 1) og 2)
    const page = await device(AT_B2);
    await open(page, '&lag=800');
    await pulled(page);
    await page.waitForTimeout(300); // fraværsbevis: ingen maling av noe annet etter svaret heller
    check('1: bare stedet man sto i males', JSON.stringify(await painted(page)) === JSON.stringify([B2]), await painted(page));

    await page.evaluate(() => sessionStorage.setItem('test-offline', '1'));
    await open(page);
    await page.waitForTimeout(500); // fraværsbevis
    check('2: … også uten nett', JSON.stringify(await painted(page)) === JSON.stringify([B2])
      && !await page.evaluate(() => window.__huskis.lastMy), await painted(page));
    await page.context().close();
  }

  { // 3)
    const page = await device(AT_B2);
    await page.evaluate((g) => { window.__huskis.setActiveGroup(g); window.__huskis.render(); }, B.group);
    await open(page, '&lag=800');
    const nav = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('hk-mock-session')).user_metadata.nav.g);
    check('3 oppsett: kontoen har ennå den gamle posisjonen', await nav() === B.group2, await nav());
    await pulled(page);
    await page.waitForFunction((g) => JSON.parse(sessionStorage.getItem('hk-mock-session')).user_metadata.nav.g === g,
      B.group, { timeout: 5000, polling: 100 }).catch(() => {});
    check('3: åpner der man sto', JSON.stringify(await painted(page)) === JSON.stringify([shot('Liste B1', B.group)]), await painted(page));
    check('3: … og kontoen får posisjonen', await nav() === B.group, await nav());
    await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).navUnsaved === false,
      'mine-lister-v1:' + ME, { timeout: 5000, polling: 100 }).then(() => true, () => false)
      .then((ok) => check('3: … og er ikke lenger merket som usendt', ok));
    await page.context().close();
  }

  { // 4)
    const page = await device(AT_B2);
    await away(page, Object.assign({}, AT_B2, { g: NEW.group }),
      { groups: [group(NEW.group, B.uni, 'Ny', 2)], cards: [card(NEW.card, NEW.group, 'Ny liste')] });
    await open(page, '&lag=800');
    await pulled(page);
    await page.waitForFunction((g) => window.__huskis.state.activeGroup === g, NEW.group, { timeout: 5000, polling: 50 }).catch(() => {});
    const seen = await painted(page);
    check('4: enhetens siste sted, så mappen fra kontoen', seen[0] === B2
      && seen[seen.length - 1] === shot('Ny liste', NEW.group) && !seen.some((x) => x.includes('Feil')), seen);

    // 5) — samme utgangspunkt, men brukeren går et sted før svaret kommer
    await away(page, Object.assign({}, AT_B2, { g: id(99) }));
    await open(page, '&lag=800');
    await page.evaluate((g) => { window.__huskis.setActiveGroup(g); window.__huskis.render(); }, A.group);
    check('5 oppsett: serveren har ikke svart', !await page.evaluate(() => window.__huskis.lastMy));
    await pulled(page);
    await page.waitForTimeout(300); // fraværsbevis
    check('5: brukerens eget valg står', await place(page) === A.group, await place(page));
    await page.context().close();
  }

  { // 6)
    const page = await device(AT_B2);
    await away(page, Object.assign({}, AT_B2, { u: A.uni }));
    await open(page, '&lag=800');
    await pulled(page);
    await page.waitForTimeout(300); // fraværsbevis
    check('6: følger mappen til området den ligger i', JSON.stringify(await painted(page)) === JSON.stringify([B2]), await painted(page));
    await page.context().close();
  }

  { // 7)
    const page = await device(AT_B2);
    await away(page, Object.assign({}, AT_B2, { u: A.uni }), { groups: [group(B.group2, A.uni, 'B2', 1)] });
    await open(page, '&lag=800');
    await pulled(page);
    await page.waitForTimeout(300); // fraværsbevis
    check('7: blir i mappen når svaret viser at den er flyttet', JSON.stringify(await painted(page)) === JSON.stringify([B2]), await painted(page));
    check('7: … og området følger med', await page.evaluate(() => window.__huskis.state.activeUniverse) === A.uni);
    await page.context().close();
  }

  for (const viaLogout of [false, true]) { // 8)
    const name = '8 (' + (viaLogout ? 'via utlogging' : 'rett over') + ')';
    const page = await device(AT_B2);
    await away(page, AT_B2, withBo());
    await open(page);
    await pulled(page);
    // Navigeringen og byttet i samme kall, godt innenfor ventetiden før posisjonen sendes.
    const sent = await page.evaluate(async ([g, viaLogout]) => {
      const h = window.__huskis, auth = h.client.auth, updateUser = auth.updateUser.bind(auth);
      window.__nav = [];
      auth.updateUser = (x) => { if (x.data && x.data.nav) window.__nav.push([h.authUser && h.authUser.id, x.data.nav]); return updateUser(x); };
      h.setActiveGroup(g); h.render();
      if (viaLogout) await auth.signOut({ scope: 'local' });
      await auth.signInWithOtp({ email: 'bo@x.no' });
      await auth.verifyOtp({ email: 'bo@x.no', token: window.HK_MOCK.otp('bo@x.no'), type: 'email' });
      return window.__nav.length;
    }, [B.group, viaLogout]);
    await page.waitForFunction((u) => window.__huskis.authUser && window.__huskis.authUser.id === u && window.__huskis.lastMy,
      BO, { timeout: 15000, polling: 50 });
    check(name + ' oppsett: posisjonen var ikke sendt ved byttet', sent === 0, sent);
    await page.waitForTimeout(1500); // fraværsbevis: forbi ventetiden før en posisjon sendes (800 ms)
    const s = await page.evaluate(([me, bo]) => {
      const db = JSON.parse(localStorage.getItem('hk-mock-db'));
      const cache = (u) => localStorage.getItem('mine-lister-v1:' + u) || '{}';
      return { sent: window.__nav, nav: db.profiles.find((p) => p.id === bo).user_metadata.nav || null,
        his: cache(bo), mine: JSON.parse(cache(me)) };
    }, [ME, BO]);
    const foreign = [A, B, N].flatMap(Object.values);
    const leaks = (x) => foreign.filter((i) => JSON.stringify(x).includes(i));
    check(name + ': den nye kontoens posisjon på serveren har ingenting fra den forrige',
      !leaks([s.nav, s.sent]).length, [s.nav, s.sent]);
    check(name + ': … og det har ikke bufferen dens heller', s.his.includes(HIS.group) && !leaks(s.his).length, leaks(s.his));
    check(name + ': … den forriges posisjon venter i hens egen buffer',
      s.mine.activeGroup === B.group && s.mine.navUnsaved === true, [s.mine.activeGroup, s.mine.navUnsaved]);
    await page.context().close();
  }

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log(`\n==== ${passed}/${passed + failed} PASS ====`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
