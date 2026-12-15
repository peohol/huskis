/*
  Regresjonstest: KI-ASSISTENTER i appen (docs/mcp.md).

  MCP-serveren testes for seg (supabase/functions/mcp/test/); her er det appens
  del som prøves, mot mock-backenden:

    1. Godkjenningen: `?mcp_auth=<id>` tas ut av adressen, overlever lasting, og
       åpner skjemaet når kontoen er klar. Standardvalget er lese/opprette/endre
       i hele Huskis; brukeren kan slå på sletting og avgrense til ett område.
       «Gi tilgang» lagrer akkurat det og sender nettleseren tilbake med
       code, state og iss. «Avvis» sender access_denied.
    2. En avgrensning uten ett eneste valgt sted godtas ikke.
    3. Konto › KI-assistenter: adressen å lime inn, tilkoblingen med fullmakter
       og avgrensning, endring og frakobling.
    4. Standardplasseringene: valget lagres på serveren.
    5. Aktiviteten: radene vises, objektlenkene navigerer, «Angre» angrer, og
       en konflikt spør før resten angres.
    6. `?open=<type>:<id>` (lenkene i assistentenes svar) navigerer til objektet.

  Kjøres på desktop og mobil (skjemaet og skuffen er layout).

  Kjør:
    python3 -m http.server 8000                                # fra repo-roten
    NODE_PATH=$(npm root -g) node tests/ai-assistants.test.js
*/
const { chromium } = require('playwright');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const SHOTS = process.env.HUSKIS_SHOTS || '';
const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };
const U = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });

function seed() {
  const uid = U(), UA = U(), UB = U(), GA = U(), LA = U(), IA = U(), REQ = U(), REQ2 = U(), GR = U(), A1 = U(), A2 = U();
  const base = (x) => Object.assign({ trashed: false, locked: false, unlocked: false, invite_policy: 'inherit',
    collapsed: false, is_cat: false, cat_id: null, ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a' }, x);
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  return {
    uid, ids: { UA, UB, GA, LA, IA, REQ, REQ2, GR, A1, A2 },
    db: {
      _rolesBackfilled: true,
      profiles: [{ id: uid, email: 'k@x.no', display_name: 'Kari', user_metadata: {} }],
      passwords: { 'k@x.no': 'x' },
      universes: [base({ id: UA, owner_id: uid, name: 'Hjem' }), base({ id: UB, owner_id: uid, name: 'Jobb', pos: 1 })],
      groups: [base({ id: GA, owner_id: uid, universe_id: UA, name: 'Husholdning' })],
      cards: [base({ id: LA, owner_id: uid, group_id: GA, title: 'Handleliste', k: true, p: true, lab_ts: 0, lab_org: '' })],
      items: [base({ id: IA, owner_id: uid, card_id: LA, text: 'melk' })],
      memberships: [
        { id: U(), user_id: uid, universe_id: UA, group_id: null, role: 'owner', pos: 0, created_at: 1 },
        { id: U(), user_id: uid, universe_id: UB, group_id: null, role: 'owner', pos: 1, created_at: 1 },
      ],
      share_invites: [], tombstones: [],
      mcp: {
        clients: [
          { id: 'hkc_chatgpt', kind: 'dcr', name: 'ChatGPT', redirect_uris: ['https://klient.example/cb'] },
          { id: 'https://claude.example/meta.json', kind: 'cimd', name: 'Claude', redirect_uris: ['https://claude.example/cb'] },
        ],
        grants: [{ id: GR, user_id: uid, client_id: 'https://claude.example/meta.json', label: 'Claude', perms: ['read', 'create'],
          scope: [], created_at: iso(now - 86400000), updated_at: iso(now - 86400000), last_used_at: iso(now - 3600000) }],
        requests: [
          { id: REQ, client_id: 'hkc_chatgpt', redirect_uri: 'https://klient.example/cb', state: 'abc', status: 'pending',
            scope: 'huskis', expires_at: iso(now + 600000) },
          { id: REQ2, client_id: 'hkc_chatgpt', redirect_uri: 'https://klient.example/cb', state: 'def', status: 'pending',
            scope: 'huskis', expires_at: iso(now + 600000) },
        ],
        prefs: {},
        activity: [
          { id: A1, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'manage_list_items', summary: { verb: 'manage_list_items', n: 1 },
            objects: [{ id: IA, type: 'item', name: 'melk', role: 'created' }], undo: { entries: [{ op: 'insert' }] }, created_at: iso(now - 600000) },
          { id: A2, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'create_list', summary: { verb: 'create_list', n: 1 },
            objects: [{ id: LA, type: 'card', name: 'Handleliste', role: 'created' }], undo: { entries: [{ op: 'insert' }] },
            mock_conflict: [{ id: LA, reason: 'changed_since' }], created_at: iso(now - 1200000) },
        ],
      },
    },
  };
}

async function load(p, s, query) {
  await p.goto(BASE + '/?mock=1');
  await p.evaluate(({ db, sess }) => {
    localStorage.clear(); sessionStorage.clear();
    localStorage.setItem('hk-mock-db', JSON.stringify(db));
    sessionStorage.setItem('hk-mock-session', JSON.stringify(sess));
  }, { db: s.db, sess: { id: s.uid, email: 'k@x.no',
    user_metadata: { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } } } });
  await p.goto(BASE + '/?mock=1' + (query || ''));
  await p.waitForFunction(() => window.__huskis && window.__huskis.authUser && window.__huskis.lastMy, null, { timeout: 15000 });
}
const mcpDb = (p) => p.evaluate(() => window.HK_MOCK._loadDB().mcp);

async function run(navn, viewport, mobil) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, isMobile: mobil, hasTouch: mobil });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  // Tilbakesendingen til assistenten fanges her i stedet for å forlate testen.
  const redirects = [];
  await ctx.route('https://klient.example/**', (route) => { redirects.push(route.request().url()); route.fulfill({ body: 'ok' }); });
  const s = seed();
  const tag = (x) => navn + ': ' + x;

  // ---- 1. godkjenning ----
  await load(p, s, '&mcp_auth=' + s.ids.REQ);
  const urlClean = await p.evaluate(() => !location.search.includes('mcp_auth'));
  log(tag('mcp_auth tas ut av adressen'), urlClean);
  await p.waitForSelector('#ai-grant-modal:not([hidden])', { timeout: 10000 });
  const title = await p.textContent('#ai-grant-title');
  log(tag('skjemaet åpner med klientens navn'), /ChatGPT/.test(title), title);
  const sw = await p.$$eval('#ai-grant-body .ai-switch-row .toggle-switch', (els) => els.map((e) => e.getAttribute('aria-checked') + (e.disabled ? '!' : '')));
  log(tag('standard: lese (låst på), opprette, endre; ikke slette/delt/påminnelser'),
    sw.slice(0, 6).join(',') === 'true!,true,true,false,false,false', sw.join(','));
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-consent-${navn}.png`, fullPage: false });
  // Slå på sletting; avgrens til Hjem.
  const delBtn = (await p.$$('#ai-grant-body .ai-switch-row .toggle-switch'))[3];
  if ((await delBtn.getAttribute('aria-checked')) !== 'true') await delBtn.click();
  await p.click('.ai-scope-seg [data-scope="some"]');
  // 2. tom avgrensning avvises
  await p.click('#ai-grant-ok');
  const emptyMsg = await p.textContent('#ai-grant-msg');
  log(tag('avgrensning uten steder godtas ikke'), /minst ett sted/.test(emptyMsg), emptyMsg);
  const hjem = p.locator('.ai-scope-list .ai-switch-row', { hasText: 'Hjem' }).locator('.toggle-switch');
  await hjem.click();
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-consent-scope-${navn}.png`, fullPage: false });
  await p.click('#ai-grant-ok');
  await p.waitForTimeout(300);
  for (let i = 0; i < 30 && !redirects.length; i++) await p.waitForTimeout(100);
  const r = redirects[0] || '';
  log(tag('tilbake til klienten med code, state og iss'),
    /^https:\/\/klient\.example\/cb\?code=[^&]+&state=abc&iss=https%3A%2F%2Fhuskis\.no$/.test(r), r);

  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
  let m = await mcpDb(p);
  const g = m.grants.find((x) => x.client_id === 'hkc_chatgpt' && !x.revoked_at);
  log(tag('tilkoblingen er lagret med valgene'), !!g && g.perms.join(',') === 'read,create,edit,delete'
    && JSON.stringify(g.scope) === JSON.stringify([{ type: 'universe', id: s.ids.UA }]), JSON.stringify(g));

  // Avvis den andre forespørselen.
  redirects.length = 0;
  await p.evaluate((id) => sessionStorage.setItem('huskis-mcp-auth', id), s.ids.REQ2);
  await p.goto(BASE + '/?mock=1');
  await p.waitForSelector('#ai-grant-modal:not([hidden])', { timeout: 10000 });
  const existingNote = await p.textContent('#ai-grant-body');
  log(tag('en klient som er koblet til fra før, får vite det'), /koblet til fra før/.test(existingNote));
  await p.click('#ai-grant-cancel');
  for (let i = 0; i < 30 && !redirects.length; i++) await p.waitForTimeout(100);
  log(tag('avvis sender access_denied tilbake'), /error=access_denied&state=def/.test(redirects[0] || ''), redirects[0]);

  // ---- 3. Konto › KI-assistenter ----
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
  await p.click('#account-btn');
  await p.click('#acc-ai-head');
  await p.waitForSelector('#ai-grant-list .ai-grant-row', { timeout: 5000 });
  const url = await p.textContent('#ai-mcp-url');
  log(tag('adressen å lime inn er huskis.no/mcp'), url === 'https://huskis.no/mcp', url);
  const rows = await p.$$eval('#ai-grant-list .ai-grant-row', (els) => els.map((e) => e.textContent));
  log(tag('begge tilkoblingene vises med fullmakter og avgrensning'), rows.length === 2
    && rows.some((t) => /ChatGPT/.test(t) && /bare i Hjem/.test(t) && /slette/.test(t))
    && rows.some((t) => /Claude/.test(t) && /i hele Huskis/.test(t)), rows.join(' | '));
  await p.waitForTimeout(250);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-account-${navn}.png`, fullPage: false });

  // Endre Claude: slå på «endre».
  await p.locator('#ai-grant-list .ai-grant-row', { hasText: 'Claude' }).locator('button', { hasText: 'Endre' }).click();
  await p.waitForSelector('#ai-grant-modal:not([hidden])');
  const editBtn = (await p.$$('#ai-grant-body .ai-switch-row .toggle-switch'))[2];
  await editBtn.click();
  await p.click('#ai-grant-ok');
  await p.waitForSelector('#ai-grant-modal', { state: 'hidden' });
  m = await mcpDb(p);
  log(tag('endringen lagres'), m.grants.find((x) => x.id === s.ids.GR).perms.join(',') === 'read,create,edit');

  // ---- 4. standardplassering ----
  await p.selectOption('#ai-pref-shopping_list', s.ids.LA);
  await p.waitForTimeout(300);
  m = await mcpDb(p);
  log(tag('standard handleliste lagres'), m.prefs[s.uid] && m.prefs[s.uid].shopping_list === s.ids.LA);

  // ---- 5. aktivitet + angring ----
  const acts = await p.$$eval('#ai-activity-list .ai-activity-row', (els) => els.map((e) => e.textContent));
  log(tag('aktiviteten vises'), acts.length === 2 && /Endret punkter/.test(acts[0]) && /melk/.test(acts[0]), acts.join(' | '));
  await p.locator('#ai-activity-list .ai-activity-row').first().locator('button', { hasText: 'Angre' }).click();
  await p.waitForFunction(() => document.querySelector('#ai-activity-list .ai-activity-row.is-undone'), null, { timeout: 5000 });
  m = await mcpDb(p);
  log(tag('angring markeres og logges'), !!m.activity.find((x) => x.id === s.ids.A1).undone_at && m.activity.some((x) => x.undo_of === s.ids.A1));
  // Konflikt: spørsmålet kommer, «Angre resten» angrer delvis.
  await p.locator('#ai-activity-list .ai-activity-row', { hasText: 'Laget en liste' }).locator('button', { hasText: 'Angre' }).click();
  await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 5000 });
  const ct = await p.textContent('#confirm-title');
  log(tag('konflikt spør før resten angres'), /endret siden/.test(ct), ct);
  await p.click('#confirm-ok');
  await p.waitForFunction((id) => window.HK_MOCK._loadDB().mcp.activity.find((x) => x.id === id).undone_at, s.ids.A2, { timeout: 5000 });
  log(tag('delvis angring gjennomført'), true);

  // Frakobling.
  await p.locator('#ai-grant-list .ai-grant-row', { hasText: 'Claude' }).locator('button', { hasText: 'Koble fra' }).click();
  await p.waitForSelector('#confirm-modal:not([hidden])');
  await p.click('#confirm-ok');
  await p.waitForFunction(() => document.querySelectorAll('#ai-grant-list .ai-grant-row').length === 1, null, { timeout: 5000 });
  m = await mcpDb(p);
  log(tag('frakobling'), !!m.grants.find((x) => x.id === s.ids.GR).revoked_at);

  // ---- 6. ?open= ----
  await p.goto(BASE + '/?mock=1&open=card:' + s.ids.LA);
  await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
  // Navigasjonsmålet markeres kort (`.nav-flash`, docs/sok-og-navigering.md).
  const flashed = await p.waitForFunction((id) => document.querySelector(`.nav-flash[data-id="${id}"], [data-id="${id}"] .nav-flash, [data-id="${id}"].nav-flash`)
    || document.querySelector('.nav-flash'), s.ids.LA, { timeout: 8000 }).then(() => true).catch(() => false);
  const clean = await p.evaluate(() => !location.search.includes('open='));
  log(tag('?open=card:<id> navigerer og ryddes fra adressen'), flashed && clean, 'flash=' + flashed + ' clean=' + clean);

  log(tag('ingen JS-feil'), errs.length === 0, errs.join(' | '));
  await browser.close();
}

(async () => {
  await run('desktop', { width: 1200, height: 900 }, false);
  await run('mobil', { width: 390, height: 780 }, true);
  const fail = results.filter((x) => !x).length;
  console.log(`\n==== ${results.length - fail}/${results.length} PASS ====`);
  process.exit(fail ? 1 : 0);
})();
