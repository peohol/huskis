/*
  Regresjonstest: KI-ASSISTENTER i appen (docs/mcp.md).

  MCP-serveren testes for seg (supabase/functions/mcp/test/); her er det appens
  del som prøves, mot mock-backenden:

    1. Godkjenningen: `?mcp_auth=<id>` tas ut av adressen, overlever lasting, og
       åpner skjemaet når kontoen er klar. Standardvalget er lese/opprette/endre
       i hele Huskis; brukeren kan slå på sletting og avgrense til ett område.
       «Gi tilgang» lagrer akkurat det og sender nettleseren tilbake med
       code, state og iss. «Avvis» sender access_denied. `?mcp_auth_error=`
       (serveren kunne ikke sende tilbake) gir en forklaring som blir stående,
       også på innloggingssiden når brukeren er utlogget.
    2. En avgrensning uten ett eneste valgt sted godtas ikke.
    3. Innstillinger › KI-assistenter: adressen å lime inn, tilkoblingen med fullmakter
       og avgrensning, endring og frakobling.
    4. Standardplasseringene: alle som assistenten kan sette (også bokhylle,
       kokebok, idékategori og tidssone), delte mapper er med, en plassering
       som er borte vises som det, og valget lagres og nullstilles på serveren.
    5. Aktiviteten: radene vises, objektlenkene navigerer, «Angre» angrer, og
       en konflikt spør før resten angres; det som står igjen etter en delvis
       angring, kan angres senere, og «ingenting kunne angres» sies tydelig.
       Det brukeren selv angret, står som «Du».
    6. `?open=<type>:<id>` (lenkene i assistentenes svar) navigerer til lister,
       notater og oppskrifter; et slettet objekt eller et uten tilgang gir en
       melding og ingen feil; uten innlogging ventes det på innloggingen.
    7. Avgrensningsvelgeren: delte mapper kan velges, og piltastene bytter valg.

  Kjøres på desktop og mobil (skjemaet og skuffen er layout).

  Kjør:
    python3 -m http.server 8000                                # fra repo-roten
    NODE_PATH=$(npm root -g) node tests/ai-assistants.test.js
*/
const { chromium } = require('playwright');
const { openSub, back } = require('./menu-fixture');

const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';
const SHOTS = process.env.HUSKIS_SHOTS || '';
const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };
const U = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); });

function seed() {
  const uid = U(), UA = U(), UB = U(), GA = U(), LA = U(), IA = U(), REQ = U(), REQ2 = U(), GR = U(), A1 = U(), A2 = U();
  // Delt med meg: Olas mappe med en liste; egne bokhyller, kokebok og idékategori.
  const OLA = U(), UO = U(), GF = U(), LF = U(), NP = U(), NF = U(), N1 = U(), KB = U(), KC = U(), R1 = U(), IC = U(), A3 = U(), A4 = U(), A5 = U();
  const base = (x) => Object.assign({ trashed: false, locked: false, unlocked: false, invite_policy: 'inherit',
    collapsed: false, is_cat: false, cat_id: null, ts: 1, org: 'a', pos: 0, pos_ts: 1, pos_org: 'a' }, x);
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  return {
    uid, ids: { UA, UB, GA, LA, IA, REQ, REQ2, GR, A1, A2, A4, A5, GF, LF, NP, NF, N1, KB, KC, R1, IC },
    db: {
      _rolesBackfilled: true,
      profiles: [{ id: uid, email: 'k@x.no', display_name: 'Kari', user_metadata: {} },
        { id: OLA, email: 'o@x.no', display_name: 'Ola', user_metadata: {} }],
      universes: [base({ id: UA, owner_id: uid, name: 'Hjem' }), base({ id: UB, owner_id: uid, name: 'Jobb', pos: 1 }),
        base({ id: UO, owner_id: OLA, name: 'Olas område' })],
      groups: [base({ id: GA, owner_id: uid, universe_id: UA, name: 'Husholdning' }),
        base({ id: GF, owner_id: OLA, universe_id: UO, name: 'Fellesmappe' })],
      cards: [base({ id: LA, owner_id: uid, group_id: GA, title: 'Handleliste', k: true, p: true, lab_ts: 0, lab_org: '' }),
        base({ id: LF, owner_id: OLA, group_id: GF, title: 'Delt liste', k: true, p: true, lab_ts: 0, lab_org: '' })],
      items: [base({ id: IA, owner_id: uid, card_id: LA, text: 'melk' })],
      ideas: [base({ id: IC, owner_id: uid, text: 'Reiser', is_cat: true })],
      note_projects: [base({ id: NP, owner_id: uid, name: 'Jobbhylle', kind: 'note', archived: false }),
        base({ id: KB, owner_id: uid, name: 'Middag', kind: 'recipe', archived: false })],
      note_folders: [base({ id: NF, owner_id: uid, project_id: NP, name: 'Møter', kind: 'note', archived: false }),
        base({ id: KC, owner_id: uid, project_id: KB, name: 'Supper', kind: 'recipe', archived: false })],
      notes: [base({ id: N1, owner_id: uid, project_id: NP, folder_id: NF, title: 'Dagbok', kind: 'note', archived: false,
        body: { v: 1, blocks: [{ t: 'p', c: [{ s: 'Hei' }] }] }, recipe: null }),
        base({ id: R1, owner_id: uid, project_id: KB, folder_id: KC, title: 'Tomatsuppe', kind: 'recipe', archived: false, body: '',
          recipe: { v: 1, desc: '', serv: null, ing: { items: [], subs: [] }, step: { items: [], subs: [] } } })],
      memberships: [
        { id: U(), user_id: uid, universe_id: UA, group_id: null, role: 'owner', pos: 0, created_at: 1 },
        { id: U(), user_id: uid, universe_id: UB, group_id: null, role: 'owner', pos: 1, created_at: 1 },
        { id: U(), user_id: OLA, universe_id: UO, group_id: null, role: 'owner', pos: 0, created_at: 1 },
        // Kari er med i Olas mappe, ikke i området: mappen er «delt med meg».
        { id: U(), user_id: uid, universe_id: null, group_id: GF, role: 'member', pos: 2, created_at: 1 },
        { id: U(), user_id: uid, universe_id: null, group_id: null, note_project_id: NP, role: 'owner', pos: 0, created_at: 1 },
        { id: U(), user_id: uid, universe_id: null, group_id: null, note_project_id: KB, role: 'owner', pos: 1, created_at: 1 },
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
        // En standard som peker på noe som er borte.
        prefs: { [uid]: { note_folder: U() } },
        activity: [
          { id: A1, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'manage_list_items', summary: { verb: 'manage_list_items', n: 1 },
            objects: [{ id: IA, type: 'item', name: 'melk', role: 'created' }], undo: { entries: [{ op: 'insert' }] }, created_at: iso(now - 600000) },
          { id: A2, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'create_list', summary: { verb: 'create_list', n: 1 },
            objects: [{ id: LA, type: 'card', name: 'Handleliste', role: 'created' }], undo: { entries: [{ op: 'insert' }] },
            mock_conflict: [{ id: LA, reason: 'changed_since' }], created_at: iso(now - 1200000) },
          { id: A4, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'create_note', summary: { verb: 'create_note', n: 1 },
            objects: [{ id: N1, type: 'note', name: 'Dagbok', role: 'created' }], undo: { entries: [{ op: 'insert' }] }, created_at: iso(now - 2400000) },
          // Brukeren angret selv fra appen: ingen tilkobling.
          { id: A3, user_id: uid, grant_id: null, client_label: '', tool: 'undo', summary: { verb: 'undo', n: 1 },
            objects: [], undo: null, undo_of: A2, created_at: iso(now - 1800000) },
          // Alt er endret igjen siden: ingenting kan angres, heller ikke delvis.
          { id: A5, user_id: uid, grant_id: GR, client_label: 'Claude', tool: 'manage_list_items', summary: { verb: 'manage_list_items', n: 1 },
            objects: [{ id: IA, type: 'item', name: 'brød', role: 'changed' }], undo: { entries: [{ op: 'update' }] },
            mock_conflict: [{ id: IA, reason: 'changed_since' }], mock_stuck: true, created_at: iso(now - 3000000) },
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
  log(tag('standard: lese (låst på), opprette, endre; ikke slette/delt/påminnelser/favoritter'),
    sw.join(',') === 'true!,true,true,false,false,false,false', sw.join(','));
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-consent-${navn}.png`, fullPage: false });
  // Slå på sletting; avgrens til Hjem.
  const delBtn = (await p.$$('#ai-grant-body .ai-switch-row .toggle-switch'))[3];
  if ((await delBtn.getAttribute('aria-checked')) !== 'true') await delBtn.click();
  // 7. Tastatur: piltast bytter til «Utvalgte steder» og flytter fokus dit.
  await p.focus('.ai-scope-seg [data-scope="all"]');
  await p.keyboard.press('ArrowRight');
  const kb = await p.evaluate(() => ({ focus: document.activeElement && document.activeElement.dataset.scope,
    checked: document.querySelector('.ai-scope-seg [data-scope="some"]').getAttribute('aria-checked'),
    list: !!document.querySelector('.ai-scope-list') }));
  log(tag('piltast bytter avgrensningsvalg og flytter fokus'), kb.focus === 'some' && kb.checked === 'true' && kb.list, JSON.stringify(kb));
  const choices = await p.$$eval('.ai-scope-list .ai-switch-title', (els) => els.map((e) => e.textContent));
  log(tag('delt mappe, bokhylle og kokebok kan velges som avgrensning'),
    ['Hjem', 'Fellesmappe', 'Jobbhylle', 'Middag'].every((x) => choices.includes(x)) && !choices.includes('Olas område'), choices.join(','));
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
  // Escape og krysset sender ikke brukeren ut av appen uten å spørre.
  for (const [hva, lukk] of [['Escape', () => p.keyboard.press('Escape')], ['krysset', () => p.click('#ai-grant-close')]]) {
    await lukk();
    await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 3000 });
    await p.click('#confirm-cancel');
    await p.waitForSelector('#confirm-modal', { state: 'hidden' });
    log(tag(hva + ' spør først, og «Tilbake» beholder skjemaet'),
      !redirects.length && await p.isVisible('#ai-grant-modal') && await p.evaluate(() => !!document.activeElement.closest('#ai-grant-modal')),
      await p.evaluate(() => document.activeElement.outerHTML.slice(0, 80)) + ' ' + redirects.length);
  }
  await p.click('#ai-grant-cancel');
  for (let i = 0; i < 30 && !redirects.length; i++) await p.waitForTimeout(100);
  log(tag('avvis sender access_denied tilbake'), /error=access_denied&state=def/.test(redirects[0] || ''), redirects[0]);

  // Serveren kunne ikke sende tilbake (ukjent klient): appen forklarer, og
  // meldingen blir stående til den er lest.
  await p.goto(BASE + '/?mock=1&mcp_auth_error=client');
  await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
  const errClean = await p.evaluate(() => !location.search.includes('mcp_auth_error'));
  await p.waitForTimeout(3000);
  const errToast = await p.evaluate(() => { const t = document.getElementById('toast'); return t && t.classList.contains('show') ? t.textContent : ''; });
  log(tag('mcp_auth_error: forklaring som blir stående, og tas ut av adressen'),
    errClean && /kjenner ikke igjen assistenten\. Prøv å koble til på nytt fra assistenten\./.test(errToast), errToast);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-auth-error-${navn}.png`, fullPage: false });
  await p.click('#toast .toast-action');
  // Utlogget: toasten ligger under innloggingssiden, så forklaringen står der.
  const sess = await p.evaluate(() => { const x = sessionStorage.getItem('hk-mock-session'); sessionStorage.removeItem('hk-mock-session'); return x; });
  await p.goto(BASE + '/?mock=1&mcp_auth_error=redirect');
  await p.waitForSelector('#auth-screen:not([hidden])', { timeout: 15000 });
  await p.waitForTimeout(500);
  const authErr = await p.textContent('#auth-msg');
  log(tag('mcp_auth_error utlogget: forklaringen står på innloggingssiden'), /ukjent tilbakeadresse/.test(authErr), authErr);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/ai-auth-error-utlogget-${navn}.png`, fullPage: false });
  await p.evaluate((x) => sessionStorage.setItem('hk-mock-session', x), sess);

  // ---- 3. Innstillinger › KI-assistenter ----
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
  await p.click('#account-btn');
  await openSub(p, 'ai');
  await openSub(p, 'ai-grants');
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
  const favSw = p.locator('#ai-grant-body .ai-switch-row', { hasText: 'Favoritter' }).locator('.toggle-switch');
  log(tag('en tilkobling fra før har ikke fått favorittene med på kjøpet'), await favSw.getAttribute('aria-checked') === 'false');
  const editBtn = (await p.$$('#ai-grant-body .ai-switch-row .toggle-switch'))[2];
  await editBtn.click();
  await p.click('#ai-grant-ok');
  await p.waitForSelector('#ai-grant-modal', { state: 'hidden' });
  m = await mcpDb(p);
  log(tag('endringen lagres'), m.grants.find((x) => x.id === s.ids.GR).perms.join(',') === 'read,create,edit');

  // ---- 4. standardplassering ----
  await back(p);
  await openSub(p, 'ai-prefs');
  await p.selectOption('#ai-pref-shopping_list', s.ids.LA);
  await p.waitForTimeout(300);
  m = await mcpDb(p);
  log(tag('standard handleliste lagres'), m.prefs[s.uid] && m.prefs[s.uid].shopping_list === s.ids.LA);
  const optTexts = (key) => p.$$eval('#ai-pref-' + key + ' option', (els) => els.map((e) => e.textContent));
  const want = { shopping_list: 'Delt liste', list_folder: 'Fellesmappe', note_project: 'Jobbhylle', note_folder: 'Møter',
    recipe_book: 'Middag', recipe_chapter: 'Supper', idea_category: 'Reiser', tz: 'Europe/Oslo' };
  const missing = [];
  for (const [k, v] of Object.entries(want)) if (!(await optTexts(k)).some((t) => t.includes(v))) missing.push(k);
  log(tag('alle standardplasseringene finnes, med delte mapper'), !missing.length, missing.join(','));
  const gone = await p.$eval('#ai-pref-note_folder', (e) => e.options[e.selectedIndex].textContent);
  log(tag('en plassering som er borte, vises som det'), /ikke tilgjengelig lenger/.test(gone), gone);
  await p.selectOption('#ai-pref-note_folder', '');
  await p.selectOption('#ai-pref-recipe_book', s.ids.KB);
  await p.selectOption('#ai-pref-tz', 'Europe/Oslo');
  await p.waitForTimeout(400);
  m = await mcpDb(p);
  const pr = m.prefs[s.uid] || {};
  log(tag('nullstilling, kokebok og tidssone lagres'), pr.note_folder === null && pr.recipe_book === s.ids.KB && pr.tz === 'Europe/Oslo', JSON.stringify(pr));

  // ---- 5. aktivitet + angring ----
  await back(p);
  await openSub(p, 'ai-activity');
  const acts = await p.$$eval('#ai-activity-list .ai-activity-row', (els) => els.map((e) => e.textContent));
  log(tag('aktiviteten vises'), acts.length === 5 && /Endret punkter/.test(acts[0]) && /melk/.test(acts[0]), acts.join(' | '));
  log(tag('det brukeren selv angret, står som «Du»'), /^Angret.*Du, /.test(acts[2]) && !/KI-assistent/.test(acts[2]), acts[2]);
  log(tag('en delvis angret handling står som «delvis angret» og kan angres videre'), /delvis angret/.test(acts[1]) && /Angre/.test(acts[1]), acts[1]);
  // Søppelkassen tømmes straks: angringen sletter for godt og spør først.
  await p.evaluate((id) => {
    const db = window.HK_MOCK._loadDB();
    db.profiles.find((x) => x.id === id).user_metadata.trash_retention = 0;
    window.HK_MOCK._saveDB(db);
  }, s.uid);
  await p.locator('#ai-activity-list .ai-activity-row', { hasText: 'Dagbok' }).locator('button', { hasText: 'Angre' }).click();
  await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 5000 });
  const pt = await p.textContent('#confirm-title');
  log(tag('angring som sletter for godt, spør først'), /for godt/.test(pt), pt);
  m = await mcpDb(p);
  log(tag('ingenting angret før ja'), !m.activity.find((x) => x.id === s.ids.A4).undone_at);
  await p.click('#confirm-ok');
  await p.waitForFunction((id) => window.HK_MOCK._loadDB().mcp.activity.find((x) => x.id === id).undone_at, s.ids.A4, { timeout: 5000 });
  log(tag('angret etter ja'), true);
  await p.evaluate((id) => {
    const db = window.HK_MOCK._loadDB();
    delete db.profiles.find((x) => x.id === id).user_metadata.trash_retention;
    window.HK_MOCK._saveDB(db);
  }, s.uid);
  await p.locator('#ai-activity-list .ai-activity-row', { hasText: 'melk' }).locator('button', { hasText: 'Angre' }).click();
  // A4 er allerede angret over: vent på akkurat denne handlingen, ikke en hvilken som helst angret rad.
  await p.waitForFunction((id) => window.HK_MOCK._loadDB().mcp.activity.find((x) => x.id === id).undone_at, s.ids.A1, { timeout: 5000 });
  await p.waitForFunction(() => document.querySelectorAll('#ai-activity-list .ai-activity-row.is-undone').length >= 2, null, { timeout: 5000 });
  m = await mcpDb(p);
  log(tag('angring markeres og logges'), !!m.activity.find((x) => x.id === s.ids.A1).undone_at && m.activity.some((x) => x.undo_of === s.ids.A1));
  // Konflikt: spørsmålet kommer, «Angre resten» angrer delvis.
  await p.locator('#ai-activity-list .ai-activity-row', { hasText: 'Laget en liste' }).locator('button', { hasText: 'Angre' }).click();
  await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 5000 });
  const ct = await p.textContent('#confirm-title');
  log(tag('konflikt spør før resten angres'), /endret siden/.test(ct), ct);
  await p.click('#confirm-ok');
  await p.waitForFunction((id) => window.HK_MOCK._loadDB().mcp.activity.filter((x) => x.undo_of === id).length === 2, s.ids.A2, { timeout: 5000 });
  m = await mcpDb(p);
  log(tag('delvis angring: resten står igjen og kan angres senere'), !m.activity.find((x) => x.id === s.ids.A2).undone_at);
  // Ingenting kan angres: en tydelig melding, og ingenting registreres.
  await p.locator('#ai-activity-list .ai-activity-row', { hasText: 'brød' }).locator('button', { hasText: 'Angre' }).click();
  await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 5000 });
  await p.click('#confirm-ok');
  await p.waitForFunction(() => /Ingenting kunne angres/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 5000 });
  m = await mcpDb(p);
  log(tag('ingenting angret: meldingen sier det, og ingenting registreres'),
    !m.activity.find((x) => x.id === s.ids.A5).undone_at && !m.activity.some((x) => x.undo_of === s.ids.A5));

  // Angredialogen følger språket (meldingen kommer fra appen, ikke serveren).
  // Byttet laster siden på nytt.
  const språk = async (v) => {
    await Promise.all([p.waitForNavigation(), p.evaluate((x) => {
      const el = document.getElementById('lang-select'); el.value = x; el.dispatchEvent(new Event('change', { bubbles: true }));
    }, v)]);
    await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
    await p.click('#account-btn');
    await openSub(p, 'ai');
    await openSub(p, 'ai-activity');
  };
  await språk('en');
  await p.locator('#ai-activity-list .ai-activity-row button', { hasText: /^Undo/ }).first().click();
  await p.waitForSelector('#confirm-modal:not([hidden])', { timeout: 5000 });
  const en = (await p.textContent('#confirm-modal')).replace(/\s+/g, ' ').trim();
  log(tag('angredialogen på engelsk har ingen norsk tekst'), /changed since/i.test(en) && !/[æøå]|endret|Avbryt|Angre/i.test(en), en);
  await p.click('#confirm-cancel');
  await språk('nb');

  // Frakobling.
  await back(p);
  await openSub(p, 'ai-grants');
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

  // Notat og oppskrift: riktig hoveddel og objektet åpent.
  const openAt = async (q) => {
    await p.goto(BASE + '/?mock=1&open=' + q);
    await p.waitForFunction(() => window.__huskis && window.__huskis.lastMy, null, { timeout: 15000 });
    await p.waitForTimeout(800);
  };
  await openAt('note:' + s.ids.N1);
  const noteTab = await p.evaluate(() => document.querySelector('.main-tab.is-active, .main-tab[aria-selected="true"]')?.dataset.tab);
  const noteOpen = await p.evaluate(() => document.body.textContent.includes('Dagbok'));
  log(tag('?open=note:<id> åpner notatet'), noteTab === 'notes' && noteOpen, noteTab);
  await openAt('recipe:' + s.ids.R1);
  const recTab = await p.evaluate(() => document.querySelector('.main-tab.is-active, .main-tab[aria-selected="true"]')?.dataset.tab);
  const recOpen = await p.evaluate(() => document.body.textContent.includes('Tomatsuppe'));
  log(tag('?open=recipe:<id> åpner oppskriften'), recTab === 'recipes' && recOpen, recTab);
  // Slettet, og noe brukeren ikke har tilgang til: samme nøytrale melding.
  for (const [what, q] of [['slettet', 'card:' + U()], ['uten tilgang', 'universe:' + s.ids.UO]]) {
    await openAt(q);
    const toast = await p.evaluate(() => document.body.textContent.includes('Objektet finnes ikke lenger'));
    log(tag(`?open= til noe ${what} gir en melding`), toast);
  }
  // Uten innlogging: pekeren venter (innloggingen vises, ingen feil).
  await p.evaluate(() => { sessionStorage.removeItem('hk-mock-session'); });
  await p.goto(BASE + '/?mock=1&open=card:' + s.ids.LA);
  await p.waitForTimeout(1500);
  const loggedOut = await p.evaluate(() => ({ clean: !location.search.includes('open='), authUser: !!(window.__huskis && window.__huskis.authUser) }));
  log(tag('?open= uten innlogging: ingen navigering, adressen ryddes'), loggedOut.clean && !loggedOut.authUser, JSON.stringify(loggedOut));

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
