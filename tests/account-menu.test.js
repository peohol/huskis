/*
  Regresjonstest: INNSTILLINGSMENYEN (docs/menus.md → «Innstillingsmenyen»).

  Mekanikken (glidning, tilbake, fokus, sveip) dekkes av
  `menu-navigation.test.js`; her er det INNHOLDET som sjekkes:

    1. Hovedmenyen: radene i rekkefølge, med verdien som gjelder. Språket står
       rett i den på begge språk, og «Logg ut» sist — uten vinkel.
    2. En mottatt invitasjon står øverst i hovedmenyen, ikke i en undermeny.
    3. Hver undermeny har det den skal ha, og kan rulles til bunnen.
    4. Visningsstørrelsen virker med en gang, med menyen og fokuset i ro, og
       verdien i hovedmenyen følger med.
    5. Søppelkassens frist kan endres, og verdien følger med.
    6. Listene fra serveren hentes først når man går inn i menyen som viser dem.
    7. «Logg ut» spør først.

  Kjør:
    python3 -m http.server 8000                                # fra repo-roten
    NODE_PATH=$(npm root -g) node tests/account-menu.test.js
*/
const { chromium } = require('playwright');
const { settled, openSub, back } = require('./menu-fixture');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const results = [];
const log = (n, ok, x) => {
  results.push(!!ok);
  console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x === undefined ? '' : '  [' + JSON.stringify(x) + ']'));
};
const KARI = 'aaaaaaaa-0000-4000-8000-000000000001';
const OLA = 'aaaaaaaa-0000-4000-8000-000000000002';
const UNI = 'bbbbbbbb-0000-4000-8000-000000000001';
const OLAS = 'bbbbbbbb-0000-4000-8000-000000000002';

function database() {
  const uni = (id, owner, name) => ({ id, owner_id: owner, name, trashed: false, locked: false,
    unlocked: false, invite_policy: 'inherit', ts: 1, org: 'a', pos: 0, pos_ts: 0, pos_org: '' });
  return {
    profiles: [{ id: KARI, email: 'kari@x.no', display_name: 'Kari Nordmann', user_metadata: {} },
      { id: OLA, email: 'ola@x.no', display_name: 'Ola Hansen', user_metadata: {} }],
    universes: [uni(UNI, KARI, 'Hjemme'), uni(OLAS, OLA, 'Hytta')],
    groups: [], cards: [], items: [], memberships: [], tombstones: [],
    share_invites: [{ id: 'eeeeeeee-0000-4000-8000-000000000001', invitee_email: 'kari@x.no', inviter_id: OLA,
      universe_id: OLAS, group_id: null, card_id: null, role: 'member', status: 'pending', created_at: 1 }],
  };
}

async function run(label, vp, mobile) {
  const browser = await chromium.launch();
  const p = await (await browser.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile })).newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(BASE + '/?mock=1');
  await p.evaluate(({ db, uid }) => {
    localStorage.clear();
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email: 'kari@x.no',
      user_metadata: { onboarding: { v: 3, status: 'done' },
        tips: { drag: true, trash: true, moveList: true, dragTrash: true } } }));
  }, { db: database(), uid: KARI });
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy,
    null, { timeout: 15000, polling: 100 });

  /* ---------- 6) (før noe åpnes) hva som hentes ---------- */
  await p.evaluate(() => {
    window.kall = [];
    const c = window.__huskis.client;
    const rpc = c.rpc.bind(c);
    c.rpc = (navn, a) => { window.kall.push(navn); return rpc(navn, a); };
  });
  const kall = (navn) => p.evaluate((n) => window.kall.filter((k) => k === n).length, navn);

  /* ---------- 1) Hovedmenyen ---------- */
  await p.locator('#account-btn').click();
  await p.locator('#account-modal .modal').waitFor();
  const rot = await p.evaluate(() => {
    const page = document.querySelector('#account-nav [data-page="root"]');
    const t = (r, s) => ((r.querySelector(s) || {}).textContent || '').trim();
    return {
      rader: [...page.querySelectorAll('#account-rows .obj-menu-row')].map((r) => t(r, '.obj-menu-label') + '|' + t(r, '.obj-menu-value')),
      alleVinkel: [...page.querySelectorAll('#account-rows .obj-menu-row')].every((r) => r.querySelector('.obj-menu-chev')),
      lang: t(page, '#menu-language .menu-setting-label span:last-child'),
      langValgt: document.getElementById('lang-select').selectedOptions[0].textContent,
      ut: t(page, '#logout-btn .obj-menu-label'), utVinkel: !!page.querySelector('#logout-btn .obj-menu-chev'),
      skille: page.querySelector('#account-exit').previousElementSibling.className,
    };
  });
  log(label + ' 1: radene står i avtalt rekkefølge, med verdier og vinkel',
    rot.rader.join(' / ') === 'Konto| / Innlogging og sikkerhet| / Utseende|100 % / Varsler| / KI-assistenter| / ' +
      'Tips og veiledning| / Søppelkasse|30 dager' && rot.alleVinkel, rot.rader);
  log(label + ' 1: språket står rett i hovedmenyen, på begge språk, med det valgte synlig',
    rot.lang === 'Språk · Language' && rot.langValgt === 'Norsk', rot);
  log(label + ' 1: «Logg ut» står sist, bak en skillelinje og uten vinkel',
    rot.ut === 'Logg ut' && !rot.utVinkel && rot.skille === 'obj-menu-sep');

  /* ---------- 2) Invitasjonen ---------- */
  const inv = await p.evaluate(() => {
    const box = document.getElementById('menu-invites');
    return { side: box.closest('.menu-page').dataset.page, synlig: box.getClientRects().length > 0, tekst: box.textContent,
      over: box.getBoundingClientRect().bottom <= document.getElementById('account-rows').getBoundingClientRect().top + 1,
      badge: document.getElementById('account-badge').textContent };
  });
  log(label + ' 2: invitasjonen står øverst i hovedmenyen, og knappen har merket',
    inv.side === 'root' && inv.synlig && /Hytta/.test(inv.tekst) && inv.over && inv.badge === '1', inv);

  /* ---------- 3) Undermenyene ---------- */
  const innhold = {
    profile: ['account-avatar', 'account-name-form', 'account-email-form', 'delete-account-btn'],
    security: ['account-approve-form', 'session-list'],
    display: ['theme-seg', 'scale-setting', 'autohide-toggle', 'quick-hint'],
    notifications: ['email-pref-toggle', 'push-device-list'],
    tips: ['tour-restart'],
    trash: ['trash-retention-select'],
    ai: ['account-ai-rows'],
    'ai-connect': ['ai-mcp-url'],
    'ai-grants': ['ai-grant-list'],
    'ai-prefs': ['ai-prefs'],
    'ai-activity': ['ai-activity-list'],
  };
  const ki = () => p.evaluate(() => window.kall.filter((k) => k.startsWith('mcp_')).length);
  const før = await kall('list_my_devices');
  let kiFør = null;                              // KI-kallene før man går inn dit
  const feil = [];
  for (const id of Object.keys(innhold)) {
    if (id === 'ai') kiFør = await ki();
    if (id.startsWith('ai-')) await openSub(p, 'ai');
    await openSub(p, id);
    const f = await p.evaluate(({ id: side, ids }) => {
      const page = document.querySelector('#account-nav [data-page="' + side + '"]');
      const body = page.querySelector('.menu-page-body');
      const ut = ids.filter((x) => { const e = document.getElementById(x); return !e || !page.contains(e) || !e.getClientRects().length; });
      body.scrollTop = 1e6;
      const sist = [...body.children].filter((e) => e.getClientRects().length).pop().getBoundingClientRect();
      const hode = page.querySelector('.menu-page-head').getBoundingClientRect();
      const panel = document.querySelector('#account-modal .modal').getBoundingClientRect();
      if (sist.bottom > panel.bottom + 1) ut.push('bunnen nås ikke');
      if (Math.abs(hode.top - panel.top) > 1) ut.push('toppfeltet rullet bort');
      if (body.scrollWidth > body.clientWidth + 1) ut.push('vannrett overløp');
      return ut;
    }, { id, ids: innhold[id] });
    if (f.length) feil.push(id + ': ' + f.join(', '));
    await back(p);
    if (id.startsWith('ai-')) await back(p);
  }
  log(label + ' 3: hver undermeny har innholdet sitt, fast toppfelt og ingen avkuttet bunn', !feil.length, feil);
  log(label + ' 6: enhetslistene hentes når menyene som viser dem åpnes, ikke før',
    før === 0 && await kall('list_my_devices') >= 1, [før, await kall('list_my_devices')]);
  log(label + ' 6: ingenting om KI-assistentene hentes før man går inn dit', kiFør === 0 && await ki() >= 1, [kiFør, await ki()]);

  /* ---------- 4) Visningsstørrelsen ---------- */
  await openSub(p, 'display');
  await p.locator('#scale-down').focus();
  await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
  await p.waitForTimeout(150);
  const str = await p.evaluate(() => ({ zoom: window.HUSKIS_DISPLAY.scale(), fokus: document.activeElement.id,
    side: !document.querySelector('[data-page="display"]').hidden }));
  await p.evaluate(() => window.HUSKIS_DISPLAY.setScale(130));
  const tema = await p.evaluate(() => [...document.querySelectorAll('#theme-seg .seg-btn')]
    .map((b) => { const r = document.createRange(); r.selectNodeContents(b.lastChild);
      const n = r.getBoundingClientRect(), k = b.getBoundingClientRect(); return n.left >= k.left && n.right <= k.right; }));
  log(label + ' 4: temanavnene får plass i segmentene, også i 130 %', tema.length === 3 && tema.every(Boolean), tema);
  await p.evaluate(() => window.HUSKIS_DISPLAY.setScale(80));
  await back(p);
  const verdi = (id) => p.locator('[data-nav="' + id + '"] .obj-menu-value').textContent();
  log(label + ' 4: størrelsen virker med en gang, med menyen og fokuset i ro',
    str.zoom === 80 && str.fokus === 'scale-down' && str.side && await verdi('display') === '80 %', [str, await verdi('display')]);
  await p.evaluate(() => window.HUSKIS_DISPLAY.setScale(100));

  /* ---------- 5) Søppelkassen ---------- */
  await openSub(p, 'trash');
  await p.selectOption('#trash-retention-select', String(7 * 86400));
  const forklart = await p.locator('#trash-retention-note').textContent();
  await back(p);
  log(label + ' 5: fristen endres, forklares og vises i hovedmenyen',
    /7 dager/.test(forklart) && await verdi('trash') === '7 dager', [forklart, await verdi('trash')]);

  /* ---------- 7) Logg ut ---------- */
  await p.locator('#logout-btn').click();
  await p.locator('#confirm-modal').waitFor();
  await p.keyboard.press('Escape'); await settled(p, 'root');
  log(label + ' 7: «Logg ut» spør først, og Avbryt går tilbake til menyen',
    await p.locator('#account-modal').isVisible() && await p.evaluate(() => !!window.__huskis.authUser));

  log(label + ': ingen JS-feil', errs.length === 0, errs);
  await browser.close();
}

(async () => {
  await Promise.all([run('desktop', { width: 1200, height: 900 }, false), run('mobil', { width: 360, height: 640 }, true)]);
  const pass = results.filter(Boolean).length;
  console.log('\n==== ' + pass + '/' + results.length + ' PASS ====');
  process.exit(pass === results.length ? 0 : 1);
})();
