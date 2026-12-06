/*
  Nettlesertest for HELE KOKEBOKBIBLIOTEKET (docs/oppskrifter.md, «Hele
  biblioteket») — mot mock-backenden (?mock=1). Reglene selv bevises i
  supabase/tests/test-recipe-library.sql; her er det den klientvendte flyten:

    1. «Del alle» står i kokebokmenyens hode og åpner delingen av hele
       biblioteket, med tilbake til menyen
    2. en FELLES invitasjon: står som «Venter på svar» hos avsenderen, og i
       mottakerens innboks (kontomenyen) med Godta/Avslå
    3. «Godta» forklarer først hva et felles bibliotek betyr (eiere av alt,
       også nye kokebøker, slette hele kokebøker); avbryt gir ingenting, og
       beskjeden om at det lyktes kommer først etter serverens ja. Etter
       aksept har BEGGE hverandres kokebøker i kokebokmenyen
    4. en NY kokebok den ene lager, dukker opp hos den andre
    5. en VANLIG deling godtas fra modalen selv («Invitasjoner til deg»), og
       mottakeren får redigere, men ikke slette selve kokeboken
    6. «Avslutt» på det felles biblioteket tar bort hverandres kokebøker i
       begge retninger — og ingen oppskrift forsvinner fra eieren
    7. en GAMMEL visning: invitasjonen endres fra vanlig til felles mens
       mottakeren leser forklaringen på den gamle. Bekreftelsen avvises,
       listen hentes på nytt, og den nye må godtas med sin egen forklaring

  Kjøres på BÅDE desktop- og mobil-viewport. Til slutt, én gang: at
  mock-backenden speiler de samme rolleovergangene som SQL-testen (18 og 15/17
  i test-recipe-library.sql) — individuell rolle og bibliotekets.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/recipe-library.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH ||
  require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };

const U = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});

/* Fikstur: A eier kokeboken «Middag» (med «Tomatsuppe»), B eier «Bos kaker».
   C har ingenting. Ingen deler noe ennå. */
function buildDB() {
  const uA = 'uA', uB = 'uB', uC = 'uC';
  const KA = U(), KB = U(), R1 = U(), R2 = U();
  const base = (x) => Object.assign({
    trashed: false, archived: false, locked: false, unlocked: false,
    invite_policy: 'inherit', collapsed: false, kind: 'recipe',
    ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a',
  }, x);
  const mem = (user, on, role) => Object.assign({
    id: U(), user_id: user, universe_id: null, group_id: null,
    note_project_id: null, note_folder_id: null, note_id: null,
    role, pos: 1, created_at: 1,
  }, on);
  const empty = { v: 1, desc: '', serv: null, ing: { items: [], subs: [] }, step: { items: [], subs: [] } };
  return {
    ids: { uA, uB, uC, KA, KB, R1, R2 },
    db: {
      _rolesBackfilled: true,
      profiles: [
        { id: uA, email: 'a@x.no', display_name: 'Alice Eier', user_metadata: {} },
        { id: uB, email: 'b@x.no', display_name: 'Bo Partner', user_metadata: {} },
        { id: uC, email: 'c@x.no', display_name: 'Cato Gjest', user_metadata: {} },
      ],
      passwords: { 'a@x.no': 'x', 'b@x.no': 'x', 'c@x.no': 'x' },
      universes: [], groups: [], cards: [], items: [], ideas: [],
      note_projects: [base({ id: KA, owner_id: uA, name: 'Middag' }), base({ id: KB, owner_id: uB, name: 'Bos kaker' })],
      note_folders: [],
      notes: [
        base({ id: R1, owner_id: uA, project_id: KA, folder_id: null, title: 'Tomatsuppe', body: '', recipe: empty }),
        base({ id: R2, owner_id: uB, project_id: KB, folder_id: null, title: 'Brownies', body: '', recipe: empty }),
      ],
      memberships: [mem(uA, { note_project_id: KA }, 'owner'), mem(uB, { note_project_id: KB }, 'owner')],
      share_invites: [], tombstones: [], recipe_links: [], recipe_library_shares: [],
    },
  };
}

const SEEN_META = { onboarding: { v: 3, status: 'done' },
  tips: { drag: true, trash: true, moveList: true, dragTrash: true } };

async function seed(p, db) {
  await p.goto(BASE + '/?mock=1');
  await p.evaluate((db) => { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(db)); }, db);
}
async function loginAs(p, uid, email) {
  await p.goto(BASE + '/?mock=1');
  await p.evaluate(({ uid, email, meta }) => {
    sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email, user_metadata: meta }));
  }, { uid, email, meta: SEEN_META });
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => { const H = window.__huskis; return H && H.authUser && H.lastMy; },
    null, { timeout: 20000, polling: 200 });
  await p.evaluate(() => window.__huskis.tour.skipAll());
}
const sync = (p) => p.evaluate(() => window.__huskis.cloudCycle && window.__huskis.cloudCycle());
const settle = (p) => p.waitForFunction(() => {
  const s = document.getElementById('sync-status');
  return !s || s.dataset.state !== 'saving';
}, null, { timeout: 8000, polling: 150 }).catch(() => {});

// Kokebøkene slik kokebokmenyen viser dem (åpner menyen ved behov).
async function books(p) {
  await sync(p); await settle(p);
  await p.evaluate(() => document.getElementById('share-modal').hidden || document.getElementById('share-close').click());
  const open = await p.evaluate(() => !document.getElementById('recipes-nav-modal').hidden);
  if (!open) {
    await p.click('#recipes-crumb');
    await p.waitForSelector('#recipes-nav-board .recipe-book-card', { timeout: 8000 }).catch(() => {});
  }
  return p.evaluate(() => [...document.querySelectorAll('#recipes-nav-board .recipe-book-card .card-title')]
    .map((t) => t.textContent.trim()).sort());
}
// Lukk det som står åpent: kontomenyen, delingen og kokebokmenyen.
async function closeModals(p) {
  await p.evaluate(() => {
    ['share-close', 'recipes-nav-close', 'account-close'].forEach((id) => {
      const b = document.getElementById(id);
      const m = b && b.closest('.modal-overlay');
      if (m && !m.hidden) b.click();
    });
  });
}
// Delingen av hele biblioteket, åpnet fra kokebokmenyen.
async function openLibrary(p) {
  await closeModals(p);
  await p.click('#recipes-crumb');
  await p.waitForSelector('#recipes-library-btn', { state: 'visible' });
  await p.click('#recipes-library-btn');
  await p.waitForSelector('#share-body .share-lead', { timeout: 5000 });
}
// Svarer på bekreftelsen som står åpen, og gir teksten den viste.
async function confirmDialog(p, ok) {
  await p.waitForSelector('#confirm-modal:not([hidden]) #confirm-ok', { timeout: 5000 });
  const text = (await p.textContent('#confirm-title')) + ' | ' + (await p.textContent('#confirm-msg'));
  await p.click(ok ? '#confirm-ok' : '#confirm-cancel');
  return text;
}
const toast = (p) => p.evaluate(() => (document.getElementById('toast') || {}).textContent || '');
const libRows = (p) => p.evaluate(() => [...document.querySelectorAll('#share-body .member-row')]
  .map((r) => r.querySelector('.member-name').textContent + ' | ' + r.querySelector('.member-role').textContent));

async function run(navn, viewport, touch) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch });
  const errs = [];
  const page = async () => { const p = await ctx.newPage(); p.on('pageerror', (e) => errs.push(e.message)); return p; };
  const pA = await page();
  const { db, ids } = buildDB();
  await seed(pA, db);
  await loginAs(pA, ids.uA, 'a@x.no');
  await pA.click('#tab-recipes');

  /* 1. «Del alle» i kokebokmenyens hode → delingen av hele biblioteket. */
  await openLibrary(pA);
  const head = await pA.evaluate(() => ({
    title: document.getElementById('share-title').textContent.trim(),
    back: !document.getElementById('share-back').hidden,
    tom: (document.querySelector('#share-body .share-members') || {}).textContent || '',
  }));
  log(navn + ': «Del alle» åpner delingen av hele biblioteket, med tilbake og tom liste',
    /Del alle kokebøkene/.test(head.title) && head.back && /ikke kokebøkene dine med noen/.test(head.tom),
    JSON.stringify(head));
  await pA.click('#share-back');
  const tilbake = await pA.evaluate(() => !document.getElementById('recipes-nav-modal').hidden);
  log(navn + ': tilbake fra delingen åpner kokebokmenyen igjen', tilbake);

  /* 2. Felles invitasjon til B. */
  await pA.click('#recipes-library-btn');
  await pA.waitForSelector('#share-body .share-lead');
  await pA.fill('#share-body input[type=email]', 'b@x.no');
  await pA.selectOption('#share-body select', 'mutual');
  const hint = await pA.textContent('#share-body .share-invite-sec .share-policy-note');
  await pA.click('#share-body button[type=submit]');
  await pA.waitForFunction(() => /Venter på svar/.test(document.getElementById('share-body').textContent),
    null, { timeout: 8000 }).catch(() => {});
  const ventende = await libRows(pA);
  log(navn + ': invitasjonen står som «Venter på svar · Felles bibliotek», uten navn før svaret',
    ventende.length === 1 && /^b@x\.no \| Venter på svar · Felles bibliotek$/.test(ventende[0])
    && /hverandres kokebøker/.test(hint), JSON.stringify(ventende));

  const pB = await page();
  await loginAs(pB, ids.uB, 'b@x.no');
  await pB.click('#tab-recipes');
  await pB.click('#account-btn');
  await pB.waitForSelector('#invite-list .invite-row', { timeout: 8000 }).catch(() => {});
  const innboks = await pB.evaluate(() => [...document.querySelectorAll('#invite-list .invite-row')]
    .map((r) => r.textContent.replace(/\s+/g, ' ').trim()));
  log(navn + ': mottakeren har invitasjonen i innboksen',
    innboks.length === 1 && /Felles kokebokbibliotek/.test(innboks[0]) && /Alice Eier/.test(innboks[0]),
    JSON.stringify(innboks));

  /* 3. Aksept: først forklaringen. Avbryt gir ingenting. */
  await pB.click('#invite-list .invite-row .btn-accent');
  const forklaring = await confirmDialog(pB, false);
  await pB.waitForTimeout(300);
  const etterAvbryt = await pB.evaluate(() => document.querySelectorAll('#invite-list .invite-row').length);
  log(navn + ': «Godta» forklarer felles eierskap før noe skjer, og avbryt lar invitasjonen stå',
    /Gjøre alle kokebøkene felles med Alice Eier/.test(forklaring) && /begge eiere/.test(forklaring)
    && /også dem dere lager senere/.test(forklaring) && /slette hele kokebøker/.test(forklaring)
    && etterAvbryt === 1 && !/felles/.test(await toast(pB)), JSON.stringify({ forklaring, etterAvbryt }));
  await pB.click('#invite-list .invite-row .btn-accent');
  await confirmDialog(pB, true);
  await settle(pB);
  await pB.waitForFunction(() => /er nå felles/.test((document.getElementById('toast') || {}).textContent || ''),
    null, { timeout: 5000 }).catch(() => {});
  log(navn + ': beskjeden om at det lyktes, kommer etter serverens svar', /er nå felles/.test(await toast(pB)),
    await toast(pB));
  await closeModals(pB);
  await pB.waitForTimeout(300);
  const bøkerB = await books(pB);
  const bøkerA = await books(pA);
  log(navn + ': etter aksept har begge hverandres kokebøker',
    JSON.stringify(bøkerB) === JSON.stringify(['Bos kaker', 'Middag'])
    && JSON.stringify(bøkerA) === JSON.stringify(['Bos kaker', 'Middag']),
    'A=' + JSON.stringify(bøkerA) + ' B=' + JSON.stringify(bøkerB));

  /* 4. En ny kokebok A lager, dukker opp hos B. */
  await pA.click('#recipes-nav-board .recipes-add-book button');
  await pA.waitForTimeout(250);
  await pA.keyboard.type('Bakst');
  await pA.keyboard.press('Enter');
  await settle(pA); await sync(pA); await settle(pA);
  await closeModals(pB);
  const nyB = await books(pB);
  log(navn + ': en NY kokebok A lager, er felles med B med en gang',
    nyB.indexOf('Bakst') > -1, JSON.stringify(nyB));

  /* 5. Vanlig deling til C, godtatt fra modalen selv. */
  await openLibrary(pA);
  await pA.fill('#share-body input[type=email]', 'c@x.no');
  await pA.click('#share-body button[type=submit]');
  await settle(pA);
  const pC = await page();
  await loginAs(pC, ids.uC, 'c@x.no');
  await pC.click('#tab-recipes');
  await openLibrary(pC);
  const tilC = await libRows(pC);
  await pC.click('#share-body .member-row .btn-accent');
  const forklaringC = await confirmDialog(pC, true);
  await settle(pC);
  await pC.waitForTimeout(300);
  const etterC = await libRows(pC);
  await closeModals(pC);
  const bøkerC = await books(pC);
  const capsC = await pC.evaluate((id) => {
    const H = window.__huskis;
    const b = (H.lastMy.noteProjects || []).find((x) => x.id === id);
    return b && b.caps ? { edit: b.caps.editContent, del: b.caps.delete } : null;
  }, ids.KA);
  log(navn + ': en vanlig deling godtas fra modalen, og mottakeren får As kokebøker (ikke Bs)',
    tilC.length === 1 && /Alice Eier \| Kan redigere/.test(tilC[0])
    && etterC.some((r) => /Alice Eier \| Kan redigere/.test(r))
    && JSON.stringify(bøkerC) === JSON.stringify(['Bakst', 'Middag'])
    && /Få tilgang til alle kokebøkene til Alice Eier/.test(forklaringC),
    JSON.stringify({ tilC, etterC, bøkerC, forklaringC }));
  log(navn + ': … og kan redigere, men ikke slette selve kokeboken',
    !!capsC && capsC.edit === true && capsC.del === false, JSON.stringify(capsC));

  /* 6. B avslutter det felles biblioteket → begge retninger borte. */
  await closeModals(pB);
  await openLibrary(pB);
  const radB = await libRows(pB);
  await pB.click('#share-body .member-row .btn-ghost');
  await pB.waitForSelector('#confirm-modal:not([hidden]) #confirm-ok', { timeout: 5000 });
  const bekreft = await pB.textContent('#confirm-msg');
  await pB.click('#confirm-ok');
  await settle(pB);
  await closeModals(pB);
  const sluttB = await books(pB);
  await closeModals(pA);
  const sluttA = await books(pA);
  const r1 = await pA.evaluate((id) => {
    const db = JSON.parse(localStorage.getItem('hk-mock-db') || '{}');
    return (db.notes || []).some((n) => n.id === id);
  }, ids.R1);
  log(navn + ': «Avslutt» tar bort hverandres kokebøker i begge retninger, og ingen oppskrift slettes',
    /Alice Eier \| Felles bibliotek/.test(radB.join('\n')) && /Ingen oppskrifter slettes/.test(bekreft)
    && JSON.stringify(sluttB) === JSON.stringify(['Bos kaker'])
    && JSON.stringify(sluttA) === JSON.stringify(['Bakst', 'Middag']) && r1,
    'A=' + JSON.stringify(sluttA) + ' B=' + JSON.stringify(sluttB) + ' rader=' + JSON.stringify(radB));

  /* 7. Gammel visning: A sender B en vanlig deling. B trykker Godta og
     leser forklaringen — og mens den står åpen, gjør A delingen om til
     felles. B bekrefter det hen leste. */
  await openLibrary(pA);
  await pA.fill('#share-body input[type=email]', 'b@x.no');
  await pA.selectOption('#share-body select', 'member');
  await pA.click('#share-body button[type=submit]');
  await settle(pA);
  await closeModals(pB);
  await openLibrary(pB);
  await pB.waitForFunction(() => /Alice Eier/.test(document.getElementById('share-body').textContent),
    null, { timeout: 8000 }).catch(() => {});
  const gammel = await libRows(pB);
  await pB.click('#share-body .member-row .btn-accent');
  await pB.waitForSelector('#confirm-modal:not([hidden]) #confirm-ok', { timeout: 5000 });
  await pA.fill('#share-body input[type=email]', 'b@x.no');
  await pA.selectOption('#share-body select', 'mutual');
  await pA.click('#share-body button[type=submit]');
  await settle(pA);
  const gammelForklaring = await confirmDialog(pB, true);
  await pB.waitForFunction(() => /endret eller trukket tilbake/.test((document.getElementById('toast') || {}).textContent || ''),
    null, { timeout: 5000 }).catch(() => {});
  const avvist = await toast(pB);
  await pB.waitForFunction(() => /Felles bibliotek/.test(document.getElementById('share-body').textContent),
    null, { timeout: 8000 }).catch(() => {});
  const ny = await libRows(pB);
  const ingenTilgang = await pB.evaluate((id) =>
    !(window.__huskis.lastMy.noteProjects || []).some((x) => x.id === id), ids.KA);
  log(navn + ': bekrefter mottakeren en form som er endret i mellomtiden, avvises det, og den nye hentes',
    /Kan redigere/.test(gammel.join('\n')) && /Få tilgang til alle/.test(gammelForklaring)
    && /endret eller trukket tilbake/.test(avvist) && ny.length === 1 && /Alice Eier \| Felles bibliotek/.test(ny[0])
    && ingenTilgang, JSON.stringify({ gammel, gammelForklaring, avvist, ny, ingenTilgang }));
  await pB.click('#share-body .member-row .btn-accent');
  const nyForklaring = await confirmDialog(pB, true);
  await settle(pB);
  await closeModals(pB);
  const sluttB2 = await books(pB);
  log(navn + ': den nye godtas med sin egen forklaring, og gjelder som vist',
    /Gjøre alle kokebøkene felles/.test(nyForklaring)
    && JSON.stringify(sluttB2) === JSON.stringify(['Bakst', 'Bos kaker', 'Middag']),
    JSON.stringify({ nyForklaring, sluttB2 }));

  if (process.env.SHOT) {
    await closeModals(pA);
    await openLibrary(pA);
    await pA.screenshot({ path: process.env.SHOT + '-' + navn + '.png' });
  }
  log(navn + ': ingen sidefeil', errs.length === 0, errs.join(' | '));
  await browser.close();
}

/* Mock-backenden speiler rolleovergangene (supabase/tests/test-recipe-library.sql
   15–18): RPC-ene kalles direkte, som den innloggede, mot den samme
   mock-databasen appen bruker. */
async function mockRules() {
  const browser = await chromium.launch();
  const p = await browser.newPage();
  const { db, ids } = buildDB();
  const KAA = U();
  db.note_folders.push({ id: KAA, owner_id: ids.uA, project_id: ids.KA, name: 'Supper', kind: 'recipe',
    trashed: false, archived: false, locked: false, unlocked: false, invite_policy: 'inherit',
    collapsed: false, ts: 1, org: 'a', pos: 1, pos_ts: 1, pos_org: 'a' });
  await seed(p, db);
  const out = await p.evaluate(async ({ ids, KAA }) => {
    const who = { [ids.uA]: 'a@x.no', [ids.uB]: 'b@x.no', [ids.uC]: 'c@x.no' };
    const as = async (uid, fn, args) => {
      sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email: who[uid], user_metadata: {} }));
      const { data, error } = await window.HK_MOCK.createClient().rpc(fn, args);
      return { data, error: error ? error.message : null };
    };
    const row = (col, id, uid) => {
      const m = window.HK_MOCK._loadDB().memberships.find((x) => x[col] === id && x.user_id === uid);
      return m ? m.role + (m.library_share_id ? '+lib/' + (m.library_base_role || '-') : '') : null;
    };
    const r = {};
    // B individuell eier av KA (umerket), så felles bibliotek: kan ikke nedgraderes.
    const inv = await as(ids.uA, 'create_share_invite',
      { p_type: 'note_project', p_id: ids.KA, p_email: 'b@x.no', p_role: 'owner' });
    await as(ids.uB, 'accept_share_invite', { p_invite: inv.data.id });
    const s1 = await as(ids.uA, 'recipe_library_invite', { p_email: 'b@x.no', p_mutual: true });
    r.feilForm = (await as(ids.uB, 'recipe_library_accept', { p_share: s1.data.id, p_mutual: false })).error;
    await as(ids.uB, 'recipe_library_accept', { p_share: s1.data.id, p_mutual: true });
    r.umerket = row('note_project_id', ids.KA, ids.uB);
    r.nedgrader = (await as(ids.uA, 'set_member_role',
      { p_type: 'note_project', p_id: ids.KA, p_user: ids.uB, p_role: 'member' })).error;
    const mem = await as(ids.uA, 'get_members', { p_type: 'note_project', p_id: ids.KA });
    r.demotable = ((mem.data.members || []).find((x) => x.id === ids.uB) || {}).demotable;
    await as(ids.uA, 'recipe_library_end', { p_share: s1.data.id });
    r.etterSlutt = row('note_project_id', ids.KA, ids.uB);
    // C: individuell kapitteleier, så vanlig bibliotek; A nedgraderer kapittelet,
    // avslutter — C beholder kapittelet som medlem.
    const fi = await as(ids.uA, 'create_share_invite',
      { p_type: 'note_folder', p_id: KAA, p_email: 'c@x.no', p_role: 'owner' });
    await as(ids.uC, 'accept_share_invite', { p_invite: fi.data.id });
    const s2 = await as(ids.uA, 'recipe_library_invite', { p_email: 'c@x.no', p_mutual: false });
    await as(ids.uC, 'recipe_library_accept', { p_share: s2.data.id, p_mutual: false });
    await as(ids.uA, 'set_member_role', { p_type: 'note_folder', p_id: KAA, p_user: ids.uC, p_role: 'member' });
    r.kapittelUnder = row('note_folder_id', KAA, ids.uC);
    await as(ids.uA, 'recipe_library_end', { p_share: s2.data.id });
    r.kapittelEtter = row('note_folder_id', KAA, ids.uC);
    r.bokEtter = row('note_project_id', ids.KA, ids.uC);
    // C: individuelt MEDLEM av KA, så felles bibliotek → eier (husker medlem);
    // A går ut — avslutningen lar C stå som siste eier. (B, individuell eier
    // fra over, går ut først, så C virkelig er den siste.)
    await as(ids.uB, 'leave_share', { p_type: 'note_project', p_id: ids.KA });
    const pi = await as(ids.uA, 'create_share_invite',
      { p_type: 'note_project', p_id: ids.KA, p_email: 'c@x.no', p_role: 'member' });
    await as(ids.uC, 'accept_share_invite', { p_invite: pi.data.id });
    const s3 = await as(ids.uA, 'recipe_library_invite', { p_email: 'c@x.no', p_mutual: true });
    await as(ids.uC, 'recipe_library_accept', { p_share: s3.data.id, p_mutual: true });
    r.løftet = row('note_project_id', ids.KA, ids.uC);
    await as(ids.uA, 'leave_share', { p_type: 'note_project', p_id: ids.KA });
    await as(ids.uC, 'recipe_library_end', { p_share: s3.data.id });
    r.sisteEier = row('note_project_id', ids.KA, ids.uC);
    return r;
  }, { ids, KAA });
  log('mock: formen må stemme, og et eierskap et felles bibliotek garanterer, nedgraderes ikke — heller ikke umerket',
    /endret/.test(out.feilForm || '') && out.umerket === 'owner' && /felles kokebokbibliotek/.test(out.nedgrader || '')
    && out.demotable === false && out.etterSlutt === 'owner', JSON.stringify(out));
  log('mock: en nedgradert kapittelrolle under bibliotekstilgang står igjen etter avslutningen',
    out.kapittelUnder === 'member' && out.kapittelEtter === 'member' && out.bokEtter === null, JSON.stringify(out));
  log('mock: individuelt medlem løftes av felles bibliotek, og blir stående som siste eier',
    out.løftet === 'owner+lib/member' && out.sisteEier === 'owner', JSON.stringify(out));
  await browser.close();
}

(async () => {
  await run('desktop', { width: 1280, height: 860 }, false);
  await run('mobil', { width: 390, height: 844 }, true);
  await mockRules();
  const ok = results.filter(Boolean).length;
  console.log('==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
