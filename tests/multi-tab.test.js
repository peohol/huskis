/*
  Nettlesertest for FLERE FANER med samme konto (mot mock-backend, ?mock=1).

  Fanene deler én lokal buffer, og den som skriver sist, skriver hele sin
  tilstand over den forriges. En fane som lukkes før endringen har nådd
  serveren, legger derfor igjen tilstanden sin i en egen post som neste
  synk-runde fletter inn (docs/accounts.md, «Flere faner deler bufferen»).

  Fane 1 er frakoblet i det den lukkes: slik når endringen garantert ikke
  serveren selv, og testen avhenger ikke av hvor fort maskinen er.

  Verifiserer:
    1. Avkryssing, nytt punkt og permanent sletting i fane 1, som så lukkes.
       Fane 2 gir et annet punkt nytt navn og skriver bufferen. Alt fra begge
       fanene står på serveren og i fane 2, og posten er ryddet bort.
    2. Samme, men fane 2 er også borte før den rakk en runde: neste oppstart
       fletter inn det som ligger igjen.
    3. Ingen gjenoppliving: et punkt som er slettet på serveren etter at
       fane 1 ble lukket, kommer ikke tilbake.
    4. Nyere arbeid vinner: har fane 2 endret det SAMME punktet senere, står
       den endringen.
    5. Midt i en redigering i fane 2 venter overleveringen, og redigeringen
       står; etterpå flettes den inn.
    6. Står en overlevering uten synk-base, spørres serveren før noe skrives:
       en permanent slettet rad gjenoppstår ikke, et nytt punkt gjør det.
    7. En synket fane legger ikke igjen noe når den lukkes.
    8. Rader fane 1 har synket, men fane 2 aldri har hentet: en senere endring
       av en av dem er med, en slettet av dem forblir slettet på serveren, og
       en som er slettet av en annen enhet, gjenoppstår ikke.
    9. Flere økter på rad uten nett legger igjen én overlevering, ikke én per
       økt, og alt fra dem når serveren.
   10. Full lagring: overleveringen viker for bufferen, og for notatkøene uten
       at det den sikret, går tapt.
   11. Legger fanen igjen noe nyere mens mottakeren rydder, blir det liggende
       og flettes inn i neste runde.
   12. Feiler bufferskrivingen hos mottakeren, blir overleveringen liggende.
   13. En annen kontos overlevering leses ikke og røres ikke.
   14. Når mottakeren ikke fram med det den tok over, legger den det igjen selv.
   15. Slettes kontoen i én fane, legger den andre ikke igjen noe av den,
       og det den alt har lagt igjen, slettes med kontoen.
   16. Direkte delt mappe og notat, også fra en fane som startet uten nett:
       innholdet kommer fram, mens de virtuelle beholderne og den personlige
       rekkefølgen ikke gjør det.
   17. Ut- og innlogging i samme fane tar igjen det som ble lagt igjen.
   18. Notattekst skrevet i en fane som lukkes før køen er levert: en annen
       fane som skriver i sitt eget notat, leverer begge, og køen tømmes.
   19. Samme, med det SAMME notatet åpent i den andre fanen: teksten dukker opp
       der, og det som skrives videre, tar den ikke bort.
   20. Notatet har aldri vært samskrevet, og frøet ligger bare i køen: den andre
       fanen åpner det uten å doble teksten.
   21. Et utkast som venter på plass i historikken, overlever på samme måte.
   22. En rad for et notat den andre fanen ennå ikke kjenner, ryddes ikke bort
       av et eldre svar fra serveren.
   23. Rett fra en konto til en annen: den forriges notatkøer blir liggende i
       dens egen post, og sendes ikke av den nye. En annen fane som fortsatt er
       på kontoen, leverer utkastet (23b).
   24. Kolliderer to faner i den felles notatkøen, ligger raden i den ene
       fanens egen post når den lukkes eller går ut av kontoen, og leveres.
   25. Et utkast fra en fane som lever, sendes ikke av naboen. Er fanen borte,
       sendes det, og beskjeden kommer når notatet åpnes.
   26. Notattekst serveren aldri tar imot, meldes med navnet på notatet.
       Forsvinner notatet mens det står åpent (26b), sies begge deler.
   27. Må postene vike for bufferen, er gravsteinene og klokken deres med i den.
   28. En post med en oppskriftsversjon som tapte en konflikt, viker ikke.
   29. Det siden bare har hentet eller lest, legger den ikke over en annen fanes
       buffer på vei ut.
   30. Tror klienten feilaktig at notatet er låst, avgjør serveren likevel: det
       som er skrevet, sendes.
   31. Et svar om én konto gjelder ikke kontoen fanen har byttet til: hverken
       «kontoen er slettet» eller et utkast på vei.
   32. Avviser serveren teksten i et låst notat, bygger det som skrives etter at
       låsen er tatt av, på det serveren har — også i en annen åpen fane.
   33. Er nettleserdataene tømt, men kontoen finnes, lagres det på enheten igjen,
       også uten nett når fanen lukkes før serveren har svart.
   34. Et nytt notat som åpnes før raden er synket, beholder alt som skrives.
       Det gjelder også når det lages uten nett, og editoren lukkes, siden
       lastes på nytt eller fanen lukkes før nettet er tilbake.
   35. En forbigående feil fra serveren kaster ingen tekst.
   36. En avvisning gjelder bare sitt eget notat og sin egen konto, og den
       avviste teksten ligger ikke igjen når notatet lukkes før serveren svarer.
   37. Blir det skrevet før notatets egen henting nektes, meldes det som kastes.
   38. Feiler kontoslettingen, lagres alt på enheten som før.
   39. Skrives det uten nett i et notat som aldri er samskrevet, sier appen ikke
       at teksten ligger i Historikk når den står i notatet. Skrev noen andre
       imens, sier den det. Utkastet venter til det kan avgjøres.
   40. Skriver to uten nett i et notat som aldri er samskrevet, står den enes
       tekst i notatet, og den andre får vite at sin ligger i Historikk. Det
       gjelder to brukere og to faner, i begge rekkefølger. Står notatet åpent hos
       den andre, kommer begges tekst med.

   41. Den som bare endret tittelen eller arkiverte uten nett, tar ikke ut
       teksten en annen skrev imens.
   42. Svarer ikke serveren når teksten hentes, avgjøres ingenting.
   43. Byttes arket, skjer det i et opphold i skrivingen, og alt følger samlet.
   44. Setter en annen et felt tilbake etter at vår endring er lagret, står det,
       også når svaret på lagringen gikk tapt. En avvist skriving teller ikke.
   45. Endret den andre avsnittene, eller sendte en annen fane teksten, blir
       ingenting borte eller doblet i et åpent ark. Skrev begge det samme, er
       ingenting tapt. Havner notatet i papirkurven imens, sies det fra, og hvor
       teksten er.
   46. Mange endrede notater i én runde skriver ikke tilstanden én gang hver.

  Ett viewport: ren lagringslogikk, uten avhengighet av layout eller pekertype.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/multi-tab.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH || require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const { openSub } = require('./menu-fixture');
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

let passed = 0, failed = 0;
function check(name, cond, evidence) {
  if (cond) { passed++; console.log('PASS', name); return; }
  failed++;
  console.log('FAIL', name, evidence === undefined ? '' : '→ ' + JSON.stringify(evidence));
}

const UID = 'uMe';
const nr = (n) => '00000000-0000-4000-8000-00000000000' + n;
const ID = { uni: nr(1), group: nr(2), card: nr(3), a: nr(4), b: nr(5), c: nr(6), ny: nr(7) };
const SESSION = { id: UID, email: 'me@x.no', user_metadata: { onboarding: { v: 3, status: 'done' },
  tips: { drag: true, trash: true, moveList: true, dragTrash: true } } };
function buildDB() {
  const base = (extra) => Object.assign({ owner_id: UID, trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' }, extra);
  return {
    profiles: [{ id: UID, email: 'me@x.no', display_name: 'Meg Selv', user_metadata: {} }],
    universes: [base({ id: ID.uni, name: 'Område' })],
    groups: [base({ id: ID.group, universe_id: ID.uni, name: 'Mappe' })],
    cards: [base({ id: ID.card, group_id: ID.group, title: 'Liste', k: true, p: true, lab_ts: 0, lab_org: '' })],
    items: ['a', 'b', 'c'].map((k, i) => base({ id: ID[k], card_id: ID.card, text: k, done: false, pos: i })),
    memberships: [], share_invites: [], tombstones: [],
  };
}

// En konto med én av hvert: idéer, notater, en oppskrift og en kobling i tillegg til listene.
function fullDB() {
  const db = buildDB();
  const row = (extra) => Object.assign({ owner_id: UID, trashed: false, locked: false, unlocked: false,
    invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a' }, extra);
  const id = (n) => '00000000-0000-4000-8000-0000000002' + n;
  const body = { v: 1, blocks: [{ t: 'p', c: [{ s: 'Litt tekst' }] }] };
  const recipe = { v: 1, desc: 'God', serv: 4,
    ing: { items: [{ id: 'i1', q: 2, q2: null, f: 0, qs: '', u: 'dl', t: 'melk' }], subs: [] },
    step: { items: [{ id: 's1', t: 'Rør.' }], subs: [] } };
  db.items[0].start_at = '2026-01-02T10:00:00.000Z'; db.items[0].due_at = '2026-01-03T10:00:00.000Z';
  db.items[1].is_cat = true; db.items[2].cat_id = ID.b;
  db.ideas = [row({ id: id(11), text: 'Kategori', is_cat: true }), row({ id: id(12), text: 'Idé', cat_id: id(11) })];
  db.note_projects = [row({ id: id(21), name: 'Hylle', kind: 'note' }), row({ id: id(22), name: 'Kokebok', kind: 'recipe' })];
  db.note_folders = [row({ id: id(23), project_id: id(21), name: 'Notatbok', kind: 'note' })];
  db.notes = [row({ id: id(31), project_id: id(21), folder_id: id(23), title: 'Notat', body, kind: 'note' }),
    row({ id: id(32), project_id: id(21), folder_id: null, title: 'Fritt', body, kind: 'note' }),
    row({ id: id(33), project_id: id(22), folder_id: null, title: 'Suppe', body: '', recipe, kind: 'recipe' })];
  db.object_links = [{ id: id(41), owner_id: UID, note_project_id: null, note_folder_id: null, note_id: id(31),
    universe_id: ID.uni, group_id: null, card_id: null, ts: 1, org: 'a' }];
  return db;
}

const errors = [];
/* `offline`: mocken er frakoblet før appen starter, så siden bare har bufferen. */
async function open(ctx, seed, offline) {
  const page = await ctx.newPage();
  if (offline) {
    await page.addInitScript(() => {
      let mock;
      Object.defineProperty(window, 'HK_MOCK', { configurable: true, get: () => mock,
        set: (v) => { mock = v; v.setOffline(true); } });
    });
  }
  page.on('pageerror', (e) => errors.push(String(e)));
  // Såingen skjer på en side uten app, så ingen levende fane skriver over den.
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([db, s]) => {
    if (db) { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(db)); }
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [seed || null, SESSION]);
  await page.goto(BASE + '/?mock=1');
  await page.waitForFunction((off) => window.__huskis && window.__huskis.authUser
    && (off ? window.__huskis.state.universes.length : window.__huskis.lastMy
      && window.__huskis.updateSafety().safe), !!offline, { timeout: 15000, polling: 100 });
  return page;
}
// To faner, begge i ro.
async function pair(db, fresh) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const one = await open(ctx, db || buildDB());
  if (fresh) {
    await one.evaluate(() => window.HK_MOCK.setOffline(true));
    await one.waitForTimeout(300);
    await one.evaluate(() => localStorage.removeItem('mine-lister-v1:uMe'));
  }
  const two = await open(ctx);
  await one.evaluate(() => window.HK_MOCK.setOffline(true));
  return { ctx, one, two };
}
const edit = (page, fn, arg) => page.evaluate(([src, id, arg]) => {
  const h = window.__huskis;
  const card = h.state.universes[0].groups[0].cards[0];
  const now = Date.now();
  const stamp = (o) => { o.ts = Math.max(now, (o.ts || 0) + 1); o.org = localStorage.getItem('mine-lister-device'); };
  const it = card.items.find((i) => i.id === id);
  if (src === 'rename') { it.text = arg; stamp(it); }
  if (src === 'add') { const n = Object.assign(JSON.parse(JSON.stringify(card.items[0], (k, v) => (k[0] === '_' ? undefined : v))), { id, text: arg, pos: 9 }); stamp(n); card.items.push(n); }
  h.save(); h.render();
}, [fn, arg.id, arg.text]);
const tick = (page, id) => page.click('.item[data-id="' + id + '"] .item-check');
const handoffs = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':tab:')).length);
const server = (page) => page.evaluate(() => {
  const o = {};
  JSON.parse(localStorage.getItem('hk-mock-db')).items.forEach((i) => { o[i.id] = { text: i.text, done: !!i.done }; });
  return o;
});
const local = (page) => page.evaluate(() => {
  const o = {};
  window.__huskis.state.universes[0].groups[0].cards[0].items.forEach((i) => { o[i.id] = { text: i.text, done: !!i.done }; });
  return o;
});
/* Noe skjer én gang rett etter at siden har skrevet bufferen MENS en
   overlevering venter, altså midt i mottakerens opprydding: nettet faller ut
   (`offline`), eller den andre fanen legger igjen noe nyere (`newer`).
   `fail`: bufferen kan ikke skrives før `window.__gjenopprett()`. */
const duringDrop = (page, fn, arg) => page.evaluate(([src, arg]) => {
  const orig = Storage.prototype.setItem;
  const key = 'mine-lister-v1:uMe';
  Storage.prototype.setItem = function (k, v) {
    const waiting = Object.keys(localStorage).find((x) => x.startsWith(key + ':tab:'));
    if (k === key && src === 'fail') throw new Error('QuotaExceededError');
    if (k !== key || !waiting) return orig.call(this, k, v);
    orig.call(this, k, v);
    Storage.prototype.setItem = orig;
    if (src === 'offline') window.HK_MOCK.setOffline(true);
    if (src === 'newer') {
      const s = JSON.parse(localStorage.getItem(waiting));
      const row = s.doc.items.find((i) => i.id === arg);
      row.text = 'nyere fra fane 1'; row.ts = Date.now() + 1000;
      orig.call(localStorage, waiting, JSON.stringify(s));
    }
  };
  window.__gjenopprett = () => { Storage.prototype.setItem = orig; };
}, [fn, arg]);
// Lagringen har plass til `room` tegn til.
const fillStorage = (page, room = 500) => page.evaluate((room) => {
  const orig = Storage.prototype.setItem;
  const used = () => Object.keys(localStorage).reduce((n, k) => n + k.length + localStorage.getItem(k).length, 0);
  const limit = used() + room;
  Storage.prototype.setItem = function (k, v) {
    const old = this === localStorage ? (localStorage.getItem(k) || '').length : 0;
    if (this === localStorage && used() - old + v.length > limit) throw new Error('QuotaExceededError');
    return orig.call(this, k, v);
  };
}, room);
const buffer = (page) => page.evaluate(() => localStorage.getItem('mine-lister-v1:uMe') || '');
const settled = async (page) => {
  await page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.includes(':tab:'))
    && window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 }).catch(() => {});
};
// Det siden skriver på vei ut, når de andre fanene et øyeblikk etterpå.
const close = async (page) => {
  const ctx = page.context();
  await page.close({ runBeforeUnload: false });
  if (ctx.pages().length) await ctx.pages()[0].waitForTimeout(250);
};

let browser;
(async () => {
  browser = await chromium.launch();
  const parts = [];

  parts.push(async () => { // 1)
    const { ctx, one, two } = await pair();
    await tick(one, ID.a);
    await edit(one, 'add', { id: ID.ny, text: 'nytt' });
    await one.evaluate((id) => {
      const h = window.__huskis;
      const card = h.state.universes[0].groups[0].cards[0];
      card.items = card.items.filter((i) => i.id !== id);
      h.state._tomb.items[id] = Date.now();
      h.save();
    }, ID.c);
    await close(one);
    check('1: fanen la igjen en overlevering', await handoffs(two) === 1, await handoffs(two));
    await edit(two, 'rename', { id: ID.b, text: 'b fra fane 2' });
    await settled(two);
    for (const [hvor, s] of [['serveren', await server(two)], ['fane 2', await local(two)]]) {
      check('1: avkryssingen fra den lukkede fanen er på ' + hvor, s[ID.a] && s[ID.a].done === true, s);
      check('1: … og det nye punktet', !!s[ID.ny], s);
      check('1: … og slettingen', !s[ID.c], s);
      check('1: … og endringen i fane 2 står', s[ID.b].text === 'b fra fane 2', s);
    }
    check('1: posten er ryddet bort', await handoffs(two) === 0);
    await ctx.close();
  });

  parts.push(async () => { // 2)
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await tick(one, ID.a);
    await close(one);
    await edit(two, 'rename', { id: ID.b, text: 'b fra fane 2' });
    await close(two);
    const tre = await open(ctx);
    await settled(tre);
    const s = await server(tre);
    check('2: neste oppstart tar igjen begge fanene', s[ID.a].done === true && s[ID.b].text === 'b fra fane 2', s);
    await ctx.close();
  });

  parts.push(async () => { // 3) + 4)
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await tick(one, ID.a);
    await edit(one, 'rename', { id: ID.b, text: 'eldre' });
    await close(one);
    await two.evaluate((id) => window.HK_MOCK._edit((db) => {
      db.items = db.items.filter((i) => i.id !== id);
      db.tombstones.push({ resource_type: 'item', resource_id: id });
    }), ID.a);
    await edit(two, 'rename', { id: ID.b, text: 'nyere' });
    await two.evaluate(() => window.HK_MOCK.setOffline(false));
    await settled(two);
    const s = await server(two);
    check('3: et punkt slettet på serveren gjenoppstår ikke', !s[ID.a] && !(await local(two))[ID.a], s);
    check('4: den nyeste endringen av samme punkt vinner', s[ID.b].text === 'nyere', s);
    await ctx.close();
  });

  parts.push(async () => { // 5)
    const { ctx, one, two } = await pair();
    await two.evaluate(() => { const i = document.createElement('input'); i.className = 'edit-input'; i.id = 'opptatt'; document.body.append(i); i.focus(); });
    await tick(one, ID.a);
    await close(one);
    await two.evaluate(() => window.__huskis.cloudCycle());
    check('5: midt i en redigering venter overleveringen', await handoffs(two) === 1 && (await local(two))[ID.a].done === false);
    await two.evaluate(() => document.getElementById('opptatt').remove());
    await settled(two);
    check('5: … og flettes inn etterpå', (await server(two))[ID.a].done === true);
    await ctx.close();
  });

  parts.push(async () => { // 6)
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await edit(one, 'add', { id: ID.ny, text: 'nytt' });
    await close(one);
    await two.evaluate(async (id) => {
      const k = Object.keys(localStorage).find((x) => x.includes(':tab:'));
      const s = JSON.parse(localStorage.getItem(k));
      delete s._base; delete s._baseV;
      localStorage.setItem(k, JSON.stringify(s));
      await window.HK_MOCK._edit((db) => {
        db.items = db.items.filter((i) => i.id !== id);
        db.tombstones.push({ resource_type: 'item', resource_id: id });
      });
      window.HK_MOCK.setOffline(false);
    }, ID.c);
    await settled(two);
    const s = await server(two);
    check('6: uten base gjenoppstår ingenting serveren har slettet', !s[ID.c], s);
    check('6: … men det nye punktet kommer med', !!s[ID.ny], s);
    await ctx.close();
  });

  parts.push(async () => { // 7)
    const { ctx, one, two } = await pair();
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await tick(one, ID.a);
    await one.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
    await close(one);
    check('7: en synket fane legger ikke igjen noe', await handoffs(two) === 0, await handoffs(two));
    await ctx.close();
  });

  parts.push(async () => { // 8) Fane 2 får ingen runder fra før radene lages til fane 1 er borte.
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    const ny2 = nr(8), ny3 = nr(9);
    for (const id of [ID.ny, ny2, ny3]) await edit(one, 'add', { id, text: 'synket' });
    await one.waitForFunction((id) => JSON.parse(localStorage.getItem('hk-mock-db')).items.some((i) => i.id === id)
      && window.__huskis.updateSafety().safe, ny3, { timeout: 15000, polling: 100 });
    await one.evaluate(() => window.HK_MOCK.setOffline(true));
    await edit(one, 'rename', { id: ID.ny, text: 'endret etterpå' });
    await edit(one, 'rename', { id: ny2, text: 'endret etterpå' });
    await one.evaluate((id) => {
      const card = window.__huskis.state.universes[0].groups[0].cards[0];
      card.items = card.items.filter((i) => i.id !== id);
      window.__huskis.state._tomb.items[id] = Date.now();
      window.__huskis.save();
    }, ny3);
    await close(one);
    check('oppsett: fane 2 har aldri sett radene', !(await local(two))[ID.ny]);
    await two.evaluate((id) => window.HK_MOCK._edit((db) => {
      db.items = db.items.filter((i) => i.id !== id);
    }), ny2);
    await two.evaluate(() => window.HK_MOCK.setOffline(false));
    await settled(two);
    const s = await server(two);
    check('8: endringen av en rad fane 2 aldri har hentet, er med', !!s[ID.ny] && s[ID.ny].text === 'endret etterpå', s);
    check('8: … en slik rad slettet på en annen enhet gjenoppstår ikke', !s[ny2], s);
    check('8: … og en slettet i fane 1 er slettet på serveren', !s[ny3], s);
    await ctx.close();
  });

  parts.push(async () => { // 9)
    const { ctx, one, two } = await pair(fullDB());
    await close(two);
    let page = one;
    const nye = [];
    const antall = [];
    for (let i = 0; i < 4; i++) {
      const id = '00000000-0000-4000-8000-0000000001' + i + '0';
      nye.push(id);
      await edit(page, 'add', { id, text: 'økt ' + i });
      const next = await (async () => { await close(page); return open(ctx, null, true); })();
      antall.push(await handoffs(next));
      page = next;
    }
    const typer = await page.evaluate(() => { const st = window.__huskis.state;
      return [st.ideas, st.noteProjects, st.notes, st.links].map((l) => l.length); });
    check('9 oppsett: kontoen har alle slags rader', JSON.stringify(typer) === '[2,2,3,1]', typer);
    check('9: fire økter uten nett legger igjen én overlevering', antall.every((n) => n === 1), antall);
    await page.evaluate(() => window.HK_MOCK.setOffline(false));
    await settled(page);
    const s = await server(page);
    check('9: … og alt fra dem er på serveren', nye.every((id) => !!s[id]), s);
    check('9: … og ingen overlevering ligger igjen', await handoffs(page) === 0);
    await ctx.close();
  });

  parts.push(async () => { // 10)
    const { ctx, one, two } = await pair();
    await close(two);
    await edit(one, 'add', { id: ID.ny, text: 'første' });
    await close(one);
    const page = await open(ctx, null, true);
    check('10 oppsett: en overlevering tar plass', await handoffs(page) === 1);
    await fillStorage(page);
    await edit(page, 'rename', { id: ID.b, text: 'x'.repeat(1500) });
    await close(page);
    const tre = await open(ctx, null, true);
    check('10: full lagring: endringen ligger i bufferen etter lukking',
      (await buffer(tre)).includes('x'.repeat(1500)) && (await local(tre))[ID.b].text.length === 1500);
    check('10: … og den forrige også', !!(await local(tre))[ID.ny]);
    await ctx.close();
  });

  parts.push(async () => { // 10) … en notatkø
    const { ctx, one, two } = await pair(fullDB());
    const gammel = await buffer(two);
    await close(two);
    await edit(one, 'add', { id: ID.ny, text: 'første' });
    await close(one);
    const page = await open(ctx, null, true);
    await page.waitForTimeout(300);
    // En annen fane har lagt sin eldre tilstand over bufferen: posten er eneste kopi på disken.
    await page.evaluate((b) => localStorage.setItem('mine-lister-v1:uMe', b), gammel);
    check('10 oppsett: bare overleveringen har endringen', await handoffs(page) === 1 && !gammel.includes(ID.ny));
    await fillStorage(page);
    const lagret = await page.evaluate(() => {
      const h = window.__huskis;
      return h.queueNoteDraft(h.state.notes[0].id, { title: 'Utkast', doc: { v: 1, blocks: [{ t: 'p', c: [{ s: 'x'.repeat(1500) }] }] } });
    });
    check('10: full lagring: notatutkastet får plass', lagret === true
      && await page.evaluate(() => (localStorage.getItem('hk-note-draft:uMe') || '').includes('x'.repeat(1500))));
    await page.waitForTimeout(300);
    check('10: … og bufferen bærer det overleveringen sikret', (await buffer(page)).includes(ID.ny));
    await ctx.close();
  });

  parts.push(async () => { // 11)
    const { ctx, one, two } = await pair();
    await duringDrop(two, 'newer', ID.b);
    await tick(one, ID.a);
    await close(one);
    await settled(two);
    const s = await server(two);
    check('11: noe nyere som kom under ryddingen, går ikke tapt', s[ID.b].text === 'nyere fra fane 1', s);
    check('11: … og ikke det første heller', s[ID.a].done === true, s);
    await ctx.close();
  });

  parts.push(async () => { // 12)
    const { ctx, one, two } = await pair();
    await duringDrop(two, 'fail');
    await tick(one, ID.a);
    await close(one);
    await two.waitForFunction((id) => window.__huskis.state.universes[0].groups[0].cards[0].items
      .some((i) => i.id === id && i.done), ID.a, { timeout: 15000, polling: 100 });
    await two.evaluate(() => window.__huskis.cloudCycle());
    check('12: overleveringen blir liggende når bufferen ikke kan skrives', await handoffs(two) === 1, await handoffs(two));
    await two.evaluate(() => { window.__gjenopprett(); window.__huskis.save(); });
    await settled(two);
    check('12: … og ryddes når det går igjen', await handoffs(two) === 0 && (await server(two))[ID.a].done === true);
    await ctx.close();
  });

  parts.push(async () => { // 13)
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await edit(one, 'add', { id: ID.ny, text: 'hemmelig' });
    await close(one);
    // Samme innhold, men lagt igjen av en annen konto på den samme enheten.
    await two.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.includes(':tab:'));
      localStorage.setItem(k.replace(':uMe:', ':uAnnen:'), localStorage.getItem(k));
      localStorage.removeItem(k);
      window.HK_MOCK.setOffline(false);
    });
    await edit(two, 'rename', { id: ID.b, text: 'mitt' });   // bufferen er fane 2 sin igjen
    await two.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
    await two.evaluate(() => window.__huskis.cloudCycle());
    const tre = await open(ctx);
    check('13: en annen kontos overlevering vises ikke', !(await local(two))[ID.ny] && !(await local(tre))[ID.ny]);
    check('13: … skrives ikke til kontoen', !(await server(tre))[ID.ny]);
    check('13: … og blir liggende til den kontoen', await handoffs(tre) === 1);
    await ctx.close();
  });

  parts.push(async () => { // 14)
    const { ctx, one, two } = await pair();
    const tre = await open(ctx);
    await tre.evaluate(() => window.HK_MOCK.setOffline(true));
    await duringDrop(two, 'offline');
    await tick(one, ID.a);
    await close(one);
    await two.waitForFunction((id) => window.HK_MOCK.isOffline() && window.__huskis.state.universes[0].groups[0].cards[0].items
      .some((i) => i.id === id && i.done), ID.a, { timeout: 15000, polling: 100 });
    check('14 oppsett: mottakeren nådde ikke serveren', !(await server(two))[ID.a].done);
    await close(two);
    check('14: mottakeren legger igjen det den tok over', await handoffs(tre) === 1, await handoffs(tre));
    await edit(tre, 'rename', { id: ID.b, text: 'b fra fane 3' });
    await tre.evaluate(() => window.HK_MOCK.setOffline(false));
    await settled(tre);
    const s = await server(tre);
    check('14: … så det når serveren fra den tredje fanen', s[ID.a].done === true && s[ID.b].text === 'b fra fane 3', s);
    await ctx.close();
  });

  parts.push(async () => { // 15) Fane 2 sletter kontoen: det `fireDeleteAccount` gjør med lagringen.
    for (const senere of [false, true]) {
      const { ctx, one, two } = await pair();
      await tick(one, ID.a);
      await one.waitForTimeout(300);   // bufferen er skrevet
      await two.evaluate(() => window.HK_MOCK.setOffline(true));
      await two.evaluate(() => {
        localStorage.setItem('hk-deleted-accounts', '["uMe"]');
        Object.keys(localStorage).filter((k) => k.startsWith('mine-lister-v1:uMe')).forEach((k) => localStorage.removeItem(k));
      });
      await one.waitForFunction(() => !localStorage.getItem('mine-lister-v1:uMe'), null, { timeout: 8000, polling: 20 });
      if (senere) { await tick(one, ID.b); await one.waitForTimeout(300); }
      await close(one);
      const poster = await two.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('mine-lister-v1:uMe')));
      check('15: ingenting av en slettet konto legges igjen' + (senere ? ', heller ikke etter en ny endring' : ''), !poster.length, poster);
      await ctx.close();
    }
    const { ctx, one, two } = await pair(fullDB());
    await tick(one, ID.a);
    await one.evaluate(() => window.dispatchEvent(new Event('pagehide')));   // bufferen er skrevet
    await one.evaluate((n) => window.__huskis.queueNoteDraft(n, { title: 'x', doc: { v: 1, blocks: [] } }), '00000000-0000-4000-8000-000000000231');
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await two.evaluate(() => {   // fanen som slettet, skriver heller ikke bufferen tilbake
      localStorage.setItem('hk-deleted-accounts', '["uMe"]');
      Object.keys(localStorage).filter((k) => k.split(':').includes('uMe')).forEach((k) => localStorage.removeItem(k));
      Storage.prototype.setItem = () => {};
    });
    // Slettingen når den andre fanens prosess et øyeblikk etter.
    await one.waitForFunction(() => !localStorage.getItem('mine-lister-v1:uMe'), null, { timeout: 8000, polling: 20 });
    await close(one);
    const rester = await two.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hk-note')));
    check('15: … heller ikke notattekst', !rester.length, rester);
    await ctx.close();
  });

  parts.push(async () => { // 15) … og den ekte slettingen
    const { ctx, one, two } = await pair();
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await two.evaluate(() => window.__huskis.openAccount());
    await openSub(two, 'profile');
    await two.click('#delete-account-btn');
    await two.waitForTimeout(350);
    await tick(one, ID.a);
    await one.evaluate(() => window.dispatchEvent(new Event('pagehide')));   // fane 1 skjules, men lever
    await two.waitForTimeout(250);
    check('15 oppsett: fane 1 har lagt igjen en post', await handoffs(two) === 1, await handoffs(two));
    // Nettet og slettingen i samme slengen, så ingen runde rekker å ta posten inn først.
    await two.evaluate(() => {
      window.HK_MOCK.setOffline(false);
      const felt = document.getElementById('delete-account-swipe');
      felt.focus();
      felt.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    await two.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 15000, polling: 100 });
    await two.waitForTimeout(250);
    check('15: kontosletting fjerner det andre faner har lagt igjen', await handoffs(two) === 0, await handoffs(two));
    await close(one);
    check('15: … og fane 1 legger ikke igjen noe nytt når den lukkes', await handoffs(two) === 0, await handoffs(two));
    await ctx.close();
  });

  parts.push(async () => { // 16)
    const db = buildDB();
    const F = { uni: nr(0) + 'u', group: nr(0) + 'g', card: nr(0) + 'c', item: nr(0) + 'i', shelf: nr(0) + 's', note: nr(0) + 'n' };
    const theirs = (x) => Object.assign({ owner_id: 'uAnna', trashed: false, locked: false, unlocked: false,
      invite_policy: 'inherit', ts: 1, org: 'a', pos: 7, pos_ts: 5, pos_org: 'z' }, x);
    db.profiles.push({ id: 'uAnna', email: 'anna@x.no', display_name: 'Anna', user_metadata: {} });
    db.universes.push(theirs({ id: F.uni, name: 'Annas område' }));
    db.groups.push(theirs({ id: F.group, universe_id: F.uni, name: 'Delt mappe' }));
    db.cards.push(theirs({ id: F.card, group_id: F.group, title: 'Delt liste', k: true, p: true, lab_ts: 0, lab_org: '' }));
    db.items.push(theirs({ id: F.item, card_id: F.card, text: 'delt punkt', done: false }));
    db.note_projects = [theirs({ id: F.shelf, name: 'Annas hylle', kind: 'note' })];
    db.note_folders = [];
    db.notes = [theirs({ id: F.note, project_id: F.shelf, folder_id: null, title: 'Delt notat', body: { v: 1, blocks: [] }, kind: 'note' })];
    const mem = (user, on, role, pos) => Object.assign({ id: 'm-' + user + JSON.stringify(on), user_id: user, universe_id: null,
      group_id: null, note_project_id: null, note_folder_id: null, note_id: null, role, pos, created_at: 1 }, on);
    db._rolesBackfilled = true;
    db.memberships = [mem(UID, { universe_id: ID.uni }, 'owner', 0), mem('uAnna', { universe_id: F.uni }, 'owner', 0),
      mem('uAnna', { note_project_id: F.shelf }, 'owner', 0),
      mem(UID, { group_id: F.group }, 'member', 3), mem(UID, { note_id: F.note }, 'member', 4)];
    // Fane 2 starter fra serveren, ikke fra bufferen, så den kjenner de virtuelle.
    const { ctx, one, two } = await pair(db, true);
    const frie = await two.evaluate(() => [window.__huskis.state.universes.some((u) => u._virtual),
      window.__huskis.state.noteProjects.some((p) => p._virtual)]);
    check('16 oppsett: mappen og notatet står i de virtuelle beholderne', frie.every(Boolean), frie);
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await close(one);
    const ny = await open(ctx, null, true);
    await ny.evaluate((f) => {
      const h = window.__huskis;
      const g = h.state.universes.flatMap((u) => u.groups).find((x) => x.id === f.group);
      const it = g.cards[0].items[0];
      const n = h.state.notes.find((x) => x.id === f.note);
      const u = h.state.universes[0];
      const now = Date.now();
      it.text = 'endret av meg'; it.ts = now;
      // En personlig omrokkering uten nett stemples som en vanlig flytting.
      [g, n, u].forEach((o) => { o.pos = 99; o.posTs = now; o.posOrg = 'x'; });
      h.save();
    }, F);
    await close(ny);
    const post = await two.evaluate(() => Object.keys(localStorage).filter((k) => k.includes(':tab:')).length);
    check('16 oppsett: en overlevering ligger klar', post === 1, post);
    await two.evaluate(() => window.HK_MOCK.setOffline(false));
    await settled(two);
    const s = await two.evaluate((f) => {
      const d = JSON.parse(localStorage.getItem('hk-mock-db'));
      const by = (t, id) => d[t].find((x) => x.id === id) || {};
      return { virtuelle: d.universes.concat(d.note_projects).filter((x) => x.id.startsWith('__')).length,
        item: by('items', f.item).text, group: by('groups', f.group), note: by('notes', f.note), uni: by('universes', f.egen) };
    }, Object.assign({ egen: ID.uni }, F));
    check('16: endringen i den delte mappen er på serveren', s.item === 'endret av meg', s.item);
    check('16: … ingen virtuell beholder er skrevet', s.virtuelle === 0, s.virtuelle);
    check('16: … mappen står der eieren har den', s.group.universe_id === F.uni && s.group.pos === 7 && s.group.pos_ts === 5, s.group);
    check('16: … og notatet', s.note.project_id === F.shelf && s.note.pos === 7 && s.note.pos_ts === 5, s.note);
    check('16: … og området mitt har ikke fått den personlige plassen', s.uni.pos === 0 && s.uni.pos_ts === 0, s.uni);
    const vis = await two.evaluate(() => window.__huskis.state.universes.concat(window.__huskis.state.noteProjects)
      .filter((x) => x.id.startsWith('__')).map((x) => !!x._virtual));
    check('16: … og mottakeren har bare sine egne virtuelle beholdere', vis.length === 2 && vis.every(Boolean), vis);
    await ctx.close();
  });

  parts.push(async () => { // 17)
    const { ctx, one, two } = await pair();
    await tick(one, ID.a);
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await one.evaluate(() => window.__huskis.logout());
    await one.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 15000, polling: 100 });
    await edit(two, 'rename', { id: ID.b, text: 'b fra fane 2' });
    await two.waitForTimeout(300);   // fane 2 har lagt seg over bufferen
    check('17 oppsett: overleveringen ligger der', await handoffs(two) === 1, await handoffs(two));
    await one.evaluate(async () => {
      window.HK_MOCK.setOffline(false);
      const a = window.__huskis.client.auth;
      await a.signInWithOtp({ email: 'me@x.no' });
      await a.verifyOtp({ email: 'me@x.no', token: window.HK_MOCK.otp('me@x.no'), type: 'email' });
    });
    await one.waitForFunction(() => window.__huskis.authUser && window.__huskis.lastMy, null, { timeout: 15000, polling: 100 });
    await settled(one);
    check('17: endringen fra før utloggingen er på serveren', (await server(one))[ID.a].done === true, await server(one));
    await ctx.close();
  });

  const N1 = '00000000-0000-4000-8000-000000000231', N2 = '00000000-0000-4000-8000-000000000232';
  // Åpner notatet og venter til økten er avklart mot serveren.
  const openNote = async (page, id) => {
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), id);
    await page.waitForFunction((n) => { const i = window.__huskis.noteLiveInfo; return i.id === n && !i.seedPending && !i.ops; },
      id, { timeout: 15000, polling: 100 });
  };
  const type = async (page, text) => {
    await page.click('#note-doc');
    await page.keyboard.press('Control+End');
    await page.keyboard.type(text);
  };
  const queue = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k + ':uMe') || '[]').length, key || 'hk-note-ops');
  // Teksten slik serverens logg alene gir den.
  const logText = (page, id) => page.evaluate((n) => {
    const h = window.__huskis;
    const doc = new window.Yjs.Doc();
    JSON.parse(localStorage.getItem('hk-mock-db')).note_updates.filter((u) => u.note_id === n).forEach((u) => {
      const raw = atob(u.payload.replace(/-/g, '+').replace(/_/g, '/'));
      window.Yjs.applyUpdate(doc, Uint8Array.from(raw, (c) => c.charCodeAt(0)));
    });
    return h.noteDocText(h.noteYDoc(doc));
  }, id);
  const delivered = (page) => page.waitForFunction(() => JSON.parse(localStorage.getItem('hk-note-ops:uMe') || '[]').length === 0,
    null, { timeout: 15000, polling: 100 }).catch(() => {});

  parts.push(async () => { // 18)
    const { ctx, one, two } = await pair(fullDB());
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await openNote(one, N1);
    await openNote(two, N2);
    await one.evaluate(() => window.HK_MOCK.setOffline(true));
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await type(one, ' FANE1');
    await close(one);
    check('18 oppsett: teksten venter i køen', await queue(two) > 0 && !/FANE1/.test(await logText(two, N1)));
    await type(two, ' FANE2');
    await two.waitForTimeout(400);   // fane 2 har skrevet sin egen rad i køen
    await two.evaluate(() => window.HK_MOCK.setOffline(false));
    await delivered(two);
    await settled(two);
    const s = [await logText(two, N1), await logText(two, N2), await queue(two)];
    check('18: teksten fra den lukkede fanen er på serveren', s[0] === 'Litt tekst FANE1', s);
    check('18: … og teksten fra fane 2', s[1] === 'Litt tekst FANE2', s);
    check('18: … og køen er tom', s[2] === 0, s);
    const tre = await open(ctx);
    await openNote(tre, N1);
    const vist = await tre.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('18: … og notatet viser den når det åpnes', vist === 'Litt tekst FANE1', vist);
    await ctx.close();
  });

  parts.push(async () => { // 19)
    const { ctx, one, two } = await pair(fullDB());
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await openNote(one, N1);
    await openNote(two, N1);
    await one.evaluate(() => window.HK_MOCK.setOffline(true));
    await type(one, ' FANE1');
    await close(one);
    await two.waitForFunction(() => /FANE1/.test(document.getElementById('note-doc').innerText),
      null, { timeout: 15000, polling: 100 }).catch(() => {});
    await type(two, ' FANE2');
    await two.waitForTimeout(400);
    await delivered(two);
    const s = [await two.evaluate(() => document.getElementById('note-doc').innerText.trim()), await logText(two, N1)];
    check('19: begge tekstene står i det åpne notatet', s[0] === 'Litt tekst FANE1 FANE2', s);
    check('19: … og på serveren', s[1] === 'Litt tekst FANE1 FANE2', s);
    await ctx.close();
  });

  parts.push(async () => { // 20)
    const { ctx, one, two } = await pair(fullDB());
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    // Serveren svarer på hentingen, men radene kommer aldri fram.
    await one.evaluate(() => {
      window.HK_MOCK.setOffline(false);
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_crdt_push' ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
    });
    await one.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    await one.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    await type(one, ' FANE1');
    await one.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 }).catch(() => {});
    await close(one);
    // Uten den lokale kopien må fane 2 så notatet selv.
    await two.evaluate(() => localStorage.removeItem('hk-note-crdt:uMe'));
    const rader = await two.evaluate((n) => JSON.parse(localStorage.getItem('hk-mock-db')).note_updates.filter((u) => u.note_id === n).length, N1);
    check('20 oppsett: frøet ligger bare i køen', rader === 0 && await queue(two) > 0, rader);
    // Fane 2 får projeksjonen med teksten i, men sender ingen rader før økten er avklart.
    await two.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (x, p) => (x === 'note_crdt_push' && !window.__slipp
        ? Promise.reject(new TypeError('Failed to fetch')) : rpc(x, p));
      window.HK_MOCK.setOffline(false);
    });
    await two.waitForFunction((n) => {
      const h = window.__huskis;
      return /FANE1/.test(h.noteDocText(h.state.notes.find((x) => x.id === n).doc));
    }, N1, { timeout: 15000, polling: 100 });
    const straks = await two.evaluate((n) => {
      window.__huskis.openNoteEditor(n);
      return document.getElementById('note-doc').innerText.trim();
    }, N1);
    check('20: teksten står der én gang også før serveren har svart', straks === 'Litt tekst FANE1', straks);
    await two.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    await two.evaluate(() => { window.__slipp = true; window.__huskis.cloudCycle(); });
    await delivered(two);
    const s = [await two.evaluate(() => document.getElementById('note-doc').innerText.trim()), await logText(two, N1)];
    check('20: teksten står der én gang', s.every((x) => x === 'Litt tekst FANE1'), s);
    await ctx.close();
  });

  parts.push(async () => { // 21)
    const { ctx, one, two } = await pair(fullDB());
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    const draft = (page, id, t) => page.evaluate(([n, x]) => window.__huskis.queueNoteDraft(n,
      { title: x, doc: { v: 1, blocks: [{ t: 'p', c: [{ s: x }] }] } }), [id, t]);
    await draft(one, N1, 'utkast 1');
    await close(one);
    await draft(two, N2, 'utkast 2');
    check('21: begge utkastene ligger på enheten', await queue(two, 'hk-note-draft') === 2, await queue(two, 'hk-note-draft'));
    await two.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteDrafts(); });
    const titler = await two.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.map((v) => v.title));
    check('21: … og begge når historikken', ['utkast 1', 'utkast 2'].every((t) => titler.filter((x) => x === t).length === 1), titler);
    check('21: … og køen er tom', await queue(two, 'hk-note-draft') === 0);
    await ctx.close();
  });

  parts.push(async () => { // 22)
    const { ctx, one, two } = await pair(fullDB());
    const ny = '00000000-0000-4000-8000-000000000239';
    // Fane 2 får et svar som ble bestilt FØR notatet og raden fantes, men som har noe annet nytt.
    await two.evaluate(([id, idea]) => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      window.__svart = new Promise((ferdig) => {
        c.rpc = async (n, p) => {
          if (n === 'note_crdt_push') throw new TypeError('Failed to fetch');
          const res = await rpc(n, p);
          if (n === 'get_my_doc' && !window.__lagt) {
            window.__lagt = true;
            res.data = JSON.parse(JSON.stringify(res.data));
            res.data.ideas.find((i) => i.id === idea).text = 'nytt fra serveren';
            localStorage.setItem('hk-note-ops:uMe', JSON.stringify([{ id: 'r1', note: id, u: 'AAA' }]));
            setTimeout(ferdig, 600);
          }
          return res;
        };
      });
      window.__huskis.cloudCycle();
    }, [ny, '00000000-0000-4000-8000-000000000212']);
    await two.evaluate(() => window.__svart);
    const brukt = await two.evaluate(() => window.__huskis.state.ideas.some((i) => i.text === 'nytt fra serveren'));
    check('22: raden for det nye notatet står i køen', brukt && await queue(two) === 1, { brukt, kø: await queue(two) });
    await ctx.close();
  });

  const byttTil = async (page, uid = 'uB') => {   // gjelder bare denne fanen
    await page.evaluate(async (email) => {
      const a = window.__huskis.client.auth;
      await a.signInWithOtp({ email });
      await a.verifyOtp({ email, token: window.HK_MOCK.otp(email), type: 'email' });
    }, uid === 'uB' ? 'b@x.no' : 'me@x.no');
    await page.waitForFunction((u) => window.__huskis.authUser && window.__huskis.authUser.id === u, uid, { timeout: 15000, polling: 100 });
  };
  const medBo = () => {
    const db = fullDB();
    db.profiles[0].user_metadata = SESSION.user_metadata;
    db.profiles.push({ id: 'uB', email: 'b@x.no', display_name: 'Bo', user_metadata: SESSION.user_metadata });
    return db;
  };
  // Bo eier bokhylla, og jeg er medlem.
  const hosBo = () => {
    const db = medBo(), P = db.note_projects[0].id;
    [db.note_projects[0], db.note_folders[0]].concat(db.notes.slice(0, 2)).forEach((o) => { o.owner_id = 'uB'; });
    ['uB', 'uMe'].forEach((u) => db.memberships.push({ id: 'm-' + u, user_id: u, universe_id: null, group_id: null,
      note_project_id: P, note_folder_id: null, note_id: null, role: u === 'uB' ? 'owner' : 'member', pos: 0, created_at: 1 }));
    return db;
  };
  // Alle beskjedene fra nå av, ikke bare den siste.
  const hør = (page) => page.evaluate(() => {
    window.__sagt = [];
    setInterval(() => { const t = document.getElementById('toast'); if (t && t.classList.contains('show')) window.__sagt.push(t.textContent); }, 50);
  });
  const hørt = async (page) => [...new Set(await page.evaluate(() => window.__sagt))];
  const toastText = (page) => page.evaluate(() => { const t = document.getElementById('toast'); return t && t.classList.contains('show') ? t.textContent : ''; });

  parts.push(async () => { // 23)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const db = fullDB();
    db.profiles.push({ id: 'uB', email: 'b@x.no', display_name: 'Bo', user_metadata: SESSION.user_metadata });
    const page = await open(ctx, db);
    await openNote(page, N1);
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      window.__sendt = [];
      c.rpc = (n, p) => {
        if (n !== 'note_crdt_push' && n !== 'note_version_save') return rpc(n, p);
        window.__sendt.push(window.__huskis.authUser.id);
        return Promise.reject(new TypeError('Failed to fetch'));
      };
    });
    await type(page, ' FRA A');
    await page.evaluate((n) => window.__huskis.queueNoteDraft(n, { title: 'A', doc: { v: 1, blocks: [] } }), N1);
    await page.waitForFunction(() => window.__huskis.noteLiveInfo.ops > 0, null, { timeout: 15000, polling: 100 });
    await page.evaluate(async () => {
      const a = window.__huskis.client.auth;
      await a.signInWithOtp({ email: 'b@x.no' });
      await a.verifyOtp({ email: 'b@x.no', token: window.HK_MOCK.otp('b@x.no'), type: 'email' });
    });
    await page.waitForFunction(() => window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
      && window.__huskis.lastMy, null, { timeout: 15000, polling: 100 });
    await page.evaluate(async () => { await window.__huskis.pushNoteOps(); await window.__huskis.pushNoteDrafts(); });
    const s = await page.evaluate(() => ({ ops: window.__huskis.noteLiveInfo.ops, økt: window.__huskis.noteLiveInfo.id,
      utkast: window.__huskis.noteDraftsInfo.count, sendt: window.__sendt.filter((u) => u === 'uB').length,
      b: ['hk-note-ops:uB', 'hk-note-draft:uB', 'hk-note-crdt:uB'].filter((k) => /[a-z]/.test(localStorage.getItem(k) || '')) }));
    check('23: den nye kontoen har ingenting fra den forrige', !s.ops && !s.økt && !s.utkast && !s.sendt && !s.b.length, s);
    check('23: … og den forriges køer ligger i dens egen post',
      await queue(page) > 0 && await queue(page, 'hk-note-draft') === 1, [await queue(page), await queue(page, 'hk-note-draft')]);
    await ctx.close();
  });

  parts.push(async () => { // 23b)
    // Fanen som skrev utkastet, går over til en annen konto, men lukkes ikke.
    const { ctx, one, two } = await pair(medBo());
    await one.evaluate((n) => window.__huskis.queueNoteDraft(n,
      { title: 'forlatt', doc: { v: 1, blocks: [{ t: 'p', c: [{ s: 'x' }] }] } }), N1);
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await byttTil(one);
    const fortsatt = await two.evaluate(() => window.__huskis.authUser.id);
    await two.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteDrafts(); });
    const titler = await two.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.map((v) => v.title));
    check('23b: utkastet til en fane som har byttet konto, leveres av naboen', fortsatt === 'uMe' && titler.includes('forlatt'), { fortsatt, titler });
    await ctx.close();
  });

  for (const ut of ['lukkes', 'logger ut', 'bytter konto']) parts.push(async () => { // 24)
    // Kollisjonen selv: en annen fane skrev den felles posten i samme øyeblikk
    // som raden, og fanen er ute av kontoen før neste skriving.
    const { ctx, one, two } = await pair(medBo());
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await openNote(one, N1);
    await one.evaluate(() => window.HK_MOCK.setOffline(true));
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await type(one, ' SIST');
    await one.waitForFunction(() => window.__huskis.noteLiveInfo.ops > 0, null, { timeout: 8000, polling: 50 });
    await one.waitForTimeout(300);
    await two.evaluate(() => localStorage.setItem('hk-note-ops:uMe', '[]'));
    if (ut === 'lukkes') await close(one);
    if (ut === 'logger ut') {
      await one.evaluate(() => { window.__huskis.client.auth.signOut({ scope: 'local' }); });
      await one.waitForFunction(() => !window.__huskis.authUser, null, { timeout: 15000, polling: 50 });
    }
    if (ut === 'bytter konto') { await one.evaluate(() => window.HK_MOCK.setOffline(false)); await byttTil(one); }
    await two.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteOps(); });
    await two.waitForTimeout(300);
    const poster = () => two.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('hk-note-ops:uMe:tab:')).length);
    check('24: raden som ble borte i en kollisjon, er levert likevel når fanen ' + ut, await logText(two, N1) === 'Litt tekst SIST', await logText(two, N1));
    check('24: … og fanens egen post er ryddet (' + ut + ')', await poster() === 0, await poster());
    await ctx.close();
  });

  parts.push(async () => { // 24) … og kommer fanen tilbake til kontoen, står den første raden fortsatt
    const { ctx, one, two } = await pair(medBo());
    await one.evaluate(() => {
      window.HK_MOCK.setOffline(false);
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_crdt_push' && window.__nei ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
    });
    await openNote(one, N1);
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    const skrivOgMist = async (t) => {
      await one.evaluate(() => { window.__nei = true; });
      await type(one, t);
      await one.waitForFunction((t) => (window.__huskis.noteLiveInfo.ops > 0) && document.getElementById('note-doc').innerText.includes(t.trim()), t, { timeout: 8000, polling: 50 });
      await one.waitForTimeout(400);
      await two.evaluate(() => localStorage.setItem('hk-note-ops:uMe', '[]'));
    };
    await skrivOgMist(' EN');
    await byttTil(one);
    await byttTil(one, 'uMe');
    await one.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    await one.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    await skrivOgMist(' TO');
    await close(one);
    await two.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteOps(); });
    await two.waitForTimeout(300);
    check('24: begge radene leveres når fanen har vært innom en annen konto', await logText(two, N1) === 'Litt tekst EN TO', await logText(two, N1));
    await ctx.close();
  });

  parts.push(async () => { // 25)
    const { ctx, one, two } = await pair(fullDB());
    const ukjent = '00000000-0000-4000-8000-000000000238';
    await one.evaluate((id) => window.__huskis.queueNoteDraft(id, { title: 'levende', doc: { v: 1, blocks: [{ t: 'p', c: [{ s: 'x' }] }] } }), N1);
    await two.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteDrafts(); });
    const titler = () => two.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.map((v) => v.title));
    check('25: et utkast fra en fane som lever, sendes ikke av naboen', !(await titler()).includes('levende'), await titler());
    // Et notat denne fanen ikke kjenner, er ikke et slettet notat.
    await two.evaluate((id) => localStorage.setItem('hk-note-draft:uMe', JSON.stringify(
      JSON.parse(localStorage.getItem('hk-note-draft:uMe') || '[]').concat({ id: crypto.randomUUID(), note: id, title: 'ukjent',
        doc: { v: 1, blocks: [] } }))), ukjent);
    await two.evaluate(() => window.__huskis.pushNoteDrafts());
    check('25: et utkast for et ukjent notat blir liggende', await two.evaluate(() => (localStorage.getItem('hk-note-draft:uMe') || '').includes('ukjent')));
    await close(one);
    await two.evaluate(() => window.__huskis.pushNoteDrafts());
    check('25: … men sendes når fanen er borte', (await titler()).includes('levende'), await titler());
    const toast = () => two.evaluate(() => { const t = document.getElementById('toast'); return t && t.classList.contains('show') ? t.textContent : ''; });
    check('25: ingen beskjed før notatet åpnes', !/Historikk/.test(await toast()), await toast());
    await two.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    check('25: den som åpner notatet, får vite at teksten ligger i Historikk', /Historikk/.test(await toast()), await toast());
    await two.evaluate((n) => { window.__huskis.closeNoteEditor(); document.getElementById('toast').classList.remove('show'); window.__huskis.openNoteEditor(n); }, N1);
    check('25: … én gang', !/Historikk/.test(await toast()), await toast());
    await ctx.close();
  });

  parts.push(async () => { // 26)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await openNote(page, N1);
    const toast = () => page.evaluate(() => { const t = document.getElementById('toast'); return t && t.classList.contains('show') ? t.textContent : ''; });
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_crdt_push' ? Promise.resolve({ data: null, error: { code: '42501', message: 'mangler skriverett' } }) : rpc(n, p));
    });
    await type(page, ' TAPT');
    await page.waitForFunction(() => { const t = document.getElementById('toast'); return t && /ble ikke lagret/.test(t.textContent); },
      null, { timeout: 8000, polling: 100 }).catch(() => {});
    check('26: tekst som aldri kan leveres, meldes med navnet på notatet', /«Notat»[^]*ble ikke lagret/.test(await toast()), await toast());
    await ctx.close();
  });

  for (const [navn, åpent, svarer] of [['åpent', true, true], ['åpent, uten svar om samskrivingen ennå', true, false], ['lukket', false, true]]) {
    parts.push(async () => { // 26b)
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
      const page = await open(ctx, fullDB());
      await page.evaluate((svarer) => {
        const c = window.__huskis.client, rpc = c.rpc.bind(c);
        c.rpc = (n, p) => (n === 'note_crdt_push' || (!svarer && n === 'note_crdt_load')
          ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
      }, svarer);
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
      if (svarer) await page.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
      await type(page, ' TAPT');
      await page.waitForTimeout(600);
      if (!åpent) await page.evaluate(() => window.__huskis.closeNoteEditor());
      await page.evaluate((id) => window.HK_MOCK._edit((db) => { db.notes = db.notes.filter((n) => n.id !== id); }), N1);
      await page.evaluate(() => window.__huskis.cloudCycle());
      await page.waitForFunction((n) => !window.__huskis.state.notes.some((x) => x.id === n), N1, { timeout: 15000, polling: 100 });
      await page.waitForTimeout(300);
      const t = await toastText(page);
      check('26b: notatet forsvant (' + navn + '): det som ikke ble lagret, meldes med navnet', /«Notat»[^]*ble ikke lagret/.test(t), t);
      if (åpent) check('26b: … sammen med at tilgangen er borte (' + navn + ')', /ikke lenger tilgang til notatet/.test(t), t);
      await ctx.close();
    });
  }

  parts.push(async () => { // 26b) … et lukket og et åpent i samme runde
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    await openNote(page, N1); await openNote(page, N2);
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    for (const n of [N1, N2]) {
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), n);
      await type(page, ' TAPT');
      await page.waitForTimeout(400);
    }
    await page.evaluate(() => {
      window.HK_MOCK.setOffline(false);
      return window.HK_MOCK._edit((db) => { db.memberships = db.memberships.filter((m) => m.user_id !== 'uMe'); });
    });
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForFunction((n) => !window.__huskis.state.notes.some((x) => x.id === n), N1, { timeout: 15000, polling: 100 });
    await page.waitForTimeout(500);
    const t = await toastText(page);
    check('26b: flere notater mistet tekst: alle nevnes, sammen med tilgangen',
      /ikke lenger tilgang til ett eller flere notater/.test(t) && t.includes('«Notat»') && t.includes('«Fritt»') && /ble ikke lagret/.test(t), t);
    await ctx.close();
  });

  for (const vei of ['hentingen av notatet nektes', 'notatet er borte fra kontoen']) parts.push(async () => { // 26b) … det aller siste
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await openNote(page, N1);
    await page.click('#note-doc');
    await page.evaluate(([n, nektes]) => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      let skrevet = false;
      // Tegnene kommer i samme øyeblikk som svaret, før arket er lest.
      const skriv = () => { if (!skrevet) { skrevet = true; document.execCommand('insertText', false, 'SIST'); } };
      c.rpc = async (navn, p) => {
        if (navn === 'note_crdt_push') throw new TypeError('Failed to fetch');
        if (nektes && navn === 'note_crdt_since') { skriv(); return { data: null, error: { code: '42501', message: 'mangler lesetilgang' } }; }
        const svar = await rpc(navn, p);
        if (!nektes && navn === 'get_my_doc') { svar.data = JSON.parse(JSON.stringify(svar.data)); svar.data.notes = svar.data.notes.filter((x) => x.id !== n); skriv(); }
        return svar;
      };
      if (!nektes) window.__huskis.cloudCycle();
    }, [N1, /nektes/.test(vei)]);
    await page.waitForFunction(() => /ble ikke lagret/.test((document.getElementById('toast') || {}).textContent), null, { timeout: 8000, polling: 50 }).catch(() => {});
    check('26b: også det som ennå bare sto i arket, meldes (' + vei + ')', /«Notat»[^]*ble ikke lagret/.test(await toastText(page)), await toastText(page));
    await ctx.close();
  });

  for (const [navn, sådd, lukk, faner] of [['åpent', true, false, 1], ['åpent, aldri samskrevet', false, false, 1],
    ['lukket og åpnet igjen', true, true, 1], ['åpent i to faner', true, false, 2]]) parts.push(async () => { // 32)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    const lås = (på) => page.evaluate(([id, på]) => window.HK_MOCK._edit((db) => {
      Object.assign(db.notes.find((n) => n.id === id), { locked: på });
      db.note_mark = (db.note_mark || 1) + 1;
    }), [N1, på]);
    const annen = faner > 1 ? await open(ctx) : null;
    if (sådd) await openNote(page, N1);
    else {
      await page.evaluate(() => {
        const c = window.__huskis.client, rpc = c.rpc.bind(c);
        c.rpc = (n, p) => (n === 'note_crdt_push' && !window.__slipp ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
      });
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
      await page.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    }
    if (annen) await openNote(annen, N1);
    for (const p of [page, annen].filter(Boolean)) await p.evaluate(() => window.HK_MOCK.setOffline(true));
    await type(page, ' AVVIST');
    await page.waitForTimeout(500);
    // Den andre fanen fletter inn raden fra køen før serveren har svart.
    if (annen) await annen.waitForFunction(() => document.getElementById('note-doc').innerText.includes('AVVIST')
      || (window.__huskis.pushNoteOps(), false), null, { timeout: 8000, polling: 100 });
    await lås(true);
    await page.evaluate(() => { window.__slipp = true; window.HK_MOCK.setOffline(false); return window.__huskis.pushNoteOps(); });
    await page.waitForFunction(() => /ble ikke lagret/.test((document.getElementById('toast') || {}).textContent), null, { timeout: 15000, polling: 50 }).catch(() => {});
    const beskjed = await toastText(page);
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForFunction(() => !document.getElementById('note-doc').innerText.includes('AVVIST'), null, { timeout: 8000, polling: 100 }).catch(() => {});
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('32: avvist i et låst notat (' + navn + '): meldes, og arket viser det serveren har', /ble ikke lagret/.test(beskjed) && ark === 'Litt tekst', [beskjed, ark]);
    if (lukk) await page.evaluate(() => window.__huskis.closeNoteEditor());
    if (annen) {
      await annen.evaluate(() => window.HK_MOCK.setOffline(false));
      await annen.waitForFunction(() => !document.getElementById('note-doc').innerText.includes('AVVIST'), null, { timeout: 8000, polling: 100 }).catch(() => {});
    }
    await lås(false);
    const skriver = annen || page;
    await skriver.evaluate(() => window.__huskis.cloudCycle());
    if (lukk) await openNote(skriver, N1);
    await skriver.waitForFunction(() => document.getElementById('note-doc').contentEditable === 'true', null, { timeout: 15000, polling: 100 });
    await type(skriver, ' ETTER');
    await skriver.waitForTimeout(400);
    await skriver.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    await delivered(skriver);
    await skriver.waitForTimeout(300);
    check('32: … det som skrives etterpå, når serveren (' + navn + ')', await logText(skriver, N1) === 'Litt tekst ETTER', await logText(skriver, N1));
    await ctx.close();
  });

  for (const navn of ['avvist mens det var lukket', 'åpnet mens det var låst']) parts.push(async () => { // 32)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const db = hosBo(), lukket = /lukket/.test(navn);
    db.notes[0].locked = !lukket;
    const page = await open(ctx, db);
    const lås = (på) => page.evaluate(([id, på]) => window.HK_MOCK._edit((db) => {
      db.notes.find((n) => n.id === id).locked = på;
    }), [N1, på]);
    if (lukket) {
      await openNote(page, N1);
      await page.evaluate(() => window.HK_MOCK.setOffline(true));
      await type(page, ' AVVIST');
      await page.waitForTimeout(400);
      await page.evaluate(() => window.__huskis.closeNoteEditor());
      await lås(true);
      await page.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.pushNoteOps(); await window.__huskis.cloudCycle(); });
      check('32: … og det meldes (' + navn + ')', /«Notat»[^]*ble ikke lagret/.test(await toastText(page)), await toastText(page));
    } else {
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
      await page.waitForTimeout(800);   // hentingen har svart: loggen er tom
    }
    await lås(false);
    await page.evaluate(() => window.__huskis.cloudCycle());
    if (lukket) await openNote(page, N1);
    await page.waitForFunction(() => document.getElementById('note-doc').contentEditable === 'true', null, { timeout: 15000, polling: 100 });
    await type(page, ' ETTER');
    await page.waitForTimeout(400);
    await page.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return !i.seedPending && !i.ops; }, null, { timeout: 15000, polling: 100 });
    await page.waitForTimeout(300);
    check('32: … det som skrives etter at låsen er tatt av, når serveren (' + navn + ')', await logText(page, N1) === 'Litt tekst ETTER', await logText(page, N1));
    await ctx.close();
  });

  parts.push(async () => { // 33)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, buildDB());
    await tick(page, ID.a);
    await page.waitForTimeout(400);
    await page.evaluate(() => localStorage.removeItem('mine-lister-v1:uMe'));
    await tick(page, ID.b);
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForFunction(() => (localStorage.getItem('mine-lister-v1:uMe') || '').includes('Liste'), null, { timeout: 15000, polling: 100 }).catch(() => {});
    check('33: kontoen finnes, så bufferen kommer tilbake', (await buffer(page) || '').includes('Liste'));
    await ctx.close();
  });

  parts.push(async () => { // 33) … uten nett, og fanen lukkes
    const { ctx, one, two } = await pair();
    await two.evaluate(() => {   // de andre fanene skriver ikke noe tilbake
      window.HK_MOCK.setOffline(true);
      const sett = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (!k.startsWith('mine-lister-v1')) sett.call(this, k, v); };
      Object.keys(localStorage).filter((k) => k.startsWith('mine-lister-v1')).forEach((k) => localStorage.removeItem(k));
    });
    await one.waitForFunction(() => !localStorage.getItem('mine-lister-v1:uMe'), null, { timeout: 8000, polling: 20 });
    await tick(one, ID.b);
    await close(one);
    const tre = await open(ctx, null, true);
    check('33: … også uten nett, når fanen lukkes før serveren har svart', (await local(tre))[ID.b].done === true, await local(tre));
    await ctx.close();
  });

  parts.push(async () => { // 34)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      window.__nektet = 0;
      c.rpc = async (n, p) => {
        const svar = await rpc(n, p);
        if (n === 'note_crdt_load' && svar.error) window.__nektet++;
        return svar;
      };
      window.__huskis.addNote();
    });
    const ord = Array.from({ length: 40 }, (_, i) => 'ord' + i).join(' ');
    await page.click('#note-doc');
    await page.keyboard.type(ord, { delay: 25 });
    await page.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return i && !i.seedPending && !i.ops; }, null, { timeout: 20000, polling: 100 }).catch(() => {});
    await page.waitForTimeout(600);
    const id = await page.evaluate(() => window.__huskis.noteLiveInfo.id);
    check('34 oppsett: serveren kjente ikke notatet ved første henting', await page.evaluate(() => window.__nektet > 0));
    check('34: alt som skrives i et nytt notat, når serveren', await logText(page, id) === ord, await logText(page, id));
    check('34: … uten en beskjed om at noe ikke ble lagret', !/ble ikke lagret/.test(await toastText(page)), await toastText(page));
    await ctx.close();
  });

  for (const vei of ['editoren lukkes', 'siden lastes på nytt', 'fanen lukkes']) parts.push(async () => { // 34) … uten nett
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    let page = await open(ctx, fullDB());
    await page.evaluate(() => { window.HK_MOCK.setOffline(true); window.__huskis.addNote(); });
    await type(page, 'skrevet uten nett');
    await page.waitForTimeout(400);
    const id = await page.evaluate(() => window.__huskis.noteLiveInfo.id);
    if (vei === 'editoren lukkes') {
      await page.evaluate(() => window.__huskis.closeNoteEditor());
      check('34 oppsett: et utkast venter', await page.evaluate((id) => (localStorage.getItem('hk-note-draft:uMe') || '').includes(id), id));
      await page.evaluate(() => window.HK_MOCK.setOffline(false));
    } else if (vei === 'fanen lukkes') {
      const ny = await ctx.newPage();
      await ny.goto(BASE + '/favicon.svg');
      await close(page);
      await ny.close();
      page = await open(ctx);
    } else await page.goto(BASE + '/?mock=1');
    // Alle beskjedene underveis, ikke bare den siste.
    await page.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000, polling: 50 });
    await hør(page);
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.some((n) => n.id === id)
      && window.__huskis.lastMy.notes.some((n) => n.id === id), id, { timeout: 15000, polling: 100 }).catch(() => {});
    await page.evaluate(() => window.__huskis.pushNoteDrafts());
    check('34: utkastet er ryddet når raden er synket (' + vei + ')', !await page.evaluate((id) => Object.keys(localStorage)
      .some((k) => k.startsWith('hk-note-draft') && localStorage.getItem(k).includes(id)), id));
    await openNote(page, id);
    await page.waitForTimeout(300);
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('34: et nytt notat laget uten nett kommer fram (' + vei + ')', ark === 'skrevet uten nett' && await logText(page, id) === ark, [ark, await logText(page, id)]);
    const sagt = await hørt(page);
    check('34: … uten beskjed om tapt eller reddet tekst (' + vei + ')', !sagt.some((t) => /ikke lagret|Historikk/.test(t)), sagt);
    await ctx.close();
  });

  parts.push(async () => { // 34) … og utkastkøen imens
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await openNote(page, N1);
    await page.evaluate(() => window.__huskis.closeNoteEditor());
    const titler = () => page.evaluate(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions.map((v) => v.title));
    const doc = (s) => ({ v: 1, blocks: [{ t: 'p', c: [{ s }] }] });
    await page.evaluate(async ([n, doc]) => {
      const h = window.__huskis;
      window.HK_MOCK.setOffline(true);
      const ny = h.addNote().id;
      h.closeNoteEditor();
      h.queueNoteDraft(ny, { title: 'usynket', doc });
      h.queueNoteDraft(n, { title: 'kjent', doc });
      window.HK_MOCK.setOffline(false);
      await h.pushNoteDrafts();
    }, [N1, doc('x')]);
    check('34: et utkast for et usynket notat venter, uten å stoppe de andre', (await titler()).includes('kjent')
      && await page.evaluate(() => (localStorage.getItem('hk-note-draft:uMe') || '').includes('usynket')), await titler());
    // Er notatet samskrevet, viser neste åpning loggen, ikke `body`.
    await page.evaluate(([id, body]) => window.HK_MOCK._edit((db) => {
      Object.assign(db.notes.find((n) => n.id === id), { body, ts: Date.now() });
      db.note_mark = (db.note_mark || 1) + 1;
    }), [N1, doc('bare i body')]);
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForFunction((id) => JSON.stringify(window.__huskis.lastMy.notes.find((n) => n.id === id).body).includes('bare i body'), N1, { timeout: 15000, polling: 100 });
    await page.evaluate(async ([n, doc]) => { window.__huskis.queueNoteDraft(n, { title: 'samskrevet', doc }); await window.__huskis.pushNoteDrafts(); }, [N1, doc('bare i body')]);
    check('34: … og tekst som bare står i projeksjonen til et samskrevet notat, legges i historikken', (await titler()).includes('samskrevet'), await titler());
    await ctx.close();
  });

  const historikk = (page, id) => page.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions
    .filter((v) => v.note_id === id).map((v) => JSON.stringify(v.doc || v.body || v)), id);
  const utkast = (page, id) => page.evaluate((id) => Object.keys(localStorage)
    .filter((k) => k.startsWith('hk-note-draft')).flatMap((k) => JSON.parse(localStorage.getItem(k)))
    .filter((d) => d.note === id).length, id);
  const utenUtkast = (page, id) => page.waitForFunction((id) => !Object.keys(localStorage)
    .some((k) => k.startsWith('hk-note-draft') && localStorage.getItem(k).includes(id)), id, { timeout: 15000, polling: 100 }).catch(() => {});
  const skrivUtenNett = async (page, id, ...biter) => {
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    for (const bit of biter) {
      if (id) await page.evaluate((n) => window.__huskis.openNoteEditor(n), id);
      else id = await page.evaluate(() => window.__huskis.addNote().id);
      await type(page, bit);
      await page.waitForTimeout(400);
      await page.evaluate(() => window.__huskis.closeNoteEditor());
    }
    return id;
  };
  for (const [navn, nytt, biter, hvordan, tekst] of [
    ['eksisterende notat', false, [' UTEN'], 'samme side', 'Litt tekst UTEN'],
    ['eksisterende notat, lastet på nytt', false, [' UTEN'], 'lastet på nytt', 'Litt tekst UTEN'],
    ['to økter i et eksisterende notat', false, [' UTEN', ' NETT'], 'samme side', 'Litt tekst UTEN NETT'],
    ['to økter i et nytt notat', true, ['første', ' andre'], 'samme side', 'første andre'],
  ]) parts.push(async () => { // 39)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await hør(page);
    const id = await skrivUtenNett(page, nytt ? null : N1, ...biter);
    check('39 oppsett: ett utkast venter (' + navn + ')', await utkast(page, id) === 1, await utkast(page, id));
    const før = await hørt(page);
    if (hvordan === 'lastet på nytt') {
      await page.goto(BASE + '/?mock=1');
      await page.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000, polling: 50 });
      await hør(page);
    } else await page.evaluate(() => { window.HK_MOCK.setOffline(false); });
    await page.evaluate(() => window.__huskis.cloudCycle());
    await utenUtkast(page, id);
    check('39: utkastet er avgjort (' + navn + ')', !await utkast(page, id));
    await openNote(page, id);
    await page.waitForTimeout(300);
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('39: teksten står i notatet (' + navn + ')', ark === tekst && await logText(page, id) === tekst, [ark, await logText(page, id)]);
    const sagt = før.concat(await hørt(page));
    check('39: … uten en beskjed om Historikk (' + navn + ')', !sagt.some((t) => /ikke lagret|Historikk/.test(t)), sagt);
    await ctx.close();
  });

  for (const navn of ['loggen er tom', 'en annen fane har sådd notatet', 'serveren avviser notatet']) parts.push(async () => { // 39) … åpnet før utkastet er avgjort
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await hør(page);
    await skrivUtenNett(page, N1, ' UTEN');
    const avvis = /avviser/.test(navn);
    await page.evaluate((avvis) => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_version_save' && !window.__slipp ? Promise.reject(new TypeError('Failed to fetch'))
        : avvis && n === 'note_crdt_push' ? Promise.resolve({ data: null, error: { code: '42501', message: 'mangler skriverett' } }) : rpc(n, p));
      window.HK_MOCK.setOffline(false);
      return window.__huskis.cloudCycle();
    }, avvis);
    await page.waitForFunction((id) => JSON.stringify(window.__huskis.lastMy.notes.find((n) => n.id === id).body).includes('UTEN'), N1, { timeout: 15000, polling: 100 });
    if (/annen fane/.test(navn)) { const to = await open(ctx); await openNote(to, N1); await delivered(to); await close(to); }
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    if (avvis) {
      await page.waitForFunction(() => /ble ikke lagret/.test((document.getElementById('toast') || {}).textContent), null, { timeout: 8000, polling: 50 }).catch(() => {});
      check('39: avvises notatet som bar utkastet, meldes det', /ble ikke lagret/.test(await toastText(page)), await hørt(page));
    } else {
      await page.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
      await type(page, ' VIDERE');
      await page.waitForTimeout(400);
      await delivered(page);
      await page.evaluate(() => { window.__huskis.closeNoteEditor(); window.__slipp = true; return window.__huskis.cloudCycle(); });
      await utenUtkast(page, N1);
      await openNote(page, N1);
      await page.waitForTimeout(200);
      const sagt = await hørt(page);
      check('39: skrives det videre før utkastet er avgjort, kommer ingen beskjed (' + navn + ')',
        await logText(page, N1) === 'Litt tekst UTEN VIDERE' && !sagt.some((t) => /ikke lagret|Historikk/.test(t)), [await logText(page, N1), sagt]);
    }
    await ctx.close();
  });

  for (const åpent of [false, true]) parts.push(async () => { // 39) … en annen skrev imens
    const { ctx, one, two } = await pair(fullDB());
    await hør(one);
    if (åpent) {
      await one.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
      await type(one, ' MITT');
      await one.waitForTimeout(400);
    } else await skrivUtenNett(one, N1, ' MITT');
    await openNote(two, N1);
    await type(two, ' ANDRES');
    await two.waitForTimeout(400);
    await delivered(two);
    await two.evaluate(() => window.__huskis.closeNoteEditor());
    await two.evaluate(() => window.__huskis.cloudCycle());
    await one.evaluate(() => {   // historikken svarer først når testen sier det
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_version_save' && !window.__slipp ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
      window.HK_MOCK.setOffline(false);
      return window.__huskis.cloudCycle();
    });
    if (åpent) {
      await one.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
      await one.waitForTimeout(150);
      const t = await toastText(one);
      check('39: en annen skrev imens, og notatet står åpent: brukeren får vite det med en gang', /Notatet var endret et annet sted/.test(t), t);
    }
    await one.evaluate(() => { window.__slipp = true; return window.__huskis.cloudCycle(); });
    await utenUtkast(one, N1);
    if (!åpent) await openNote(one, N1);
    await one.waitForTimeout(300);
    const sagt = await hørt(one), hist = await historikk(one, N1);
    check('39: en annen skrev imens (' + (åpent ? 'åpent' : 'lukket') + '): teksten ligger i historikken', hist.some((h) => h.includes('MITT')), hist);
    check('39: … og brukeren får vite det (' + (åpent ? 'åpent' : 'lukket') + ')', sagt.some((t) => /Det ligger i Historikk/.test(t)), sagt);
    await ctx.close();
  });

  for (const hvem of ['uB', 'uMe']) for (const sist of ['åpent', 'lukket']) for (const senestSkrevet of ['først på nett', 'sist på nett']) {
    parts.push(async () => { // 40)
      const navn = [hvem === 'uB' ? 'to brukere' : 'to faner', sist, 'senest skrevet: ' + senestSkrevet].join(', ');
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
      const kari = await open(ctx, hosBo());
      const annen = await open(ctx);
      if (hvem === 'uB') {
        await annen.evaluate((s) => sessionStorage.setItem('hk-mock-session', JSON.stringify(s)), Object.assign({}, SESSION, { id: 'uB', email: 'b@x.no' }));
        await annen.goto(BASE + '/?mock=1');
        await annen.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
          && window.__huskis.lastMy && window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
      }
      const sider = [kari, annen];
      for (const p of sider) { await hør(p); await p.evaluate(() => window.HK_MOCK.setOffline(true)); }
      const skriv = async (p, tekst, lukk) => {
        await p.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
        await type(p, tekst);
        await p.waitForTimeout(400);
        if (lukk) await p.evaluate(() => window.__huskis.closeNoteEditor());
      };
      const ord = [() => skriv(kari, ' KARI', true), () => skriv(annen, ' ANNEN', sist === 'lukket')];
      for (const f of senestSkrevet === 'sist på nett' ? ord : ord.reverse()) await f();
      // Kari først på nett, og utkastet hennes avgjøres før den andre kommer.
      await kari.evaluate(() => { window.HK_MOCK.setOffline(false); return window.__huskis.cloudCycle(); });
      await kari.waitForFunction((id) => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions
        .some((v) => JSON.stringify(v).includes('KARI')), N1, { timeout: 15000, polling: 100 }).catch(() => {});
      await serverBody(kari, 'KARI').catch(() => {});
      const karis = await kari.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id).ts, N1);
      await annen.evaluate(() => { window.HK_MOCK.setOffline(false); return window.__huskis.cloudCycle(); });
      if (sist === 'åpent') await annen.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
      await annen.waitForFunction(() => JSON.parse(localStorage.getItem('hk-mock-db')).note_versions
        .some((v) => JSON.stringify(v).includes('ANNEN')), null, { timeout: 15000, polling: 100 }).catch(() => {});
      await openNote(annen, N1);
      await annen.waitForTimeout(600);
      await openNote(kari, N1);
      await kari.waitForTimeout(300);
      const sagt = [await hørt(kari), await hørt(annen)].map((l) => l.some((t) => /Historikk/.test(t)));
      const tekst = await logText(kari, N1), hist = (await historikk(kari, N1)).join();
      check('40: den enes tekst står i notatet (' + navn + ')', tekst === 'Litt tekst KARI', tekst);
      check('40: … og bare den andre får vite at sin ligger i Historikk (' + navn + ')',
        hist.includes('ANNEN') && !sagt[0] && sagt[1], [sagt, hist]);
      if (sist === 'lukket') {
        await annen.evaluate((id) => {   // den reddede teksten ble lagt inn sist
          window.HK_MOCK._edit((db) => { db.note_versions.find((v) => v.note_id === id && JSON.stringify(v).includes('ANNEN')).created_at = Date.now() + 1000; });
          window.__huskis.openNoteHistory(id);
        }, N1);
        await annen.waitForSelector('.note-history-row');
        await annen.waitForTimeout(300);
        const nå = await annen.evaluate(() => [...document.querySelectorAll('.note-history-row')]
          .filter((r) => r.querySelector('.note-history-now')).map((r) => r.querySelector('.note-history-text').textContent));
        check('40: … og «Nå» står på notatet slik det er, ikke på den (' + navn + ')', nå.length === 1 && /KARI/.test(nå[0]) && !/ANNEN/.test(nå[0]), nå);
        const rad = await kari.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id).ts, N1);
        check('40: … og raden til den første er ikke skrevet på nytt (' + navn + ')', rad === karis, [karis, rad]);
      }
      await ctx.close();
    });
  }

  /* Rundene og hentingene styres: `window.__stopp` er et uttrykk over kallene som
     ikke når fram, `window.__kalt` alle kall. */
  const styrt = (page) => page.evaluate(() => {
    const c = window.__huskis.client, rpc = c.rpc.bind(c);
    window.__kalt = [];
    c.rpc = (n, p) => {
      window.__kalt.push(n);
      return window.__stopp && window.__stopp.test(n) ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p);
    };
  });
  const annenBody = (page, id, tekst) => page.evaluate(([id, s]) => window.HK_MOCK._edit((db) => {
    Object.assign(db.notes.find((n) => n.id === id), { body: { v: 1, blocks: [{ t: 'p', c: [{ s }] }] }, ts: Date.now(), org: 'x' });
    db.note_mark = (db.note_mark || 1) + 1;
  }), [id, tekst]);
  const serverBody = (page, tekst) => page.waitForFunction(([id, t]) => JSON.stringify(JSON.parse(localStorage.getItem('hk-mock-db')).notes
    .find((n) => n.id === id).body).includes(t), [N1, tekst], { timeout: 15000, polling: 100 });
  const avgjort = (page) => page.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });

  parts.push(async () => { // 40) … egen tekst er ikke en annens
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page); await hør(page);
    await skrivUtenNett(page, N1, ' UTEN');
    await page.evaluate(() => { window.__stopp = /get_my_doc/; window.HK_MOCK.setOffline(false); });
    await openNote(page, N1);   // serveren har ennå den gamle teksten
    await page.evaluate(() => { window.__stopp = null; });
    await page.waitForTimeout(300);
    check('40: egen tekst som ennå ikke er synket, går rett inn', await logText(page, N1) === 'Litt tekst UTEN', await logText(page, N1));
    await page.evaluate(() => { window.__stopp = /note_crdt_(load|since)/; window.__huskis.closeNoteEditor(); });
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), N2);
    for (const bit of [' EN', ' TO']) {
      await type(page, bit);
      await page.waitForFunction(([id, t]) => JSON.stringify(JSON.parse(localStorage.getItem('hk-mock-db')).notes
        .find((n) => n.id === id).body).includes(t), [N2, bit], { timeout: 15000, polling: 100 }).catch(() => {});
    }
    await type(page, ' TRE');
    await page.evaluate(() => { window.__stopp = null; });
    await avgjort(page);
    await page.waitForTimeout(600);
    await delivered(page);
    const sagt = await hørt(page);
    check('40: … også når den er synket før notatet fikk svar', await logText(page, N2) === 'Litt tekst EN TO TRE'
      && !sagt.some((t) => /Historikk/.test(t)), [await logText(page, N2), sagt]);
    await ctx.close();
  });

  parts.push(async () => { // 40) … det skrives videre etter at den andres tekst er hentet
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page); await hør(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_(load|since)/; window.__huskis.openNoteEditor(n); }, N1);
    await annenBody(page, N1, 'Litt tekst ANNEN');
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForFunction((id) => JSON.stringify(window.__huskis.state.notes.find((n) => n.id === id).doc).includes('ANNEN'), N1, { timeout: 15000, polling: 100 });
    await type(page, ' MITT');
    await page.waitForTimeout(900);
    await page.evaluate(() => window.__huskis.cloudCycle());
    const status = await page.evaluate(() => document.getElementById('note-save-status').textContent);
    check('40: «Lagret» står ikke mens teksten bare er i arket', status === 'Lagrer …', status);
    check('40: … og den ligger som utkast på enheten', await utkast(page, N1) === 1);
    await page.evaluate(() => window.__huskis.cloudCycle());
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__stopp = null; });
    await avgjort(page);
    await page.waitForTimeout(600);
    check('40: skrives det videre oppå et gammelt ark, står likevel den andres tekst', await logText(page, N1) === 'Litt tekst ANNEN', await logText(page, N1));
    await utenUtkast(page, N1);
    const sagt = await hørt(page);
    check('40: … og brukeren får vite hvor sin ble av', sagt.some((t) => /Historikk/.test(t)) && (await historikk(page, N1)).join().includes('MITT'), sagt);
    await ctx.close();
  });

  for (const felt of ['tittel', 'arkivert', 'papirkurv']) for (const hvem of ['uB', 'uMe']) for (const sist of ['først', 'sist']) parts.push(async () => { // 41)
    const navn = [felt, hvem === 'uB' ? 'to brukere' : 'to faner', 'endret ' + sist].join(', ');
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const kari = await open(ctx, hosBo()), annen = await open(ctx);
    if (hvem === 'uB') {
      await annen.evaluate((s) => sessionStorage.setItem('hk-mock-session', JSON.stringify(s)), Object.assign({}, SESSION, { id: 'uB', email: 'b@x.no' }));
      await annen.goto(BASE + '/?mock=1');
      await annen.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.authUser.id === 'uB'
        && window.__huskis.lastMy && window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
    }
    for (const p of [kari, annen]) { await hør(p); await p.evaluate(() => window.HK_MOCK.setOffline(true)); }
    const ord = [
      () => annen.evaluate(([id, f]) => {
        const h = window.__huskis, n = h.state.notes.find((x) => x.id === id);
        if (f === 'tittel') n.title = 'Nytt navn'; else if (f === 'arkivert') n.archived = true; else n.trashed = true;
        n.ts = Date.now(); n.org = 'd-annen'; h.save();
      }, [N1, felt]),
      () => skrivUtenNett(kari, N1, ' KARI'),
    ];
    for (const f of sist === 'sist' ? ord.reverse() : ord) { await f(); await kari.waitForTimeout(20); }
    for (const p of [kari, annen]) await p.evaluate(() => { window.HK_MOCK.setOffline(false); return window.__huskis.cloudCycle(); });
    await annen.evaluate(() => window.__huskis.cloudCycle());
    await utenUtkast(kari, N1);
    await kari.evaluate(() => window.__huskis.cloudCycle());
    const rad = await kari.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id), N1);
    check('41: den som bare endret ett felt, tar ikke ut teksten (' + navn + ')', JSON.stringify(rad.body).includes('KARI'), rad);
    check('41: … og feltet er med (' + navn + ')', felt === 'tittel' ? rad.title === 'Nytt navn' : felt === 'arkivert' ? !!rad.archived : !!rad.trashed, rad);
    await ctx.close();
  });

  parts.push(async () => { // 42) lesefeil på `body` er ikke et svar
    for (const endret of [true, false]) {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
      const page = await open(ctx, fullDB());
      await styrt(page); await hør(page);
      await page.evaluate((n) => {
        const c = window.__huskis.client, from = c.from.bind(c);
        window.__lest = 0;
        c.from = (t) => {
          const q = from(t), select = q.select && q.select.bind(q);
          if (t === 'notes' && select) q.select = (k) => {
            if (k !== 'body' || window.__les) return select(k);
            window.__lest++;
            const nei = { eq: () => nei, maybeSingle: () => nei, single: () => nei, limit: () => nei, then: (ok) => Promise.resolve({ data: null, error: { code: '500', message: 'feil' } }).then(ok) };
            return nei;
          };
          return q;
        };
        window.__stopp = /note_crdt_|get_my_doc/; window.__huskis.openNoteEditor(n);
      }, N1);
      await type(page, ' MITT');
      if (endret) await annenBody(page, N1, 'ANNEN Litt tekst');
      await page.evaluate(() => { window.__stopp = /get_my_doc/; });
      await page.waitForFunction(() => window.__lest > 1 || (window.__huskis.noteLivePull(), false), null, { timeout: 8000, polling: 200 }).catch(() => {});
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => [window.__lest > 0, window.__huskis.noteLiveInfo.seedPending, document.getElementById('note-doc').innerText.trim(), window.__kalt.includes('note_crdt_push')]);
      const navn = endret ? 'endret' : 'uendret', sagt = await hørt(page);
      check('42: svarer ikke serveren om teksten, avgjøres ingenting (' + navn + ')', s[0] && s[1] && s[2] === 'Litt tekst MITT' && !s[3]
        && !sagt.some((t) => /Historikk|endret et annet/.test(t)), [s, sagt]);
      await page.evaluate(() => { window.__les = true; window.__stopp = null; return window.__huskis.noteLivePull(); });
      await avgjort(page);
      await page.waitForTimeout(600);
      await delivered(page);
      await utenUtkast(page, N1);
      const t = await logText(page, N1);
      check('42: … og det gjøres når den svarer (' + navn + ')', t === (endret ? 'ANNEN Litt tekst' : 'Litt tekst MITT')
        && (!endret || (await historikk(page, N1)).join().includes('MITT')), t);
      await ctx.close();
    }
  });

  parts.push(async () => { // 44) bekreftet skriving er det nye utgangspunktet
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page);
    await page.evaluate((id) => {
      const h = window.__huskis, n = h.state.notes.find((x) => x.id === id), c = h.client, from = c.from.bind(c);
      c.from = (t) => { if (t === 'notes') window.__stopp = /get_my_doc/; return from(t); };   // runden etter skrivingen uteblir
      window.__gammel = n.title;
      n.title = 'Mitt navn'; n.ts = Date.now(); n.org = 'd-meg'; h.save();
    }, N1);
    const tittel = () => page.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id).title, N1);
    await page.waitForFunction((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id).title === 'Mitt navn', N1, { timeout: 15000, polling: 50 });
    await page.waitForTimeout(200);
    await page.evaluate((id) => window.HK_MOCK._edit((db) => {   // en annen setter det gamle navnet tilbake
      Object.assign(db.notes.find((n) => n.id === id), { title: window.__gammel, ts: Date.now() + 1000, org: 'x' });
      db.note_mark = (db.note_mark || 1) + 1;
    }), N1);
    for (let i = 0; i < 3; i++) { await page.evaluate(() => { window.__stopp = null; return window.__huskis.cloudCycle(); }); await page.waitForTimeout(150); }
    const nå = await page.evaluate((id) => window.__huskis.state.notes.find((n) => n.id === id).title, N1);
    check('44: setter en annen navnet tilbake etter at vårt er lagret, står det', await tittel() === 'Notat' && nå === 'Notat', [await tittel(), nå]);
    await ctx.close();
  });

  for (const [felt, vår, deres] of [['title', 'Mitt navn', 'Notat'], ['archived', true, false], ['trashed', true, false]]) parts.push(async () => { // 44) svaret gikk tapt
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page);
    await page.evaluate(([id, f, v]) => {
      const h = window.__huskis, c = h.client, from = c.from.bind(c), n = h.state.notes.find((x) => x.id === id);
      c.from = (t) => {
        const q = from(t), update = q.update && q.update.bind(q);
        if (t === 'notes' && update && !window.__tapt) q.update = (p) => {
          window.__tapt = true; window.__stopp = /get_my_doc/;
          const u = update(p), svar = { eq: (k, x) => { u.eq(k, x); return svar; }, select: (k) => { u.select(k); return svar; },
            then: (ok, nei) => u.then(() => { window.__landet = true; throw new TypeError('Failed to fetch'); }).then(ok, nei) };
          return svar;
        };
        return q;
      };
      n[f] = v; n.ts = Date.now(); n.org = 'd-meg'; h.save();
    }, [N1, felt, vår]);
    await page.waitForFunction(() => window.__landet, null, { timeout: 15000, polling: 50 });
    const rad = (k) => page.evaluate(([id, k]) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id)[k], [N1, k]);
    const landet = await rad(felt) === vår;
    // En annen setter feltet tilbake, gjennom den vanlige skriveveien.
    const annen = await open(ctx);
    await annen.evaluate(([id, f, v]) => {
      const h = window.__huskis, n = h.state.notes.find((x) => x.id === id);
      n[f] = v; n.ts = Date.now() + 1000; n.org = 'd-annen'; h.save();
    }, [N1, felt, deres]);
    await annen.waitForFunction(([id, f, v]) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((n) => n.id === id)[f] === v, [N1, felt, deres], { timeout: 15000, polling: 50 }).catch(() => {});
    for (let i = 0; i < 3; i++) { await page.evaluate(() => { window.__stopp = null; return window.__huskis.cloudCycle(); }); await page.waitForTimeout(150); }
    check('44: … også når svaret på skrivingen gikk tapt (' + felt + ')', landet && await rad(felt) === deres, [landet, await rad(felt)]);
    await ctx.close();
  });

  parts.push(async () => { // 44) en avvist skriving er ikke bekreftet
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await page.evaluate((id) => {
      const h = window.__huskis, c = h.client, from = c.from.bind(c), n = h.state.notes.find((x) => x.id === id);
      c.from = (t) => {
        const q = from(t), update = q.update && q.update.bind(q);
        if (t === 'notes' && update && !window.__imens) q.update = (p) => {   // en annen arkiverte rett før vår skriving kom fram
          window.__imens = true;
          window.HK_MOCK._edit((db) => { Object.assign(db.notes.find((x) => x.id === id), { archived: true, ts: Date.now() + 60000, org: 'x' }); db.note_mark = (db.note_mark || 1) + 1; });
          return update(p);
        };
        return q;
      };
      n.title = 'Mitt navn'; n.ts = Date.now(); n.org = 'd-meg'; h.save();
    }, N1);
    await page.waitForFunction(() => window.__imens, null, { timeout: 15000, polling: 50 });
    for (let i = 0; i < 3; i++) { await page.evaluate(() => window.__huskis.cloudCycle()); await page.waitForTimeout(150); }
    const n = await page.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((x) => x.id === id), N1);
    check('44: en skriving serveren avviste, prøves igjen, og den andres felt står', n.title === 'Mitt navn' && n.archived === true, n);
    await ctx.close();
  });

  const avsnitt = (...a) => ({ v: 1, blocks: a.map((s) => ({ t: 'p', c: [{ s }] })) });
  for (const [navn, deres] of [['slått sammen', avsnitt('Alfa Beta')], ['slettet og endret', avsnitt('Beta KARI')], ['satt inn foran', avsnitt('Ny', 'Alfa', 'Beta KARI')]]) parts.push(async () => { // 45)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const db = fullDB();
    db.notes.find((n) => n.id === N1).body = avsnitt('Alfa', 'Beta');
    const page = await open(ctx, db);
    await styrt(page); await hør(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_|get_my_doc/; window.__huskis.openNoteEditor(n); }, N1);
    await type(page, ' MITT');
    await page.evaluate(([id, body]) => window.HK_MOCK._edit((db) => {
      Object.assign(db.notes.find((n) => n.id === id), { body, ts: Date.now() + 1000, org: 'x' });
      db.note_mark = (db.note_mark || 1) + 1;
    }), [N1, deres]);
    await page.evaluate(() => { window.__stopp = null; return window.__huskis.cloudCycle(); });
    await avgjort(page);
    await utenUtkast(page, N1);
    await page.waitForTimeout(300);
    await delivered(page);
    const t = await logText(page, N1), fasit = deres.blocks.map((b) => b.c[0].s).join('\n');
    check('45: den andres avsnitt står som de skrev dem (' + navn + ')', t.replace(/\n+/g, '\n') === fasit, t);
    check('45: … og teksten på arket ligger i Historikk, med beskjed (' + navn + ')', (await historikk(page, N1)).some((h) => h.includes('Beta MITT'))
      && (await hørt(page)).some((x) => /Historikk/.test(x)), [await historikk(page, N1), await hørt(page)]);
    await ctx.close();
  });

  parts.push(async () => { // 45) … en annen fane sendte teksten
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_|get_my_doc/; window.__huskis.openNoteEditor(n); }, N1);
    await type(page, ' X');
    await page.waitForTimeout(700);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const to = await open(ctx);
    await serverBody(to, 'tekst X');
    await annenBody(to, N1, 'Litt tekst X KARI');
    await page.evaluate(() => { window.__stopp = null; return window.__huskis.noteLivePull(); });
    await avgjort(page);
    await page.waitForTimeout(500);
    await delivered(page);
    check('45: teksten en annen fane sendte, blir ikke doblet', await logText(page, N1) === 'Litt tekst X KARI', await logText(page, N1));
    await ctx.close();
  });

  parts.push(async () => { // 45) … begge skrev det samme
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page); await hør(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_|get_my_doc/; window.__huskis.openNoteEditor(n); }, N1);
    await annenBody(page, N1, 'Litt tekst HEI');
    await page.evaluate(() => { window.__stopp = /note_crdt_/; return window.__huskis.cloudCycle(); });
    await page.waitForFunction((id) => JSON.stringify(window.__huskis.state.notes.find((n) => n.id === id).doc).includes('HEI'), N1, { timeout: 15000, polling: 100 });
    await type(page, ' HEI');
    await page.waitForTimeout(900);
    await page.evaluate(() => { window.__stopp = null; return window.__huskis.noteLivePull(); });
    await avgjort(page);
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.__stopp = null; return window.__huskis.cloudCycle(); });
    await utenUtkast(page, N1);
    await delivered(page);
    check('45: skrev begge det samme, står det én gang, uten beskjed', await logText(page, N1) === 'Litt tekst HEI'
      && !(await hørt(page)).some((x) => /Historikk/.test(x)), [await logText(page, N1), await hørt(page)]);
    await ctx.close();
  });

  for (const [endret, åpent] of [[false, false], [true, false], [true, true]]) parts.push(async () => { // 45) … notatet havnet i papirkurven
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await hør(page);
    if (åpent) {
      await page.evaluate((n) => { window.HK_MOCK.setOffline(true); window.__huskis.openNoteEditor(n); }, N1);
      await type(page, ' MITT');
      await page.waitForTimeout(700);
    } else await skrivUtenNett(page, N1, ' MITT');
    await page.evaluate(([id, body]) => window.HK_MOCK._edit((db) => {
      Object.assign(db.notes.find((n) => n.id === id), { trashed: true, ts: Date.now() + 1000, org: 'x' }, body ? { body } : null);
      db.note_mark = (db.note_mark || 1) + 1;
    }), [N1, endret ? avsnitt('Litt tekst KARI') : null]);
    await page.evaluate(() => { window.HK_MOCK.setOffline(false); return window.__huskis.cloudCycle(); });
    if (åpent) await avgjort(page);
    await utenUtkast(page, N1);
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__huskis.cloudCycle());
    const n = await page.evaluate((id) => JSON.parse(localStorage.getItem('hk-mock-db')).notes.find((x) => x.id === id), N1);
    const sagt = await hørt(page), medDer = sagt.some((x) => /Teksten din er med der/.test(x)), iHistorikk = sagt.some((x) => /legges i Historikk/.test(x));
    if (!endret) check('45: havnet notatet i papirkurven mens det ble skrevet, følger teksten med, og det sies fra',
      n.trashed && JSON.stringify(n.body).includes('MITT') && medDer && !iHistorikk, [n, sagt]);
    else check('45: … var teksten også endret, sies det at vår ligger i Historikk (' + (åpent ? 'åpent' : 'lukket') + ')',
      n.trashed && !JSON.stringify(n.body).includes('MITT') && (await historikk(page, N1)).join().includes('MITT') && iHistorikk && !medDer, [n, sagt]);
    await ctx.close();
  });

  parts.push(async () => { // 46) lagringen vokser ikke med antall notater i runden
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const db = fullDB(), mal = db.notes.find((n) => n.id === N1);
    for (let i = 0; i < 40; i++) db.notes.push(Object.assign(JSON.parse(JSON.stringify(mal)), { id: '00000000-0000-4000-8000-0000000009' + String(10 + i), title: 'N' + i }));
    const page = await open(ctx, db);
    await page.waitForTimeout(500);
    const s = await page.evaluate(async () => {
      const h = window.__huskis, set = Storage.prototype.setItem, c = h.client, from = c.from.bind(c);
      let antall = 0, sendt = 0, utenSpor = 0;
      Storage.prototype.setItem = function (k, v) { if (k === 'mine-lister-v1:uMe') antall++; return set.call(this, k, v); };
      c.from = (t) => {
        const q = from(t), update = q.update && q.update.bind(q);
        if (t === 'notes' && update) q.update = (p) => { sendt++; if (!(localStorage.getItem('mine-lister-v1:uMe') || '').includes('"_sent":{"')) utenSpor++; return update(p); };
        return q;
      };
      h.state.notes.forEach((n) => { if (/^N\d/.test(n.title)) { n.title += '!'; n.ts = Date.now(); n.org = 'd-meg'; } });
      h.save();
      await h.cloudCycle();
      for (let i = 0; i < 50 && sendt < 40; i++) await new Promise((ok) => setTimeout(ok, 100));
      Storage.prototype.setItem = set;
      return { antall, sendt, utenSpor };
    });
    check('46: førti endrede notater i én runde gir få skrivinger av hele tilstanden', s.sendt === 40 && s.antall <= 10, s);
    check('46: … og det som sendes, er husket på enheten først', s.utenSpor === 0, s);
    await ctx.close();
  });

  parts.push(async () => { // 43) arket byttes mens det skrives
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page); await hør(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_|get_my_doc/; window.__huskis.openNoteEditor(n); }, N1);
    await annenBody(page, N1, 'KARI Litt tekst');
    const alt = 'abcdefghijklmnopqrstuvwxyz0123456789';
    await type(page, ' ');
    const skriving = page.keyboard.type(alt, { delay: 60 });
    await page.waitForTimeout(700);
    await page.evaluate(() => {
      window.__stopp = null;
      window.__status = [];
      const el = document.getElementById('note-doc');
      setInterval(() => window.__status.push([el.innerText.includes('KARI'), (document.getElementById('note-save-status') || {}).textContent]), 10);
      window.__huskis.cloudCycle();
      return window.__huskis.noteLivePull();
    });
    await page.waitForTimeout(600);
    const imens = await page.evaluate(() => [window.__huskis.noteLiveInfo.seedPending, localStorage.getItem('hk-note-draft:uMe') || '']);
    check('43: … og mens byttet venter, ligger det som er skrevet, på enheten', imens[0] && imens[1].includes(alt.slice(0, 10)), imens);
    await skriving;
    await avgjort(page);
    await page.waitForTimeout(900);
    await delivered(page);
    const ark = () => page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    await utenUtkast(page, N1);
    check('43: byttes arket for den som skriver, står den andres tekst urørt', await ark() === 'KARI Litt tekst' && await logText(page, N1) === 'KARI Litt tekst', [await ark(), await logText(page, N1)]);
    check('43: … og alt som ble skrevet, ligger samlet i Historikk, med beskjed', (await historikk(page, N1)).join().includes('Litt tekst ' + alt)
      && (await hørt(page)).some((x) => /Historikk/.test(x)), [await historikk(page, N1), await hørt(page)]);
    check('43: … og «Lagret» står ikke før arket er byttet', !(await page.evaluate(() => window.__status.some(([k, s]) => !k && s === 'Lagret'))));
    await page.keyboard.type('!');
    check('43: … og markøren står ikke øverst', !(await ark()).startsWith('!') && (await ark()).includes('!'), await ark());
    await ctx.close();
  });

  parts.push(async () => { // 40) … en annen skrev videre på det vi alt hadde sendt
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await styrt(page); await hør(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_(load|since)/; window.__huskis.openNoteEditor(n); }, N1);
    await type(page, ' EN');
    await serverBody(page, 'EN').catch(() => {});
    await page.waitForTimeout(600);
    await annenBody(page, N1, 'Litt tekst EN ANNEN');
    await type(page, ' TO');
    await page.waitForTimeout(600);
    await page.evaluate(() => { window.__stopp = null; return window.__huskis.noteLivePull(); });
    await avgjort(page);
    await utenUtkast(page, N1);
    await page.waitForTimeout(400);
    const t = await logText(page, N1), sagt = await hørt(page);
    check('40: skrev den andre videre på vår tekst, blir den ikke doblet', t === 'Litt tekst EN ANNEN', t);
    check('40: … og resten av vår ligger i Historikk, med beskjed', (await historikk(page, N1)).join().includes('EN TO') && sagt.some((x) => /Historikk/.test(x)), sagt);
    await ctx.close();
  });

  parts.push(async () => { // 40) … den som bare kan lese
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const db = hosBo();
    db.notes[0].locked = true;
    const page = await open(ctx, db);
    await styrt(page);
    await page.evaluate((n) => { window.__stopp = /note_crdt_load|get_my_doc/; window.__huskis.openNoteEditor(n); }, N1);
    await annenBody(page, N1, 'Litt tekst ANNEN');
    await page.evaluate(() => { window.__stopp = /get_my_doc/; return window.__huskis.noteLivePull(); });
    await page.waitForFunction(() => /ANNEN/.test(document.getElementById('note-doc').innerText), null, { timeout: 8000, polling: 100 }).catch(() => {});
    await page.waitForTimeout(600);
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    await page.evaluate(() => { document.getElementById('note-doc').firstChild.__samme = true; });
    for (let i = 0; i < 2; i++) await page.evaluate(() => window.__huskis.noteLivePull());
    check('40: … og arket males ikke på nytt når ingenting er endret', await page.evaluate(() => !!document.getElementById('note-doc').firstChild.__samme));
    check('40: en leser ser den andres tekst, uten å så notatet', ark === 'Litt tekst ANNEN'
      && !await page.evaluate(() => window.__kalt.includes('note_crdt_push')), ark);
    await page.evaluate(() => { window.__stopp = /note_crdt_(load|since)/; });
    await page.evaluate((id) => window.HK_MOCK._edit((db) => { db.notes.find((n) => n.id === id).locked = false; }), N1);
    await page.evaluate(() => { window.__stopp = /note_crdt_(load|since)/; return window.__huskis.cloudCycle(); });
    await page.waitForFunction(() => document.getElementById('note-doc').contentEditable === 'true', null, { timeout: 15000, polling: 100 });
    await hør(page);
    await type(page, ' MER');
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.__stopp = null; });
    await avgjort(page);
    await delivered(page);
    await page.waitForTimeout(500);
    const sagt = await hørt(page);
    check('40: … og når låsen er tatt av, går det som skrives, rett inn', await logText(page, N1) === 'Litt tekst ANNEN MER'
      && !sagt.some((t) => /Historikk/.test(t)), [await logText(page, N1), sagt]);
    await ctx.close();
  });

  parts.push(async () => { // 40) … den som bare har notatet åpent, tar ikke teksten ut
    const { ctx, one, two } = await pair(fullDB());
    await two.evaluate(() => window.HK_MOCK.setOffline(true));
    await two.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await one.evaluate((id) => window.HK_MOCK._edit((db) => {   // skrevet uten at loggen har noen rader
      Object.assign(db.notes.find((n) => n.id === id), { body: { v: 1, blocks: [{ t: 'p', c: [{ s: 'Litt tekst og mer' }] }] }, ts: Date.now(), org: 'x' });
      db.note_mark = (db.note_mark || 1) + 1;
    }), N1);
    await two.evaluate(() => window.HK_MOCK.setOffline(false));
    await two.waitForFunction(() => !window.__huskis.noteLiveInfo.seedPending, null, { timeout: 15000, polling: 100 });
    await delivered(two);
    await two.waitForTimeout(300);
    const ark = await two.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('40: et åpent notat ingen skrev i, viser og beholder det den andre skrev', ark === 'Litt tekst og mer' && await logText(two, N1) === ark, [ark, await logText(two, N1)]);
    await ctx.close();
  });

  parts.push(async () => { // 40) … et eldre utkast som ikke er med i det nye, beholdes
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    await page.evaluate((id) => window.__huskis.queueNoteDraft(id, { title: 'Notat', doc: { v: 1, blocks: [{ t: 'p', c: [{ s: 'noe annet' }] }] } }), N1);
    await skrivUtenNett(page, N1, ' UTEN');
    check('40: et eldre utkast det nye ikke bygger på, kastes ikke', await utkast(page, N1) === 2, await utkast(page, N1));
    await ctx.close();
  });

  parts.push(async () => { // 39) … utkastet venter til det kan avgjøres
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    const doc = (s) => ({ v: 1, blocks: [{ t: 'p', c: [{ s }] }] });
    const send = () => page.evaluate(() => window.__huskis.pushNoteDrafts());
    await page.evaluate(() => {   // ingen runde eller levering på egen hånd
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (window.__stopp && window.__stopp.test(n) ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p));
      window.__stopp = /get_my_doc|note_crdt_push/;
    });
    // En annen fane har sådd notatet uten å ha levert radene.
    await page.evaluate((id) => {
      const Y = window.Yjs, h = window.__huskis, d = new Y.Doc();
      localStorage.setItem('hk-note-ops:uMe', JSON.stringify([{ id: crypto.randomUUID(), note: id, title: 'Notat', tab: 'x',
        u: btoa(String.fromCharCode(...Y.encodeStateAsUpdate(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }]));
      return h && d.destroy();
    }, N1);
    await page.evaluate(([id, doc]) => window.__huskis.queueNoteDraft(id, { title: 'Notat', doc }), [N1, doc('Litt tekst')]);
    await send();
    check('39: utkastet venter mens rader for notatet ikke er levert', await utkast(page, N1) === 1);
    await page.evaluate(() => { window.__stopp = /get_my_doc/; return window.__huskis.pushNoteOps(); });
    await send();
    check('39: … og avgjøres mot loggen når de er det', !await utkast(page, N1) && (await historikk(page, N1)).some((h) => h.includes('Litt tekst')), await historikk(page, N1));
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    check('39: … så den som manglet, får vite det', /Det ligger i Historikk/.test(await toastText(page)), await toastText(page));
    await page.evaluate(() => { window.__huskis.closeNoteEditor(); document.getElementById('toast').classList.remove('show'); });
    // Den lokale teksten er ikke synket ennå.
    await page.evaluate(([id, doc]) => {
      window.__huskis.state.notes.find((n) => n.id === id).doc = doc;
      window.__huskis.queueNoteDraft(id, { title: 'Fritt', doc });
    }, [N2, doc('bare her')]);
    await send();
    check('39: utkastet venter mens notatets tekst bare er lokal', await utkast(page, N2) === 1 && !(await historikk(page, N2)).length, await historikk(page, N2));
    await page.evaluate(async ([id, doc]) => {
      window.__huskis.state.notes.find((n) => n.id === id).doc = doc;
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_crdt_load' ? Promise.resolve({ data: null, error: { code: '500', message: 'feil' } }) : rpc(n, p));
      await window.__huskis.pushNoteDrafts();
    }, [N2, doc('Litt tekst')]);
    check('39: … og når serveren ikke svarer om loggen', await utkast(page, N2) === 1);
    await ctx.close();
  });

  parts.push(async () => { // 39) … en oppskriftsversjon som tapte, meldes alltid
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    const suppe = '00000000-0000-4000-8000-000000000233';
    await page.evaluate(async (id) => {
      const row = window.__huskis.lastMy.notes.find((n) => n.id === id);
      window.__huskis.queueNoteDraft(id, { title: 'Suppe', doc: row.recipe });
      await window.__huskis.pushNoteDrafts();
    }, suppe);
    check('39: en oppskriftsversjon i utkastkøen merkes som lagt i Historikk', !await utkast(page, suppe)
      && await page.evaluate((id) => (localStorage.getItem('hk-note-rescued:uMe') || '').includes(id), suppe));
    await ctx.close();
  });

  parts.push(async () => { // 38)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, buildDB());
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'delete_account' ? (window.__prøvd = true, Promise.resolve({ data: null, error: { code: '500', message: 'feil' } })) : rpc(n, p));
      window.__huskis.openAccount();
    });
    await openSub(page, 'profile');
    await page.click('#delete-account-btn');
    await page.waitForTimeout(350);
    await page.evaluate(() => {
      const felt = document.getElementById('delete-account-swipe');
      felt.focus();
      felt.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => window.__prøvd, null, { timeout: 8000, polling: 50 });
    await page.waitForTimeout(300);
    await edit(page, 'rename', { id: ID.b, text: 'etter forsøket' });
    await page.waitForTimeout(500);
    check('38: kontoslettingen feilet: endringer lagres på enheten som før', (await buffer(page)).includes('etter forsøket')
      && !await page.evaluate(() => localStorage.getItem('hk-deleted-accounts')));
    await ctx.close();
  });

  for (const feil of [{ code: '500', message: 'Internal Server Error' }, { code: 'PGRST301', message: 'JWT expired' }]) parts.push(async () => { // 35)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await openNote(page, N1);
    await page.evaluate((feil) => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      window.__feilet = 0;
      c.rpc = (n, p) => (n === 'note_crdt_push' && !window.__slipp
        ? (window.__feilet++, Promise.resolve({ data: null, error: feil })) : rpc(n, p));
    }, feil);
    await type(page, ' BEHOLDT');
    await page.waitForFunction(() => window.__feilet > 0, null, { timeout: 15000, polling: 50 });
    await page.waitForTimeout(300);
    check('35: forbigående feil (' + feil.code + ') gir ingen beskjed om tapt tekst', !/ble ikke lagret/.test(await toastText(page)), await toastText(page));
    await page.evaluate(() => { window.__slipp = true; return window.__huskis.pushNoteOps(); });
    await delivered(page);
    check('35: … og teksten når serveren etterpå (' + feil.code + ')', await logText(page, N1) === 'Litt tekst BEHOLDT', await logText(page, N1));
    await ctx.close();
  });

  parts.push(async () => { // 36) to notater i køen, det ene låst
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    await openNote(page, N1); await openNote(page, N2);
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    for (const n of [N1, N2]) {
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), n);
      await type(page, ' NYTT');
      await page.waitForTimeout(400);
    }
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    // En annen konto i en annen fane har fått en avvisning: den gjelder ikke denne.
    const annen = await ctx.newPage();
    await annen.goto(BASE + '/favicon.svg');
    await annen.evaluate((id) => new BroadcastChannel('hk-note-denied').postMessage({ user: 'uBo', denied: id }), N1);
    await page.waitForTimeout(300);
    check('36: en avvisning på en annen konto kaster ingenting her', await page.evaluate((id) => (localStorage.getItem('hk-note-ops:uMe') || '').includes(id), N1)
      && !/ble ikke lagret/.test(await toastText(page)), await toastText(page));
    await page.evaluate((id) => window.HK_MOCK._edit((db) => { db.notes.find((n) => n.id === id).locked = true; }), N1);
    await page.evaluate(() => {   // hentingen får ikke svar før notatet er lukket
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      window.__kalt = [];
      c.rpc = (n, p) => (window.__kalt.push(n), /note_crdt_(since|load)/.test(n)) ? Promise.reject(new TypeError('Failed to fetch')) : rpc(n, p);
      window.HK_MOCK.setOffline(false);
      return window.__huskis.pushNoteOps();
    });
    await page.waitForFunction(() => /ble ikke lagret/.test((document.getElementById('toast') || {}).textContent), null, { timeout: 15000, polling: 50 }).catch(() => {});
    const t = await toastText(page);
    check('36: avvisningen nevner bare sitt eget notat', t.includes('«Notat»') && !t.includes('«Fritt»'), t);
    check('36: … og det andre notatet når serveren', await logText(page, N2) === 'Litt tekst NYTT', await logText(page, N2));
    check('36: arket er låst til det er bygget på nytt', await page.evaluate(() => document.getElementById('note-doc').contentEditable) === 'false');
    await page.evaluate(() => window.__huskis.noteLiveCompactNow());
    check('36: … og den avviste teksten sendes ikke som en komprimering', !await page.evaluate(() => window.__kalt.includes('note_crdt_compact')));
    await page.evaluate(() => window.__huskis.closeNoteEditor());
    await page.waitForTimeout(300);
    check('36: den avviste teksten ligger ikke igjen på enheten når notatet lukkes', await page.evaluate((id) => !JSON.parse(localStorage.getItem('hk-note-crdt:uMe') || '{}')[id], N1),
      await page.evaluate(() => localStorage.getItem('hk-note-crdt:uMe')));
    await ctx.close();
  });

  parts.push(async () => { // 36) … og arket bygges av loggen, ikke av projeksjonen
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    await openNote(page, N1);
    await type(page, ' TO');
    await page.waitForTimeout(400);
    await delivered(page);
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    await type(page, ' AVVIST');
    await page.waitForTimeout(400);
    await page.evaluate((id) => window.HK_MOCK._edit((db) => {
      Object.assign(db.notes.find((n) => n.id === id), { locked: true, body: { v: 1, blocks: [{ t: 'p', c: [{ s: 'Gammel' }] }] } });
      db.note_mark = (db.note_mark || 1) + 1;
    }), N1);
    await page.evaluate(async () => { window.HK_MOCK.setOffline(false); await window.__huskis.cloudCycle(); await window.__huskis.pushNoteOps(); });
    await page.waitForFunction(() => !document.getElementById('note-doc').innerText.includes('AVVIST'), null, { timeout: 8000, polling: 100 }).catch(() => {});
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    check('36: etter en avvisning viser arket det som står i loggen', ark === 'Litt tekst TO', ark);
    await ctx.close();
  });

  parts.push(async () => { // 37)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_crdt_load' && !window.__slipp
        ? new Promise((svar) => { window.__nekt = () => { window.__slipp = true; svar({ data: null, error: { code: '42501', message: 'mangler lesetilgang' } }); }; }) : rpc(n, p));
    });
    await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    await type(page, ' LØST');
    await page.waitForTimeout(400);
    await page.evaluate(() => window.__nekt());
    await page.waitForFunction(() => !document.getElementById('note-doc').innerText.includes('LØST')
      || (window.__huskis.noteLivePull(), false), null, { timeout: 8000, polling: 100 }).catch(() => {});
    const ark = await page.evaluate(() => document.getElementById('note-doc').innerText.trim());
    const t = await toastText(page);
    check('37: det som kastes når hentingen ble nektet, meldes', ark === 'Litt tekst' && /«Notat»[^]*ble ikke lagret/.test(t), [ark, t]);
    await ctx.close();
  });

  parts.push(async () => { // 26c)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    await page.evaluate(() => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      c.rpc = (n, p) => (n === 'note_version_save' ? Promise.resolve({ data: null, error: { code: '42501', message: 'mangler skriverett' } }) : rpc(n, p));
    });
    await page.evaluate(async (n) => {
      window.__huskis.queueNoteDraft(n, { title: 'x', doc: { v: 1, blocks: [] } });
      await window.__huskis.pushNoteDrafts();
    }, N1);
    check('26c: et utkast serveren avviser, meldes også', /«Notat»[^]*ble ikke lagret/.test(await toastText(page))
      && await queue(page, 'hk-note-draft') === 0, await toastText(page));
    await ctx.close();
  });

  for (const foreløpig of [true, false]) parts.push(async () => { // 30)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, fullDB());
    if (foreløpig) {
      await page.evaluate(() => {
        const c = window.__huskis.client, rpc = c.rpc.bind(c);
        const vent = new Promise((ok) => { window.__slipp = ok; });
        c.rpc = async (n, p) => { if (n === 'note_crdt_load') await vent; return rpc(n, p); };
      });
      await page.evaluate((n) => window.__huskis.openNoteEditor(n), N1);
    } else await openNote(page, N1);
    await type(page, ' SKREVET');
    if (foreløpig) await page.waitForTimeout(600);
    await page.evaluate(([n, f]) => {
      window.__huskis.state.notes.find((x) => x.id === n)._caps = { editContent: false };
      if (f) window.__slipp(); else window.__huskis.applyNoteEditorAccess();
    }, [N1, foreløpig]);
    await page.waitForFunction(() => { const i = window.__huskis.noteLiveInfo; return !i.seedPending && !i.ops; }, null, { timeout: 15000, polling: 100 });
    await page.waitForTimeout(500);
    check('30: serveren avgjør, ikke det klienten tror (' + (foreløpig ? 'før samskrivingen har svart' : 'rett etter skrivingen') + ')',
      await logText(page, N1) === 'Litt tekst SKREVET', await logText(page, N1));
    await ctx.close();
  });

  parts.push(async () => { // 31)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, medBo());
    await page.evaluate(([a, b]) => {
      const h = window.__huskis, c = h.client, rpc = c.rpc.bind(c);
      window.__sendt = [];
      c.rpc = (n, p) => {
        if (n !== 'note_version_save') return rpc(n, p);
        window.__sendt.push(h.authUser.id);
        return new Promise((ok) => { window.__svar = () => ok({ data: null, error: null }); });
      };
      [a, b].forEach((n) => h.queueNoteDraft(n, { title: 'A', doc: { v: 1, blocks: [] } }));
      h.pushNoteDrafts();
    }, [N1, N2]);
    await page.waitForFunction(() => window.__svar);
    await byttTil(page);
    await page.evaluate(() => window.__svar());
    await page.waitForTimeout(300);
    const s = await page.evaluate(() => ({ sendt: window.__sendt, bo: Object.keys(localStorage).filter((k) => /^hk-note-(draft|rescued):uB/.test(k)) }));
    check('31: svaret på den forrige kontoens utkast gjelder bare den', s.sendt.join() === 'uMe' && !s.bo.length, s);
    await ctx.close();
  });

  parts.push(async () => { // 31) … og byttet skjer mens fanen sjekker hvem som lever
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, hosBo());
    await page.evaluate((n) => {
      const h = window.__huskis, c = h.client, rpc = c.rpc.bind(c), spør = navigator.locks.query.bind(navigator.locks);
      window.__sendt = [];
      c.rpc = (navn, p) => { if (navn === 'note_version_save') window.__sendt.push(h.authUser.id); return rpc(navn, p); };
      navigator.locks.query = () => new Promise((ok) => { window.__svar = () => spør().then(ok); });
      localStorage.setItem('hk-note-draft:uMe', JSON.stringify([{ id: crypto.randomUUID(), note: n, title: 'A', doc: { v: 1, blocks: [] }, tab: 'borte' }]));
      h.pushNoteDrafts();
    }, N1);
    await page.waitForFunction(() => window.__svar);
    await byttTil(page);
    await page.waitForFunction((n) => window.__huskis.state.notes.some((x) => x.id === n), N1, { timeout: 15000, polling: 100 });
    await page.evaluate(() => window.__svar());
    await page.waitForTimeout(400);
    const sendt = await page.evaluate(() => window.__sendt);
    check('31: et utkast sendes ikke av den fanen har byttet til, selv om notatet er delt', !sendt.includes('uB'), sendt);
    await ctx.close();
  });

  for (const svar of [false, undefined]) parts.push(async () => { // 31)
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await open(ctx, medBo());
    await page.evaluate((svar) => {
      const c = window.__huskis.client, rpc = c.rpc.bind(c);
      let første = true;
      c.rpc = async (n, p) => {
        const r = await rpc(n, p);
        if (n !== 'get_my_doc' || !første) return r;
        første = false;
        if (svar === false) await new Promise((ok) => { window.__svar = ok; });
        const data = JSON.parse(JSON.stringify(r.data));
        if (svar === false) data.account_ok = false; else delete data.account_ok;
        window.__levert = true;
        return { data, error: null };
      };
      window.__huskis.cloudCycle();
    }, svar);
    if (svar === false) {
      await page.waitForFunction(() => window.__svar);
      await byttTil(page);
      await page.waitForFunction(() => localStorage.getItem('mine-lister-v1:uB'), null, { timeout: 15000, polling: 100 });
      await page.evaluate(() => window.__svar());
    }
    await page.waitForFunction(() => window.__levert);
    await page.waitForTimeout(500);
    const hvem = svar === false ? 'uB' : 'uMe';
    const s = await page.evaluate((u) => [window.__huskis.authUser && window.__huskis.authUser.id, !!localStorage.getItem('mine-lister-v1:' + u)], hvem);
    check(svar === false ? '31: «kontoen er slettet» om den forrige rører ikke den nye' : '31: en eldre server som ikke sier noe om kontoen, sletter ingenting',
      s[0] === hvem && s[1], s);
    await ctx.close();
  });

  parts.push(async () => { // 27)
    const { ctx, two: page } = await pair();
    const borte = nr(8);
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    await edit(page, 'rename', { id: ID.a, text: 'uten nett' });
    await page.waitForTimeout(200);
    const klokke = Date.now() + 5e6;
    await page.evaluate(([id, klokke]) => {   // en annen fanes post: samme innhold, én sletting til
      window.dispatchEvent(new Event('pagehide'));
      const k = Object.keys(localStorage).find((x) => x.includes(':tab:'));
      const s = JSON.parse(localStorage.getItem(k));
      s._tomb.items[id] = Date.now();
      s._hlc = klokke;
      localStorage.setItem(k + 'b', JSON.stringify(s));
    }, [borte, klokke]);
    await fillStorage(page, 30);
    await edit(page, 'rename', { id: ID.a, text: 'y'.repeat(200) });
    await page.waitForTimeout(300);
    const s = JSON.parse(await buffer(page));
    check('27 oppsett: postene vek for bufferen', await handoffs(page) === 0 && (await buffer(page)).includes('y'.repeat(200)));
    check('27: gravsteinen fra en ryddet post er med i bufferen', !!s._tomb.items[borte], s._tomb.items);
    check('27: … og klokken dens', s._hlc >= klokke, s._hlc);
    await ctx.close();
  });

  parts.push(async () => { // 28)
    const { ctx, two: page } = await pair(fullDB());
    await page.evaluate(() => window.HK_MOCK.setOffline(true));
    const porsjoner = (n, ts) => page.evaluate(([n, ts]) => {
      const h = window.__huskis, r = h.state.notes.find((x) => x.kind === 'recipe');
      r.recipe.serv = n; r.ts = ts; r.org = 'd-' + n;
      h.save();
    }, [n, ts]);
    const nå = Date.now();
    await porsjoner(6, nå);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'));
      const k = Object.keys(localStorage).find((x) => x.includes(':tab:'));
      localStorage.setItem(k + 'b', localStorage.getItem(k));
      localStorage.removeItem(k);
    });
    await porsjoner(2, nå + 1000);   // nyere her: postens versjon taper, og finnes bare i posten
    await page.waitForTimeout(300);
    await fillStorage(page, 30);
    await edit(page, 'rename', { id: ID.a, text: 'z'.repeat(200) });
    await page.waitForTimeout(300);
    check('28: en post med en tapende oppskriftsversjon ryddes ikke bort for å få plass', await page.evaluate(() =>
      Object.keys(localStorage).some((k) => k.includes(':tab:') && /"serv":6/.test(localStorage.getItem(k)))));
    await ctx.close();
  });

  parts.push(async () => { // 29)
    const { ctx, two } = await pair();
    // En annen fane skriver bufferen, og denne lukkes før dens egen skriving er gjort.
    const forlat = (page) => page.evaluate(() => {
      localStorage.setItem('mine-lister-v1:uMe', 'ANNEN FANE');
      window.dispatchEvent(new Event('pagehide'));
      return localStorage.getItem('mine-lister-v1:uMe') === 'ANNEN FANE';
    });
    await two.evaluate(async (id) => {
      const db = JSON.parse(localStorage.getItem('hk-mock-db'));
      const it = db.items.find((i) => i.id === id);
      it.text = 'fra en annen enhet'; it.ts = Date.now(); it.org = 'd-annen';
      localStorage.setItem('hk-mock-db', JSON.stringify(db));
      await window.__huskis.cloudCycle();
    }, ID.a);
    const hentet = (await local(two))[ID.a].text === 'fra en annen enhet';
    check('29: det siden bare har HENTET, skrives ikke over en annen fanes buffer på vei ut', hentet && await forlat(two));
    await two.evaluate(() => window.__huskis.save());   // en gyldig buffer å starte fra
    await two.waitForTimeout(250);
    await two.addInitScript(() => {
      const t = setInterval(() => {
        const h = window.__huskis;
        if (!h || !h.authUser || !h.state.universes.length) return;
        clearInterval(t);
        localStorage.setItem('mine-lister-v1:uMe', 'ANNEN FANE');
        window.dispatchEvent(new Event('pagehide'));
        window.__urørt = localStorage.getItem('mine-lister-v1:uMe') === 'ANNEN FANE';
      }, 1);
    });
    await two.reload();
    await two.waitForFunction(() => '__urørt' in window, null, { timeout: 10000, polling: 50 });
    check('29: … og ikke det den nettopp leste ved oppstart heller', await two.evaluate(() => window.__urørt));
    await ctx.close();
  });

  // Hver del har sin egen nettleserkontekst, så de kan gå om hverandre.
  await Promise.all([0, 1, 2, 3].map(async () => { while (parts.length) await parts.shift()(); }));

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log('==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
