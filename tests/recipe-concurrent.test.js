/*
  Nettlesertest for SAMTIDIGE ENDRINGER I EN OPPSKRIFT (docs/oppskrifter.md,
  «Samtidige endringer» og «Historikk») — to personer, mot mock-backenden
  (?mock=1). Hver fane er sin egen enhet (egen `org`), som to telefoner.

  Dekker:
    1. To redigerer HVER SIN LINJE samtidig i redigeringsmodusen: begge
       endringene står i databasen og på begge skjermene
    2. Den ene er uten nett og endrer navnet i en linje mens den andre endrer
       mengden i den samme linjen og legger til en ny: alt overlever når nettet
       kommer tilbake
    3. Begge skriver om det SAMME steget: ingen av tekstene forsvinner — den
       nyeste står, og den andre står rett under
    3c. Porsjonene i konflikt: den tapende versjonen ligger i enhetens varige
       kø til historikken har bekreftet den — også om serveren ikke svarer
       og appen startes på nytt
    3d. En skriving landet, men ikke runden etter, og en annen enhet slettet
       og rettet videre: det slettede kommer ikke tilbake, heller ikke etter
       en omstart (basen er det serveren bekreftet)
    3e. Serverraden endres mellom pull og push: appens skriving bærer
       `recipe_base`, så den nyere versjonen skrives ikke over
       Også når svaret på skrivingen gikk tapt (`recipe_seen`)
    3f. Den flettede raden er skrevet, men ikke tatt i bruk (et felt har fokus):
       den andres nye linje blir ikke lest som slettet
    4. Databasen skriver ikke over en nyere versjon med en skriving som er
       flettet mot en eldre (`recipe_base`) — og appen fletter den inn igjen
    5. En eldre app uten fletting skriver blindt — og den overskrevne versjonen
       ligger i historikken
    6. «Historikk» i oppskriftens meny: versjonene listes, en åpen rad viser
       oppskriften i lesevisningen, «Gjenopprett» henter den tilbake og kan
       angres
    1b. Synk-fletteren (`reconcile`): serverens versjon er et ekko av vår
       egen, bekreftede skriving, og vi har skrevet mer etterpå — det er ingen
       konflikt med oss selv (ellers ville linjen blitt doblet); en ekte samtidig
       endring fra en annen enhet flettes, og den flettede raden stemples
       nyere enn begge
    7. Ingen JS-feil

  Kjør:
    python3 -m http.server 8000
    NODE_PATH=$(npm root -g) node tests/recipe-concurrent.test.js
*/
const { chromium } = require(require('path').join(process.env.NODE_PATH ||
  require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
const BASE = process.env.HUSKIS_URL || 'http://localhost:8000';

const results = [];
const log = (n, ok, x = '') => { results.push(ok); console.log((ok ? 'PASS' : 'FAIL') + ' — ' + n + (x ? '  [' + x + ']' : '')); };
const U = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
});

function buildDB() {
  const B = U(), R = U();
  const base = (x) => Object.assign({
    trashed: false, archived: false, locked: false, unlocked: false,
    invite_policy: 'inherit', collapsed: false, kind: 'recipe',
    ts: 1, org: 'seed', pos: 0, pos_ts: 1, pos_org: 'seed',
  }, x);
  const mem = (user, on, role) => Object.assign({
    id: U(), user_id: user, universe_id: null, group_id: null,
    note_project_id: null, note_folder_id: null, note_id: null,
    role, pos: 0, created_at: 1,
  }, on);
  const recipe = {
    v: 1, desc: 'Søndagsfrokost.', serv: 4,
    ing: { items: [
      { id: 'i1', q: 2, q2: null, f: 0, qs: '', u: 'dl', t: 'melk' },
      { id: 'i2', q: 3, q2: null, f: 0, qs: '', u: '', t: 'egg' },
      { id: 'i3', q: 2, q2: null, f: 0, qs: '', u: 'dl', t: 'hvetemel' },
    ], subs: [] },
    step: { items: [{ id: 's1', t: 'Visp.' }, { id: 's2', t: 'Stek.' }], subs: [] },
  };
  return {
    ids: { B, R },
    db: {
      _rolesBackfilled: true,
      profiles: [
        { id: 'uA', email: 'a@x.no', display_name: 'Alice Eier', user_metadata: {} },
        { id: 'uB', email: 'b@x.no', display_name: 'Bo Medlem', user_metadata: {} },
      ],
      universes: [], groups: [], cards: [], items: [], ideas: [],
      note_projects: [base({ id: B, owner_id: 'uA', name: 'Frokost' })],
      note_folders: [],
      notes: [base({ id: R, owner_id: 'uA', project_id: B, folder_id: null, title: 'Pannekaker', body: '', recipe })],
      object_links: [],
      memberships: [
        mem('uA', { note_project_id: B }, 'owner'),
        mem('uB', { note_project_id: B }, 'member'),
      ],
      share_invites: [], tombstones: [], recipe_links: [],
      note_updates: [], note_mark: 1, note_versions: [],
    },
  };
}

const META = { onboarding: { v: 3, status: 'done' }, tips: { drag: true, trash: true, moveList: true, dragTrash: true } };

// Hver fane er sin egen ENHET: enhets-id-en (`org`) leses fra localStorage,
// som fanene deler — så den overstyres per fane, før appen starter.
async function openAs(ctx, uid, email, device) {
  const p = await ctx.newPage();
  await p.addInitScript((dev) => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (k) { return k === 'mine-lister-device' ? dev : get.call(this, k); };
  }, device);
  p._errors = [];
  p.on('pageerror', (e) => p._errors.push(String(e)));
  await p.goto(BASE + '/?mock=1');
  await p.evaluate(({ uid, email, meta }) => {
    sessionStorage.setItem('hk-mock-session', JSON.stringify({ id: uid, email, user_metadata: meta }));
  }, { uid, email, meta: META });
  await p.goto(BASE + '/?mock=1');
  await p.waitForFunction(() => !!(window.__huskis && window.__huskis.authUser && window.__huskis.lastMy),
    null, { timeout: 15000, polling: 200 });
  await p.evaluate(() => window.__huskis.setMainTab('recipes'));
  return p;
}
const dbRecipe = (p, id) => p.evaluate((x) => {
  const db = JSON.parse(localStorage.getItem('hk-mock-db'));
  const n = db.notes.find((r) => r.id === x);
  return { recipe: n.recipe, title: n.title, ts: n.ts, org: n.org };
}, id);
const stateRecipe = (p, id) => p.evaluate((x) => {
  const n = window.__huskis.findRecipe(x);
  return n ? JSON.parse(JSON.stringify(n.recipe)) : null;
}, id);
const versions = (p, id) => p.evaluate((x) => {
  const db = JSON.parse(localStorage.getItem('hk-mock-db'));
  return (db.note_versions || []).filter((v) => v.note_id === x);
}, id);
async function until(fn, ms) {
  const end = Date.now() + (ms || 20000);
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  return last;
}
const sync = (p) => p.evaluate(() => window.__huskis.cloudCycle());
const field = (p, id, cls) => p.locator('#recipe-sheet [data-id="' + id + '"] .' + cls);
async function typeInto(p, id, cls, text) {
  const f = field(p, id, cls);
  await f.fill(text);
  await p.waitForTimeout(50);
  await p.evaluate(() => document.activeElement && document.activeElement.blur()); // forlat feltet
  await p.waitForTimeout(450);                        // debounce + lagring
}
const ing = (r, id) => r && r.ing.items.find((l) => l.id === id);
const stepTexts = (r) => (r ? r.step.items.map((l) => l.t) : []);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const { ids, db } = buildDB();
  const seedPage = await ctx.newPage();
  await seedPage.goto(BASE + '/?mock=1');
  await seedPage.evaluate((d) => { localStorage.clear(); localStorage.setItem('hk-mock-db', JSON.stringify(d)); }, db);
  await seedPage.close();

  const A = await openAs(ctx, 'uA', 'a@x.no', 'd-alice');
  const B = await openAs(ctx, 'uB', 'b@x.no', 'd-bo');

  // ---- 1. Hver sin linje, samtidig, begge i redigeringsmodus ----
  for (const p of [A, B]) {
    await p.evaluate((id) => window.__huskis.openRecipe(id, { edit: true }), ids.R);
    await p.waitForSelector('#recipe-sheet .recipe-amt-input');
  }
  await typeInto(A, 'i1', 'recipe-amt-input', '3');
  await typeInto(B, 's2', 'recipe-step-input', 'Stek gyllen.');
  const r1 = await until(async () => {
    await sync(A); await sync(B);
    const d = (await dbRecipe(A, ids.R)).recipe;
    return ing(d, 'i1').q === 3 && d.step.items[1].t === 'Stek gyllen.' ? d : null;
  });
  log('to endringer i hver sin linje står begge i databasen', !!r1, JSON.stringify(r1 && r1.ing.items[0]));
  const sA = await until(async () => { await sync(A); const r = await stateRecipe(A, ids.R); return ing(r, 'i1').q === 3 && r.step.items[1].t === 'Stek gyllen.' ? r : null; });
  const sB = await until(async () => { await sync(B); const r = await stateRecipe(B, ids.R); return ing(r, 'i1').q === 3 && r.step.items[1].t === 'Stek gyllen.' ? r : null; });
  log('… og på begge skjermene', !!sA && !!sB);
  const shown = await until(async () => {
    const v = await B.evaluate(() => {
      const a = document.querySelector('#recipe-sheet [data-id="i1"] .recipe-amt-input');
      return a ? a.value : '';
    });
    return v === '3' ? v : null;
  }, 8000);
  log('… også i feltene til den som redigerer (når feltet er forlatt)', shown === '3', String(shown));

  // ---- 1b. Fletteren selv ----
  const f = await A.evaluate(() => {
    const H = window.__huskis;
    const rec = (s2) => ({ v: 1, desc: '', serv: null, ing: { items: [], subs: [] },
      step: { items: [{ id: 's1', t: 'Visp.' }, { id: 's2', t: s2 }], subs: [] } });
    const row = (s2, ts, org) => ({ id: 'n1', kind: 'recipe', title: 'T', doc: null, recipe: rec(s2),
      trashed: false, archived: false, ts, org, project: 'p', folder: null, pos: 0, posTs: 1, posOrg: 'a' });
    const doc = (r) => Object.assign(H.emptyDoc(), { notes: [r] });
    const base = doc(row('Stek.', 5, 'd-x'));
    const ekko = doc(row('Stek A', 10, 'd-x'));
    const lokal = doc(row('Stek AB', 11, 'd-x'));
    const steg = (r) => r.merged.notes[0].recipe.step.items.map((l) => l.t);
    // Serveren bekreftet `ekko` → den er byttet inn i basen (ackRecipeWrite).
    const medEkko = H.reconcile(doc(row('Stek A', 10, 'd-x')), lokal, ekko, {});
    const utenEkko = H.reconcile(base, lokal, ekko, {});
    const lok2 = doc(Object.assign(row('Stek B', 11, 'd-x')));
    const fl = H.reconcile(base, lok2, doc(Object.assign(row('Stek.', 12, 'd-y'), { recipe: Object.assign(rec('Stek.'), { desc: 'Ny' }) })), {});
    const m = fl.merged.notes[0];
    // To lange beskrivelser satt sammen går over grensen: begge versjonene tas vare på.
    const lang = (r, ch, ts, org) => doc(Object.assign(row('Stek.', ts, org),
      { recipe: Object.assign(rec('Stek.'), { desc: ch.repeat(3000) }) }));
    const kutt = H.reconcile(base, lang(null, 'a', 11, 'd-x'), lang(null, 'b', 12, 'd-y'), {});
    const kuttet = { len: kutt.merged.notes[0].recipe.desc.length,
      keep: kutt.recipeKeep.map((k) => k.recipe.desc[0] + k.recipe.desc.length).sort() };
    return { kuttet, medEkko: steg(medEkko), utenEkko: steg(utenEkko),
      fl: { desc: m.recipe.desc, s2: m.recipe.step.items[1].t, ts: m.ts, org: m.org, base: fl.ops[0] && fl.ops[0].base && fl.ops[0].base.org,
        local: fl.ops[0] && fl.ops[0].local }, ekkoLocal: medEkko.ops[0] && medEkko.ops[0].local };
  });
  log('med vår bekreftede skriving som base er ekkoet ingen konflikt med oss selv',
    JSON.stringify(f.medEkko) === JSON.stringify(['Visp.', 'Stek AB']), JSON.stringify(f));
  log('… mens den samme flettingen mot versjonen FØR skrivingen ser ut som en konflikt (derfor bekreftelsen)',
    f.utenEkko.length === 3);
  log('en ekte samtidig endring fra en annen enhet flettes, og raden stemples nyere enn begge, mot serverens versjon',
    f.fl.desc === 'Ny' && f.fl.s2 === 'Stek B' && f.fl.ts > 12 && f.fl.org === 'd-alice' && f.fl.base === 'd-y');
  // En flettet rad finnes ikke i `state` før resultatet er tatt i bruk — da er
  // den ikke et ekko vi kan flette mot (cloudCycle). Den lokale raden er det.
  log('når flettingen kuttes av grensene, tas BEGGE versjonene vare på',
    f.kuttet.len === 5000 && JSON.stringify(f.kuttet.keep) === JSON.stringify(['a3000', 'b3000']), JSON.stringify(f.kuttet));
  log('skrivingen merkes som lokal bare når innholdet er det lokale',
    f.fl.local === false && f.ekkoLocal === true);

  // ---- 2. Uten nett på den ene siden ----
  await B.evaluate(() => window.HK_MOCK.setOffline(true));
  await typeInto(B, 'i1', 'recipe-name-input', 'havremelk');
  await typeInto(A, 'i1', 'recipe-amt-input', '4');
  // A legger til en ny ingrediens med den grønne ＋ under ingrediensene.
  await A.getByRole('button', { name: 'Ny ingrediens', exact: true }).first().click();
  const nyId = await until(() => A.evaluate(() => {
    const n = window.__huskis.findRecipe(window.__huskis.recipeOpenId);
    const l = n.recipe.ing.items.find((x) => ['i1', 'i2', 'i3'].indexOf(x.id) === -1);
    return l ? l.id : null;
  }), 3000);
  log('den grønne ＋ lager en ny ingredienslinje', !!nyId);
  await A.waitForTimeout(100);
  await typeInto(A, nyId, 'recipe-name-input', 'smør til steking');
  await until(async () => { await sync(A); const d = (await dbRecipe(A, ids.R)).recipe; return ing(d, 'i1').q === 4 && ing(d, nyId) && ing(d, nyId).t === 'smør til steking'; });
  const offline = await dbRecipe(A, ids.R);
  log('mens den ene er uten nett, ligger bare den andres endring i databasen',
    ing(offline.recipe, 'i1').t === 'melk' && ing(offline.recipe, 'i1').q === 4);
  await B.evaluate(() => window.HK_MOCK.setOffline(false));
  const r2 = await until(async () => {
    await sync(B); await sync(A);
    const d = (await dbRecipe(A, ids.R)).recipe;
    const l = ing(d, 'i1');
    return l.q === 4 && l.t === 'havremelk' && ing(d, nyId) && ing(d, nyId).t === 'smør til steking' ? d : null;
  });
  log('tilbake på nett: mengden, navnet og den nye linjen overlever alle', !!r2,
    JSON.stringify((r2 || (await dbRecipe(A, ids.R)).recipe).ing.items.map((l) => [l.q, l.u, l.t])));
  log('… og ingen linje er doblet', !!r2 && r2.ing.items.length === 4,
    JSON.stringify((r2 || (await dbRecipe(A, ids.R)).recipe).ing.items.map((l) => l.id)));

  // ---- 3. Det samme steget, to ulike tekster ----
  await B.evaluate(() => window.HK_MOCK.setOffline(true));
  await typeInto(B, 's1', 'recipe-step-input', 'Visp godt, gjerne for hånd.');
  await typeInto(A, 's1', 'recipe-step-input', 'Visp med elektrisk visp.');
  await until(async () => { await sync(A); return stepTexts((await dbRecipe(A, ids.R)).recipe)[0] === 'Visp med elektrisk visp.'; });
  await B.evaluate(() => window.HK_MOCK.setOffline(false));
  const r3 = await until(async () => {
    await sync(B); await sync(A);
    const t = stepTexts((await dbRecipe(A, ids.R)).recipe);
    return t.indexOf('Visp godt, gjerne for hånd.') > -1 && t.indexOf('Visp med elektrisk visp.') > -1 ? t : null;
  });
  log('to tekster i det samme steget: begge står igjen, den nyeste først', !!r3 && r3[0] === 'Visp med elektrisk visp.'
    && r3[1] === 'Visp godt, gjerne for hånd.', JSON.stringify(r3 || stepTexts((await dbRecipe(A, ids.R)).recipe)));
  const conv = await until(async () => {
    await sync(A); await sync(B);
    const a = await stateRecipe(A, ids.R), b = await stateRecipe(B, ids.R);
    const d = (await dbRecipe(A, ids.R)).recipe;
    return JSON.stringify(a) === JSON.stringify(b) && JSON.stringify(a) === JSON.stringify(d);
  });
  log('… og begge enhetene ender med nøyaktig den samme oppskriften som databasen', !!conv);

  // ---- 3c. Den tapende versjonen venter i en varig kø til historikken har den ----
  const setServ = async (p, n) => {
    await p.locator('#recipe-sheet .recipe-serv-input').fill(String(n));
    await p.evaluate(() => document.activeElement && document.activeElement.blur());
    await p.waitForTimeout(450);
  };
  const harServ = (vs, n) => vs.some((v) => v.doc && v.doc.serv === n);
  await B.evaluate(() => window.HK_MOCK.setOffline(true));
  await setServ(B, 6);
  await setServ(A, 2);
  await until(async () => { await sync(A); return (await dbRecipe(A, ids.R)).recipe.serv === 2; });
  // Historikken svarer ikke (nett som faller ut igjen, en midlertidig feil).
  await B.evaluate(() => {
    const c = window.__huskis.client;
    const ekte = c.rpc.bind(c);
    c.rpc = async (navn, params) => (navn === 'note_version_save'
      ? { data: null, error: { message: 'Failed to fetch' } } : ekte(navn, params));
  });
  await B.evaluate(() => window.HK_MOCK.setOffline(false));
  const kø = await until(async () => {
    await sync(B);
    const k = await B.evaluate(() => window.__huskis.noteDraftsInfo.count);
    const d = (await dbRecipe(A, ids.R)).recipe;
    return k > 0 && d.serv === 2 ? k : null;
  });
  log('porsjonene i konflikt: den nyeste gjelder, og den tapende versjonen ligger i enhetens kø når historikken ikke svarer',
    !!kø && !harServ(await versions(A, ids.R), 6), String(kø));
  const køEtter = await until(async () => {
    await sync(B);
    return (await B.evaluate(() => window.__huskis.noteDraftsInfo.count)) > 0 ? true : null;
  }, 3000);
  log('… og den slippes ikke etter noen mislykkede forsøk', !!køEtter);
  // Appen lukkes og åpnes igjen (uten feilen): køen leveres.
  await B.reload();
  await B.waitForFunction(() => !!(window.__huskis && window.__huskis.authUser && window.__huskis.lastMy),
    null, { timeout: 15000, polling: 200 });
  const levert = await until(async () => {
    await sync(B);
    const k = await B.evaluate(() => window.__huskis.noteDraftsInfo.count);
    return k === 0 && harServ(await versions(A, ids.R), 6);
  });
  log('… overlever at appen startes på nytt, og havner i historikken når serveren svarer', !!levert);

  // ---- 3d. Skrivingen landet, men ikke runden etter ----
  // Bo legger til en ingrediens og retter et steg uten nett, får én runde
  // gjennom og mister nettet igjen. Alice sletter ingrediensen og retter steget
  // videre. Bo starter appen på nytt: det slettede skal forbli slettet, og
  // Alices retting skal stå alene — basen er det serveren BEKREFTET.
  //
  // Andre runde: også SVARET på skrivingen går tapt. Da er det serverens rad
  // (`recipe_seen`) som sier at den landet.
  for (const tapt of [false, true]) {
  const navn = (t) => (tapt ? 'svaret tapt: ' : '') + t;
  const nå = tapt ? 'Stek til den er brun.' : 'Stek til gyllen.';
  const videre = nå.replace('.', ' på middels varme.');
  await B.evaluate((id) => window.__huskis.openRecipe(id, { edit: true }), ids.R);
  await B.waitForSelector('#recipe-sheet .recipe-step-input');
  await until(async () => { await sync(B); await sync(A);
    return JSON.stringify(await stateRecipe(B, ids.R)) === JSON.stringify((await dbRecipe(A, ids.R)).recipe); });
  const kjente = (await dbRecipe(A, ids.R)).recipe.ing.items.map((l) => l.id);
  const stegFør = stepTexts((await dbRecipe(A, ids.R)).recipe);
  await B.evaluate(() => window.HK_MOCK.setOffline(true));
  await B.getByRole('button', { name: 'Ny ingrediens', exact: true }).first().click();
  const syltId = await until(() => B.evaluate((k) => {
    const n = window.__huskis.findRecipe(window.__huskis.recipeOpenId);
    const l = n.recipe.ing.items.find((x) => k.indexOf(x.id) === -1);
    return l ? l.id : null;
  }, kjente), 3000);
  await B.waitForTimeout(100);
  await typeInto(B, syltId, 'recipe-name-input', 'syltetøy');
  await typeInto(B, 's2', 'recipe-step-input', nå);
  await B.evaluate(async (mister) => {
    const c = window.__huskis.client;
    const from = c.from.bind(c);
    if (mister) c.from = (tabell) => {
      const q = from(tabell);
      if (tabell !== 'notes') return q;
      const update = q.update.bind(q);
      q.update = (v) => {
        const u = update(v), then = u.then.bind(u);
        u.then = (ok, feil) => then(() => { throw new TypeError('Failed to fetch'); }).then(ok, feil);
        return u;
      };
      return q;
    };
    window.HK_MOCK.setOffline(false);
    await window.__huskis.cloudCycle();     // skrivingen lander …
    window.HK_MOCK.setOffline(true);        // … men ikke runden etter
  }, tapt);
  const landet = await dbRecipe(A, ids.R);
  log(navn('forutsetning: Bos skriving landet'), !!ing(landet.recipe, syltId)
    && landet.recipe.step.items.some((l) => l.id === 's2' && l.t === nå));
  await until(async () => { await sync(A); return !!ing(await stateRecipe(A, ids.R), syltId); });
  await typeInto(A, syltId, 'recipe-name-input', '');                       // tom linje = slettet
  await typeInto(A, 's2', 'recipe-step-input', videre);
  await until(async () => { await sync(A); const d = (await dbRecipe(A, ids.R)).recipe;
    return !ing(d, syltId) && d.step.items.some((l) => l.t === videre); });
  await B.reload();                                                         // omstart (og nett igjen)
  await B.waitForFunction(() => !!(window.__huskis && window.__huskis.authUser && window.__huskis.lastMy),
    null, { timeout: 15000, polling: 200 });
  const r3d = await until(async () => {
    await sync(B); await sync(A);
    const d = (await dbRecipe(A, ids.R)).recipe;
    const b = await stateRecipe(B, ids.R);
    return JSON.stringify(b) === JSON.stringify(d) ? d : null;
  });
  // Noen runder til: en gjenoppstått linje kan komme ett omløp senere.
  for (let i = 0; i < 3; i++) { await sync(B); await sync(A); }
  const d3d = (await dbRecipe(A, ids.R)).recipe;
  log(navn('det den andre slettet, kommer ikke tilbake (heller ikke etter omstart)'), !!r3d && !ing(d3d, syltId),
    JSON.stringify(d3d.ing.items.map((l) => l.t)));
  log(navn('… og rettelsen står alene, uten den gamle teksten som ekstra linje'), !!r3d
    && JSON.stringify(stepTexts(d3d)) === JSON.stringify(stegFør.map((t) => (t === (tapt ? 'Stek til gyllen på middels varme.' : 'Stek gyllen.') ? videre : t))),
    JSON.stringify(stepTexts(d3d)));
  }

  // ---- 3e. Serverraden endres mellom pull og push ----
  // En annen enhet lagrer i øyeblikket etter at Alice har hentet, men før hun
  // skriver. Alices skriving sier hvilken versjon den er flettet mot
  // (`recipe_base`), så databasen skriver ikke over den andre — og neste runde
  // fletter begge inn.
  await A.evaluate(() => window.HK_MOCK.setOffline(true));
  await typeInto(A, 'i2', 'recipe-amt-input', '5');
  await A.evaluate((id) => {
    const c = window.__huskis.client;
    const ekte = c.rpc.bind(c);
    let gjort = false;
    c.rpc = async (navn, params) => {
      const svar = await ekte(navn, params);
      if (navn === 'get_my_doc' && !gjort && !svar.error) {
        gjort = true;
        const db = window.HK_MOCK._loadDB();
        const n = db.notes.find((r) => r.id === id);
        const r = JSON.parse(JSON.stringify(n.recipe));
        r.step.items[0].t = 'Visp alt sammen.';
        await c.from('notes').update({ recipe: r, ts: n.ts + 1, org: 'd-mellom' }).eq('id', id);
      }
      return svar;
    };
    window.HK_MOCK.setOffline(false);
  }, ids.R);
  const r3e = await until(async () => {
    await sync(A);
    const d = (await dbRecipe(A, ids.R)).recipe;
    return ing(d, 'i2').q === 5 && d.step.items[0].t === 'Visp alt sammen.' ? d : null;
  });
  log('en versjon lagret mellom henting og skriving blir ikke skrevet over: begge endringene står', !!r3e,
    JSON.stringify((r3e || (await dbRecipe(A, ids.R)).recipe).step.items[0]));

  // ---- 3f. Flettingen skrives, men tas ikke i bruk ----
  // Alice har markøren i et navnefelt (`isBusyEditing`) når nettet kommer tilbake, så skjermen bygges
  // ikke om. Den flettede raden skrives likevel. Den kan ikke bli basen: Bos nye
  // linje står ikke i Alices `state` ennå, og ville blitt lest som slettet av henne.
  await sync(B);
  await A.evaluate(() => window.HK_MOCK.setOffline(true));
  await typeInto(A, 'i2', 'recipe-amt-input', '6');
  await A.evaluate(async (id) => {   // Bo skriver, mens Alice er uten nett
    const db = window.HK_MOCK._loadDB();
    const n = db.notes.find((r) => r.id === id);
    const r = JSON.parse(JSON.stringify(n.recipe));
    r.ing.items.push({ id: 'i9', q: null, q2: null, f: 0, qs: '', u: '', t: 'vanilje' });
    window.HK_MOCK.setOffline(false);
    const felt = document.body.appendChild(document.createElement('input'));
    felt.className = 'edit-input';
    felt.focus();
    await window.__huskis.client.from('notes').update({ recipe: r, ts: n.ts + 1, org: 'd-bo2' }).eq('id', id);
    await window.__huskis.cloudCycle();
  }, ids.R);
  const skrevet = await dbRecipe(A, ids.R);
  log('forutsetning: den flettede raden er skrevet mens feltet har fokus', skrevet.org === 'd-alice'
    && ing(skrevet.recipe, 'i2').q === 6 && !!ing(skrevet.recipe, 'i9') && !ing(await stateRecipe(A, ids.R), 'i9'));
  await sync(A);
  await A.evaluate(() => document.activeElement.remove());
  await until(async () => { await sync(A); return ing(await stateRecipe(A, ids.R), 'i9'); }, 6000);
  const d3f = (await dbRecipe(A, ids.R)).recipe;
  log('linjen den andre la til mens feltet hadde fokus, blir stående', !!ing(d3f, 'i9') && ing(d3f, 'i2').q === 6,
    JSON.stringify(d3f.ing.items.map((l) => l.t)));
  await typeInto(A, 'i9', 'recipe-name-input', '');
  await typeInto(A, 'i2', 'recipe-amt-input', '5');
  await until(async () => { await sync(A); return !ing((await dbRecipe(A, ids.R)).recipe, 'i9'); });
  await A.evaluate(() => window.__huskis.setRecipeEditing(false));

  // ---- 4. En skriving flettet mot en utdatert versjon ----
  const før4 = await dbRecipe(A, ids.R);
  const stale = await A.evaluate(async ({ id, cur }) => {
    const r = JSON.parse(JSON.stringify(cur.recipe));
    r.desc = 'UTDATERT';
    const res = await window.__huskis.client.from('notes')
      .update({ recipe: r, ts: cur.ts + 1000, org: 'd-gammel', recipe_base: '1:seed' }).eq('id', id);
    return !res.error;
  }, { id: ids.R, cur: før4 });
  const etter4 = await dbRecipe(A, ids.R);
  log('databasen tar imot kallet, men skriver ikke over den nyere versjonen',
    stale && etter4.recipe.desc === før4.recipe.desc && etter4.ts === før4.ts);

  // ---- 5. En eldre app skriver blindt (uten flettingen) ----
  // To eldre apper etter hverandre: den første versjonen har ingen klient sett,
  // så finnes den i historikken, er det databasen som har lagt den der.
  const før5 = await dbRecipe(A, ids.R);
  const blind = (doc, ts, org) => A.evaluate(async ({ id, doc, ts, org }) => {
    await window.__huskis.client.from('notes').update({ recipe: doc, ts, org }).eq('id', id);
  }, { id: ids.R, doc, ts, org });
  const X = JSON.parse(JSON.stringify(før5.recipe));
  X.ing.items = X.ing.items.slice(0, 1); X.desc = 'Fra en gammel app.';
  const Y = JSON.parse(JSON.stringify(X)); Y.desc = før5.recipe.desc;
  await blind(X, før5.ts + 2000, 'd-eldre-app');
  await blind(Y, før5.ts + 3000, 'd-eldre-app-2');
  const etter5 = await dbRecipe(A, ids.R);
  const v5 = await versions(A, ids.R);
  log('en eldre app overskriver som før (LWW)', etter5.recipe.ing.items.length === 1 && etter5.org === 'd-eldre-app-2');
  log('… men versjonene den skrev over, ligger i historikken — lagt der av databasen, uten forfatter',
    v5.some((v) => JSON.stringify(v.doc) === JSON.stringify(X) && !v.author_id)
    && v5.some((v) => JSON.stringify(v.doc) === JSON.stringify(før5.recipe)), v5.length + ' versjoner');

  // ---- 6. Historikken i appen ----
  await until(async () => { await sync(A); const r = await stateRecipe(A, ids.R); return r.ing.items.length === 1; });
  await A.locator('#recipe-menu-btn').click();
  const rad = A.locator('.obj-menu-row').filter({ hasText: 'Historikk' }).first();
  const harRad = await rad.count();
  log('«Historikk» står i oppskriftens meny', harRad > 0);
  if (harRad) await rad.click(); else await A.evaluate((id) => window.__huskis.openNoteHistory(id), ids.R);
  const åpnet = await A.waitForFunction(() => {
    const i = window.__huskis.noteHistoryInfo;
    return i.open && i.status !== 'loading';
  }, null, { timeout: 8000, polling: 100 }).then(() => true, () => false);
  log('historikken åpner', åpnet, JSON.stringify(await A.evaluate(() => window.__huskis.noteHistoryInfo)) + ' ' + A._errors.join(' | '));
  const rader = await A.locator('.note-history-row').count();
  log('historikken lister versjonene', rader >= 2, rader + ' rader');
  // Åpne versjonen som hadde alle fire ingrediensene.
  const idx = await A.evaluate(() => [...document.querySelectorAll('.note-history-row .note-history-text')]
    .findIndex((e) => /smør til steking/.test(e.textContent)));
  await A.locator('.note-history-row .note-history-head').nth(Math.max(0, idx)).click();
  await A.waitForFunction(() => !!document.querySelector('.note-history-row.is-open .recipe-ing-list li'),
    null, { timeout: 8000, polling: 100 });
  const vist = await A.evaluate(() => [...document.querySelectorAll('.note-history-row.is-open .recipe-ing-list li')].map((li) => li.textContent));
  log('en åpen rad viser oppskriften i lesevisningen', vist.length === 4 && vist.some((t) => /havremelk/.test(t)), JSON.stringify(vist));
  log('… uten sammenligningsbryteren (den er for notater)',
    (await A.locator('.note-history-row.is-open .note-history-views').count()) === 0);
  await A.locator('.note-history-row.is-open .note-history-restore').click();
  const gjen = await until(async () => {
    const r = await stateRecipe(A, ids.R);
    return r.ing.items.length === 4 ? r : null;
  }, 8000);
  log('«Gjenopprett» henter versjonen tilbake', !!gjen);
  const lagret = await until(async () => { await sync(A); return (await dbRecipe(A, ids.R)).recipe.ing.items.length === 4; });
  log('… og den synkes som en vanlig redigering', !!lagret);
  const vEtter = await versions(A, ids.R);
  log('… og det som sto før, ligger i historikken', vEtter.some((v) => v.doc.ing.items.length === 1));
  await A.evaluate(() => document.querySelector('#toast .toast-action').click());
  const angret = await until(async () => { const r = await stateRecipe(A, ids.R); return r.ing.items.length === 1; }, 5000);
  log('gjenopprettingen kan angres fra toasten', !!angret);

  // ---- 7. Ingen JS-feil ----
  log('ingen JS-feil', A._errors.length === 0 && B._errors.length === 0, A._errors.concat(B._errors).join(' | '));

  await browser.close();
  const ok = results.filter(Boolean).length;
  console.log('\n==== ' + ok + '/' + results.length + ' PASS ====');
  process.exit(ok === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
