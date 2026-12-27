/*
  Regresjonstest: DE NESTEDE MENYENE (docs/menus.md → «Nestede menyer»).

  Kontomenyen og objektmenyene deler én mekanikk (`createMenuNav`). Testen
  dekker det den lover, uansett hva sidene inneholder:

    1. Fram og tilbake, også i tre nivåer: én side vises om gangen, toppkanten
       og bredden står fast, høyden går jevnt fra den ene til den andre, og
       ingenting stikker ut til siden mens de glir.
    2. Escape og Androids tilbakeknapp går ett nivå tilbake; lukkeknappen
       lukker alt fra alle nivåer; en gjenåpnet meny starter i hovedmenyen.
    3. Fokus: inn i undermenyen, tilbake til raden den ble åpnet fra, og til
       menyknappen ved lukking. Siden bak kan ikke nås med Tab. Piltastene
       flytter, åpner og går tilbake.
    4. Rulleposisjonen huskes per nivå.
    5. Raske, gjentatte trykk gir aldri to nivåer på én gang eller en halv meny.
    6. Med redusert bevegelse skjer byttet uten glidning.
    7. Sveip til høyre går tilbake; for kort, loddrett, fra skjermkanten eller i
       et felt gjør det ikke, og et sveip gir aldri et trykk på en rad.
    8. Objektmenyen følger det levende objektet: verdiene oppdateres, et
       halvutfylt skjema overlever en tur tilbake, en mistet rettighet tar en ut
       av undermenyen, og et slettet objekt lukker menyen.
    9. En dialog åpnet fra en undermeny legger seg over den, og lukkes den, står
       undermenyen der. Varselinnstillingene markerer ikke varsler som lest.
   10. Panelet holder seg innenfor skjermen nær kanten, og skifter ikke bredde.

  Kjør:
    python3 -m http.server 8000                     # fra repo-roten, i egen terminal
    NODE_PATH=$(npm root -g) node tests/menu-navigation.test.js
*/
const { chromium } = require('playwright');
const { settled, openSub, back } = require('./menu-fixture');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const results = [];
const log = (n, ok, x = '') => {
  results.push(!!ok);
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x === '' ? '' : '  [' + (typeof x === 'string' ? x : JSON.stringify(x)) + ']'));
};

const KARI = 'aaaaaaaa-0000-4000-8000-000000000001';
const OLA = 'aaaaaaaa-0000-4000-8000-000000000002';
const UNI = 'bbbbbbbb-0000-4000-8000-000000000001';
const GRP = 'bbbbbbbb-0000-4000-8000-000000000002';
const LIST = 'bbbbbbbb-0000-4000-8000-000000000003';
const ITEM = (i) => 'cccccccc-0000-4000-8000-00000000000' + i;

function database() {
  const o = (x) => Object.assign({ trashed: false, ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' }, x);
  const person = (id, email, name) => ({ id, email, display_name: name, user_metadata: {} });
  return {
    profiles: [person(KARI, 'kari@x.no', 'Kari Nordmann'), person(OLA, 'ola@x.no', 'Ola Hansen')],
    universes: [o({ id: UNI, owner_id: KARI, name: 'Hjemme', locked: false, unlocked: false, invite_policy: 'inherit' })],
    groups: [o({ id: GRP, universe_id: UNI, owner_id: KARI, name: 'Ukesplan', locked: false, unlocked: false, invite_policy: 'inherit' })],
    cards: [o({ id: LIST, group_id: GRP, owner_id: KARI, title: 'Handleliste' })],
    items: [0, 1, 2, 3, 4, 5, 6].map((i) => o({ id: ITEM(i), card_id: LIST, owner_id: KARI, text: 'Punkt ' + i, done: false, pos: i })),
    memberships: [{ id: 'dddddddd-0000-4000-8000-000000000001', user_id: OLA, universe_id: UNI,
      group_id: null, card_id: null, role: 'member', pos: 0, created_at: 1 }],
    share_invites: [], tombstones: [],
  };
}

async function load(browser, vp, mobile, extra) {
  const ctx = await browser.newContext(Object.assign({ viewport: vp, isMobile: mobile, hasTouch: mobile }, extra));
  const p = await ctx.newPage();
  p.errs = [];
  p.on('pageerror', (e) => p.errs.push(e.message));
  await p.goto(BASE + '/?mock=1');
  await p.evaluate(({ db, uid }) => {
    localStorage.clear();
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email: 'kari@x.no',
      user_metadata: { onboarding: { v: 3, status: 'done' },
        tips: { drag: true, trash: true, moveList: true, dragTrash: true } } }));
  }, { db: database(), uid: KARI });
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy &&
    document.querySelector('.item .obj-menu-btn'), null, { timeout: 15000, polling: 100 });
  return p;
}

const ACCOUNT = '#account-modal .modal';
const OBJ = '#obj-menu-panel';
const pageOf = (p, sel) => p.evaluate((s) => {
  const root = document.querySelector(s);
  if (!root || !root.getClientRects().length) return 'lukket';
  return [...root.querySelectorAll('.menu-page')].filter((e) => e.getClientRects().length).map((e) => e.dataset.page).join('+');
}, sel);
const focusName = (p) => p.evaluate(() => {
  const a = document.activeElement;
  return a.dataset.nav ? 'rad:' + a.dataset.nav : a.dataset.page ? 'side:' + a.dataset.page
    : a.dataset.key || a.id || a.className || a.tagName;
});
const openAccount = async (p) => { await p.locator('#account-btn').click(); await p.locator(ACCOUNT).waitFor(); };
const itemBtn = (i) => '.item[data-id="' + ITEM(i) + '"] > .obj-menu-btn';
const openItem = async (p, i) => { await p.locator(itemBtn(i)).click(); await p.locator(OBJ).waitFor(); };
/* Trykk på samme sted med `gap` ms mellom. Tidspunktene settes i selve trykket
   (`timestamp`), så mellomrommene er de samme hvor treg maskinen enn er. */
async function taps(p, x, y, count, gap, mobile) {
  const cdp = await p.context().newCDPSession(p);
  const t0 = Date.now() / 1000;
  const sent = [];
  for (let i = 0; i < count; i++) {
    const timestamp = t0 + i * gap / 1000;
    if (mobile) {
      sent.push(cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }], timestamp }),
        cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp }));
    } else {
      for (const type of ['mousePressed', 'mouseReleased']) {
        sent.push(cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, timestamp }));
      }
    }
  }
  await Promise.all(sent);
  await cdp.detach();
}
// Mål hver ramme mens `act` (en funksjon i siden) får menyen til å gli.
// Klokken går 16 ms per ramme, så glidningen har like mange bilder på en treg maskin.
const film = (p, sel, act, arg) => p.evaluate(({ s, fn, a }) => new Promise((done) => {
  const panel = document.querySelector(s);
  const view = panel.querySelector('.menu-nav');
  const shots = [];
  const raf = window.requestAnimationFrame;
  let ekte = 0, klokke = performance.now();
  window.requestAnimationFrame = (cb) => raf.call(window, (t) => {
    if (t !== ekte) { ekte = t; klokke += 16; }
    cb(klokke);
  });
  const snap = () => {
    const r = panel.getBoundingClientRect();
    shots.push({ top: r.top, w: r.width, h: r.height, x: view.scrollLeft + panel.scrollLeft,
      sider: [...view.children].filter((e) => e.getClientRects().length).length });
  };
  snap();
  (0, eval)('(' + fn + ')')(a);
  const tick = () => {
    snap();
    if (view.classList.contains('is-sliding')) requestAnimationFrame(tick);
    else { window.requestAnimationFrame = raf; done(shots); }
  };
  requestAnimationFrame(tick);
}), { s: sel, fn: String(act), a: arg });
const jevn = (shots) => {
  const h = shots.map((s) => s.h);
  const opp = h[h.length - 1] >= h[0];
  const near = (a, b) => Math.abs(a - b) < 1;
  return shots.length > 3 && shots.some((s) => s.sider === 2) && shots[shots.length - 1].sider === 1 &&
    shots.every((s) => near(s.top, shots[0].top) && near(s.w, shots[0].w) && s.x === 0) &&
    h.every((v, i) => !i || (opp ? v >= h[i - 1] - 1 : v <= h[i - 1] + 1));
};
const clickNav = (id) => { [...document.querySelectorAll('[data-nav="' + id + '"]')].find((e) => e.getClientRects().length).click(); };

async function shared(label, browser, vp, mobile) {
  const p = await load(browser, vp, mobile);

  /* ---------- 1) Fram og tilbake, tre nivåer ---------- */
  await openAccount(p);
  await p.locator(ACCOUNT).evaluate((el) => Promise.all(el.getAnimations().map((x) => x.finished)));   // åpningsanimasjonen
  const fram = await film(p, ACCOUNT, clickNav, 'ai');
  log(label + ' 1: undermenyen glir inn uten at panelet flytter seg eller hopper i høyden', jevn(fram),
    fram.map((s) => Math.round(s.h)).join(' '));
  log(label + ' 1: bare undermenyen vises etterpå', await pageOf(p, ACCOUNT) === 'ai');
  await openSub(p, 'ai-connect');
  log(label + ' 1: tredje nivå', await pageOf(p, ACCOUNT) === 'ai-connect');
  await back(p);
  log(label + ' 1: tilbake går ett nivå', await pageOf(p, ACCOUNT) === 'ai');
  const heim = await film(p, ACCOUNT, () => { document.querySelector('[data-page="ai"] .menu-back').click(); });
  log(label + ' 1: … og glir like jevnt den andre veien', jevn(heim) && await pageOf(p, ACCOUNT) === 'root',
    heim.map((s) => Math.round(s.h)).join(' '));

  /* ---------- 2) Escape, tilbakeknappen og lukkeknappen ---------- */
  await openSub(p, 'ai'); await openSub(p, 'ai-prefs');
  await p.keyboard.press('Escape'); await settled(p);
  const esc = await pageOf(p, ACCOUNT);
  const sys = await p.evaluate(() => window.__huskis.systemBack()); await settled(p);
  const sysPage = await pageOf(p, ACCOUNT);
  const sys2 = await p.evaluate(() => window.__huskis.systemBack());
  log(label + ' 2: Escape og tilbakeknappen går hvert sitt nivå, og lukker i hovedmenyen',
    esc === 'ai' && sys && sysPage === 'root' && sys2 && await pageOf(p, ACCOUNT) === 'lukket', [esc, sysPage]);
  await openAccount(p); await openSub(p, 'ai'); await openSub(p, 'ai-grants');
  await p.locator('[data-page="ai-grants"] .menu-close').click();
  log(label + ' 2: lukkeknappen lukker alt fra tredje nivå', await pageOf(p, ACCOUNT) === 'lukket');
  await openAccount(p);
  log(label + ' 2: gjenåpnet meny starter i hovedmenyen', await pageOf(p, ACCOUNT) === 'root');

  /* ---------- 3) Fokus og tastatur ---------- */
  await p.locator(ACCOUNT + ' [data-nav="display"]').focus();
  await p.keyboard.press('ArrowRight'); await settled(p, 'display');
  const inne = await focusName(p);
  let utenfor = '';
  for (let i = 0; i < 12 && !utenfor; i++) {
    await p.keyboard.press('Tab');
    utenfor = await p.evaluate(() => (document.activeElement.closest('[data-page="display"]') ? '' : document.activeElement.outerHTML.slice(0, 80)));
  }
  log(label + ' 3: fokus går inn i undermenyen, og Tab blir der', inne === 'side:display' && !utenfor, [inne, utenfor]);
  await p.locator('[data-page="display"] .menu-back').focus();
  await p.keyboard.press('ArrowLeft'); await settled(p, 'root');
  log(label + ' 3: pil venstre går tilbake, til raden man kom fra', await focusName(p) === 'rad:display', await focusName(p));
  await p.keyboard.press('ArrowDown');
  log(label + ' 3: pil ned går til neste rad', await focusName(p) === 'rad:notifications', await focusName(p));
  const navn = await p.evaluate(() => {
    const el = document.querySelector('[data-page="security"]');
    const row = document.querySelector('[data-nav="display"]');
    return { rolle: el.getAttribute('role'), navn: el.getAttribute('aria-label'),
      popup: row.getAttribute('aria-haspopup'), rad: row.textContent.replace(/\s+/g, ' ').trim() };
  });
  log(label + ' 3: siden har navn, og raden sier verdien og at den åpner en meny',
    navn.rolle === 'group' && navn.navn === 'Innlogging og sikkerhet' && navn.popup === 'true' &&
    navn.rad === 'Utseende 100 %', navn);
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.activeElement.id === 'account-btn', null, { timeout: 3000 }).catch(() => {});
  log(label + ' 3: fokus tilbake på knappen ved lukking', await focusName(p) === 'account-btn', await focusName(p));

  /* ---------- 5) Raske trykk ---------- */
  await openAccount(p);
  const dobbelt = await p.evaluate(() => {
    const row = document.querySelector('[data-nav="ai"]');
    row.click(); row.click();
    document.querySelector('[data-page="ai"] [data-nav="ai-connect"]').click();
    const treff = document.querySelector('[data-page="ai"] .menu-page-body');
    return getComputedStyle(treff).pointerEvents;
  });
  await settled(p);
  log(label + ' 5: to raske trykk åpner én gang; et nytt trykk venter ikke på glidningen',
    await pageOf(p, ACCOUNT) === 'ai-connect', dobbelt);
  await p.evaluate(() => { window.__huskis.systemBack(); window.__huskis.systemBack(); });
  await settled(p);
  log(label + ' 5: to raske tilbaketrykk går nøyaktig to nivåer', await pageOf(p, ACCOUNT) === 'root');
  // Midt i glidningen er siden på vei ut utenfor rekkevidde, også for Tab.
  const underveis = await p.evaluate(() => {
    const ut = document.querySelector('#account-nav [data-page="root"]');
    document.querySelector('[data-nav="ai"]').click();
    const glir = !!document.querySelector('#account-nav.is-sliding') && ut.getClientRects().length > 0;
    ut.querySelector('[data-nav="profile"]').focus();
    return { glir, fokusUte: ut.contains(document.activeElement) };
  });
  log(label + ' 5: siden som glir ut, kan ikke ta fokus', underveis.glir && !underveis.fokusUte, underveis);
  await settled(p, 'ai');
  await openSub(p, 'ai-connect');
  const pil = await p.locator('[data-page="ai-connect"] .menu-back').boundingBox();
  const pm = [pil.x + pil.width / 2, pil.y + pil.height / 2];
  // To trykk er to nivåer, uansett hvor i glidningen det andre faller. Flere stopper i hovedmenyen.
  const trykk = async (antall, pause) => {
    await p.evaluate(async ({ x, y, antall: a, n }) => {
      for (let i = 0; i < a; i++) {
        document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
        for (let k = 0; k < n; k++) await new Promise(requestAnimationFrame);
      }
    }, { x: pm[0], y: pm[1], antall, n: pause });
    await settled(p);
    const ut = await pageOf(p, ACCOUNT);
    if (ut === 'root') { await openSub(p, 'ai'); await openSub(p, 'ai-connect'); }
    return ut;
  };
  const havnet = [];
  for (const [a, n] of [[2, 0], [2, 1], [2, 3], [4, 2]]) {
    havnet.push(await trykk(a, n));
    if (havnet[havnet.length - 1] !== 'root') break;
  }
  log(label + ' 5: raske trykk på tilbakepilen går ett nivå hver, og stopper i hovedmenyen',
    havnet.join() === 'root,root,root,root', havnet);
  // … også med ekte trykk, som vakten mot dobbelttrykk ser: mens siden glir, og når den alt står der.
  const ekte = [];
  for (const reducedMotion of ['no-preference', 'reduce']) {
    await p.emulateMedia({ reducedMotion });
    await taps(p, pm[0], pm[1], 2, 90, mobile); await settled(p);
    ekte.push(await pageOf(p, ACCOUNT));
    if (ekte[ekte.length - 1] !== 'root') await p.evaluate(() => window.__huskis.systemBack());
    await settled(p, 'root');
    await openSub(p, 'ai'); await openSub(p, 'ai-connect');
  }
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  log(label + ' 5: to ekte trykk på pilen går også to nivåer', ekte.join() === 'root,root', ekte);
  // Krysset på siden som kommer inn, farer forbi pilen: det skal ikke kunne treffes på veien.
  const forbi = await p.evaluate(async () => {
    const nav = document.querySelector('#account-nav');
    window.__huskis.systemBack();
    let rammer = 0;
    const truffet = [];
    while (nav.classList.contains('is-sliding')) {
      rammer++;
      nav.querySelectorAll('.menu-page:not([hidden]) button').forEach((b) => {
        const r = b.getBoundingClientRect();
        const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (e && nav.contains(e) && e.closest('button')) truffet.push(b.className);
      });
      await new Promise(requestAnimationFrame);
    }
    return { rammer, truffet: [...new Set(truffet)] };
  });
  log(label + ' 5: ingen knapp kan treffes mens sidene glir', forbi.rammer > 0 && !forbi.truffet.length, forbi);
  await p.evaluate(() => window.__huskis.systemBack()); await settled(p, 'root');
  const box = await p.locator('[data-nav="ai"]').boundingBox();
  const midt = [box.x + box.width / 2, box.y + box.height / 2];
  await taps(p, midt[0], midt[1], 2, 60, mobile);
  await settled(p);
  log(label + ' 5: et dobbeltrykk treffer ikke raden på siden som er på vei inn', await pageOf(p, ACCOUNT) === 'ai',
    await pageOf(p, ACCOUNT));
  await p.evaluate(() => window.__huskis.closeAccount());

  /* ---------- 8) Objektmenyen følger det levende objektet ---------- */
  await openItem(p, 1);
  const val = (id) => p.locator(OBJ + ' [data-nav="' + id + '"] .obj-menu-value').textContent();
  const start = [await val('resp'), await val('time')];
  await openSub(p, 'resp');
  await p.locator(OBJ + ' .resp-row', { hasText: 'Ola Hansen' }).click(); await settled(p, 'root');
  log(label + ' 8: et valg av ansvarlig går tilbake, og raden viser navnet',
    start.join() === 'Ingen,Ingen' && await val('resp') === 'Ola Hansen' && await focusName(p) === 'rad:resp', [start, await val('resp')]);
  /* Et trippeltrykk på «Ansvarlig» åpner den, og velger ingenting der inne. */
  const trippel = async (q, ms, treg) => {
    const r = await q.locator(OBJ + ' [data-nav="resp"]').boundingBox();
    // Der «Ingen ansvarlig» kommer til å ligge: det verste stedet å treffe.
    await openSub(q, 'resp');
    const ingen = await q.locator(OBJ + ' .resp-row').first().boundingBox();
    await back(q); await q.waitForTimeout(450);
    const x = r.x + 60, y = Math.min(r.y + r.height - 4, Math.max(r.y + 4, ingen.y + ingen.height / 2));
    // En treg telefon: arbeidet før og etter hvert trykk tar lenger tid enn mellomrommet.
    await q.evaluate((t) => {
      const vent = () => { const til = performance.now() + t; while (performance.now() < til); };
      window.__treg = t ? vent : () => {};
      document.querySelector('#obj-menu-panel .menu-nav').addEventListener('click', window.__treg, true);
      document.addEventListener('click', window.__treg);
    }, treg || 0);
    await taps(q, x, y, 3, ms, mobile);
    await q.evaluate(() => {
      document.querySelector('#obj-menu-panel .menu-nav').removeEventListener('click', window.__treg, true);
      document.removeEventListener('click', window.__treg);
    });
    await settled(q);
    const ut = await pageOf(q, OBJ);
    if (ut === 'resp') await back(q);
    const truffet = y >= ingen.y && y <= ingen.y + ingen.height;
    return [ut, truffet, await q.locator(OBJ + ' [data-nav="resp"] .obj-menu-value').textContent()].join();
  };
  const tre = [];
  for (const [ms, treg] of [[0], [90], [220], [90, 200]]) tre.push(await trippel(p, ms, treg));
  await p.emulateMedia({ reducedMotion: 'reduce' });
  tre.push(await trippel(p, 60), await trippel(p, 90, 200), await trippel(p, 400, 500));
  await p.emulateMedia({ reducedMotion: 'no-preference' });
  log(label + ' 5: et trippeltrykk på «Ansvarlig» åpner den uten å endre den ansvarlige',
    tre.every((t) => t === 'resp,true,Ola Hansen'), tre);
  await openSub(p, 'time');
  const iMorgen = await p.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + 1);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); });
  await p.locator(OBJ + ' .time-group:nth-of-type(2) input[type="date"]').fill(iMorgen);
  await p.locator(OBJ + ' .remind-picker').selectOption({ label: 'Egendefinert …' }).catch(async () => {
    const n = await p.locator(OBJ + ' .remind-picker option').count();
    await p.locator(OBJ + ' .remind-picker').selectOption({ index: n - 1 });
  });
  await p.locator(OBJ + ' .remind-add-btn').click();
  await p.locator(OBJ + ' .remind-amount').fill('7');
  await back(p);
  log(label + ' 8: fristen står i hovedmenyen med en gang', await val('time') === 'Frist i morgen', await val('time'));
  await openSub(p, 'time');
  log(label + ' 8: et halvutfylt påminnelsesskjema overlever en tur tilbake',
    await p.locator(OBJ + ' .remind-amount').inputValue() === '7');
  await p.evaluate(({ id }) => {                  // en annen flytter fristen og setter en ansvarlig
    const H = window.__huskis;
    const it = H.state.universes[0].groups[0].cards[0].items.find((x) => x.id === id);
    it.responsible = null; it.text = 'Nytt navn'; H.render();
  }, { id: ITEM(1) });
  await back(p);
  log(label + ' 8: andres endringer vises i den åpne menyen',
    await val('resp') === 'Ingen' && await p.locator(OBJ + ' .obj-menu-head-name').textContent() === 'Nytt navn');
  await openSub(p, 'move');
  const rekke = () => p.evaluate(() => window.__huskis.state.universes[0].groups[0].cards[0].items.slice()
    .sort((a, b) => a.pos - b.pos).map((x) => x.id.slice(-1)).join(''));
  for (let i = 0; i < 3; i++) await p.locator(OBJ + ' [data-move="1"]').click();
  log(label + ' 8: «Flytt ned» tre ganger flytter tre hakk, med menyen og fokuset i ro',
    await rekke() === '0234156' && await pageOf(p, OBJ) === 'move' && await focusName(p) === 'move:1',
    [await rekke(), await focusName(p)]);
  // Leses i samme økt som endringen: neste synk-runde henter det ekte innholdet igjen.
  const mistet = await p.evaluate(async (sel) => {
    const H = window.__huskis, u = H.state.universes[0], g = u.groups[0];
    u._role = g._role = 'member'; u._locked = true; u._caps = g._caps = { editContent: false };
    H.render();
    await null; await null;
    const vist = [...document.querySelectorAll(sel + ' .menu-page')].filter((e) => e.getClientRects().length);
    return { sider: vist.map((e) => e.dataset.page).join('+'), flytt: !!vist[0].querySelector('[data-nav="move"]') };
  }, OBJ);
  log(label + ' 8: mister man redigeringen, er man tilbake i hovedmenyen uten den raden',
    mistet.sider === 'root' && !mistet.flytt, mistet);
  await p.evaluate(({ id }) => {
    const c = window.__huskis.state.universes[0].groups[0].cards[0];
    c.items = c.items.filter((x) => x.id !== id); window.__huskis.render();
  }, { id: ITEM(1) });
  log(label + ' 8: slettes objektet, lukkes menyen', await pageOf(p, OBJ) === 'lukket');

  log(label + ': ingen JS-feil', p.errs.length === 0, p.errs.join(' | '));
  await p.context().close();
}

async function dialogs(browser) {
  const p = await load(browser, { width: 1200, height: 640 }, false);
  /* ---------- 9) En dialog fra en undermeny ---------- */
  await openAccount(p); await openSub(p, 'notifications');
  const lest = await p.evaluate(() => (window.HK_MOCK._loadDB().notifications || []).filter((n) => n.read_at).length);
  await p.locator('#account-notif-rows button').click();
  await p.locator('#notif-modal .notif-settings').waitFor();
  await p.evaluate(() => window.__huskis.systemBack());
  const etter = await p.evaluate(() => (window.HK_MOCK._loadDB().notifications || []).filter((n) => n.read_at).length);
  log('9: tilbake fra varselinnstillingene går til «Varsler» i kontomenyen, og ingenting er merket lest',
    await p.locator('#notif-modal').isHidden() && await pageOf(p, ACCOUNT) === 'notifications' && lest === etter);
  await back(p); await openSub(p, 'profile');
  await p.locator('#account-name-input').fill('Halvferdig');
  await p.locator('#delete-account-btn').click();
  await p.locator('#delete-account-modal').waitFor();
  await p.keyboard.press('Escape');
  await p.evaluate(() => window.__huskis.cloudCycle());
  await back(p); await openSub(p, 'profile');
  log('9: avbrutt sletting går tilbake til «Konto», og et ulagret navn blir stående',
    await pageOf(p, ACCOUNT) === 'profile' && await p.locator('#account-name-input').inputValue() === 'Halvferdig');
  await p.mouse.click(5, 5);
  log('9: et trykk utenfor lukker hele menyen', await pageOf(p, ACCOUNT) === 'lukket');

  /* Fokus tilbake til knappen i undermenyen som åpnet dialogen. */
  await openAccount(p); await openSub(p, 'profile');
  await p.locator('#delete-account-btn').click(); await p.locator('#delete-account-modal').waitFor();
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.activeElement.id === 'delete-account-btn', null, { timeout: 2000 }).catch(() => {});
  log('9: fokus går tilbake til knappen som åpnet dialogen', await focusName(p) === 'delete-account-btn', await focusName(p));
  await p.evaluate(() => window.__huskis.closeAccount());

  /* ---------- 10) Nær skjermkanten ---------- */
  await openItem(p, 6);
  const mål = () => p.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { b: Math.round(r.width), inne: r.top >= 9 && r.left >= 9 && r.bottom <= innerHeight - 9 && r.right <= innerWidth - 9 };
  }, OBJ);
  const alle = [await mål()];
  for (const id of ['time', 'move', 'resp']) { await openSub(p, id); alle.push(await mål()); await back(p); alle.push(await mål()); }
  log('10: objektmenyen er innenfor skjermen i alle menyene, med samme bredde',
    alle.every((m) => m.inne && m.b === alle[0].b), alle);
  await openSub(p, 'time');
  await p.setViewportSize({ width: 900, height: 420 }); await p.waitForTimeout(150);
  log('10: … også når vinduet krymper mens undermenyen står åpen',
    (await mål()).inne && await pageOf(p, OBJ) === 'time', await mål());
  await p.keyboard.press('Escape'); await p.keyboard.press('Escape');

  /* ---------- 8) Verdien i raden: en periode med årstall kortes ned ---------- */
  await p.setViewportSize({ width: 900, height: 700 });
  const periode = async (start, due) => {
    await p.evaluate(({ id, s, d }) => {
      const it = window.__huskis.state.universes[0].groups[0].cards[0].items.find((x) => x.id === id);
      it.start = s; it.due = d; window.__huskis.render();
    }, { id: ITEM(6), s: start, d: due });
    await openItem(p, 6);
    const v = await p.locator(OBJ + ' [data-nav="time"] .obj-menu-value').evaluate((e) => [e.textContent, e.scrollWidth <= e.clientWidth]);
    await p.keyboard.press('Escape');
    return v;
  };
  const år = new Date().getFullYear() + 2;
  const langt = await periode(år + '-02-01', år + '-03-05');
  log('8: en periode med årstall vises som fristen, uten å bli kuttet', langt[0] === 'Frist 5. mar ' + år && langt[1], langt);

  /* ---------- 8) Menyen i et åpent notat blir ved knappen der ---------- */
  await p.evaluate(() => {
    const H = window.__huskis;
    H.setMainTab('notes'); H.addNoteProject('Bokhylla'); H.addNote();
  });
  await p.locator('#note-menu-btn').click(); await p.locator(OBJ).waitFor();
  await p.evaluate(() => window.__huskis.render());
  await p.waitForTimeout(50);
  await p.setViewportSize({ width: 860, height: 700 }); await p.waitForTimeout(150);
  const ved = await p.evaluate((s) => {
    const a = document.getElementById('note-menu-btn').getBoundingClientRect();
    const b = document.querySelector(s).getBoundingClientRect();
    const kort = document.querySelector('.note-card .obj-menu-btn');
    return { kort: !!kort, avstand: Math.round(Math.min(Math.abs(a.left - b.right), Math.abs(b.left - a.right))), dy: Math.round(Math.abs(a.top - b.top)) };
  }, OBJ);
  log('8: menyen i et åpent notat blir stående ved sin egen knapp', ved.kort && ved.avstand <= 12 && ved.dy <= 12, ved);
  log('9–10: ingen JS-feil', p.errs.length === 0, p.errs.join(' | '));
  await p.context().close();
}

async function touch(browser) {
  const p = await load(browser, { width: 390, height: 500 }, true);
  /* ---------- 4) Rulleposisjonen ---------- */
  await openAccount(p);
  const scroll = (id) => p.evaluate((x) => Math.round(document.querySelector(ACC + ' [data-page="' + x + '"] .menu-page-body').scrollTop)
    .toString(), id);
  await p.evaluate((a) => { window.ACC = a; }, ACCOUNT);
  await p.locator(ACCOUNT + ' [data-nav="trash"]').scrollIntoViewIfNeeded();
  // Playwright kan rulle raden på nytt før det trykker: posisjonen leses i selve trykket.
  await p.evaluate((sel) => {
    const body = document.querySelector(sel + ' [data-page="root"] .menu-page-body');
    body.addEventListener('pointerdown', () => { window.__vedTrykk = Math.round(body.scrollTop).toString(); }, { capture: true, once: true });
  }, ACCOUNT);
  await openSub(p, 'trash'); await back(p);
  const før = await p.evaluate(() => window.__vedTrykk);
  log('4: hovedmenyen står der den sto', Number(før) > 20 && await scroll('root') === før, [før, await scroll('root')]);
  await openSub(p, 'security');
  log('4: undermenyen starter øverst', await scroll('security') === '0');
  await back(p);

  /* ---------- 7) Sveip ---------- */
  const cdp = await p.context().newCDPSession(p);
  const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const sveip = async (x0, y0, x1, y1, ms) => {
    await send('touchStart', x0, y0);
    for (let i = 1; i <= 10; i++) { await send('touchMove', x0 + (x1 - x0) * i / 10, y0 + (y1 - y0) * i / 10); await p.waitForTimeout(ms / 10); }
    const underveis = await p.evaluate(() => !!document.querySelector('.menu-nav.is-sliding'));
    await p.waitForTimeout(100);                  // stille finger: farten teller ikke
    await send('touchEnd'); await settled(p);
    return underveis;
  };
  await openSub(p, 'ai');
  await p.evaluate(() => { window.klikk = 0; document.addEventListener('click', () => { window.klikk++; }, true); });
  const rad = await p.locator('[data-nav="ai-connect"]').boundingBox();
  const y = rad.y + rad.height / 2;
  let fulgte = await sveip(100, y, 160, y, 200);
  log('7: et for kort sveip følger fingeren og går tilbake på plass', fulgte && await pageOf(p, ACCOUNT) === 'ai');
  fulgte = await sveip(100, y, 120, y - 120, 200);
  log('7: en loddrett bevegelse er rulling', !fulgte && await pageOf(p, ACCOUNT) === 'ai');
  fulgte = await sveip(10, 250, 300, 250, 200);
  log('7: fra skjermkanten er det systemets gest', !fulgte && await pageOf(p, ACCOUNT) !== 'root', await pageOf(p, ACCOUNT));
  fulgte = await sveip(80, y, 330, y + 10, 200);
  log('7: et tydelig sveip går ett nivå tilbake, uten å trykke på en rad',
    fulgte && await pageOf(p, ACCOUNT) === 'root' && await p.evaluate(() => window.klikk) === 0,
    [await pageOf(p, ACCOUNT), await p.evaluate(() => window.klikk)]);
  await openSub(p, 'profile');
  const felt = await p.locator('#account-name-input').boundingBox();
  fulgte = await sveip(felt.x + 20, felt.y + 15, felt.x + 230, felt.y + 15, 200);
  log('7: i et tekstfelt er bevegelsen feltets', !fulgte && await pageOf(p, ACCOUNT) === 'profile');
  await send('touchStart', 100, 130);
  await send('touchMove', 125, 130); await send('touchMove', 220, 130);
  await p.keyboard.press('Escape'); await settled(p);
  await send('touchEnd'); await p.waitForTimeout(50);
  log('7: et sveip som avbrytes av tilbakeknappen, går bare ett nivå', await pageOf(p, ACCOUNT) === 'root');
  fulgte = await sveip(100, 300, 330, 300, 200);
  log('7: i hovedmenyen gjør sveipet ingenting', !fulgte && await pageOf(p, ACCOUNT) === 'root');
  log('4, 7: ingen JS-feil', p.errs.length === 0, p.errs.join(' | '));
  await p.context().close();

  /* ---------- 6) Redusert bevegelse ---------- */
  const r = await load(browser, { width: 390, height: 780 }, true, { reducedMotion: 'reduce' });
  await openAccount(r);
  const straks = await r.evaluate(() => {
    document.querySelector('[data-nav="tips"]').click();
    return !document.querySelector('.menu-nav.is-sliding') && !document.querySelector('[data-page="tips"]').hidden &&
      document.querySelector('#account-nav [data-page="root"]').hidden;
  });
  log('6: med redusert bevegelse byttes siden uten glidning', straks);
  await r.context().close();
}

(async () => {
  const browser = await chromium.launch();
  await Promise.all([
    shared('desktop', browser, { width: 1200, height: 900 }, false),
    shared('mobil', browser, { width: 390, height: 780 }, true),
  ]);
  await dialogs(browser);
  await touch(browser);
  await browser.close();
  const pass = results.filter(Boolean).length;
  console.log('\n==== ' + pass + '/' + results.length + ' PASS ====');
  process.exit(pass === results.length ? 0 : 1);
})();
