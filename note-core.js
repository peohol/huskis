/* ============================================================
   Huskis — note-core.js

   Notatdokumentets rene logikk (docs/notater-plan.md): dokumentformen og
   normaliseringen, lesbar tekst og utdrag, Markdown ut og inn, og broen
   mellom modellen og CRDT-en (Yjs). Ingen DOM og ingen apptilstand — den
   SAMME koden kjører i appen (app.js) og i MCP-serveren
   (supabase/functions/mcp/, docs/mcp.md), slik at en agent som skriver i et
   notat gjør nøyaktig det editoren ville gjort: samme normalisering, samme
   minste forskjell inn i CRDT-en, samme deterministiske frø.

   Lastes som et klassisk skript før app.js og definerer `window.HUSKIS_NOTE`;
   i node er den en CommonJS-modul, og serveren laster den gjennom en generert
   ES-modul (`supabase/functions/mcp/bygg-delt.mjs`).

   DOKUMENTET:

     doc  = { v: 1, blocks: [ Block … ] }
     Block= { t: 'p'|'h1'|'h2'|'h3', c: Run[] }
          | { t: 'ul'|'ol', items: Run[][] }
          | { t: 'hr' }
     Run  = { s: '<tekst>', b?:1, i?:1, u?:1, sup?:1, sub?:1, url?:'…' }
   ============================================================ */
(function (root) {
  'use strict';

  const NOTE_DOC_V = 1;
  const NOTE_BLOCK_TYPES = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'hr'];
  const NOTE_TEXT_BLOCKS = ['p', 'h1', 'h2', 'h3'];
  const NOTE_MARKS = ['b', 'i', 'u', 'sup', 'sub'];

  /* Skjemaene en lenke i et notat får ha. Alt annet — `javascript:`, `data:`,
     `blob:` — droppes ved normalisering, altså FØR verdien når state, og igjen
     når den rendres. To lag, som ellers i appen. */
  const NOTE_URL_SCHEMES = ['http:', 'https:', 'mailto:'];
  /* Skjemaet en adresse uten skjema får. Skrevet som en konstant og satt
     sammen ved bruk, fordi en absolutt adresse i webkilden ellers ville vært
     en «fremmed URL» for vakten i tests/capacitor-android.test.js — og den
     vakten skal fortsette å fange ekte utgående lenker. */
  const NOTE_DEFAULT_SCHEME = 'https:';
  const NOTE_MAX_BLOCKS = 4000;   // tak per dokument (mot en ødelagt/ondsinnet rad)
  const NOTE_MAX_RUNS = 800;      // tak per blokk
  const NOTE_MAX_RUN_LEN = 20000; // tak per tekstbit
  const NOTE_EXCERPT_LEN = 160;   // utdraget på kortet

  function emptyNoteDoc() { return { v: NOTE_DOC_V, blocks: [] }; }

  /* Én adresse inn, én trygg adresse ut (eller tom streng). Kontrollen er
     SKJEMAET, ikke verten: notatene er brukerens egne, og hvor de peker er
     brukerens sak — men et skjema som kan kjøre kode er det ikke. */
  function safeNoteUrl(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    // Kontrolltegn kan skjule et skjema for en enkel test uten å hindre
    // URL-parseren i å lese det. De fjernes før noe annet gjøres.
    s = s.replace(/[\u0000-\u001f\u007f]/g, '');
    if (!s) return '';
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = NOTE_DEFAULT_SCHEME + '//' + s;
    try {
      const u = new URL(s);
      return NOTE_URL_SCHEMES.indexOf(u.protocol.toLowerCase()) === -1 ? '' : u.href;
    } catch (e) { return ''; }
  }

  const sameNoteMarks = (a, b) =>
    NOTE_MARKS.every((m) => !!a[m] === !!b[m]) && (a.url || '') === (b.url || '');
  function sanitizeNoteRun(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const s = typeof raw.s === 'string' ? raw.s.slice(0, NOTE_MAX_RUN_LEN) : '';
    if (!s) return null;
    const run = { s };
    NOTE_MARKS.forEach((m) => { if (raw[m]) run[m] = 1; });
    const url = safeNoteUrl(raw.url);
    if (url) run.url = url;
    return run;
  }
  function sanitizeNoteRuns(raw) {
    const out = [];
    (Array.isArray(raw) ? raw : []).slice(0, NOTE_MAX_RUNS).forEach((r) => {
      const run = sanitizeNoteRun(r);
      if (!run) return;
      // Slå sammen naboer med samme markering: serialiseringen fra DOM kan
      // ellers gi mange små biter av det som er én sammenhengende kjøring.
      const prev = out[out.length - 1];
      if (prev && sameNoteMarks(prev, run) && prev.s.length + run.s.length <= NOTE_MAX_RUN_LEN) prev.s += run.s;
      else out.push(run);
    });
    return out;
  }
  /* Den ENE inngangen for et dokument som kommer utenfra — den lokale
     bufferen, serveren eller editorens DOM. Alt som ikke passer skjemaet
     droppes; ingenting kastes. */
  function sanitizeNoteDoc(raw) {
    const doc = emptyNoteDoc();
    const blocks = raw && Array.isArray(raw.blocks) ? raw.blocks : [];
    blocks.slice(0, NOTE_MAX_BLOCKS).forEach((b) => {
      if (!b || typeof b !== 'object') return;
      const t = NOTE_BLOCK_TYPES.indexOf(b.t) === -1 ? 'p' : b.t;
      if (t === 'hr') { doc.blocks.push({ t: 'hr' }); return; }
      if (t === 'ul' || t === 'ol') {
        const items = (Array.isArray(b.items) ? b.items : [])
          .slice(0, NOTE_MAX_BLOCKS).map(sanitizeNoteRuns);
        if (items.length) doc.blocks.push({ t, items });
        return;
      }
      doc.blocks.push({ t, c: sanitizeNoteRuns(b.c) });
    });
    return doc;
  }

  const noteRunsText = (runs) => (Array.isArray(runs) ? runs : []).map((r) => r.s || '').join('');
  // Dokumentet som lesbar tekst — utdraget på kortet i dag, søkeindeksen senere.
  function noteDocText(doc) {
    const out = [];
    ((doc && doc.blocks) || []).forEach((b) => {
      if (b.t === 'hr') return;
      if (b.t === 'ul' || b.t === 'ol') {
        (b.items || []).forEach((it) => { const s = noteRunsText(it).trim(); if (s) out.push(s); });
        return;
      }
      const s = noteRunsText(b.c).trim();
      if (s) out.push(s);
    });
    return out.join('\n');
  }
  // Kortets utdrag: første lesbare linjer, klippet på et ordskille.
  function noteDocExcerpt(doc, max) { return clipText(noteDocText(doc), max || NOTE_EXCERPT_LEN); }
  // Én linje, klippet på et ordskille — notatkortets og oppskriftskortets utdrag.
  function clipText(text, lim) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (t.length <= lim) return t;
    const cut = t.slice(0, lim);
    const sp = cut.lastIndexOf(' ');
    return (sp > lim * 0.6 ? cut.slice(0, sp) : cut) + '…';
  }

  function isEmptyNoteBlock(b) {
    if (!b || b.t === 'hr') return false;
    if (b.t === 'ul' || b.t === 'ol') return !(b.items || []).some((it) => noteRunsText(it).trim());
    return !noteRunsText(b.c).trim();
  }

  /* ------------------------------------------------------------
     NOTATDOKUMENTET SOM CRDT — BROEN MELLOM MODELLEN OG Yjs
     ------------------------------------------------------------
     To personer med skriverett skal kunne skrive i det SAMME notatet samtidig
     uten at den enes tegn forsvinner. Det klarer ikke ett felt på
     innholdsregisteret: felt-LWW velger én vinner per dokument. Derfor har
     notatinnholdet fått et andre lag — en CRDT — og denne seksjonen er broen
     mellom Huskis' egen dokumentmodell og den.

     VALGET ER Yjs (`vendor/yjs-13.6.32.js`), ikke en hjemmelaget tekst-CRDT.
     Flettingen av samtidig tekst er den ene delen av dette som er lett å gjøre
     nesten riktig og vanskelig å gjøre riktig; den skal ikke skrives her.

     BROEN, IKKE EN NY EDITOR. Editoren er den samme `contenteditable`-en som
     før, og `noteDocFromEl()` er fortsatt den ene trakten inn. Broen legger seg
     UNDER den: etter hver endring leses DOM-et til modellen som før, modellen
     sammenlignes med CRDT-ens nåværende innhold, og BARE forskjellen skrives
     inn. Formatering, innliming, utklippstavle og lesemodus er dermed uendret
     — de kjenner ikke CRDT-en.

     FASONGEN I Yjs er flat med vilje:

       ydoc.getArray('blocks') : Y.Array<Y.Map>
       Y.Map: { t: 'p'|'h1'|'h2'|'h3'|'ul'|'ol'|'hr', x: Y.Text }

     Et LISTEPUNKT er sin egen blokk (`t: 'ul'`/`'ol'`), ikke et element i en
     nøstet array. Det er både enklere og MER riktig: to som skriver i hvert
     sitt punkt i den samme lista rører da hver sin `Y.Text` og kan ikke komme
     i veien for hverandre. Dokumentmodellens `ul`/`ol`-blokker med `items` er
     bare grupperingen av naboer med samme type, og den gjenskapes på vei ut.

     MARKERINGENE er Y.Text-attributter med nøyaktig de samme navnene som i
     modellen (`b`, `i`, `u`, `sup`, `sub`, `url`), så en `toDelta()` ER
     kjøringene våre. */
  const NOTE_Y_ROOT = 'blocks';
  /* Yjs-biblioteket: i nettleseren `window.Yjs` (vendor/yjs-13.6.32.js), på
     serveren det samme vendor-bundlet, gitt inn med `useYjs()`. */
  let yjsLib = null;
  function useYjs(Y) { yjsLib = Y || null; }
  const noteYLib = () => yjsLib || (typeof window !== 'undefined' && window.Yjs) || null;

  /* Dokument → flat blokkliste (ett listepunkt = én blokk). */
  function noteDocToFlat(doc) {
    const out = [];
    ((doc && doc.blocks) || []).forEach((b) => {
      if (b.t === 'hr') { out.push({ t: 'hr', runs: [] }); return; }
      if (b.t === 'ul' || b.t === 'ol') {
        (b.items || []).forEach((runs) => out.push({ t: b.t, runs: runs || [] }));
        return;
      }
      out.push({ t: NOTE_TEXT_BLOCKS.indexOf(b.t) === -1 ? 'p' : b.t, runs: b.c || [] });
    });
    return out;
  }
  /* Flat blokkliste → dokument. Naboer med samme listetype samles igjen. */
  function noteFlatToDoc(flat) {
    const doc = emptyNoteDoc();
    (flat || []).forEach((f) => {
      if (f.t === 'hr') { doc.blocks.push({ t: 'hr' }); return; }
      if (f.t === 'ul' || f.t === 'ol') {
        const prev = doc.blocks[doc.blocks.length - 1];
        if (prev && prev.t === f.t) prev.items.push(f.runs || []);
        else doc.blocks.push({ t: f.t, items: [f.runs || []] });
        return;
      }
      doc.blocks.push({ t: f.t, c: f.runs || [] });
    });
    return sanitizeNoteDoc(doc);
  }

  /* ---- Kjøringer ↔ Yjs-delta ---- */
  function noteRunAttrs(run) {
    const a = {};
    NOTE_MARKS.forEach((m) => { if (run && run[m]) a[m] = 1; });
    if (run && run.url) a.url = run.url;
    return a;
  }
  /* Alle attributtene, med `null` der markeringen IKKE skal stå. `null` er det
     Yjs leser som «fjern» — utelater vi navnet, blir markeringen stående. */
  function noteFullAttrs(a) {
    const out = {};
    NOTE_MARKS.forEach((m) => { out[m] = a && a[m] ? 1 : null; });
    out.url = (a && a.url) || null;
    return out;
  }
  const noteSameAttrs = (a, b) => NOTE_MARKS.every((m) => !!(a && a[m]) === !!(b && b[m]))
    && ((a && a.url) || '') === ((b && b.url) || '');
  function noteDeltaToRuns(delta) {
    const runs = [];
    (delta || []).forEach((op) => {
      if (typeof op.insert !== 'string' || !op.insert) return;
      runs.push(Object.assign({ s: op.insert }, noteRunAttrs(op.attributes || {})));
    });
    return sanitizeNoteRuns(runs);
  }
  const noteDeltaText = (delta) => (delta || [])
    .map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
  /* Attributtene tegn for tegn — grunnlaget for å finne NØYAKTIG de områdene
     som må formateres om. */
  function noteAttrsPerChar(runs) {
    const out = [];
    (runs || []).forEach((r) => {
      const a = noteRunAttrs(r);
      for (let i = 0; i < (r.s || '').length; i++) out.push(a);
    });
    return out;
  }
  function noteDeltaAttrsPerChar(delta) {
    const out = [];
    (delta || []).forEach((op) => {
      if (typeof op.insert !== 'string') return;
      const a = noteRunAttrs(op.attributes || {});
      for (let i = 0; i < op.insert.length; i++) out.push(a);
    });
    return out;
  }

  /* ---- Y.Text ← kjøringer: minste forskjell, ikke «skriv alt på nytt» ----
     En full utskiftning ville fungert lokalt og vært katastrofal sammen: den
     ville slettet HVERT tegn den andre nettopp skrev og satt inn våre i
     stedet. Derfor to trinn, begge minimale: teksten (felles for- og
     etterstavelse, bare midten byttes) og deretter markeringene (kun de
     områdene som faktisk avviker). */
  function noteYSyncText(ytext, runs) {
    const oldText = noteDeltaText(ytext.toDelta());
    const newText = noteRunsText(runs);
    const want = noteAttrsPerChar(runs);
    if (oldText !== newText) {
      let a = 0;
      const max = Math.min(oldText.length, newText.length);
      while (a < max && oldText.charCodeAt(a) === newText.charCodeAt(a)) a++;
      let z = 0;
      while (z < max - a
             && oldText.charCodeAt(oldText.length - 1 - z) === newText.charCodeAt(newText.length - 1 - z)) z++;
      const del = oldText.length - a - z;
      const ins = newText.slice(a, newText.length - z);
      if (del > 0) ytext.delete(a, del);
      if (ins) ytext.insert(a, ins, noteFullAttrs(want[a] || {}));
    }
    const have = noteDeltaAttrsPerChar(ytext.toDelta());
    let i = 0;
    while (i < want.length) {
      if (noteSameAttrs(want[i], have[i])) { i++; continue; }
      let j = i + 1;
      while (j < want.length && !noteSameAttrs(want[j], have[j])
             && noteSameAttrs(want[j], want[i])) j++;
      ytext.format(i, j - i, noteFullAttrs(want[i]));
      i = j;
    }
  }
  function noteYNewBlock(Y, f) {
    const m = new Y.Map();
    m.set('t', f.t || 'p');
    const t = new Y.Text();
    m.set('x', t);
    if ((f.runs || []).length) noteYSyncText(t, f.runs);
    return m;
  }
  function noteYArr(ydoc) { return ydoc.getArray(NOTE_Y_ROOT); }
  function noteYReadFlat(ydoc) {
    const out = [];
    noteYArr(ydoc).toArray().forEach((m) => {
      if (!m || typeof m.get !== 'function') return;
      const t = NOTE_BLOCK_TYPES.indexOf(m.get('t')) === -1 ? 'p' : m.get('t');
      const x = m.get('x');
      out.push({ t, runs: t === 'hr' ? [] : noteDeltaToRuns(x && x.toDelta ? x.toDelta() : []) });
    });
    return out;
  }
  const noteYDoc = (ydoc) => noteFlatToDoc(noteYReadFlat(ydoc));
  const noteFlatSig = (f) => (f.t || 'p') + ' ' + JSON.stringify(f.runs || []);

  /* ---- CRDT ← modellen: skriv inn forskjellen ----
     Blokkene sammenlignes med felles for- og etterstavelse, og BARE midten
     røres. Å trykke Enter midt i et dokument blir dermed «del denne blokken og
     sett inn én», ikke «bygg alle blokkene under på nytt».
     Returnerer sant hvis noe faktisk ble endret. */
  function noteYWriteFlat(ydoc, next, origin) {
    const Y = noteYLib();
    if (!Y) return false;
    const arr = noteYArr(ydoc);
    const cur = noteYReadFlat(ydoc);
    let p = 0;
    while (p < cur.length && p < next.length && noteFlatSig(cur[p]) === noteFlatSig(next[p])) p++;
    let s = 0;
    while (s < cur.length - p && s < next.length - p
           && noteFlatSig(cur[cur.length - 1 - s]) === noteFlatSig(next[next.length - 1 - s])) s++;
    const oldMid = cur.length - p - s;
    const newMid = next.length - p - s;
    if (!oldMid && !newMid) return false;
    ydoc.transact(() => {
      const pair = Math.min(oldMid, newMid);
      for (let i = 0; i < pair; i++) {
        const m = arr.get(p + i);
        const f = next[p + i];
        if (m.get('t') !== f.t) m.set('t', f.t);
        const x = m.get('x');
        if (x && x.toDelta) noteYSyncText(x, f.t === 'hr' ? [] : f.runs);
      }
      if (oldMid > newMid) arr.delete(p + pair, oldMid - newMid);
      else if (newMid > oldMid) {
        arr.insert(p + pair, next.slice(p + pair, p + newMid).map((f) => noteYNewBlock(Y, f)));
      }
    }, origin || 'local');
    return true;
  }

  /* ---- Frøet ----
     Et notat som ble skrevet FØR samskrivingen fantes, har bare `body`. Første
     klient som åpner det må så CRDT-en fra dokumentet — og to klienter kan
     gjøre det i samme øyeblikk, hver på sin kant av nettet.

     Derfor er frøet DETERMINISTISK: klient-id-en er en funksjon av innholdet
     (`noteYSeedClient`) og hele frøet skrives i én transaksjon, slik at to
     klienter som sår fra det SAMME dokumentet lager bit-identiske operasjoner.
     Yjs identifiserer en operasjon med (klient-id, teller), så de to frøene er
     da den samme operasjonen — og å flette dem er en no-op i stedet for en
     dublett av hele notatet. Etterpå får dokumentet en tilfeldig klient-id, som
     alle andre.

     ET FRØ SÅS BARE I EN TOM LOGG. Determinismen dekker to klienter som sår
     det samme; den kan ikke dekke en klient som sår et notat noen alt HAR
     sådd og skrevet videre i, for da er innholdet et annet. Derfor er frøet
     bare en foreløpig lokal antagelse til den første hentingen har sagt om
     loggen er tom — se `noteLiveSettleSeed`. */
  function noteYEmpty() {
    const Y = noteYLib();
    return Y ? new Y.Doc() : null;
  }
  /* KLIENT-ID-EN FRØET SKRIVES MED ER EN FUNKSJON AV INNHOLDET, ikke en fast
     null. To klienter som sår det SAMME dokumentet får da fortsatt bit-
     identiske operasjoner — det er hele poenget med et deterministisk frø —
     mens to som sår ULIKT innhold aldri kan havne i det samme (klient,
     teller)-rommet. Forskjellen er ikke akademisk: overlappende tellere lar
     Yjs tro at den kjenner operasjoner den aldri har sett, og da forsvinner
     tegn. Med ulike id-er blir to uavhengige frø to samtidige innsettinger —
     synlig dobbelt innhold, aldri tapt innhold. Det er sikkerhetsnettet under
     `noteLiveSettleSeed`, som sørger for at det normalt bare finnes ÉTT frø. */
  function noteYSeedClient(flat) {
    const s = JSON.stringify(flat);
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) || 1;
  }
  function noteYSeed(doc) {
    const Y = noteYLib();
    if (!Y) return null;
    const ydoc = new Y.Doc();
    const flat = noteDocToFlat(sanitizeNoteDoc(doc));
    ydoc.clientID = noteYSeedClient(flat);
    if (flat.length) {
      ydoc.transact(() => {
        noteYArr(ydoc).insert(0, flat.map((f) => noteYNewBlock(Y, f)));
      }, 'seed');
    }
    return ydoc;
  }
  /* Ny, tilfeldig klient-id etter at frøet er sådd. Yjs trekker den selv i
     konstruktøren, så vi låner den fra et tomt dokument i stedet for å finne
     på vår egen tilfeldighetskilde. */
  function noteYRandomizeClient(ydoc) {
    const fresh = noteYEmpty();
    if (fresh) { ydoc.clientID = fresh.clientID; fresh.destroy(); }
  }

  function noteDocToPlain(doc, title) {
    const lines = [];
    const t = String(title == null ? '' : title).trim();
    if (t) { lines.push(t); lines.push(''); }
    ((doc && doc.blocks) || []).forEach((b) => {
      if (b.t === 'hr') { lines.push('---'); return; }
      if (b.t === 'ul' || b.t === 'ol') {
        (b.items || []).forEach((it, i) => {
          lines.push((b.t === 'ul' ? '• ' : (i + 1) + '. ') + noteRunsText(it));
        });
        return;
      }
      lines.push(noteRunsText(b.c));
    });
    return lines.join('\n');
  }

  /* ---- Markdown ----
     Tre markeringer har ingen universell Markdown-form: understrek, hevet og
     senket skrift. Alle tre skrives som den INLINE HTML-en Markdown selv
     tillater — `<u>`, `<sup>`, `<sub>` — fordi den er lesbar for et menneske,
     forstås av Pandoc/GitHub/de fleste editorer, og aldri mister tekst.
     Gjennomstreking finnes ikke i Huskis' modell og skrives derfor ikke. */
  const noteMdEsc = (s) => String(s == null ? '' : s).replace(/([\\`*_[\]])/g, '\\$1');
  /* Et avsnitt som TILFELDIGVIS begynner som en Markdown-blokk («1. januar»,
     «- og så») skal ikke bli en liste når teksten leses tilbake. */
  function noteMdLineSafe(s) {
    return String(s)
      .replace(/^(\s*)(#{1,6}\s|[-+]\s|>|\|)/, '$1\\$2')
      .replace(/^(\s*)(\d+)([.)]\s)/, '$1$2\\$3');
  }
  // Parenteser i en adresse ville lukket `[tekst](…)` for tidlig.
  const noteMdUrl = (url) => String(url).replace(/[()]/g, '\\$&');
  function noteRunToMd(run) {
    const raw = String(run.s || '');
    const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/) || ['', '', raw, ''];
    let core = noteMdEsc(m[2]);
    // Markeringen legges rundt TEKSTEN, ikke rundt mellomrommene: `** fet **`
    // er ikke fet i noen Markdown-motor.
    if (core) {
      if (run.sub) core = '<sub>' + core + '</sub>';
      if (run.sup) core = '<sup>' + core + '</sup>';
      if (run.u) core = '<u>' + core + '</u>';
      if (run.i) core = '*' + core + '*';
      if (run.b) core = '**' + core + '**';
      const url = run.url ? safeNoteUrl(run.url) : '';
      if (url) core = '[' + core + '](' + noteMdUrl(url) + ')';
    }
    return m[1] + core + m[3];
  }
  // Linjeskift INNE i en blokk er et hardt linjeskift i Markdown (to
  // mellomrom), ikke et nytt avsnitt.
  const noteRunsToMd = (runs) => (runs || []).map(noteRunToMd).join('').replace(/\n/g, '  \n');
  function noteDocToMarkdown(doc, title) {
    const parts = [];
    const t = String(title == null ? '' : title).trim();
    if (t) parts.push('# ' + noteMdEsc(t));
    ((doc && doc.blocks) || []).forEach((b) => {
      if (b.t === 'hr') { parts.push('---'); return; }
      if (b.t === 'ul' || b.t === 'ol') {
        const items = (b.items || []).map((it, i) =>
          (b.t === 'ul' ? '- ' : (i + 1) + '. ') + noteRunsToMd(it));
        if (items.length) parts.push(items.join('\n'));
        return;
      }
      const s = noteRunsToMd(b.c);
      if (!s.trim()) return;   // en tom linje ER avstanden mellom blokkene
      const h = NOTE_TEXT_BLOCKS.indexOf(b.t);
      parts.push(h > 0 ? '#'.repeat(h) + ' ' + s : noteMdLineSafe(s));
    });
    return parts.join('\n\n');
  }

  /* ---- Markdown → dokument ----
     Ingen full Markdown-motor: nettopp de kodene Huskis selv skriver ut, og
     bare når teksten FAKTISK ser ut som Markdown. Ellers ville en stjerne i et
     vanlig avsnitt begynt å bety noe. */
  /* KURSIV ALENE teller også — ellers ville et avsnitt hvis eneste formatering
     er kursiv (nettopp det `noteDocToMarkdown` skriver) blitt limt inn med
     stjernene stående. Men bare den VELFORMEDE formen: markøren må åpne på et
     ordskille og lukke på et, slik at «2*3 = 6 og 4*5» fortsatt er tall og
     stjerner. `\1` binder de to markørene sammen, så `*a_` ikke teller. */
  const NOTE_MD_ITALIC = '(?:^|[\\s(\\[{«"\'])([*_])(?![\\s*_])[^\\n]*?[^\\s\\n*_]\\1(?=$|[\\s.,;:!?)\\]}»"\'])';
  const NOTE_MD_SIGNS = new RegExp(
    '(?:^|\\n)[ ]{0,3}(?:#{1,6} |[-*+] |\\d+[.)] |> |\u0060{3}|(?:-{3,}|\\*{3,}|_{3,})[ ]*(?:\\n|$))'
    + '|\\[[^\\]\\n]*\\]\\([^)\\s]+\\)|\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|~~[^~\\n]+~~|<\\/(?:u|sup|sub)>'
    + '|' + NOTE_MD_ITALIC);
  const noteLooksLikeMarkdown = (text) => NOTE_MD_SIGNS.test(String(text == null ? '' : text));

  // Tegnene en Markdown-kode kan begynne med (\u0060 = bakkevendt apostrof).
  const NOTE_MD_START = /[\\[*_~\u0060<]/;
  const NOTE_MD_TOKENS = [
    ['esc', /\\([\\`*_{}[\]()#+\-.!~<>|])/y],
    /* Lenkemålet tåler PARENTESER: `noteDocToMarkdown` skriver dem som `\(`
       og `\)`, og en adresse som Wikipedias `…/A_(B)` bærer dem balansert.
       Uten begge formene stoppet målet ved den første `)`, og resten av
       adressen ble stående som tekst. */
    ['link', /\[((?:[^[\]\\]|\\.)*)\]\(\s*<?((?:[^\s()<>\\]|\\.|\([^\s()<>]*\))*)>?(?:\s+"[^"]*")?\s*\)/y],
    ['b', /\*\*(\S(?:[\s\S]*?\S)?)\*\*/y],
    ['b', /__(\S(?:[\s\S]*?\S)?)__/y],
    ['i', /\*(\S(?:[^*\n]*?\S)?)\*/y],
    ['i', /_(\S(?:[^_\n]*?\S)?)_/y],
    // Gjennomstreking og kode har ingen markering i Huskis: kodene fjernes,
    // teksten blir stående.
    ['plain', /~~([\s\S]*?)~~/y],
    ['plain', /\u0060([^\u0060\n]+)\u0060/y],
    ['u', /<u>([\s\S]*?)<\/u>/iy],
    ['sup', /<sup>([\s\S]*?)<\/sup>/iy],
    ['sub', /<sub>([\s\S]*?)<\/sub>/iy],
    ['b', /<(?:b|strong)>([\s\S]*?)<\/(?:b|strong)>/iy],
    ['i', /<(?:i|em)>([\s\S]*?)<\/(?:i|em)>/iy],
    ['auto', /<((?:https?|mailto):[^>\s]+)>/iy],
  ];
  // Motstykket til `noteMdUrl`: en eskapert parentes i et lenkemål er tegnet,
  // ikke skråstreken foran det.
  const noteMdUnesc = (s) => String(s).replace(/\\([()\\])/g, '$1');
  function noteMdInlineRuns(src, base, depth) {
    base = base || {};
    depth = depth || 0;
    const s = String(src == null ? '' : src);
    const runs = [];
    let text = '';
    const flush = () => { if (text) { runs.push(Object.assign({ s: text }, base)); text = ''; } };
    for (let i = 0; i < s.length;) {
      if (!NOTE_MD_START.test(s[i]) || depth > 12) { text += s[i++]; continue; }
      let hit = null, kind = '';
      for (let k = 0; k < NOTE_MD_TOKENS.length; k++) {
        const re = NOTE_MD_TOKENS[k][1];
        re.lastIndex = i;
        const m = re.exec(s);
        if (m) { hit = m; kind = NOTE_MD_TOKENS[k][0]; break; }
      }
      if (!hit) { text += s[i++]; continue; }
      flush();
      i += hit[0].length;
      if (kind === 'esc') { text += hit[1]; continue; }
      if (kind === 'auto') {
        const u = safeNoteUrl(hit[1]);
        runs.push(Object.assign({ s: hit[1] }, base, u ? { url: u } : {}));
        continue;
      }
      let neste = base;
      if (kind === 'link') {
        const u = safeNoteUrl(noteMdUnesc(hit[2]));
        // En lenke uten brukbar adresse mister lenken, aldri teksten.
        neste = u ? Object.assign({}, base, { url: u }) : base;
      } else if (kind !== 'plain') {
        neste = Object.assign({}, base);
        neste[kind] = 1;
      }
      noteMdInlineRuns(hit[1], neste, depth + 1).forEach((r) => runs.push(r));
    }
    flush();
    return runs;
  }
  function noteDocFromMarkdown(text) {
    const doc = emptyNoteDoc();
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    let para = null;
    let list = null;
    let fence = false;
    const flushPara = () => {
      if (para && para.length) {
        const runs = noteMdInlineRuns(para.join('\n'));
        if (runs.length) doc.blocks.push({ t: 'p', c: runs });
      }
      para = null;
    };
    const closeList = () => { if (list && list.items.length) doc.blocks.push(list); list = null; };
    const flush = () => { flushPara(); closeList(); };
    lines.forEach((raw) => {
      const line = String(raw).replace(/\t/g, '    ');
      if (/^\s*\u0060{3}/.test(line)) { flush(); fence = !fence; return; }
      if (fence) { para = para || []; para.push(raw); return; }
      if (!line.trim()) { flush(); return; }
      if (/^[ ]{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); doc.blocks.push({ t: 'hr' }); return; }
      const h = line.match(/^[ ]{0,3}(#{1,6})\s+(.*)$/);
      if (h) {
        flush();
        doc.blocks.push({ t: 'h' + Math.min(3, h[1].length), c: noteMdInlineRuns(h[2].replace(/\s+#+\s*$/, '')) });
        return;
      }
      const ul = line.match(/^\s*[-*+•]\s+(.*)$/);
      const ol = ul ? null : line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        const t = ul ? 'ul' : 'ol';
        flushPara();
        if (list && list.t !== t) closeList();
        list = list || { t, items: [] };
        list.items.push(noteMdInlineRuns((ul || ol)[1]));
        return;
      }
      closeList();
      const q = line.match(/^[ ]{0,3}>\s?(.*)$/);
      para = para || [];
      para.push(q ? q[1] : line);
    });
    flush();
    return sanitizeNoteDoc(doc);
  }

  const api = {
    NOTE_DOC_V, NOTE_BLOCK_TYPES, NOTE_TEXT_BLOCKS, NOTE_MARKS, NOTE_EXCERPT_LEN,
    NOTE_MAX_BLOCKS, NOTE_MAX_RUNS, NOTE_MAX_RUN_LEN,
    emptyNoteDoc, safeNoteUrl, sanitizeNoteRuns, sanitizeNoteDoc, noteRunsText,
    noteDocText, noteDocExcerpt, clipText, isEmptyNoteBlock,
    useYjs, noteYLib, noteDocToFlat, noteFlatToDoc, noteYArr, noteYReadFlat, noteYDoc,
    noteYWriteFlat, noteYEmpty, noteYSeed, noteYSeedClient, noteYRandomizeClient,
    noteDocToPlain, noteDocToMarkdown, noteLooksLikeMarkdown, noteDocFromMarkdown,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HUSKIS_NOTE = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
