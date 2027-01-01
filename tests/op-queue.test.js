/*
  Nettlesertest for OPERASJONSKØEN over en omstart og for utloggings-
  bekreftelsen (mot mock-backend, ?mock=1). docs/accounts.md,
  «Bakgrunns-operasjonskøen».

  Verifiserer:
    1. Lås, invitasjon og mappeflytting gjort UTEN NETT og etterfulgt av en
       omlasting, blir utført når nettet er der igjen — i rekkefølge, én gang.
    2. Regresjon: «Forlat» uten nett + omlasting sletter ALDRI innholdet for de
       andre eierne. Tilgangen min blir borte, radene deres står.
    3. Det som ikke lot seg gjøre etter omstarten, meldes tydelig, og for en
       gammel operasjon (over fristen) også uten at den kjøres.
    4. Operasjonene overlever en utlogging, tilhører kontoen sin og kjøres ikke
       under en annen.
    5. To faner: en levende fanes operasjoner kjøres ikke av naboen; en lukket
       fanes operasjoner overtas.
    6. Å være uten nett lenge ruller ikke tilbake en operasjon på et nytt objekt.
    8. Direkte kontobytte: den forriges operasjoner og en pull som er i lufta,
       følger ikke med til den nye kontoen.
    7. «Logg ut» sier fra når noe venter, og bare da.
    9. … og sier at det går tapt når en kø bare ligger i minnet; operasjonen
       legges på enheten så snart det er plass.
   10. Logger en fane ut uten å lukkes, tar en annen fane på kontoen over det
       som ventet — men aldri et kall som ennå er ute.
   11. «Forlat» før neste pull (basen i minnet er tom) og uten plass til
       operasjonen: en omlasting sletter fortsatt ingenting for eierne.
   12. En eldre operasjon fra en annen fane slår ikke et nyere valg — ventende
       eller utført, etter en omlasting, og uansett hvilken fane som valgte.
   13. Fanene deler innlogging: er økten byttet, utføres ikke den forriges
       operasjon som den nye. Byttes kontoen midt i en overtakelse, tas ingenting opp.
   15. Det samme for medlem, rolle, invitasjon, offentlig lenke, hele biblioteket
       og svar på en invitasjon: et eldre valg gir ikke tilbake en tilgang som er
       tatt bort, og tar ikke bort en som er gitt på nytt. Rekkefølgen «ta bort,
       gi på nytt» beholdes. Gjelder også med klokken stilt og uten plass på enheten.
   14. Et kall serveren kan ha fått før omstarten, meldes som ubekreftet.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/op-queue.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH || require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  if (cond) { passed++; console.log('PASS —', name); return; }
  failed++;
  console.log('FAIL —', name, evidence === undefined ? '' : '→ ' + JSON.stringify(evidence));
}
const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const ME = id(1), KARI = id(2);
const [U1, U2, UK, G1, GK, L1, LK, I1, IK] = [11, 12, 13, 21, 23, 31, 33, 41, 43].map(id);

function buildDB() {
  const base = (extra) => Object.assign({ trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' }, extra);
  const person = (pid, email) => ({ id: pid, email, display_name: email.split('@')[0],
    user_metadata: { onboarding: { v: 99, status: 'done' } } });
  const member = (user_id, universe_id, role) => ({ id: id(900 + Number(universe_id.slice(-2)) * 2 + (user_id === ME ? 1 : 0)),
    user_id, role, universe_id, group_id: null, pos: 0 });
  return {
    profiles: [person(ME, 'me@x.no'), person(KARI, 'kari@x.no')],
    universes: [base({ id: U1, owner_id: ME, name: 'Hjemme' }), base({ id: U2, owner_id: ME, name: 'Jobb', pos: 1 }),
      base({ id: UK, owner_id: KARI, name: 'Felles', pos: 2 })],
    groups: [base({ id: G1, owner_id: ME, universe_id: U1, name: 'Mat' }),
      base({ id: GK, owner_id: KARI, universe_id: UK, name: 'Karis mappe' })],
    cards: [base({ id: L1, owner_id: ME, group_id: G1, title: 'Handle', k: true, p: true, lab_ts: 0, lab_org: '' }),
      base({ id: LK, owner_id: KARI, group_id: GK, title: 'Karis liste', k: true, p: true, lab_ts: 0, lab_org: '' })],
    items: [base({ id: I1, owner_id: ME, card_id: L1, text: 'Melk' }),
      base({ id: IK, owner_id: KARI, card_id: LK, text: 'Karis punkt' })],
    memberships: [member(ME, U1, 'owner'), member(ME, U2, 'owner'), member(KARI, UK, 'owner'), member(ME, UK, 'owner')],
    share_invites: [], tombstones: [],
  };
}

const inn = (p, uid, email) => p.evaluate(({ uid, email }) => {
  sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email,
    user_metadata: { onboarding: { v: 99, status: 'done' } } }));
}, { uid, email });
const klar = (p) => p.waitForFunction(() => window.__huskis && __huskis.authUser && __huskis.lastMy, null, { polling: 50, timeout: 15000 });
// Fiksturen legges fra en side uten appen: den gamle siden ser økten sin forsvinne
// fra databasen og logger ut — av og til oppå den nye innloggingen.
async function start(p, utvid) {
  await p.goto(BASE + '/config.js');
  await p.evaluate((db) => { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(db)); }, utvid ? utvid(buildDB()) : buildDB());
  await inn(p, ME, 'me@x.no');
  await p.goto(BASE + '/?mock=1');
  await klar(p);
  await p.evaluate(() => __huskis.tour && __huskis.tour.skipAll());
  await p.waitForFunction(() => __huskis.syncStatus.snapshot().state === 'saved', null, { polling: 50, timeout: 10000 });
}
const db = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')));
const uten = (p) => p.evaluate(() => HK_MOCK.setOffline(true));
async function omlast(p) { await p.reload(); await klar(p); }
// Vent til køen er tom og alt er lagret.
const ro = (p) => p.waitForFunction(() => __huskis.syncStatus.snapshot().state === 'saved', null, { polling: 100, timeout: 15000 })
  .then(() => p.evaluate(() => __huskis.cloudCycle()));
const poster = (p, uid) => p.evaluate((uid) => Object.keys(localStorage).filter((k) => k.startsWith('hk-ops:' + uid)).length, uid);
const melding = (p) => p.evaluate(() => (document.getElementById('confirm-modal').hidden ? null
  : document.getElementById('confirm-msg').textContent));

async function kjor() {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1200, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  let d;

  /* 1 */
  await start(p); await uten(p);
  await p.evaluate(({ U1, U2, G1 }) => {
    const H = window.__huskis;
    const u = H.state.universes.find((x) => x.id === U1);
    H.shareOp('invite', { type: 'universe', id: U1, email: 'kari@x.no', role: 'member' });
    H.toggleObjLock('universe', U1, u, false);
    H.toggleObjLock('universe', U1, u, false);
    H.toggleObjLock('universe', U1, u, false);
    const g = u.groups.find((x) => x.id === G1);
    u.groups.splice(u.groups.indexOf(g), 1);
    const to = H.state.universes.find((x) => x.id === U2);
    g.uni = U2; g._parent = to; to.groups.push(g);
    H.commitGroupMove(g, U1, U2, null, 1);
    H.render(); H.save();
  }, { U1, U2, G1 });
  await p.waitForTimeout(300);
  check('1: tre operasjoner (låsen slått sammen) ligger på enheten', await poster(p, ME) === 3, await poster(p, ME));
  await omlast(p); await ro(p);
  d = await db(p);
  check('1: låsen er utført med sluttilstanden', d.universes.find((u) => u.id === U1).locked === true);
  check('1: invitasjonen er sendt, én gang', d.share_invites.length === 1 && d.share_invites[0].invitee_email === 'kari@x.no', d.share_invites);
  check('1: mappen er flyttet', d.groups.find((g) => g.id === G1).universe_id === U2);
  check('1: … også i visningen', await p.evaluate(({ U2, G1 }) => __huskis.state.universes.find((u) => u.id === U2).groups.some((g) => g.id === G1), { U2, G1 }));
  check('1: ingenting ligger igjen, og ingen feilmelding', await poster(p, ME) === 0 && await melding(p) === null, await melding(p));

  /* 2 */
  await start(p); await uten(p);
  await p.evaluate((UK) => {
    __huskis.removeSharedLocally(UK); __huskis.cloudLeave('universe', UK);
    __huskis.render(); __huskis.save();
  }, UK);
  await p.waitForTimeout(300);
  await omlast(p); await ro(p); await ro(p);
  d = await db(p);
  check('2: eierens område, mappe, liste og punkt står', d.universes.some((u) => u.id === UK) && d.groups.some((g) => g.id === GK)
    && d.cards.some((c) => c.id === LK) && d.items.some((i) => i.id === IK),
  [d.universes.length, d.groups.length, d.cards.length, d.items.length]);
  check('2: jeg har forlatt det', !d.memberships.some((m) => m.user_id === ME && m.universe_id === UK));
  check('2: og det er ikke i visningen', await p.evaluate((UK) => !__huskis.state.universes.some((u) => u.id === UK), UK));

  /* 3 */
  await start(p); await uten(p);
  await p.evaluate(({ U1, UK }) => {
    const H = window.__huskis;
    H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false);
    H.toggleObjLock('universe', UK, H.state.universes.find((x) => x.id === UK), false);
  }, { U1, UK });
  await p.evaluate(({ ME, UK, U1 }) => {
    const db = JSON.parse(localStorage.getItem('hk-mock-db'));
    db.memberships = db.memberships.filter((m) => !(m.user_id === ME && m.universe_id === UK));
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    Object.keys(localStorage).filter((k) => k.startsWith('hk-ops:')).forEach((k) => {
      const e = JSON.parse(localStorage.getItem(k));
      if (e.args.id === U1) { e.at -= 30 * 864e5; localStorage.setItem(k, JSON.stringify(e)); }
    });
    Object.keys(localStorage).filter((k) => k.startsWith('hk-ops-last:') && k.endsWith(U1))
      .forEach((k) => { const c = JSON.parse(localStorage.getItem(k)); Object.values(c).forEach((x) => { x.made.at -= 30 * 864e5; }); localStorage.setItem(k, JSON.stringify(c)); });
  }, { ME, UK, U1 });
  await p.reload(); await klar(p);
  await p.waitForFunction(() => !document.getElementById('confirm-modal').hidden, null, { polling: 100, timeout: 10000 });
  let m = await melding(p);
  check('3: den gamle operasjonen meldes og kjøres ikke', /Hjemme/.test(m) && !(await db(p)).universes.find((u) => u.id === U1).locked, m);
  check('3: meldingen har bare én knapp', await p.locator('#confirm-modal button:visible').count() === 1);
  await p.click('#confirm-ok');
  await p.evaluate(() => __huskis.opQueue.waitLimit(2));
  await p.waitForFunction(() => /Felles/.test(document.getElementById('confirm-msg').textContent)
    && !document.getElementById('confirm-modal').hidden, null, { polling: 100, timeout: 10000 }).catch(() => {});
  m = await melding(p);
  check('3: det serveren ikke lenger lar meg gjøre, meldes også', /Felles/.test(m), m);
  await p.click('#confirm-ok');
  check('3: ingenting ligger igjen', await poster(p, ME) === 0);
  check('3: knappene er tilbake i neste bekreftelse', await p.evaluate(async () => {
    const s = __huskis.askConfirm({ title: 'x' }); const v = !document.getElementById('confirm-cancel').hidden;
    document.getElementById('confirm-cancel').click(); await s; return v;
  }));

  /* 4 */
  await start(p); await uten(p);
  await p.evaluate((U1) => { const H = window.__huskis; H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false); }, U1);
  await p.evaluate(() => __huskis.logout());
  check('4: operasjonen ligger på enheten etter utlogging', await poster(p, ME) === 1);
  await inn(p, KARI, 'kari@x.no'); await omlast(p); await ro(p);
  check('4: en annen konto kjører den ikke', !(await db(p)).universes.find((u) => u.id === U1).locked && await poster(p, ME) === 1);
  await inn(p, ME, 'me@x.no'); await omlast(p); await ro(p);
  check('4: … men den utføres når kontoen er tilbake', (await db(p)).universes.find((u) => u.id === U1).locked === true && await poster(p, ME) === 0);

  /* 5 */
  await start(p);
  const q = await ctx.newPage();
  q.on('pageerror', (e) => errs.push('q: ' + e.message));
  await q.goto(BASE + '/?mock=1'); await inn(q, ME, 'me@x.no'); await omlast(q);
  await uten(q);
  await q.evaluate((U1) => { const H = window.__huskis; H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false); }, U1);
  await p.evaluate(async () => { await __huskis.cloudCycle(); await __huskis.cloudCycle(); });
  await p.waitForTimeout(500);
  check('5: en levende fanes operasjon får stå', !(await db(p)).universes.find((u) => u.id === U1).locked && await poster(p, ME) === 1);
  await q.close();
  await p.waitForTimeout(300);
  await p.evaluate(async () => { await __huskis.cloudCycle(); });
  await ro(p);
  check('5: en lukket fanes operasjon overtas', (await db(p)).universes.find((u) => u.id === U1).locked === true && await poster(p, ME) === 0);

  /* 6 */
  await start(p);
  await uten(p);
  await p.waitForFunction(() => { __huskis.cloudCycle(); return __huskis.syncStatus.snapshot().offline; }, null, { polling: 300 });
  await p.evaluate(() => {
    const H = window.__huskis;
    const u = H.addUniverse ? H.addUniverse() : null;
    window.__ny = (u || H.state.universes[H.state.universes.length - 1]).id;
    H.opQueue.waitLimit(3);
    H.shareOp('invite', { type: 'universe', id: window.__ny, email: 'kari@x.no', role: 'member' });
  });
  await p.waitForTimeout(2500);
  check('6: venter fortsatt etter fristen, for nettet er borte', await poster(p, ME) === 1);
  await p.evaluate(() => { HK_MOCK.setOffline(false); window.dispatchEvent(new Event('online')); });
  await ro(p);
  check('6: invitasjonen til det nye området er sendt', await p.evaluate(() =>
    JSON.parse(localStorage.getItem('hk-mock-db')).share_invites.some((i) => i.universe_id === window.__ny)));

  /* 7 */
  await start(p);
  const utTekst = async () => { await p.evaluate(() => document.getElementById('logout-btn').click()); await p.waitForTimeout(100); return melding(p); };
  m = await utTekst();
  check('7: alt lagret — ingen advarsel', /beholdes på kontoen/.test(m), m);
  await p.click('#confirm-cancel');
  await uten(p);
  await p.evaluate((L1) => { const H = window.__huskis; const c = H.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards).find((x) => x.id === L1); c.title = 'Endret'; H.stampContent(c); H.save(); }, L1);
  m = await utTekst();
  check('7: noe venter — det sies fra', /ikke lagret på kontoen/.test(m) && /denne enheten/.test(m), m);
  check('7: «Logg ut likevel»', await p.textContent('#confirm-ok') === 'Logg ut likevel');
  await p.click('#confirm-cancel');
  check('7: avbryt beholder innloggingen', await p.evaluate(() => !!__huskis.authUser));
  await p.evaluate(() => { HK_MOCK.setOffline(false); });
  await ro(p);
  m = await utTekst();
  check('7: … og ikke lenger når det er lagret', /beholdes på kontoen/.test(m), m);

  /* 9: hver kø for seg. Lagringen er full for akkurat denne nøkkelen. */
  const full = (prefiks, side = p) => side.evaluate((prefiks) => {
    const ekte = Storage.prototype.setItem;
    window.__plass = () => { Storage.prototype.setItem = ekte; };
    Storage.prototype.setItem = function (k, v) {
      if (k.startsWith(prefiks)) throw new DOMException('full', 'QuotaExceededError');
      return ekte.call(this, k, v);
    };
  }, prefiks);
  await start(p); await uten(p); await full('hk-ops:');
  await p.evaluate((U1) => __huskis.shareOp('invite', { type: 'universe', id: U1, email: 'kari@x.no', role: 'member' }), U1);
  m = await utTekst();
  check('9: en operasjon uten plass på enheten — «går tapt», ikke «blir liggende»', /heller ikke på denne enheten/.test(m), m);
  await p.click('#confirm-cancel');
  await p.evaluate(() => window.__plass());
  m = await utTekst();
  check('9: … og når det er plass igjen, legges den på enheten', /blir det liggende på denne enheten/.test(m) && await poster(p, ME) === 1, m);
  await p.click('#confirm-cancel');

  await start(p); await uten(p); await full('hk-ops:');
  await p.evaluate((U1) => __huskis.shareOp('invite', { type: 'universe', id: U1, email: 'kari@x.no', role: 'member' }), U1);
  await p.evaluate(() => window.__plass());
  await p.evaluate(() => __huskis.cloudCycle());
  check('9: … og det prøves igjen hver synk-runde', await poster(p, ME) === 1);

  const endre = () => p.evaluate((L1) => { const H = window.__huskis; const c = H.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards).find((x) => x.id === L1); c.title = 'Endret'; H.stampContent(c); H.save(); }, L1);
  await start(p); await uten(p); await full('mine-lister-v1:');
  await endre();
  m = await utTekst();
  check('9: full buffer, og «Logg ut» før skrivingen er prøvd — «går tapt»', /heller ikke på denne enheten/.test(m), m);
  await p.click('#confirm-cancel');
  await p.evaluate(() => window.__plass());
  m = await utTekst();
  check('9: … og «blir liggende» når det er blitt plass', /blir det liggende på denne enheten/.test(m), m);
  await p.click('#confirm-cancel');

  await start(p); await uten(p); await full('');
  await endre();
  await p.evaluate((U1) => __huskis.shareOp('invite', { type: 'universe', id: U1, email: 'kari@x.no', role: 'member' }), U1);
  await p.waitForTimeout(300);
  await p.evaluate(() => window.__plass());
  m = await utTekst();
  check('9: begge køene prøves på nytt', /blir det liggende på denne enheten/.test(m) && await poster(p, ME) === 1, m);
  await p.click('#confirm-cancel');

  /* 11 */
  await start(p);
  await p.evaluate(({ U1, U2, G1 }) => {
    const H = window.__huskis;
    HK_MOCK.holdRpc('get_my_doc'); // pullen etter flyttingen kommer aldri fram
    const u = H.state.universes.find((x) => x.id === U1), to = H.state.universes.find((x) => x.id === U2);
    const g = u.groups.find((x) => x.id === G1);
    u.groups.splice(u.groups.indexOf(g), 1);
    g.uni = U2; g._parent = to; to.groups.push(g);
    H.commitGroupMove(g, U1, U2, null, 1);
    H.render(); H.save();
  }, { U1, U2, G1 });
  await p.waitForFunction(() => !__huskis.opQueue.busy());
  await p.waitForTimeout(300);
  await uten(p); await full('hk-ops:');
  await p.evaluate((UK) => {
    __huskis.removeSharedLocally(UK); __huskis.cloudLeave('universe', UK);
    __huskis.render(); __huskis.save();
  }, UK);
  await p.waitForTimeout(300);
  const utenfor = await p.evaluate(({ ME, UK }) => !JSON.parse(localStorage.getItem('mine-lister-v1:' + ME)).universes.some((u) => u.id === UK), { ME, UK });
  const poster11 = await poster(p, ME);
  await omlast(p); await ro(p); await ro(p);
  d = await db(p);
  check('11: eierens område, mappe, liste og punkt står', utenfor && poster11 === 0 && d.universes.some((u) => u.id === UK)
    && d.groups.some((g) => g.id === GK) && d.cards.some((c) => c.id === LK) && d.items.some((i) => i.id === IK),
  [utenfor, poster11, d.universes.length, d.groups.length, d.cards.length, d.items.length]);

  /* 12: fanen `q` velger «tillat» uten nett. Etterpå velges «ikke tillat», på
     ulike måter. Det siste skal stå, og ikke gi videre tilgang enn valgt. */
  const nyFane = async () => {
    const r = await ctx.newPage();
    r.on('pageerror', (e) => errs.push('r: ' + e.message));
    await r.goto(BASE + '/?mock=1'); await inn(r, ME, 'me@x.no'); await omlast(r);
    return r;
  };
  const nett = (side) => side.evaluate(() => { HK_MOCK.setOffline(false); window.dispatchEvent(new Event('online')); });
  const velg = (side, want) => side.evaluate(({ U1, want }) => { __huskis.shareOp('policy', { type: 'universe', id: U1, want }); }, { U1, want });
  for (const måte of ['venter i fanen', 'er utført i fanen', 'er utført, og fanen lastes på nytt',
    'er utført i en tredje fane, som lukkes', 'er utført mens den eldre fanen lever']) {
    await start(p);
    const q = await nyFane();
    await uten(q); await velg(q, 'allow');
    await q.waitForTimeout(20);
    if (/venter/.test(måte)) { await uten(p); await velg(p, 'deny'); }
    else {
      const velger = /tredje/.test(måte) ? await nyFane() : p;
      await velg(velger, 'deny'); await ro(velger);
      if (velger !== p) await velger.close();
    }
    if (/på nytt/.test(måte)) await omlast(p);
    if (/lever/.test(måte)) { await nett(q); await ro(q); }
    await q.close();
    await p.waitForTimeout(300);
    await p.evaluate(() => __huskis.cloudCycle());
    await nett(p);
    await ro(p); await ro(p);
    d = await db(p);
    const sist = [d.universes.find((u) => u.id === U1).invite_policy, await poster(p, ME)];
    check('12: det nyeste valget står når det ' + måte, sist[0] === 'deny' && sist[1] === 0, sist);
  }

  /* 15: `q` velger uten nett. Etterpå velges noe annet, som skal stå. */
  const K1 = id(51);
  const medDeling = (db) => {
    const felles = { trashed: false, archived: false, locked: false, unlocked: false, invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' };
    db.note_projects = [Object.assign({ id: K1, owner_id: ME, kind: 'recipe', name: 'Middag' }, felles)];
    const rad = { note_project_id: null, universe_id: null, group_id: null, note_folder_id: null, note_id: null, pos: 0 };
    db.memberships.push(Object.assign({}, rad, { id: id(990), user_id: ME, role: 'owner', note_project_id: K1 }),
      Object.assign({}, rad, { id: id(991), user_id: KARI, role: 'member', universe_id: U2 }));
    db.note_folders = []; db.notes = []; db.recipe_links = [];
    return db;
  };
  const medInvitasjon = (db) => {
    medDeling(db);
    db.memberships = db.memberships.filter((m) => !(m.user_id === ME && m.universe_id === UK));
    db.share_invites = [{ id: id(61), inviter_id: KARI, invitee_email: 'me@x.no', invitee_id: ME, universe_id: UK, group_id: null,
      note_project_id: null, note_folder_id: null, note_id: null, role: 'member', status: 'pending', created_at: 1 }];
    return db;
  };
  // S1 er min deling til Kari, S2 er Karis invitasjon til meg.
  const medBibliotek = (felles) => (db) => {
    medDeling(db);
    const s = { responded_at: null, created_at: 1 };
    db.recipe_library_shares = [Object.assign({ id: id(71), owner_id: ME, invitee_email: 'kari@x.no', member_id: KARI, mutual: false, status: 'accepted' }, s),
      Object.assign({ id: id(72), owner_id: KARI, invitee_email: 'me@x.no', member_id: ME, mutual: felles, status: 'pending' }, s)];
    return db;
  };
  const medFelles = (starter) => (db) => {
    medDeling(db);
    db.recipe_library_shares = [{ id: id(73), owner_id: starter, member_id: starter === ME ? KARI : ME,
      invitee_email: starter === ME ? 'kari@x.no' : 'me@x.no', mutual: true, status: 'accepted', responded_at: 1, created_at: 1 }];
    return db;
  };
  const bib = (fn, n, dir, mer) => ['library', { fn: 'recipe_library_' + fn, args: Object.assign({ p_share: id(n) }, mer), email: 'kari@x.no', dir }];
  const S = (d, n) => d.recipe_library_shares.find((x) => x.id === id(n)).status;
  const medEierinvitasjon = (db) => {
    medInvitasjon(db);
    db.share_invites = [Object.assign({}, db.share_invites[0], { inviter_id: ME, invitee_email: 'kari@x.no', invitee_id: KARI, universe_id: U2, role: 'owner' })];
    return db;
  };
  const gjør = (side, [kind, args]) => side.evaluate(({ kind, args }) => {
    if (args.avslutt) {
      const s = JSON.parse(localStorage.getItem('hk-mock-db')).recipe_library_shares.find((x) => x.status === 'pending');
      args = { fn: 'recipe_library_end', args: { p_share: s.id }, email: 'kari@x.no', dir: 'out' };
    }
    __huskis.shareOp(kind, args);
  }, { kind, args });
  const kari = { type: 'universe', id: U2, email: 'kari@x.no', user: KARI };
  const ola = { type: 'universe', id: U1, email: 'ola@x.no' };
  const bok = { type: 'note_project', id: K1 };
  const svar = { invite: id(61), name: 'Felles' };
  const eier = ['invite', Object.assign({ role: 'owner' }, kari)];
  // Meldingen samles opp litt før den vises.
  const nyere = (side) => side.waitForTimeout(400).then(() => side.evaluate(() => /nyere valg/.test((document.getElementById('toast') || {}).textContent)));
  const ventende = (d, epost) => d.share_invites.filter((i) => i.status === 'pending' && i.invitee_email === epost);
  const inne = (d) => d.memberships.some((m) => m.user_id === KARI && m.universe_id === U2);
  const saker = [
    ['medeier, så fjernet', eier, [['kick', kari]], (d) => !inne(d) && !ventende(d, 'kari@x.no').length],
    ['medeier, så nedgradert', eier, [['demote', kari]], (d) => inne(d) && !ventende(d, 'kari@x.no').length],
    ['fjernet, så gjort til medeier', ['kick', kari], [eier], (d) => ventende(d, 'kari@x.no').length === 1],
    ['lenke på, så av', ['link', bok], [['link', bok], ['unlink', bok]], (d) => d.recipe_links.length === 0],
    ['lenke av, så på', ['unlink', bok], [['unlink', bok], ['link', bok]], (d) => d.recipe_links.length === 1],
    ['invitert, så trukket', ['invite', Object.assign({ role: 'member' }, ola)],
      [['invite', Object.assign({ role: 'member' }, ola)], ['uninvite', ola]], (d) => !ventende(d, 'ola@x.no').length],
    ['invitert med mellomrom i adressen, så trukket', ['invite', Object.assign({ role: 'member' }, ola, { email: ' Ola@x.no ' })],
      [['uninvite', ola]], (d) => !d.share_invites.some((i) => i.status === 'pending' && i.invitee_email.trim().toLowerCase() === 'ola@x.no')],
    ['trukket, så invitert', ['uninvite', ola], [['invite', Object.assign({ role: 'member' }, ola)]], (d) => ventende(d, 'ola@x.no').length === 1],
    ['hele biblioteket, så avsluttet', ['library', { fn: 'recipe_library_invite', args: { p_email: 'kari@x.no', p_mutual: true }, email: 'kari@x.no', dir: 'out' }],
      [['library', { fn: 'recipe_library_invite', args: { p_email: 'kari@x.no', p_mutual: true }, email: 'kari@x.no', dir: 'out' }], ['library', { avslutt: true }]],
      (d) => !(d.recipe_library_shares || []).some((s) => s.status === 'pending')],
    ['godtatt, så avslått', ['accept', svar], [['decline', svar]],
      (d) => !d.memberships.some((m) => m.user_id === ME && m.universe_id === UK), medInvitasjon],
    ['avslått, så godtatt', ['decline', svar], [['accept', svar]],
      (d) => d.memberships.some((m) => m.user_id === ME && m.universe_id === UK), medInvitasjon],
    ['medeier (STORE bokstaver), så fjernet', ['invite', Object.assign({}, eier[1], { email: 'Kari@X.no' })], [['kick', kari]],
      (d) => !inne(d) && !ventende(d, 'kari@x.no').length],
    // To ulike ting om samme person: begge skal gjøres.
    ['eierinvitasjon trukket, så nedgradert', ['uninvite', kari], [['demote', kari]],
      (d) => inne(d) && !ventende(d, 'kari@x.no').length, medEierinvitasjon],
    ['eierinvitasjon trukket, så fjernet', ['uninvite', Object.assign({ invite: id(61) }, kari)], [['kick', kari]],
      (d) => !inne(d) && !ventende(d, 'kari@x.no').length, medEierinvitasjon],
    ['fjernet som medlem, så invitasjon trukket', ['kick', kari], [['uninvite', Object.assign({ invite: id(61) }, kari)]],
      (d) => !inne(d) && !ventende(d, 'kari@x.no').length, medEierinvitasjon],
    ['fjernet, så nedgradert', ['kick', kari], [['demote', kari]], (d) => inne(d)],
    ['min deling avsluttet, så Karis godtatt', bib('end', 71, 'out'), [bib('accept', 72, 'in', { p_mutual: false })],
      (d) => S(d, 71) === 'revoked' && S(d, 72) === 'accepted', medBibliotek(false)],
    ['Karis deling godtatt, så min avsluttet', bib('accept', 72, 'in', { p_mutual: false }), [bib('end', 71, 'out')],
      (d) => S(d, 71) === 'revoked' && S(d, 72) === 'accepted', medBibliotek(false)],
    ['min deling avsluttet, og det samme igjen', bib('end', 71, 'out'), [bib('end', 71, 'out')],
      (d) => S(d, 71) === 'revoked', medBibliotek(false)],
    // Et felles bibliotek avsluttes begge veier, uansett hvem som startet det.
    ...[ME, KARI].flatMap((starter) => [false, true].map((mutual) => ['delt, så felles bibliotek startet av ' + (starter === ME ? 'meg' : 'Kari') + ' avsluttet (' + mutual + ')',
      ['library', { fn: 'recipe_library_invite', args: { p_email: 'kari@x.no', p_mutual: mutual }, email: 'Kari@X.no', dir: 'out' }], [bib('end', 73, 'both')],
      (d) => S(d, 73) === 'revoked' && !d.recipe_library_shares.some((x) => x.status === 'pending'), medFelles(starter)])),
    ['Karis deling avsluttet, så felles godtatt', bib('end', 71, 'in'), [bib('accept', 72, 'in', { p_mutual: true })],
      (d) => S(d, 72) === 'accepted', (db) => {
        medBibliotek(true)(db);
        Object.assign(db.recipe_library_shares[0], { owner_id: KARI, member_id: ME, invitee_email: 'me@x.no' });
        return db;
      }],
    ['lenke av, så på (uten lenke fra før)', ['unlink', bok], [['link', bok]], (d) => d.recipe_links.length === 1],
    // Et felles bibliotek ville gitt Kari bøkene mine tilbake.
    ['felles bibliotek godtatt, så min deling avsluttet', bib('accept', 72, 'in', { p_mutual: true }), [bib('end', 71, 'out')],
      (d) => S(d, 71) === 'revoked' && S(d, 72) === 'pending', medBibliotek(true)],
    ['Karis bibliotek avslått, så godtatt', bib('decline', 72, 'in'), [bib('accept', 72, 'in', { p_mutual: false })],
      (d) => S(d, 72) === 'accepted', medBibliotek(false)],
  ];
  for (const [navn, gammel, nye, sant, db0] of saker) {
    for (const måte of ['i en tredje fane', 'i fanen, som lastes på nytt', 'i fanen, også uten nett']) {
      if (/også/.test(måte) && /hele biblioteket/.test(navn)) continue; // avslutningen trenger id-en fra serveren
      await start(p, db0 || medDeling);
      const q = await nyFane();
      await uten(q); await gjør(q, gammel);
      const velger = /tredje/.test(måte) ? await nyFane() : p;
      if (/også/.test(måte)) await uten(p);
      for (const op of nye) { await gjør(velger, op); if (!/også/.test(måte)) await ro(velger); }
      if (velger !== p) await velger.close();
      if (/på nytt/.test(måte)) await omlast(p);
      await q.close();
      await p.waitForTimeout(200);
      await p.evaluate(() => __huskis.cloudCycle());
      await nett(p); await ro(p); await ro(p);
      await p.waitForTimeout(400); // en beskjed samles opp litt før den vises
      const utfall = [sant(await db(p)), await poster(p, ME), await melding(p)];
      check('15: ' + navn + ' ' + måte, utfall[0] && utfall[1] === 0 && utfall[2] === null, utfall);
      if (/det samme igjen/.test(navn)) check('15: … uten å si at noe annet gjelder (' + måte + ')', !await nyere(p));
    }
  }

  // «Ta bort, gi på nytt» i samme fane er to steg, også etter en omlasting.
  for (const lastPåNytt of [false, true]) {
    await start(p, medDeling);
    await gjør(p, ['link', bok]); await ro(p);
    const før = (await db(p)).recipe_links[0].token;
    await uten(p);
    for (const op of [['unlink', bok], ['link', bok], ['kick', kari], ['invite', Object.assign({ role: 'member' }, kari)]]) await gjør(p, op);
    if (lastPåNytt) await omlast(p); else await nett(p);
    await ro(p); await ro(p);
    d = await db(p);
    check('15: ta bort og gi på nytt — ny lenke, og ny invitasjon i stedet for medlemskapet' + (lastPåNytt ? ' (omlastet)' : ''),
      d.recipe_links.length === 1 && d.recipe_links[0].token !== før && !inne(d) && ventende(d, 'kari@x.no').length === 1,
      [d.recipe_links.length, inne(d), ventende(d, 'kari@x.no').length]);
  }

  // … også når det første steget ble gjort i en annen fane og overtas etter det andre.
  {
    await start(p, medDeling);
    await gjør(p, ['link', bok]); await ro(p);
    const før = (await db(p)).recipe_links[0].token;
    const q = await nyFane();
    await uten(q); await gjør(q, ['unlink', bok]);
    await uten(p); await gjør(p, ['link', bok]);
    await q.close(); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle());
    await nett(p); await ro(p); await ro(p);
    d = await db(p);
    check('15: en overtatt operasjon utføres før det som er valgt etter den', d.recipe_links.length === 1 && d.recipe_links[0].token !== før);
  }

  // Gjennom dialogen, og med den eldre fanen levende.
  {
    await start(p, medDeling);
    const q = await nyFane();
    const åpne = (side, type, oid) => side.evaluate(({ type, oid }) => {
      const H = window.__huskis;
      H.openShare(type, oid, H.state.universes.concat(H.state.noteProjects).find((x) => x.id === oid), null);
    }, { type, oid });
    const trykk = async (side, tekst) => {
      await side.locator('#share-modal .member-row button', { hasText: tekst }).click();
      await side.click('#confirm-ok');
    };
    await åpne(q, 'universe', U2);
    await q.locator('#share-modal button', { hasText: 'Gjør til medeier' }).waitFor();
    await uten(q); await trykk(q, 'Gjør til medeier');
    await åpne(p, 'universe', U2);
    await trykk(p, 'Fjern'); await ro(p);
    await nett(q); await ro(q);
    d = await db(p);
    check('15: «Gjør til medeier» i én fane, så «Fjern» i en annen', !inne(d) && !ventende(d, 'kari@x.no').length && await poster(p, ME) === 0);

    await åpne(q, 'note_project', K1);
    const lenkeknapp = q.locator('#share-modal .share-public-row button');
    await lenkeknapp.first().waitFor();
    await uten(q); await lenkeknapp.click();
    await gjør(p, ['link', bok]); await ro(p);
    await gjør(p, ['unlink', bok]); await ro(p);
    await nett(q);
    await q.waitForFunction(() => { const b = document.querySelectorAll('#share-modal .share-public-row button'); return b.length === 1 && !b[0].disabled; }, null, { timeout: 8000 }).catch(() => {});
    check('15: lenken er av, og knappen kan brukes igjen', (await db(p)).recipe_links.length === 0 && await lenkeknapp.count() === 1 && await lenkeknapp.isEnabled());
    await q.close();
  }

  // Nummeret fortsetter fra valgene på enheten, også når alt er utført og fanen er lastet på nytt.
  await start(p, medDeling);
  for (const want of ['allow', 'deny', 'allow']) { await velg(p, want); await ro(p); }
  await gjør(p, ['kick', kari]); await ro(p);
  await omlast(p);
  await gjør(p, eier); await ro(p);
  check('15: et nytt valg etter en omlasting er nyere enn de som alt er utført',
    ventende(await db(p), 'kari@x.no').length === 1 && !await nyere(p), [ventende(await db(p), 'kari@x.no').length, await nyere(p)]);

  // Fikk to valg samme nummer, avgjør tidspunktet — uansett rekkefølgen på enheten.
  for (const [først, sist] of [['allow', 'deny'], ['deny', 'allow']]) {
    for (const ider of [['a', 'b'], ['b', 'a']]) {
      await start(p);
      await p.evaluate(({ ME, U1, valg }) => {
        const nå = Date.now();
        valg.forEach(([id, want, sekunder]) => localStorage.setItem('hk-ops:' + ME + ':' + id, JSON.stringify({
          id, user: ME, tab: 'borte', n: 1, at: nå - sekunder * 1000, kind: 'policy', args: { type: 'universe', id: U1, want, name: '' } })));
      }, { ME, U1, valg: [[ider[0], først, 20], [ider[1], sist, 10]] });
      await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
      const ble = (await db(p)).universes.find((u) => u.id === U1).invite_policy;
      check('15: samme nummer — det seneste valget (' + sist + ', ' + ider + ') gjelder', ble === sist && await poster(p, ME) === 0, ble);
    }
  }

  // Er også tidspunktet likt, avgjør id-en: den høyeste gjelder.
  for (const [utført, sen, gjelder] of [['b', 'a', 'deny'], ['a', 'b', 'allow']]) {
    await start(p);
    const legg = (valg, at) => p.evaluate(({ ME, U1, id, want, at }) => localStorage.setItem('hk-ops:' + ME + ':' + id, JSON.stringify({
      id, user: ME, tab: 'borte', n: 1, at, kind: 'policy', args: { type: 'universe', id: U1, want, name: '' } })), Object.assign({ ME, U1, at }, valg));
    const at = Date.now() - 5000;
    for (const valg of [{ id: utført, want: 'deny' }, { id: sen, want: 'allow' }]) {
      await legg(valg, at);
      await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    }
    const ble = (await db(p)).universes.find((u) => u.id === U1).invite_policy;
    check('15: samme nummer og tidspunkt — id-en avgjør (' + sen + ' etter ' + utført + ')', ble === gjelder && await poster(p, ME) === 0, ble);
  }

  // Klokken er stilt én time tilbake i fanen som velger sist.
  {
    await start(p);
    const q = await nyFane();
    await uten(q); await velg(q, 'allow');
    await p.evaluate(() => { const nå = Date.now.bind(Date); Date.now = () => nå() - 36e5; });
    await velg(p, 'deny'); await ro(p);
    await q.close(); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    check('15: klokken avgjør ikke hvem som var sist', (await db(p)).universes.find((u) => u.id === U1).invite_policy === 'deny' && await poster(p, ME) === 0);
  }

  // Det siste valget fikk ikke plass på enheten: det eldre skal ikke vike for noe som gikk tapt.
  for (const lukkesFør of [false, true]) {
    await start(p);
    const q = await nyFane();
    await uten(q); await velg(q, 'deny');
    await uten(p); await full('hk-ops:'); await velg(p, 'deny');
    if (lukkesFør) { await q.close(); await p.waitForTimeout(200); await p.evaluate(() => __huskis.cloudCycle()); }
    await omlast(p);
    if (!lukkesFør) await q.close();
    await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    check('15: et valg som bare lå i minnet, tar ikke med seg det eldre' + (lukkesFør ? ' (overtatt før omlastingen)' : ''),
      (await db(p)).universes.find((u) => u.id === U1).invite_policy === 'deny' && await poster(p, ME) === 0);
  }

  // «Fjern» fikk ikke plass: den eldre «Gjør til medeier» skal likevel ikke sendes.
  for (const altErFullt of [false, true]) {
    await start(p, medDeling);
    const q = await nyFane();
    await uten(q); await gjør(q, eier); await q.close();
    await uten(p); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle());
    await full(altErFullt ? 'hk-ops' : 'hk-ops:'); await gjør(p, ['kick', kari]);
    const sagt = await p.waitForFunction(() => /nyere valg/.test(document.getElementById('toast').textContent), null, { timeout: 3000 }).then(() => true, () => false);
    await omlast(p); await ro(p); await ro(p);
    d = await db(p);
    check('15: «Fjern» uten plass stopper den eldre «Gjør til medeier», og det sies fra' + (altErFullt ? ' (helt fullt)' : ''),
      !ventende(d, 'kari@x.no').length && sagt && await poster(p, ME) === 0, [ventende(d, 'kari@x.no').length, sagt]);
  }

  // To levende faner, og ingenting får plass: valget når den andre fanen direkte.
  // Fanene har gjort ulikt mange valg før, og det skal ikke avgjøre hvem som er nyest.
  const bibInvitasjon = bib('invite', 0, 'out', { p_share: undefined, p_email: 'kari@x.no', p_mutual: true });
  const direkte = [
    ['medeier, så fjernet', eier, ['kick', kari], (d) => !inne(d) && !ventende(d, 'kari@x.no').length],
    ['lenke på, så av', ['link', bok], ['unlink', bok], (d) => d.recipe_links.length === 0],
    ['delt, så felles bibliotek avsluttet', bibInvitasjon, bib('end', 73, 'both'),
      (d) => S(d, 73) === 'revoked' && !d.recipe_library_shares.some((x) => x.status === 'pending'), medFelles(KARI)],
  ];
  for (const [navn, gammel, ny, sant, db0] of direkte) {
    for (const [qFør, pFør, pSist] of [[0, 0], [3, 0], [0, 3], [3, 0, true]]) {
      await start(p, db0 || medDeling);
      let q = await nyFane();
      await uten(q); await full('hk-ops', q); await full('hk-ops');
      for (let i = 0; i < pFør; i++) { await velg(p, 'allow'); await p.waitForFunction(() => !__huskis.opQueue.busy()); }
      for (let i = 0; i < qFør; i++) await velg(q, i % 2 ? 'allow' : 'deny');
      await gjør(q, gammel);
      // Fanen som velger sist, kan også være åpnet etterpå.
      const velger = pSist ? await nyFane() : p;
      await full('hk-ops', velger);
      await gjør(velger, ny);
      await velger.waitForFunction(() => !__huskis.opQueue.busy());
      await nett(q); await q.waitForFunction(() => !__huskis.opQueue.busy());
      await q.waitForTimeout(400);
      d = await db(p);
      check('15: helt fullt, og den eldre fanen lever — ' + navn + ' (' + [qFør, pFør] + (pSist ? ', ny fane' : '') + ')',
        sant(d) && await nyere(q) && !await nyere(velger), [sant(d), await nyere(q), await nyere(velger)]);
      if (velger !== p) await velger.close();
      await q.close();
    }
  }

  // En melding som kommer sent, gjør ikke et eldre valg til det nyeste.
  {
    await start(p, medDeling); await full('hk-ops');
    await velg(p, 'deny'); await gjør(p, ['kick', kari]);
    await p.waitForFunction(() => !__huskis.opQueue.busy());
    await p.evaluate(() => window.__plass());
    const gammel = { id: 'x', user: ME, tab: 'borte', n: 1, at: 1, kind: 'invite', args: eier[1] };
    await p.evaluate(({ gammel, U2, ME }) => {
      gammel.at = Date.now() - 1000;
      const at = { n: 0, at: 1, id: 'y', sig: '' };
      const c = new BroadcastChannel('hk-ops');
      c.postMessage({ key: 'hk-ops-last:' + ME + ':access:universe:' + U2 + ':kari@x.no', c: { kick: { made: at, done: at } } });
      localStorage.setItem('hk-ops:' + ME + ':x', JSON.stringify(gammel));
    }, { gammel, U2, ME });
    await p.waitForTimeout(100);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    check('15: en sen melding om et eldre valg endrer ikke hva som er nyest', !ventende(await db(p), 'kari@x.no').length && await poster(p, ME) === 0);
  }

  // «Avslutt» i dialogen gjelder det felles biblioteket, uansett hvem som startet det.
  for (const starter of [ME, KARI]) {
    await start(p, medFelles(starter));
    const q = await nyFane();
    await uten(q); await gjør(q, bibInvitasjon);
    await p.evaluate(() => __huskis.openLibraryShare());
    await p.locator('#share-modal [data-library-id] button', { hasText: 'Avslutt' }).click();
    await p.click('#confirm-ok'); await ro(p);
    await q.close(); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    d = await db(p);
    check('15: «Avslutt» i dialogen stopper en eldre invitasjon (startet av ' + (starter === ME ? 'meg' : 'Kari') + ')',
      S(d, 73) === 'revoked' && !d.recipe_library_shares.some((x) => x.status === 'pending'));
  }

  // Var invitasjonen godtatt da den ble trukket tilbake, skal det ikke se ut som om det gikk.
  await start(p, medEierinvitasjon);
  await p.evaluate(({ KARI, U2 }) => HK_MOCK._edit((db) => {
    db.share_invites[0].status = 'accepted';
    db.memberships.find((m) => m.user_id === KARI && m.universe_id === U2).role = 'owner';
  }), { KARI, U2 });
  await gjør(p, ['uninvite', Object.assign({ invite: id(61) }, kari)]);
  check('15: en invitasjon som alt er godtatt, meldes ikke som trukket tilbake',
    await p.waitForFunction(() => /ventende invitasjon/.test((document.getElementById('toast') || {}).textContent), null, { timeout: 4000 }).then(() => true, () => false),
    await p.evaluate(() => (document.getElementById('toast') || {}).textContent));

  // «Trekk tilbake» står når et nyere «Fjern» gikk tapt, og uten falsk melding.
  {
    await start(p, medEierinvitasjon);
    const q = await nyFane();
    await uten(q); await gjør(q, ['uninvite', Object.assign({ invite: id(61) }, kari)]);
    await uten(p); await full('hk-ops:'); await gjør(p, ['kick', kari]);
    await omlast(p); await q.close(); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p); await p.waitForTimeout(400);
    d = await db(p);
    check('15: «Trekk tilbake» utføres når et nyere «Fjern» gikk tapt, uten falsk melding', !ventende(d, 'kari@x.no').length && await melding(p) === null, await melding(p));
  }

  // En nedgradering som gikk tapt, tar ikke med seg et eldre «Fjern».
  {
    await start(p, medDeling);
    const q = await nyFane();
    await uten(q); await gjør(q, ['kick', kari]);
    await uten(p); await full('hk-ops:'); await gjør(p, ['demote', kari]);
    await omlast(p); await q.close(); await p.waitForTimeout(200);
    await p.evaluate(() => __huskis.cloudCycle()); await ro(p); await ro(p);
    check('15: … og det som tar bort tilgang, står når det nyere gikk tapt', !inne(await db(p)));
  }

  // Sju døgn, også når ingenting venter.
  await start(p);
  await velg(p, 'deny'); await ro(p);
  await p.evaluate((ME) => localStorage.setItem('hk-ops-last:' + ME + ':policy:gammel',
    JSON.stringify({ policy: { made: { n: 1, at: Date.now() - 8 * 864e5 } } })), ME);
  // … og en post av et slag denne versjonen ikke kjenner, hindrer det ikke.
  await p.evaluate((ME) => localStorage.setItem('hk-ops:' + ME + ':ukjent', JSON.stringify({ id: 'ukjent', user: ME, n: 1, at: 1, kind: 'ukjent', args: {} })), ME);
  await ro(p); await ro(p);
  const valg = await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hk-ops-last:')));
  check('15: valg eldre enn sju døgn ryddes, de nyere står', valg.length === 1 && valg[0].endsWith(U1), valg);

  /* 13 */
  await start(p);
  await inn(p, KARI, 'kari@x.no'); // byttet i en annen fane; denne har ikke fått vite det
  await p.evaluate((U1) => { const H = window.__huskis; H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false); }, U1);
  await p.waitForTimeout(300);
  check('13: operasjonen sendes ikke med en annens økt', await poster(p, ME) === 1 && !(await db(p)).universes.find((u) => u.id === U1).locked);
  await inn(p, ME, 'me@x.no');
  await p.evaluate(() => __huskis.cloudCycle()); await ro(p);
  check('13: … men når økten er min igjen', await poster(p, ME) === 0 && (await db(p)).universes.find((u) => u.id === U1).locked === true);

  // Økten er borte et øyeblikk (utløpt uten nett), og det er ikke plass på enheten.
  await start(p); await full('hk-ops:');
  await p.evaluate((U1) => {
    const H = window.__huskis, { auth } = H.client, ekte = auth.getSession.bind(auth);
    window.__økt = () => { auth.getSession = ekte; };
    auth.getSession = async () => ({ data: { session: null }, error: null });
    H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false);
  }, U1);
  await p.waitForTimeout(300);
  const venter = await p.evaluate(() => __huskis.syncStatus.snapshot().state !== 'saved');
  await p.evaluate(() => window.__økt());
  await ro(p);
  check('13: … og en uten plass på enheten går ikke tapt om økten er borte et øyeblikk',
    venter && (await db(p)).universes.find((u) => u.id === U1).locked === true, venter);

  const bytt = async () => {
    await p.evaluate(async () => {
      await HK_MOCK._edit((db) => { db.otp = { 'kari@x.no': { code: '123456', expires: Date.now() + 60000 } }; });
      await __huskis.client.auth.verifyOtp({ email: 'kari@x.no', token: '123456', type: 'email' });
    });
    await p.waitForFunction((k) => __huskis.authUser.id === k, KARI);
    await p.evaluate(() => __huskis.tour.skipAll());
  };
  await start(p);
  await p.evaluate(async ({ ME, UK }) => {
    localStorage.setItem('hk-ops:' + ME + ':x', JSON.stringify({ id: 'x', user: ME, tab: 'borte', at: Date.now(),
      kind: 'leave', args: { type: 'universe', id: UK, name: 'Felles' } }));
    await new Promise((har) => navigator.locks.request('hk-ops-claim:' + ME, () => { har(); return new Promise((ja) => { window.__slipp = ja; }); }));
    __huskis.cloudCycle(); // venter på låsen
  }, { ME, UK });
  await bytt();
  await p.evaluate(() => window.__slipp());
  await ro(p); await ro(p);
  check('13: kontobytte midt i en overtakelse — den nye kontoen mister ingenting',
    await p.evaluate(() => __huskis.state.universes.map((u) => u.name).join()) === 'Felles' && await poster(p, ME) === 1,
    await p.evaluate(() => __huskis.state.universes.map((u) => u.name)));

  // Min operasjon ligger bare i minnet når kontoen byttes i samme fane.
  await start(p); await full('hk-ops:');
  await p.evaluate(() => __huskis.shareOp('invite', { type: 'universe', id: 'ikke-på-serveren', email: 'x@x.no', role: 'member' }));
  await bytt(); await ro(p);
  await uten(p);
  await p.evaluate((LK) => { const H = window.__huskis; const c = H.state.universes.flatMap((u) => u.groups).flatMap((g) => g.cards).find((x) => x.id === LK); c.title = 'Endret'; H.stampContent(c); H.save(); }, LK);
  m = await utTekst();
  check('13: den nye kontoens «Logg ut» gjelder ikke det den forrige har i minnet', /blir det liggende på denne enheten/.test(m), m);
  await p.click('#confirm-cancel');
  await nett(p);
  await p.evaluate(() => window.__plass());
  await ro(p); await ro(p); // den første runden kan alt være i gang
  check('13: … og det legges på enheten når det blir plass', await poster(p, ME) === 1);

  await start(p); await full('hk-ops:');
  await p.evaluate(() => { __huskis.shareOp('invite', { type: 'universe', id: 'ikke-på-serveren', email: 'x@x.no', role: 'member' }); window.__plass(); });
  await p.evaluate(() => { __huskis.logout(); });
  await p.waitForFunction(() => !__huskis.authUser);
  check('13: utloggingen gjør et siste forsøk på å legge det på enheten', await poster(p, ME) === 1, await poster(p, ME));

  /* 14 */
  await start(p);
  await p.evaluate((U1) => {
    const H = window.__huskis, ekte = H.client.rpc.bind(H.client);
    H.client.rpc = (navn, a) => (navn === 'set_locked' ? new Promise(() => {}) : ekte(navn, a));
    H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false);
  }, U1);
  await p.waitForTimeout(200);
  await p.evaluate(({ ME, U1 }) => HK_MOCK._edit((db) => {
    db.memberships = db.memberships.filter((m) => !(m.user_id === ME && m.universe_id === U1));
    db.universes.find((u) => u.id === U1).owner_id = null;
    Object.keys(localStorage).filter((k) => k.startsWith('hk-ops:')).forEach((k) => {
      const e = JSON.parse(localStorage.getItem(k)); window.__sendt = e.sent;
    });
  }), { ME, U1 });
  const sendt = await p.evaluate(() => window.__sendt);
  await p.reload(); await klar(p);
  await p.evaluate(() => __huskis.opQueue.waitLimit(2));
  await p.waitForFunction(() => !document.getElementById('confirm-modal').hidden, null, { polling: 100, timeout: 10000 }).catch(() => {});
  m = await melding(p);
  check('14: meldes som ubekreftet, ikke som ugjort', sendt === true && /fikk vi ikke bekreftet/.test(m), [sendt, m]);
  await p.click('#confirm-ok').catch(() => {});

  /* 10: en fane som logger ut, men står åpen, holder ikke på operasjonene. */
  const utlogget = async (underveis) => {
    await start(p);
    const r = await ctx.newPage();
    r.on('pageerror', (e) => errs.push('r: ' + e.message));
    await r.goto(BASE + '/?mock=1'); await inn(r, ME, 'me@x.no'); await omlast(r);
    await uten(r);
    await r.evaluate(({ U1, underveis }) => {
      const H = window.__huskis;
      if (underveis) { // kallet er ute når det logges ut, og dør i transporten etterpå
        const ekte = H.client.rpc.bind(H.client);
        H.client.rpc = (navn, a) => (navn === 'set_locked'
          ? new Promise((ja, nei) => { window.__dør = () => nei(new TypeError('Failed to fetch')); }) : ekte(navn, a));
      }
      H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false);
    }, { U1, underveis });
    await r.waitForTimeout(200);
    await r.evaluate(() => __huskis.logout());
    if (underveis) {
      await p.evaluate(() => __huskis.cloudCycle());
      check('10: … men ikke mens kallet ennå er ute', !(await db(p)).universes.find((u) => u.id === U1).locked && await poster(p, ME) === 1);
      await r.evaluate(() => window.__dør());
      await r.waitForTimeout(100);
    }
    await p.evaluate(() => __huskis.cloudCycle());
    await ro(p);
    check('10: den andre fanen tar over' + (underveis ? ' når kallet døde' : ''),
      (await db(p)).universes.find((u) => u.id === U1).locked === true && await poster(p, ME) === 0);
    await r.close();
  };
  await utlogget(false);
  await utlogget(true);

  /* 8 */
  await start(p);
  await p.evaluate(async (U1) => {
    const H = window.__huskis;
    await HK_MOCK._edit((db) => { db.otp = { 'kari@x.no': { code: '123456', expires: Date.now() + 60000 } }; });
    HK_MOCK.failRpc('set_locked', '08006', 1, 'Failed to fetch');
    H.toggleObjLock('universe', U1, H.state.universes.find((x) => x.id === U1), false);
    HK_MOCK.holdRpc('get_my_doc');
    H.cloudCycle();
    await new Promise((r) => setTimeout(r, 50));
    await H.client.auth.verifyOtp({ email: 'kari@x.no', token: '123456', type: 'email' });
  }, U1);
  await p.waitForFunction((k) => __huskis.authUser.id === k, KARI);
  // Svaret til den forrige kontoen kommer, og den nyes eget lar vente på seg.
  await p.evaluate(() => { HK_MOCK.releaseRpc('get_my_doc'); HK_MOCK.holdRpc('get_my_doc'); });
  await p.waitForTimeout(300);
  check('8: et svar til den forrige kontoen brukes ikke', await p.evaluate(() => !__huskis.state.universes.some((u) => u.name !== 'Felles')),
    await p.evaluate(() => __huskis.state.universes.map((u) => u.name)));
  await p.evaluate(() => HK_MOCK.releaseRpc('get_my_doc'));
  await p.evaluate(() => { __huskis.tour.skipAll(); __huskis.cloudCycle(); });
  await ro(p);
  check('8: den nye kontoen ser bare sitt eget', await p.evaluate(() => __huskis.state.universes.map((u) => u.name).join()) === 'Felles',
    await p.evaluate(() => __huskis.state.universes.map((u) => u.name)));
  check('8: den forriges operasjon venter på kontoen sin', await poster(p, ME) === 1 && !(await db(p)).universes.find((u) => u.id === U1).locked, await poster(p, ME));

  check('ingen JS-feil', errs.length === 0, errs.slice(0, 3));
  await b.close();
  console.log('\n==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
}
kjor().catch((e) => { console.error(e); process.exit(1); });
