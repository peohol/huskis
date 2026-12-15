/*
  Regresjonstest: PÅMINNELSER (docs/varsler.md, «Påminnelser»).

  Brukerens egne bestillinger — «minn meg på det kl. 09», «en time før
  fristen» — som serveren planlegger og leverer, og som appen viser i
  tidseditoren og speiler ut i de lokale Android-alarmene.

  Dekker:
     1. Tidsregningen mot en UAVHENGIG fasit (tests/reminder-times.json, regnet
        for hånd fra sonenes kjente forskyvninger): faste tidspunkt, frister og
        starter med og uten klokkeslett, hele døgn i veggtid over begge
        sommertidsskiftene, ikke-eksisterende og doble veggtider, andre soner,
        utsettelse, manglende anker og en dato som ikke finnes. Den samme
        fasiten kjøres mot SQL-en (supabase/tests/test-reminders.sql).
     2. Tidseditoren: forslagene følger ankrene objektet HAR (ingen «før
        fristen» uten frist; dato uten klokkeslett gir «dagen før kl. 09»), et
        forslag lagres med ett valg, og raden sier når den ringer.
     3. Påminnelsen når serveren, og serverens planlagte rad har NØYAKTIG den
        samme nøkkelen som den lokale planen — ett varsel, ikke to.
     4. En eldre klient får aldri påminnelsesradene: de står under sin egen
        nøkkel i doc-et.
     5. Avkrysning: raden sier «På pause», den lokale planen slipper den, og
        serveren avlyser forekomsten.
     6. Et fast tidspunkt uten frist, et egendefinert «2 dager før kl. 18»,
        validering av et passert tidspunkt.
     7. Fjerning: borte i editoren, gravstein på serveren.
     8. Varig lokalt: påminnelsene står i kontoens egen post; en påminnelse
        lagt inn uten nett overlever at appen lukkes, og når serveren etterpå.
     9. Mobil: seksjonen får plass i menyen uten å flyte ut sidelengs.

  Kjør:
    python3 -m http.server 8000                        # fra repo-roten, i egen terminal
    NODE_PATH=$(npm root -g) node tests/reminders.test.js
*/
const { chromium } = require('playwright');
const fasit = require('./reminder-times.json');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const results = [];
const log = (n, ok, x = '') => {
  results.push(ok);
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n +
    (x !== '' ? '  [' + (typeof x === 'string' ? x : JSON.stringify(x)) + ']' : ''));
};

const U = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});

const uid = 'uR';
const id = {};
['UA', 'GA', 'C1', 'ITID', 'IDATO', 'IUTEN'].forEach((k) => { id[k] = U(); });

// Datoene regnes ut I SIDEN, i nettleserens lokale tid (som tests/notif-plan.test.js).
async function fiksturDatoer(p) {
  return p.evaluate(() => {
    const d2 = (n) => String(n).padStart(2, '0');
    const dag = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + d2(d.getMonth() + 1) + '-' + d2(d.getDate()); };
    const om3d = Date.now() + 3 * 86400000;
    return { tid: dag(om3d) + 'T15:00', dato: dag(Date.now() + 5 * 86400000) };
  });
}

function buildDB(D) {
  const base = (x) => Object.assign({
    trashed: false, locked: false, unlocked: false, invite_policy: 'inherit',
    collapsed: false, is_cat: false, cat_id: null,
    start_at: null, due_at: null, lock_times: false,
    ts: 1, org: 'r', pos: 0, pos_ts: 1, pos_org: 'r',
  }, x);
  const item = (i, t, e) => base(Object.assign(
    { id: i, owner_id: uid, card_id: id.C1, text: t, done: false }, e || {}));
  return {
    _rolesBackfilled: true,
    profiles: [{ id: uid, email: 'r@x.no', display_name: 'Rem', user_metadata: {} }],
    passwords: { 'r@x.no': 'x' },
    universes: [base({ id: id.UA, owner_id: uid, name: 'Hjem' })],
    groups: [base({ id: id.GA, owner_id: uid, universe_id: id.UA, name: 'Gjøremål' })],
    cards: [base({ id: id.C1, owner_id: uid, group_id: id.GA, title: 'Uka', k: true, p: true, lab_ts: 0, lab_org: '' })],
    items: [
      item(id.ITID, 'Ringe tannlegen', { due_at: D.tid }),
      item(id.IDATO, 'Levere skjema', { pos: 1, due_at: D.dato }),
      item(id.IUTEN, 'Vanne blomstene', { pos: 2 }),
    ],
    memberships: [{ id: U(), user_id: uid, universe_id: id.UA, group_id: null, role: 'owner', pos: 0, created_at: 1 }],
    share_invites: [], tombstones: [], notifications: [], notification_prefs: [],
    push_subscriptions: [], push_deliveries: [], reminders: [],
  };
}

async function seed(p, db) {
  await p.evaluate(({ db, uid }) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify({
      id: uid, email: 'r@x.no',
      user_metadata: { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } },
    }));
  }, { db, uid });
  await p.goto(BASE + '/?mock=1');
  await ready(p);
}
async function ready(p) {
  await p.waitForFunction(() => {
    const H = window.__huskis;
    return H && H.authUser && H.lastMy && H.state.universes.length > 0;
  }, null, { timeout: 15000, polling: 200 });
}
// Til køen er tom og en runde har vært hos serveren og tilbake.
async function settle(p) {
  await p.waitForFunction(() => {
    const el = document.getElementById('sync-status');
    return !el || el.dataset.state !== 'saving';
  }, null, { timeout: 8000, polling: 100 }).catch(() => {});
  await p.evaluate(() => window.__huskis.cloudCycle());
  await p.waitForTimeout(400);
}
const mockDb = (p) => p.evaluate(() => window.HK_MOCK._loadDB());

async function openTimePlan(p, itemId) {
  await p.locator('.item[data-id="' + itemId + '"] > .obj-menu-btn').first().click();
  await p.locator('#obj-menu-panel .obj-menu-toggle', { hasText: 'Tidsplan' }).click();
  await p.locator('#obj-menu-panel .remind-section').waitFor();
}
const pickerLabels = (p) => p.locator('#obj-menu-panel .remind-picker option')
  .evaluateAll((os) => os.map((o) => o.textContent));
const rows = (p) => p.locator('#obj-menu-panel .remind-row').evaluateAll((ls) => ls.map((l) => ({
  desc: l.querySelector('.remind-desc').textContent, when: l.querySelector('.remind-when').textContent,
})));

async function run() {
  const browser = await chromium.launch();

  /* ---------- 1) Fasiten, én kontekst per sone ---------- */
  const soner = [...new Set(fasit.cases.map((c) => c.tz))];
  for (const tz of soner) {
    const ctx = await browser.newContext({ timezoneId: tz });
    const p = await ctx.newPage();
    await p.goto(BASE + '/?mock=1');
    await p.waitForFunction(() => window.__huskis && window.__huskis.reminderInstant, null, { timeout: 15000 });
    const svar = await p.evaluate((cases) => cases.map((c) => {
      const ms = window.__huskis.reminderInstant({ anchor: c.anchor, at: c.anchor === 'at' ? c.value : null,
        offsetMin: c.offset, clock: c.clock, snoozeMs: c.snooze }, c.value);
      return ms == null ? null : new Date(ms).toISOString();
    }), fasit.cases.filter((c) => c.tz === tz));
    fasit.cases.filter((c) => c.tz === tz).forEach((c, i) => {
      log('1 [' + tz + ']: ' + c.why, svar[i] === c.want, 'fikk ' + svar[i] + ', fasit ' + c.want);
    });
    await ctx.close();
  }

  /* ---------- 2–8) Hele veien, mot mock-backenden ---------- */
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 },
    timezoneId: 'Europe/Oslo', locale: 'nb-NO' });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(BASE + '/?mock=1');
  const D = await fiksturDatoer(p);
  await seed(p, buildDB(D));

  // 2) Forslagene følger ankrene objektet har.
  await openTimePlan(p, id.ITID);
  let labels = await pickerLabels(p);
  log('2a: frist med klokkeslett → relative forslag før fristen',
    labels.includes('1 time før fristen') && labels.includes('15 minutter før fristen') &&
    labels.includes('Når fristen går ut'), labels);
  log('2b: ingen starttid → ingen forslag før starten',
    !labels.some((l) => /starten|begynner/i.test(l)), labels);
  log('2c: «Velg dato og klokkeslett» og «Egendefinert» finnes alltid når det er et anker',
    labels.includes('Velg dato og klokkeslett …') && labels.includes('Egendefinert …'), labels);
  await p.selectOption('#obj-menu-panel .remind-picker', { label: '1 time før fristen' });
  let R = await rows(p);
  log('2d: ett valg lagrer påminnelsen, og raden sier når den ringer',
    R.length === 1 && R[0].desc === '1 time før fristen' && /^Varsler .* kl\. 14:00$/.test(R[0].when), R);
  await settle(p);

  // 3) Serveren har den, og planen bærer serverens nøkkel.
  let mdb = await mockDb(p);
  const rem1 = (mdb.reminders || []).find((r) => r.obj_id === id.ITID && !r.deleted_at);
  log('3a: påminnelsen ligger på serveren, som brukerens egen',
    !!rem1 && rem1.user_id === uid && rem1.anchor === 'due' && rem1.offset_min === 60, rem1);
  const lok = await p.evaluate((oid) => window.__huskis.planReminders(Date.now()).filter((r) => r.obj_id === oid), id.ITID);
  log('3b: den lokale planen (Android) har forekomsten', lok.length === 1 && lok[0].type === 'remindDue', lok);
  // Et fast tidspunkt ti minutter fram, så serveren planlegger det innenfor horisonten sin.
  const om10 = await p.evaluate(() => {
    const d = new Date(Date.now() + 10 * 60000); const d2 = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + d2(d.getMonth() + 1) + '-' + d2(d.getDate()) + 'T' + d2(d.getHours()) + ':' + d2(d.getMinutes());
  });
  await p.evaluate(({ oid, at }) => window.__huskis.reminderSave({ objType: 'item', objId: oid, anchor: 'at', at: at }),
    { oid: id.IUTEN, at: om10 });
  await settle(p);
  await settle(p);
  const nøkler = await p.evaluate((oid) => ({
    lokal: window.__huskis.planReminders(Date.now()).filter((r) => r.obj_id === oid).map((r) => r.key),
    server: (window.__huskis.lastMy.remind_notifications || []).filter((r) => r.objId === oid).map((r) => r.key),
  }), id.IUTEN);
  log('3c: serverens planlagte rad og den lokale alarmen har SAMME nøkkel (ett varsel, ikke to)',
    nøkler.lokal.length === 1 && nøkler.server.length === 1 && nøkler.lokal[0] === nøkler.server[0], nøkler);
  const usynlig = await p.evaluate(() => !document.querySelector('#notif-badge') ||
    document.querySelector('#notif-badge').hidden);
  log('3d: en planlagt forekomst er usynlig til den forfaller (ingen ulest-badge)', usynlig);

  // 4) En eldre klient ser aldri påminnelsesradene.
  const gammel = await p.evaluate(() => (window.__huskis.lastMy.notifications || [])
    .filter((r) => /^remind/.test(r.type)).length);
  log('4: doc-ets `notifications` (det en eldre klient leser) har ingen påminnelsesrader', gammel === 0, gammel);

  // 5) Avkrysning: pause, ut av planen, avlyst på serveren.
  await p.keyboard.press('Escape');
  await p.locator('.item[data-id="' + id.IUTEN + '"] .item-check, .item[data-id="' + id.IUTEN + '"] input[type=checkbox]').first().click();
  await settle(p);
  await settle(p);
  const etter = await p.evaluate((oid) => ({
    lokal: window.__huskis.planReminders(Date.now()).filter((r) => r.obj_id === oid).length,
    server: (window.__huskis.lastMy.remind_notifications || []).filter((r) => r.objId === oid).length,
    eval: window.__huskis.reminderList().filter((r) => r.objId === oid).map((r) => window.__huskis.reminderEval(r).reason),
  }), id.IUTEN);
  log('5a: avkrysset → ikke lenger i den lokale planen', etter.lokal === 0, etter);
  log('5b: … og serveren har avlyst forekomsten', etter.server === 0, etter);
  log('5c: … og påminnelsen sier hvorfor (inactive)', etter.eval.join() === 'inactive', etter);
  await openTimePlan(p, id.IUTEN);
  R = await rows(p);
  log('5d: raden i editoren sier «På pause»', R.length === 1 && R[0].when === 'På pause – alt her er gjort', R);
  labels = await pickerLabels(p);
  log('6a: uten frist og start: bare et fast tidspunkt (ingen kunstig frist trengs)',
    labels.includes('Velg dato og klokkeslett …') && !labels.includes('Egendefinert …') &&
    !labels.some((l) => /før/.test(l)), labels);
  await p.keyboard.press('Escape');

  // 6) Dato uten klokkeslett: forslag med klokkeslett, og egendefinert med validering.
  await openTimePlan(p, id.IDATO);
  labels = await pickerLabels(p);
  log('6b: frist uten klokkeslett → «dagen før kl. 09» i stedet for «1 time før»',
    labels.includes('Dagen før fristen kl. 09:00') && labels.includes('Fristdagen kl. 09:00') &&
    !labels.includes('1 time før fristen'), labels);
  await p.selectOption('#obj-menu-panel .remind-picker', { label: 'Egendefinert …' });
  await p.fill('#obj-menu-panel .remind-amount', '2');
  await p.selectOption('#obj-menu-panel .remind-unit', { label: 'dager' });
  await p.fill('#obj-menu-panel .remind-day-clock input', '18:00');
  await p.click('#obj-menu-panel .remind-form .btn-accent');
  R = await rows(p);
  log('6c: egendefinert «2 dager før fristen, kl. 18:00»',
    R.length === 1 && R[0].desc === '2 dager før fristen, kl. 18:00' && / kl\. 18:00$/.test(R[0].when), R);
  await p.selectOption('#obj-menu-panel .remind-picker', { label: 'Velg dato og klokkeslett …' });
  await p.fill('#obj-menu-panel .remind-form .time-date', '2020-01-01');
  await p.click('#obj-menu-panel .remind-form .btn-accent');
  const feil = await p.locator('#obj-menu-panel .remind-section > .time-note:not(.remind-hint)').textContent();
  log('6d: et passert tidspunkt avvises med en forklaring, og ingenting lagres',
    /fram i tid/.test(feil) && (await rows(p)).length === 1, feil);
  await p.click('#obj-menu-panel .remind-form .btn-ghost');
  const hint = await p.locator('#obj-menu-panel .remind-hint').isVisible();
  log('6e: uten en enhet med varsler sier seksjonen ærlig at de bare kommer mens appen er åpen', hint);

  // 7) Fjerning.
  await p.click('#obj-menu-panel .remind-remove');
  R = await rows(p);
  log('7a: fjernet i editoren', R.length === 0, R);
  await p.keyboard.press('Escape');
  await settle(p);
  mdb = await mockDb(p);
  const borte = (mdb.reminders || []).filter((r) => r.obj_id === id.IDATO);
  log('7b: … og gravstein på serveren (ikke gjenopplivet)', borte.length === 1 && !!borte[0].deleted_at, borte);

  // 8) Varig lokalt: i kontoens egen post, og tilbake etter omlasting.
  const post = await p.evaluate((u) => JSON.parse(localStorage.getItem('hk-reminders:' + u) || 'null'), uid);
  log('8a: påminnelsene står i kontoens egen post på enheten',
    !!post && post.server.some((r) => r.objId === id.ITID), post && post.server.length);
  // Uten nett: endringen ligger i posten, ikke på serveren …
  await p.evaluate(() => window.HK_MOCK.setOffline(true));
  await p.evaluate((oid) => window.__huskis.reminderSave({ objType: 'item', objId: oid, anchor: 'due',
    offsetMin: 15 }), id.ITID);
  // Fraværsbevis: køen får prøve (og feile) før vi ser etter at ingenting nådde serveren.
  await p.waitForTimeout(800);
  mdb = await mockDb(p);
  const venter = await p.evaluate((u) => JSON.parse(localStorage.getItem('hk-reminders:' + u)).pending.length, uid);
  log('8b: uten nett: påminnelsen venter i posten, serveren har den ikke ennå',
    venter === 1 && (mdb.reminders || []).filter((r) => r.obj_id === id.ITID && !r.deleted_at).length === 1,
    { venter: venter });
  // … og overlever at appen lukkes (omlastingen er på nett igjen).
  await p.reload();
  await ready(p);
  await openTimePlan(p, id.ITID);
  R = await rows(p);
  log('8c: etter omlasting står begge påminnelsene der, også den som ikke var sendt',
    R.length === 2 && R.some((r) => r.desc === '15 minutter før fristen') &&
    R.some((r) => r.desc === '1 time før fristen'), R);
  await p.keyboard.press('Escape');
  await p.waitForFunction((oid) => window.HK_MOCK._loadDB().reminders
    .filter((r) => r.obj_id === oid && !r.deleted_at).length === 2, id.ITID, { timeout: 10000 }).catch(() => {});
  mdb = await mockDb(p);
  log('8d: … og den når serveren når nettet er tilbake',
    (mdb.reminders || []).filter((r) => r.obj_id === id.ITID && !r.deleted_at).length === 2);
  log('ingen sidefeil', errs.length === 0, errs);
  await ctx.close();

  /* ---------- 9) Mobil ---------- */
  const mctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true,
    timezoneId: 'Europe/Oslo', locale: 'nb-NO' });
  const m = await mctx.newPage();
  await m.goto(BASE + '/?mock=1');
  await seed(m, buildDB(await fiksturDatoer(m)));
  await openTimePlan(m, id.ITID);
  await m.selectOption('#obj-menu-panel .remind-picker', { label: '15 minutter før fristen' });
  await m.selectOption('#obj-menu-panel .remind-picker', { label: 'Egendefinert …' });
  const flyt = await m.evaluate(() => {
    const panel = document.getElementById('obj-menu-panel');
    const pr = panel.getBoundingClientRect();
    const ut = [...panel.querySelectorAll('.remind-section *')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width && (r.right > pr.right + 0.5 || r.left < pr.left - 0.5);
    }).map((el) => el.className);
    return { ut: ut, sidelengs: document.documentElement.scrollWidth > window.innerWidth };
  });
  log('9: på mobil holder seksjonen og skjemaet seg innenfor menyen', !flyt.ut.length && !flyt.sidelengs, flyt);
  await mctx.close();

  await browser.close();
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
}
run().catch((e) => { console.error(e); process.exit(1); });
