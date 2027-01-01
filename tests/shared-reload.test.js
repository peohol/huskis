/*
  Nettlesertest for OMLASTING hos en bruker som har noe delt DIREKTE med seg
  (mot mock-backend, ?mock=1).

  Mapper, notatbøker, notater, kapitler og oppskrifter som er delt uten at
  brukeren ser området eller hylla de står i, vises i VIRTUELLE beholdere.
  Bufferen bærer ikke metadataene som skiller dem fra ekte rader, så lastingen
  må finne dem igjen (`restorePlaces`, docs/accounts.md).

  Verifiserer:
    1. Etter omlasting er synken i takt: ingen avvisninger, ingen virtuell
       beholder på serveren, eierens rader er urørt, og alt delt vises fortsatt.
    2. Uten nett etter omlastingen: beholderne og den personlige rekkefølgen er
       på plass, en omrokkering forblir personlig, og innholdsendringer når
       serveren når nettet er tilbake.
    3. Et nytt notat i en notatbok delt direkte når serveren — også når siden
       lastes på nytt før det er sendt.
    4. En buffer fra en eldre versjon, med beholderen lagret som vanlig rad
       (også dobbelt), blir hel igjen.
    5. Uten synk-base: ingenting som er delt slettes hos eieren, og det jeg har
       mistet tilgangen til, gjenskapes ikke.
    6. … heller ikke når det var jeg som laget det.
    7. En omrokkering uten nett forblir personlig også uten synk-base, og et
       notat i en notatbok jeg ikke ser, blir stående i den.
    8. Et låst notat i en delt notatbok: en synk-runde uten nytt bygger ikke om
       siden.

  Ett viewport: ren synk- og lagringslogikk, uten avhengighet av layout.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/shared-reload.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH || require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  if (cond) { passed++; console.log('PASS', name); return; }
  failed++;
  console.log('FAIL', name, evidence === undefined ? '' : '→ ' + JSON.stringify(evidence));
}

const ME = 'uMe', ANNA = 'uAnna';
const CACHE = 'mine-lister-v1:' + ME;
const id = (n) => '00000000-0000-4000-8000-0000000000' + n;
const MY = { uni: id(10), group: id(11), shelf: id(12) };
const HERS = { uni: id(20), cat: id(29), group: id(21), group2: id(22), card: id(23), item: id(24),
  shelf: id(30), folder: id(31), inFolder: id(32), note: id(33),
  book: id(40), chapter: id(41), recipe: id(42) };
const NEW = id(50);
const SESSION = { id: ME, email: 'me@x.no', user_metadata: { onboarding: { v: 3, status: 'done' },
  tips: { drag: true, trash: true, moveList: true, dragTrash: true } } };

function buildDB() {
  const row = (owner, x) => Object.assign({ owner_id: owner, trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 7, pos_ts: 5, pos_org: 'z' }, x);
  const mine = (x) => row(ME, x), hers = (x) => row(ANNA, x);
  const mem = (user, on, role, pos) => Object.assign({ id: 'm-' + user + JSON.stringify(on), user_id: user,
    universe_id: null, group_id: null, note_project_id: null, note_folder_id: null, note_id: null,
    role, pos, created_at: 1 }, on);
  const body = { v: 1, blocks: [{ t: 'p', c: [{ s: 'Tekst' }] }] };
  return {
    profiles: [{ id: ME, email: 'me@x.no', display_name: 'Meg', user_metadata: {} },
      { id: ANNA, email: 'anna@x.no', display_name: 'Anna', user_metadata: {} }],
    universes: [mine({ id: MY.uni, name: 'Mitt område' }), hers({ id: HERS.uni, name: 'Annas område' })],
    groups: [mine({ id: MY.group, universe_id: MY.uni, name: 'Min mappe' }),
      hers({ id: HERS.cat, universe_id: HERS.uni, name: 'Annas kategori', is_cat: true }),
      hers({ id: HERS.group, universe_id: HERS.uni, name: 'Delt mappe', cat_id: HERS.cat }),
      hers({ id: HERS.group2, universe_id: HERS.uni, name: 'Delt mappe 2', pos: 8 })],
    cards: [hers({ id: HERS.card, group_id: HERS.group, title: 'Delt liste', k: true, p: true, lab_ts: 1, lab_org: 'a' })],
    items: [hers({ id: HERS.item, card_id: HERS.card, text: 'delt punkt', done: false })],
    note_projects: [mine({ id: MY.shelf, name: 'Min hylle', kind: 'note' }),
      hers({ id: HERS.shelf, name: 'Annas hylle', kind: 'note' }), hers({ id: HERS.book, name: 'Annas kokebok', kind: 'recipe' })],
    note_folders: [hers({ id: HERS.folder, project_id: HERS.shelf, name: 'Delt notatbok', kind: 'note' }),
      hers({ id: HERS.chapter, project_id: HERS.book, name: 'Delt kapittel', kind: 'recipe' })],
    notes: [hers({ id: HERS.inFolder, project_id: HERS.shelf, folder_id: HERS.folder, title: 'I notatboken', body, kind: 'note' }),
      hers({ id: HERS.note, project_id: HERS.shelf, folder_id: null, title: 'Delt notat', body, kind: 'note' }),
      hers({ id: HERS.recipe, project_id: HERS.book, folder_id: HERS.chapter, title: 'Suppe', body: '', kind: 'recipe',
        recipe: { v: 1, desc: '', serv: 4, ing: { items: [], subs: [] }, step: { items: [], subs: [] } } })],
    memberships: [mem(ME, { universe_id: MY.uni }, 'owner', 0), mem(ME, { note_project_id: MY.shelf }, 'owner', 0),
      mem(ANNA, { universe_id: HERS.uni }, 'owner', 0), mem(ANNA, { note_project_id: HERS.shelf }, 'owner', 0),
      mem(ANNA, { note_project_id: HERS.book }, 'owner', 0),
      mem(ME, { group_id: HERS.group }, 'member', 3), mem(ME, { group_id: HERS.group2 }, 'member', 2),
      mem(ME, { note_folder_id: HERS.folder }, 'member', 3), mem(ME, { note_id: HERS.note }, 'member', 4),
      mem(ME, { note_folder_id: HERS.chapter }, 'member', 3)],
    _rolesBackfilled: true, share_invites: [], tombstones: [],
  };
}

const errors = [];
let browser;
async function start(db = buildDB()) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  // `sessionStorage['test-offline']` = mocken er frakoblet før appen starter.
  await page.addInitScript(() => {
    let mock;
    Object.defineProperty(window, 'HK_MOCK', { configurable: true, get: () => mock,
      set: (v) => {
        mock = v;
        // Innsettingene appen prøver seg på: mocken tåler en som alt finnes.
        window.__satt = [];
        const lag = v.createClient;
        v.createClient = function (...a) {
          const c = lag.apply(this, a), from = c.from.bind(c);
          c.from = (t) => {
            const q = from(t), insert = q.insert.bind(q);
            q.insert = (rad) => { window.__satt.push(rad.id); return insert(rad); };
            return q;
          };
          return c;
        };
        if (sessionStorage.getItem('test-offline')) v.setOffline(true);
      } });
  });
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([db, s]) => {
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [db, SESSION]);
  await load(page);
  return page;
}
async function load(page, offline) {
  await page.evaluate((off) => (off ? sessionStorage.setItem('test-offline', '1') : sessionStorage.removeItem('test-offline')), !!offline);
  await page.goto(BASE + '/?mock=1');
  await page.waitForFunction((off) => window.__huskis && window.__huskis.authUser
    && (off ? window.__huskis.state.universes.length : window.__huskis.lastMy), !!offline, { timeout: 15000, polling: 100 });
  if (!offline) await inSync(page);
}
/* I takt, og fortsatt i takt etter en runde til. En rad serveren avviser, gir
   `safe = false` for godt; da gir ventingen seg, og sjekkene viser hvorfor. */
async function inSync(page) {
  const safe = () => page.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 5000, polling: 100 })
    .then(() => true, () => false);
  if (!await safe()) return false;
  await page.waitForTimeout(500);
  return safe();
}
const server = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')));
// Alt Anna eier, og hele innholdet i det — sammenlignes byte for byte.
const hers = (db) => JSON.stringify(['universes', 'groups', 'cards', 'items', 'note_projects', 'note_folders', 'notes']
  .map((t) => db[t].filter((r) => r.owner_id === ANNA)));
const virtual = (db) => db.universes.concat(db.note_projects).filter((r) => r.id.startsWith('__')).length;
// Hva som vises hvor: beholder → innholdet i den, i rekkefølge.
const shown = (page) => page.evaluate(() => {
  const s = window.__huskis.state;
  const byPos = (a, b) => a.pos - b.pos;
  const out = [];
  s.universes.forEach((u) => out.push([u.id, !!u._virtual, u.groups.slice().sort(byPos).map((g) => g.id)]));
  s.noteProjects.forEach((p) => out.push([p.id, !!p._virtual, p.folders.map((f) => f.id),
    s.notes.filter((n) => n.project === p.id).map((n) => n.id).sort()]));
  return out;
});
const EXPECTED = [
  [MY.uni, false, [MY.group]], ['__free__', true, [HERS.group2, HERS.group]],
  [MY.shelf, false, [], []], ['__shared_notes__', true, [HERS.folder], [HERS.inFolder, HERS.note]],
  ['__shared_recipes__', true, [HERS.chapter], [HERS.recipe]],
];
const same = (a, b) => JSON.stringify(a.slice().sort()) === JSON.stringify(b.slice().sort());
const editCache = async (page, fn) => {
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([key, src]) => {
    const s = JSON.parse(localStorage.getItem(key));
    new Function('s', src)(s);
    localStorage.setItem(key, JSON.stringify(s));
  }, [CACHE, fn]);
};

(async () => {
  browser = await chromium.launch();
  const before = hers(buildDB());

  { // 1)
    const page = await start();
    check('1 oppsett: alt delt står i de virtuelle beholderne', same(await shown(page), EXPECTED), await shown(page));
    for (const n of [1, 2]) {
      await load(page);
      check('1: i takt etter omlasting ' + n, await inSync(page),
        await page.evaluate(() => window.__huskis.updateSafety()));
    }
    const db = await server(page);
    check('1: … ingen virtuell beholder på serveren', virtual(db) === 0);
    check('1: … eierens rader er urørt', hers(db) === before, JSON.parse(hers(db)));
    check('1: … og alt vises som før', same(await shown(page), EXPECTED), await shown(page));
    await page.context().close();
  }

  { // 2)
    const page = await start();
    await load(page, true);
    check('2: uten nett vises alt som før', same(await shown(page), EXPECTED), await shown(page));
    await page.evaluate((f) => {
      const h = window.__huskis, now = Date.now();
      const all = h.state.universes.flatMap((u) => u.groups);
      const it = all.find((g) => g.id === f.group).cards[0].items[0];
      const n = h.state.notes.find((x) => x.id === f.note);
      it.text = 'endret av meg'; it.ts = now;
      n.title = 'Endret notat'; n.ts = now;
      // Slik en omrokkering uten nett stemples når plasseringen er ukjent.
      const nf = h.state.noteProjects.flatMap((p) => p.folders).find((x) => x.id === f.folder);
      [all.find((g) => g.id === f.group), n, nf, h.state.universes[0]].forEach((o) => { o.pos = 99; o.posTs = now; o.posOrg = 'x'; });
      h.save();
    }, HERS);
    await page.waitForTimeout(300);
    await load(page);
    const db = await server(page);
    const by = (t, i) => db[t].find((r) => r.id === i) || {};
    check('2: endringene er på serveren', by('items', HERS.item).text === 'endret av meg'
      && by('notes', HERS.note).title === 'Endret notat', [by('items', HERS.item), by('notes', HERS.note)]);
    const g = by('groups', HERS.group), n = by('notes', HERS.note), f = by('note_folders', HERS.folder), u = by('universes', MY.uni);
    check('2: … plasseringen er eierens', [g, n, f, u].every((r) => r.pos === 7 && r.pos_ts === 5)
      && g.universe_id === HERS.uni && g.cat_id === HERS.cat && n.project_id === HERS.shelf && f.project_id === HERS.shelf, [g, n, f, u]);
    check('2: … og synken er i takt', await inSync(page), await page.evaluate(() => window.__huskis.updateSafety()));
    await page.context().close();
  }

  for (const reload of [false, true]) { // 3)
    const page = await start();
    if (reload) await load(page, true);
    await page.evaluate(([f, ny]) => {
      const h = window.__huskis, now = Date.now();
      // Samme rad som «＋ Notat» lager i en notatbok i den virtuelle hylla.
      h.state.notes.push({ id: ny, project: '__shared_notes__', folder: f.folder, kind: 'note', title: 'Nytt',
        doc: { v: 1, blocks: [] }, recipe: null, trashed: false, archived: false, _type: 'note', _createdByMe: true,
        ts: now, org: 'x', pos: 20, posTs: now, posOrg: 'x' });
      h.save();
    }, [HERS, NEW]);
    check('3: … og skrives med notatbokens egen hylle', await page.evaluate((ny) =>
      window.__huskis.docFromMyState().notes.find((n) => n.id === ny).project, NEW) === HERS.shelf);
    await page.waitForTimeout(300);
    if (reload) await load(page);
    const ok = await inSync(page);
    const n = (await server(page)).notes.find((r) => r.id === NEW) || {};
    check('3: nytt notat i en delt notatbok er på serveren' + (reload ? ', også etter omlasting' : ''),
      ok && n.folder_id === HERS.folder && n.project_id === HERS.shelf, [ok, n]);
    check('3: … og på skjermen', await page.evaluate((ny) => window.__huskis.state.notes.some((x) => x.id === ny), NEW));
    await page.context().close();
  }

  { // 4)
    const page = await start();
    await editCache(page, `
      const u = s.universes.find((x) => x.id === '__free__');
      s.universes.push(Object.assign({}, u, { groups: [] }));
      const p = s.noteProjects.find((x) => x.id === '__shared_notes__');
      s.noteProjects.unshift(Object.assign({}, p, { folders: [] }));
    `);
    await load(page, true);
    check('4: uten nett vises beholderne én gang', same(await shown(page), EXPECTED), await shown(page));
    await load(page);
    const db = await server(page);
    check('4: synken er i takt igjen', await inSync(page), await page.evaluate(() => window.__huskis.updateSafety()));
    check('4: … serveren er urørt', virtual(db) === 0 && hers(db) === before);
    check('4: … og alt vises som før', same(await shown(page), EXPECTED), await shown(page));
    await page.context().close();
  }

  { // 5)
    const page = await start();
    await editCache(page, 's._base = null; s._baseV = 0;');
    // Anna trekker tilbake den ene mappen og notatet.
    await page.evaluate(([me, f]) => {
      const db = JSON.parse(localStorage.getItem('hk-mock-db'));
      db.memberships = db.memberships.filter((m) => m.user_id !== me || (m.group_id !== f.group2 && m.note_id !== f.note));
      localStorage.setItem('hk-mock-db', JSON.stringify(db));
    }, [ME, HERS]);
    await load(page);
    check('5: synken er i takt uten base', await inSync(page), await page.evaluate(() => window.__huskis.updateSafety()));
    const db = await server(page);
    check('5: … ingenting er slettet eller endret hos eieren', hers(db) === before && virtual(db) === 0, JSON.parse(hers(db)));
    const s = JSON.stringify(await shown(page));
    check('5: … det tilbaketrukne er borte, resten står', !s.includes(HERS.group2) && !s.includes(HERS.note)
      && s.includes(HERS.group) && s.includes(HERS.inFolder), s);
    await page.context().close();
  }

  { // 6) Det samme, men jeg laget radene en gang: de er fortsatt ikke mine å sette inn.
    const db0 = buildDB();
    const laget = [HERS.group2, HERS.folder, HERS.note];
    ['groups', 'note_folders', 'notes'].forEach((t) => db0[t].forEach((r) => { if (laget.includes(r.id)) r.owner_id = ME; }));
    const page = await start(db0);
    await editCache(page, 's._base = null; s._baseV = 0;');
    await page.evaluate((me) => {
      const db = JSON.parse(localStorage.getItem('hk-mock-db'));
      db.memberships = db.memberships.filter((m) => m.user_id !== me || m.universe_id || m.note_project_id);
      localStorage.setItem('hk-mock-db', JSON.stringify(db));
    }, ME);
    await load(page);
    check('6: mistet tilgang til noe jeg laget: synken er i takt uten base', await inSync(page), await page.evaluate(() => window.__huskis.updateSafety()));
    const satt = await page.evaluate(() => window.__satt);
    check('6: … ingenting av det forsøkes satt inn igjen', !laget.some((x) => satt.includes(x)), satt);
    const s = JSON.stringify(await shown(page));
    check('6: … og det er borte fra skjermen', !laget.some((x) => s.includes(x)), s);
    await page.context().close();
  }

  { // 7) Omrokkert uten nett og uten base. Notatet står i en notatbok jeg ikke ser.
    const db0 = buildDB();
    const skjult = id(34);
    db0.note_folders.push(Object.assign({}, db0.note_folders[0], { id: skjult, name: 'Annas egen' }));
    db0.notes.find((n) => n.id === HERS.note).folder_id = skjult;
    const før = hers(db0);
    const page = await start(db0);
    for (const medBase of [true, false]) {
      if (!medBase) await editCache(page, 's._base = null; s._baseV = 0;');
      await load(page, true);
      await page.evaluate((f) => {
        const h = window.__huskis, now = Date.now();
        const nf = h.state.noteProjects.flatMap((p) => p.folders).find((x) => x.id === f.folder);
        [h.state.universes.flatMap((u) => u.groups).find((g) => g.id === f.group), nf,
          h.state.notes.find((x) => x.id === f.note)].forEach((o) => { o.pos = 99; o.posTs = now; o.posOrg = 'x'; });
        h.save();
      }, HERS);
      if (medBase) check('7: uten nett vet enheten fortsatt hvilken notatbok notatet står i', await page.evaluate((x) =>
        window.__huskis.docFromMyState().notes.find((n) => n.id === x).folder, HERS.note) === skjult);
      await page.waitForTimeout(300);
      await load(page);
      const med = medBase ? 'med base' : 'uten base';
      check('7: omrokkert uten nett, ' + med + ': synken er i takt', await inSync(page));
      const db = await server(page);
      check('7: … og plasseringen er eierens (' + med + ')', hers(db) === før, JSON.parse(hers(db)).slice(4));
      check('7: … og alt vises (' + med + ')', same(await shown(page), EXPECTED), await shown(page));
    }
    await page.context().close();
  }

  { // 8) Et notat jeg ikke får flytte, står i en hylle som bare er en visning.
    const db0 = buildDB();
    db0.note_folders.concat(db0.notes).forEach((r) => { r.locked = true; });
    const page = await start(db0);
    const r = await page.evaluate(async (x) => {
      const h = window.__huskis, finn = () => h.state.notes.find((n) => n.id === x);
      const før = finn();
      await h.cloudCycle();
      return [før._caps.move, finn() === før, finn().project];
    }, HERS.inFolder);
    check('8: en runde uten nytt bygger ikke om siden for et låst notat i en delt notatbok',
      r[0] === false && r[1] && r[2] === '__shared_notes__', r);
    await page.context().close();
  }

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log('==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
