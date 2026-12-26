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

  Ett viewport: ren lagringslogikk, uten avhengighet av layout eller pekertype.

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/multi-tab.test.js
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

const errors = [];
async function open(ctx, seed) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  // Såingen skjer på en side uten app, så ingen levende fane skriver over den.
  await page.goto(BASE + '/favicon.svg');
  await page.evaluate(([db, s]) => {
    if (db) { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(db)); }
    sessionStorage.setItem('hk-mock-session', JSON.stringify(s));
  }, [seed || null, SESSION]);
  await page.goto(BASE + '/?mock=1');
  await page.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy
    && window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
  return page;
}
// To faner, begge i ro.
async function pair() {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const one = await open(ctx, buildDB());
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
const settled = async (page) => {
  await page.waitForFunction(() => !Object.keys(localStorage).some((k) => k.includes(':tab:'))
    && window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 }).catch(() => {});
};
const close = (page) => page.close({ runBeforeUnload: false });

let browser;
(async () => {
  browser = await chromium.launch();

  { // 1)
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
  }

  { // 2)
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
  }

  { // 3) + 4)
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
  }

  { // 5)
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
  }

  { // 6)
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
  }

  { // 7)
    const { ctx, one, two } = await pair();
    await one.evaluate(() => window.HK_MOCK.setOffline(false));
    await tick(one, ID.a);
    await one.waitForFunction(() => window.__huskis.updateSafety().safe, null, { timeout: 15000, polling: 100 });
    await close(one);
    check('7: en synket fane legger ikke igjen noe', await handoffs(two) === 0, await handoffs(two));
    await ctx.close();
  }

  { // 8) Fane 2 får ingen runder fra før radene lages til fane 1 er borte.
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
  }

  check('ingen JS-feil', errors.length === 0, errors);
  await browser.close();
  console.log('==== ' + passed + '/' + (passed + failed) + ' PASS ====');
  process.exit(failed ? 1 : 0);
})();
