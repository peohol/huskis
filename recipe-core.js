/* ============================================================
   Huskis — recipe-core.js

   Oppskriftenes rene logikk (docs/oppskrifter.md): dokumentformen, mengder
   (tolking, visning, porsjonsskalering), underinndelingene i
   «Ingredienser» og «Fremgangsmåte» og tre-veis flettingen av to samtidige
   versjoner (`mergeRecipe`). Ingen DOM, ingen tilstand, ingen
   avhengigheter — den SAMME koden kjører i appen (app.js), i den offentlige
   lesevisningen (recipe-public.js) og i node-testene
   (tests/recipe-core.test.js). Lastes som et klassisk skript før app.js og
   definerer `window.HUSKIS_RECIPE`; i node er den en CommonJS-modul.

   DOKUMENTET (`notes.recipe` i databasen):

     doc  = { v: 1, desc: '', serv: number|null, ing: Sec, step: Sec }
     Sec  = { items: Line[], subs: Sub[] }
     Sub  = { id, name, items: Line[] }
     Line = ingrediens: { id, q, q2, f, qs, u, t }
            steg:       { id, t }

   EN INGREDIENS ER STRUKTURERT, ikke en tekstlinje: mengden er et TALL (`q`,
   og `q2` for et spenn som «2–3»), atskilt fra enheten (`u`) og navnet (`t`).
   Det er det som gjør porsjonsskaleringen trygg — et tall ganges, en tekst
   gjør ikke. `f` sier at mengden ble skrevet som brøk, så visningen svarer i
   samme stil («½ ts», ikke «0,5 ts»). En mengde som ikke er et tall («en
   klype») ligger urørt i `qs` og skaleres aldri.

   «ØVRIGE» ER AVLEDET, ikke lagret. `items` er linjene som ikke står i noen
   underinndeling. Uten underinndelinger vises de rett under hovedoverskriften;
   så snart det finnes minst én, vises de samlet SIST som «Øvrige
   ingredienser»/«Øvrige steg». Hele regelsettet i oppgaven følger av det ene
   grepet, uten en eneste spesialsak å holde i synk:
     • ny linje på hovednivå havner i `items` — direkte under hovedoverskriften
       når det ikke finnes underinndelinger, ellers i «Øvrige»;
     • den første underinndelingen gjør eksisterende linjer til «Øvrige»;
     • «Øvrige» kan verken slettes eller oppløses for hånd — den finnes ikke
       som objekt — og forsvinner av seg selv når den blir tom;
     • blir den den ENESTE gjenværende, er det fordi siste ekte
       underinndeling er borte, og da vises linjene på hovednivå igjen.
   Rekkefølgen bevares hele veien: oppløsning legger linjene FØRST i `items`,
   altså nøyaktig der de stod i lesestrømmen (rett før «Øvrige»).
   ============================================================ */
(function (root) {
  'use strict';

  var DOC_V = 1;
  var SECTIONS = ['ing', 'step'];
  // Tak som holder et ondsinnet eller ødelagt dokument fra å velte visningen.
  var MAX = { title: 300, desc: 5000, text: 1000, unit: 40, qs: 40, name: 200, lines: 500, subs: 100 };

  /* ---------------- Ids ---------------- */
  function newId() {
    var a = '';
    var c = (typeof crypto !== 'undefined' && crypto.getRandomValues) ? crypto : null;
    if (c) {
      var b = new Uint8Array(8);
      c.getRandomValues(b);
      for (var i = 0; i < b.length; i++) a += (b[i] % 36).toString(36);
    } else {
      a = Math.random().toString(36).slice(2, 10);
    }
    return 'r' + a;
  }

  /* ---------------- Dokumentet ---------------- */
  function emptySection() { return { items: [], subs: [] }; }
  function emptyRecipe() {
    return { v: DOC_V, desc: '', serv: null, ing: emptySection(), step: emptySection() };
  }
  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  /* En id som mangler eller er brukt fra før, erstattes av en som er UTLEDET
     av plassen — ikke tilfeldig. Normaliseringen kjøres på hver synk-runde,
     og to kjøringer på det samme dokumentet må gi BYTE-LIKT svar; ellers ville
     synken sett en endring hver gang og skrevet den samme oppskriften i det
     uendelige. */
  function keepId(raw, seen, sec) {
    var id = typeof raw === 'string' && raw && raw.length <= 40 && !seen[raw] ? raw : null;
    if (!id) {
      var k = 0;
      while (seen['x' + sec + k]) k++;
      id = 'x' + sec + k;
    }
    seen[id] = 1;
    return id;
  }
  function num(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 && v < 1e9 ? v : null;
  }
  function cleanLine(sec, raw, seen) {
    if (!raw || typeof raw !== 'object') return null;
    var id = keepId(raw.id, seen, sec);
    if (sec === 'step') return { id: id, t: str(raw.t, MAX.text) };
    var q = num(raw.q);
    var q2 = q == null ? null : num(raw.q2);
    return {
      id: id, q: q, q2: q2 != null && q2 > q ? q2 : null, f: q != null && raw.f ? 1 : 0,
      qs: q == null ? str(raw.qs, MAX.qs) : '', u: str(raw.u, MAX.unit), t: str(raw.t, MAX.text),
    };
  }
  function cleanLines(sec, list, seen, budget) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (raw) {
      if (budget.n <= 0) return;
      var l = cleanLine(sec, raw, seen);
      if (l) { out.push(l); budget.n--; }
    });
    return out;
  }
  function cleanSection(sec, raw, seen) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var budget = { n: MAX.lines };
    var items = cleanLines(sec, raw.items, seen, budget);
    var subs = [];
    (Array.isArray(raw.subs) ? raw.subs : []).slice(0, MAX.subs).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      var id = keepId(s.id, seen, sec + 's');
      subs.push({ id: id, name: str(s.name, MAX.name), items: cleanLines(sec, s.items, seen, budget) });
    });
    return { items: items, subs: subs };
  }
  /* Normaliserer et dokument fra serveren eller en eldre klient. Alt ukjent
     kastes, alt for langt kappes, og to linjer med samme id får hver sin —
     slik at visning og redigering alltid kan stole på formen. */
  function sanitizeRecipe(raw) {
    raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    var seen = {};
    var serv = num(raw.serv);
    return {
      v: DOC_V,
      desc: str(raw.desc, MAX.desc),
      serv: serv != null && serv > 0 ? serv : null,
      ing: cleanSection('ing', raw.ing, seen),
      step: cleanSection('step', raw.step, seen),
    };
  }

  /* ---------------- Mengder: tolking ----------------
     Godtar heltall og desimaltall med komma eller punktum, brøker («1/2»,
     «½»), blandede tall («1 1/2», «1½») og spenn («2-3», «2–3», «½-1»).
     Svarer `null` på tom tekst og `{ qs }` på noe som ikke er et tall. */
  var VULGAR = {
    '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅖': 0.4, '⅗': 0.6,
    '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
  };
  var VULGAR_RE = '[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]';
  var ONE_RE = new RegExp('^(?:(\\d+)\\s*(' + VULGAR_RE + ')|(\\d+)\\s+(\\d+)\\s*/\\s*(\\d+)|' +
    '(\\d+)\\s*/\\s*(\\d+)|(' + VULGAR_RE + ')|(\\d*[.,]\\d+|\\d+[.,]?))$');
  function parseOne(s) {
    var m = ONE_RE.exec(s.trim());
    if (!m) return null;
    if (m[1] != null) return { n: +m[1] + VULGAR[m[2]], f: 1 };
    if (m[3] != null) return +m[5] ? { n: +m[3] + m[4] / m[5], f: 1 } : null;
    if (m[6] != null) return +m[7] ? { n: m[6] / m[7], f: 1 } : null;
    if (m[8] != null) return { n: VULGAR[m[8]], f: 1 };
    var n = parseFloat(m[9].replace(',', '.'));
    return isFinite(n) ? { n: n, f: 0 } : null;
  }
  function parseAmount(text) {
    var s = String(text == null ? '' : text).trim();
    if (!s) return null;
    // Et spenn: to tall med bindestrek/tankestrek mellom. Bindestreken i en
    // brøk («1/2») er ikke et spenn — den er en skråstrek.
    var parts = s.split(/\s*[-–—]\s*/);
    if (parts.length === 2 && parts[0] && parts[1]) {
      var a = parseOne(parts[0]), b = parseOne(parts[1]);
      if (a && b && b.n > a.n) return { q: a.n, q2: b.n, f: a.f || b.f ? 1 : 0 };
    }
    var one = parts.length === 1 ? parseOne(s) : null;
    if (one) return { q: one.n, q2: null, f: one.f };
    return { qs: s.slice(0, MAX.qs) };
  }

  /* En hel ingredienslinje skrevet i ett felt («2 dl melk», «½ ts salt»,
     «salt etter smak»): mengden først, så enheten HVIS ordet er en kjent
     enhet, og resten er navnet. Ukjent ord etter mengden blir en del av navnet
     — «3 egg» er tre egg, ikke tre «egg»-enheter. */
  var UNITS = ['g', 'gr', 'gram', 'kg', 'hg', 'mg', 'l', 'liter', 'dl', 'cl', 'ml', 'ss', 'ts', 'krm',
    'spsk', 'tsk', 'kopp', 'kopper', 'stk', 'pk', 'pakke', 'pakker', 'boks', 'bokser', 'fedd',
    'klype', 'klyper', 'neve', 'never', 'skive', 'skiver', 'bunt', 'glass', 'flaske',
    'cup', 'cups', 'tbsp', 'tsp', 'oz', 'lb', 'lbs', 'pinch', 'clove', 'cloves', 'can', 'cans',
    'pcs', 'slice', 'slices', 'bunch', 'handful', 'pint', 'quart', 'gallon', 'stick', 'sticks'];
  function isUnit(w) {
    var k = String(w || '').toLowerCase().replace(/\.$/, '');
    return UNITS.indexOf(k) > -1;
  }
  function parseIngredientLine(text) {
    var s = String(text == null ? '' : text).trim().replace(/\s+/g, ' ');
    var line = { q: null, q2: null, f: 0, qs: '', u: '', t: '' };
    if (!s) return line;
    var words = s.split(' ');
    // Lengste forstavelse av ord som til sammen er en mengde (opptil tre ord:
    // «1 1/2», «2 - 3»).
    for (var k = Math.min(3, words.length); k >= 1; k--) {
      var a = parseAmount(words.slice(0, k).join(' '));
      if (a && a.q != null) {
        line.q = a.q; line.q2 = a.q2; line.f = a.f;
        words = words.slice(k);
        break;
      }
    }
    if (line.q != null && words.length > 1 && isUnit(words[0])) {
      line.u = words[0];
      words = words.slice(1);
    }
    line.t = words.join(' ').slice(0, MAX.text);
    return line;
  }

  /* ---------------- Mengder: visning ----------------
     `dec` er desimaltegnet (',' på norsk, '.' på engelsk) — appen og den
     offentlige visningen sender det fra språket. */
  var FRACS = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'],
    [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];
  function trimNum(n, digits, dec) {
    var s = n.toFixed(digits);
    if (s.indexOf('.') > -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s === '-0' ? '0' : s.replace('.', dec || ',');
  }
  // Et lesbart tall: få desimaler, og færre jo større tallet er — «333 g»,
  // ikke «333,3333 g». Uskalerte mengder vises med inntil tre desimaler, så
  // det brukeren skrev står igjen.
  function formatDecimal(n, scaled, dec) {
    var s;
    if (!scaled) s = trimNum(n, 3, dec);
    else if (n >= 100) s = trimNum(Math.round(n), 0, dec);
    else if (n >= 10) s = trimNum(n, 1, dec);
    else s = trimNum(n, 2, dec);
    // En mengde som finnes, rundes aldri ned til «0»: da vises de to første
    // gjeldende sifrene i stedet («0,0025 g»).
    if (s === '0' && n > 0) s = trimNum(n, Math.min(20, 1 - Math.floor(Math.log10(n))), dec);
    return s;
  }
  // Brøkstil: nærmeste åttedel eller tredjedel, når den er nær nok. Ellers et
  // desimaltall — en brøk som er feil er verre enn et tall som er riktig.
  function formatFraction(n, dec) {
    var whole = Math.floor(n + 1e-9);
    var rest = n - whole;
    var best = null;
    FRACS.forEach(function (f) {
      var d = Math.abs(rest - f[0]);
      if (!best || d < best.d) best = { d: d, f: f };
    });
    if (best.d > 0.02) return formatDecimal(n, true, dec);
    if (best.f[0] === 1) { whole += 1; return String(whole); }
    if (!best.f[1]) return whole ? String(whole) : formatDecimal(n, true, dec);
    return whole ? whole + best.f[1] : best.f[1];
  }
  function formatNumber(n, frac, scaled, dec) {
    if (n == null || !isFinite(n)) return '';
    return frac ? formatFraction(n, dec) : formatDecimal(n, scaled, dec);
  }
  function scaleFactor(base, chosen) {
    var b = num(base), c = num(chosen);
    return b && c ? c / b : 1;
  }
  /* Mengdeteksten for én ingrediens ved en gitt faktor. Faktoren rører aldri
     det lagrede tallet — den brukes bare her, i visningen. */
  function formatAmount(line, factor, dec) {
    if (!line) return '';
    if (line.q == null) return line.qs || '';
    var k = typeof factor === 'number' && factor > 0 ? factor : 1;
    var scaled = Math.abs(k - 1) > 1e-9;
    var a = formatNumber(line.q * k, !!line.f, scaled, dec);
    if (line.q2 == null) return a;
    return a + '–' + formatNumber(line.q2 * k, !!line.f, scaled, dec);
  }
  // Mengden slik redigeringsfeltet viser den: uskalert, i brukerens egen stil.
  function amountInputText(line, dec) { return formatAmount(line, 1, dec); }
  function ingredientText(line, factor, dec) {
    return [formatAmount(line, factor, dec), line.u, line.t]
      .filter(function (s) { return s; }).join(' ');
  }

  /* ---------------- Summering på tvers av oppskrifter ----------------
     «Hva trenger jeg til disse tre middagene?» Like ingredienser legges
     sammen — men BARE når enhetene faktisk kan regnes om til hverandre:
     vekt med vekt, volum med volum, stykk med stykk, og ellers bare nøyaktig
     samme enhet. «2 dl melk» og «1 boks melk» blir to linjer, aldri én gal.
     Navnet må være det SAMME (store/små bokstaver og mellomrom ses bort fra);
     «tomat» og «tomater» slås aldri sammen på gjetning. En mengde som ikke er
     et tall («en klype», «etter smak») summeres aldri, men tas med én gang. */
  var UNIT_DIM = {
    mg: ['m', 0.001], g: ['m', 1], gr: ['m', 1], gram: ['m', 1], hg: ['m', 100], kg: ['m', 1000],
    oz: ['m', 28.3495], lb: ['m', 453.592], lbs: ['m', 453.592],
    ml: ['v', 1], cl: ['v', 10], dl: ['v', 100], l: ['v', 1000], liter: ['v', 1000],
    krm: ['v', 1], ts: ['v', 5], tsk: ['v', 5], ss: ['v', 15], spsk: ['v', 15],
    tsp: ['v', 4.92892], tbsp: ['v', 14.7868], cup: ['v', 236.588], cups: ['v', 236.588],
    pint: ['v', 473.176], quart: ['v', 946.353], gallon: ['v', 3785.41],
    '': ['n', 1], stk: ['n', 1], pcs: ['n', 1],
  };
  var UNIT_SINGULAR = { kopper: 'kopp', pakker: 'pakke', bokser: 'boks', klyper: 'klype', never: 'neve',
    skiver: 'skive', cloves: 'clove', cans: 'can', slices: 'slice', sticks: 'stick' };
  function unitKey(u) {
    var k = String(u || '').toLowerCase().replace(/\.$/, '').trim();
    return UNIT_SINGULAR[k] || k;
  }
  // Visningsenheten for en sum i grunnenheten (gram, milliliter, stykk).
  function niceUnit(dim, base, units) {
    if (units.length === 1) return units[0];
    if (dim === 'm') return base >= 1000 ? 'kg' : 'g';
    if (dim === 'v') return base >= 1000 ? 'l' : base >= 100 ? 'dl' : 'ml';
    return units.indexOf('stk') > -1 ? 'stk' : '';
  }
  function aggregateIngredients(lines, dec) {
    var groups = {}, order = [];
    (lines || []).forEach(function (l) {
      if (!l) return;
      var name = String(l.t || '').trim();
      var nameKey = name.toLowerCase().replace(/\s+/g, ' ');
      var u = unitKey(l.u);
      var info = l.q != null ? UNIT_DIM[u] : null;
      var key = nameKey + '\u0000' + (l.q == null ? 'qs:' + String(l.qs || '').toLowerCase()
        : info ? 'dim:' + info[0] : 'unit:' + u);
      var g = groups[key];
      if (!g) {
        g = groups[key] = { name: name, dim: info ? info[0] : null, unit: u, lo: 0, hi: 0, range: false,
          qs: l.q == null ? String(l.qs || '') : null, units: [], from: [], frac: !!l.f };
        order.push(key);
      }
      if (l.q != null) {
        var k = info ? info[1] : 1;
        g.lo += l.q * k;
        g.hi += (l.q2 != null ? l.q2 : l.q) * k;
        if (l.q2 != null) g.range = true;
        if (g.units.indexOf(u) === -1) g.units.push(u);
        g.frac = g.frac && !!l.f;
      }
      if (l.from && g.from.indexOf(l.from) === -1) g.from.push(l.from);
    });
    return order.map(function (key) {
      var g = groups[key];
      var out = { name: g.name, from: g.from };
      if (g.qs != null) {
        out.text = [g.qs, g.name].filter(function (s) { return s; }).join(' ');
        return out;
      }
      var unit = g.dim ? niceUnit(g.dim, g.hi, g.units) : g.unit;
      var k = g.dim && UNIT_DIM[unit] ? UNIT_DIM[unit][1] : 1;
      var line = { q: g.lo / k, q2: g.range ? g.hi / k : null, f: g.frac && g.units.length === 1 ? 1 : 0, qs: '', u: unit, t: g.name };
      out.amount = line.q;
      if (line.q2 != null) out.amount_to = line.q2;
      out.unit = unit;
      // En sum er alltid et regnestykke: vises avrundet («333 g»), som en skalert mengde.
      var amt = formatNumber(line.q, !!line.f, true, dec)
        + (line.q2 != null ? '–' + formatNumber(line.q2, !!line.f, true, dec) : '');
      out.text = [amt, unit, g.name].filter(function (x) { return x; }).join(' ');
      return out;
    });
  }

  /* ---------------- Underinndelingene ----------------
     Alle operasjonene MUTERER dokumentet de får og returnerer det de berører,
     slik at kalleren kan lagre én gang. `sec` er 'ing' eller 'step'. */
  function section(doc, sec) {
    if (SECTIONS.indexOf(sec) === -1) throw new Error('ukjent seksjon: ' + sec);
    return doc[sec];
  }
  function findSub(doc, sec, subId) {
    var s = section(doc, sec);
    for (var i = 0; i < s.subs.length; i++) if (s.subs[i].id === subId) return s.subs[i];
    return null;
  }
  // Lista en linje står i (`items` eller en underinndelings), og plassen.
  function locate(doc, sec, lineId) {
    var s = section(doc, sec);
    var lists = [{ sub: null, list: s.items }].concat(s.subs.map(function (u) {
      return { sub: u, list: u.items };
    }));
    for (var i = 0; i < lists.length; i++) {
      for (var j = 0; j < lists[i].list.length; j++) {
        if (lists[i].list[j].id === lineId) return { sub: lists[i].sub, list: lists[i].list, index: j };
      }
    }
    return null;
  }
  function listOf(doc, sec, subId) {
    if (!subId) return section(doc, sec).items;
    var sub = findSub(doc, sec, subId);
    return sub ? sub.items : null;
  }
  function clampIndex(i, len) {
    return typeof i === 'number' && i >= 0 && i <= len ? i : len;
  }
  function newLine(sec, fields) {
    if (sec === 'step') return { id: newId(), t: str(fields && fields.t, MAX.text) };
    var l = cleanLine('ing', Object.assign({}, fields || {}, { id: newId() }), {});
    return l;
  }
  /* Ny linje. `subId` null = HOVEDNIVÅET — som er rett under overskriften
     uten underinndelinger, og «Øvrige» med. Samme operasjon, og nettopp
     derfor samme oppførsel som oppgaven ber om. */
  function addLine(doc, sec, subId, fields, index) {
    var list = listOf(doc, sec, subId) || section(doc, sec).items;
    var line = newLine(sec, fields);
    list.splice(clampIndex(index, list.length), 0, line);
    return line;
  }
  function updateLine(doc, sec, lineId, fields) {
    var at = locate(doc, sec, lineId);
    if (!at) return null;
    var cur = at.list[at.index];
    var next = sec === 'step'
      ? { id: cur.id, t: str(fields.t != null ? fields.t : cur.t, MAX.text) }
      : cleanLine('ing', Object.assign({}, cur, fields, { id: cur.id }), {});
    at.list[at.index] = next;
    return next;
  }
  // En linje uten noe i seg — verken mengde, enhet eller tekst.
  function isEmptyLine(sec, line) {
    if (!line) return false;
    var blank = function (v) { return !String(v || '').trim(); };
    if (sec === 'step') return blank(line.t);
    return line.q == null && blank(line.qs) && blank(line.u) && blank(line.t);
  }
  function removeLine(doc, sec, lineId) {
    var at = locate(doc, sec, lineId);
    if (!at) return null;
    return { line: at.list.splice(at.index, 1)[0], subId: at.sub ? at.sub.id : null, index: at.index };
  }
  // Flytt en linje til en plass i en (annen) underinndeling eller hovednivået
  // — men alltid INNENFOR samme seksjon: en ingrediens kan aldri bli et steg.
  function moveLine(doc, sec, lineId, toSubId, toIndex) {
    var target = listOf(doc, sec, toSubId);
    if (!target) return false;
    var at = locate(doc, sec, lineId);
    if (!at) return false;
    var line = at.list.splice(at.index, 1)[0];
    target.splice(clampIndex(toIndex, target.length), 0, line);
    return true;
  }
  function addSub(doc, sec, name, index) {
    var s = section(doc, sec);
    var sub = { id: newId(), name: str(name, MAX.name), items: [] };
    s.subs.splice(clampIndex(index, s.subs.length), 0, sub);
    return sub;
  }
  function renameSub(doc, sec, subId, name) {
    var sub = findSub(doc, sec, subId);
    if (sub) sub.name = str(name, MAX.name);
    return sub;
  }
  function moveSub(doc, sec, subId, toIndex) {
    var s = section(doc, sec);
    var i = s.subs.findIndex(function (u) { return u.id === subId; });
    if (i === -1) return false;
    var sub = s.subs.splice(i, 1)[0];
    s.subs.splice(clampIndex(toIndex, s.subs.length), 0, sub);
    return true;
  }
  /* Ett steg opp (`step` < 0) eller ned uten dra-og-slipp. Lesestrømmen er
     underinndelingene i rekkefølge og hovednivået sist; en linje i kanten av
     lista si går over i nabolista (sist i den forrige, først i den neste), så
     hver plass i seksjonen nås med de to stegene alene. Svaret er plassen i
     seksjonen etterpå, `{ pos, total }` (1-basert), eller false når den alt
     står ytterst. */
  function stepLine(doc, sec, lineId, step) {
    var s = section(doc, sec);
    var lists = s.subs.map(function (u) { return u.items; }).concat([s.items]);
    var at = locate(doc, sec, lineId);
    if (!at) return false;
    var li = lists.indexOf(at.list);
    var to = at.index + (step < 0 ? -1 : 1);
    var line = at.list[at.index];
    if (to >= 0 && to < at.list.length) {
      at.list.splice(at.index, 1);
      at.list.splice(to, 0, line);
    } else {
      var next = lists[li + (step < 0 ? -1 : 1)];
      if (!next) return false;
      at.list.splice(at.index, 1);
      if (step < 0) next.push(line); else next.unshift(line);
    }
    var pos = 0, total = 0;
    lists.forEach(function (l) {
      var j = l.indexOf(line);
      if (j !== -1) pos = total + j + 1;
      total += l.length;
    });
    return { pos: pos, total: total };
  }
  function stepSub(doc, sec, subId, step) {
    var s = section(doc, sec);
    var i = s.subs.findIndex(function (u) { return u.id === subId; });
    var to = i + (step < 0 ? -1 : 1);
    if (i === -1 || to < 0 || to >= s.subs.length) return false;
    moveSub(doc, sec, subId, to);
    return { pos: to + 1, total: s.subs.length };
  }
  /* Oppløs: underinndelingen forsvinner, linjene består. De legges FØRST på
     hovednivået — der de stod i lesestrømmen. Var den den eneste, er
     hovednivået nå uten underinndelinger og linjene vises rett under
     overskriften; ellers havner de i «Øvrige». Ingenting slettes. */
  function dissolveSub(doc, sec, subId) {
    var s = section(doc, sec);
    var i = s.subs.findIndex(function (u) { return u.id === subId; });
    if (i === -1) return null;
    var sub = s.subs.splice(i, 1)[0];
    s.items = sub.items.concat(s.items);
    return { sub: sub, index: i };
  }
  // Slett: underinndelingen OG linjene i den. Svaret er det som trengs for å
  // angre (`restoreSub`).
  function deleteSub(doc, sec, subId) {
    var s = section(doc, sec);
    var i = s.subs.findIndex(function (u) { return u.id === subId; });
    if (i === -1) return null;
    return { sub: s.subs.splice(i, 1)[0], index: i };
  }
  function restoreSub(doc, sec, removed) {
    if (!removed || !removed.sub) return;
    var s = section(doc, sec);
    if (findSub(doc, sec, removed.sub.id)) return;
    s.subs.splice(clampIndex(removed.index, s.subs.length), 0, removed.sub);
  }

  /* Gruppene slik de VISES: én per underinndeling i rekkefølge, pluss den
     avledede «Øvrige» sist når den har noe i seg — eller én navnløs gruppe
     når det ikke finnes underinndelinger. `other` merker «Øvrige»; den har
     ingen id fordi den ikke finnes som objekt. */
  function groups(doc, sec) {
    var s = section(doc, sec);
    if (!s.subs.length) return [{ id: null, name: null, other: false, items: s.items }];
    var out = s.subs.map(function (u) { return { id: u.id, name: u.name, other: false, items: u.items }; });
    if (s.items.length) out.push({ id: null, name: null, other: true, items: s.items });
    return out;
  }
  function lineCount(doc, sec) {
    var s = section(doc, sec);
    return s.subs.reduce(function (n, u) { return n + u.items.length; }, s.items.length);
  }

  /* ---------------- Tre-veis fletting ----------------
     To versjoner av den SAMME oppskriften, `a` og `b`, laget hver for seg fra
     det samme utgangspunktet `base` (docs/oppskrifter.md, «Samtidige
     endringer»). Svaret er ett dokument med begge endringene.

     Det som flettes er linjene og underinndelingene — de har egne id-er — og
     hver linje FELT FOR FELT: mengden med enheten (q, q2, f, qs og u henger
     sammen og er ett felt — «3 dl» mot «2 l» skal aldri bli «3 l», en mengde
     ingen skrev) og navnet. Det som bare den ene siden endret, tas med.
     Bare når begge endret det SAMME feltet til hver sin verdi, er det en
     konflikt, og da vinner `a` — kalleren gir den nyeste versjonen som `a`.

     INGENTING FORSVINNER STILLE:
       • En linje begge endret ulikt beholder `a` sin verdi, og `b` sin står
         som en egen linje rett under (`conflictLineId`) — så brukeren ser
         begge og kan velge. (En linje som er NY siden utgangspunktet, har
         ingen felles fortid: der vinner `a`, og `lost` sier fra.) Id-en er avledet av innholdet, så alle enheter som
         fletter de samme versjonene lager den SAMME linjen, og en ny fletting
         lager den ikke på nytt.
       • En endring vinner over en sletting: er linjen slettet på den ene siden
         og endret på den andre, blir den stående. Det samme gjelder en
         underinndeling som fortsatt har en linje i seg.
       • Beskrivelsen begge skrev om, blir begge tekstene etter hverandre.
       • Porsjonene og navnet på en underinndeling er ett tall og ett navn:
         der vinner `a`, og `lost` i svaret sier at `b` tapte noe som ikke står
         i dokumentet — kalleren tar da vare på `b` i historikken.
       • Kutter grensene (MAX) noe av resultatet, sier `cut` fra (og `lost`):
         det kuttede kan tilhøre begge sidene, så kalleren tar vare på begge.

     REKKEFØLGEN: den siden som har stokket om en liste, bestemmer
     rekkefølgen (begge → `a`), og nye linjer fra den andre siden settes inn
     etter naboen de hadde der.

     Uten `base` (ukjent utgangspunkt) er alt som bare finnes på én side lagt
     til, og ingenting slettes. Svaret er normalisert (`sanitizeRecipe`), og
     fletting av to like versjoner gir den samme versjonen tilbake. */
  function same(x, y) { return JSON.stringify(x) === JSON.stringify(y); }
  function lineVals(sec, l) {
    if (sec === 'step') return { t: l.t };
    return { amt: [l.q, l.q2, l.f, l.qs, l.u], t: l.t };
  }
  function lineFrom(sec, id, v) {
    if (sec === 'step') return { id: id, t: v.t };
    return { id: id, q: v.amt[0], q2: v.amt[1], f: v.amt[2], qs: v.amt[3], u: v.amt[4], t: v.t };
  }
  // Én verdi i tre versjoner: den siden som endret den, vinner; endret begge
  // den til hver sin verdi, er det en konflikt, og `a` vinner.
  function pick3(hasBase, b, a, c) {
    if (same(a, c)) return { v: a };
    if (hasBase && same(b, a)) return { v: c };
    if (hasBase && same(b, c)) return { v: a };
    return { v: a, conflict: true };
  }
  // Dokumentet flatt: hver linje og underinndeling med forelder, og hver
  // liste som en rekke id-er. Nøkkelen bærer seksjonen — en ingrediens kan
  // aldri bli et steg.
  function flatRecipe(doc) {
    var out = { lines: {}, subs: {}, lists: {}, keys: [] };
    SECTIONS.forEach(function (sec) {
      var s = doc[sec];
      var addList = function (sub, items) {
        out.lists[sec + '|' + (sub || '')] = items.map(function (l) {
          var key = sec + '|' + l.id;
          out.lines[key] = { sec: sec, id: l.id, parent: sub, vals: lineVals(sec, l) };
          out.keys.push(key);
          return l.id;
        });
      };
      out.lists[sec + '#subs'] = s.subs.map(function (u) {
        out.subs[sec + '|' + u.id] = { sec: sec, id: u.id, name: u.name };
        return u.id;
      });
      s.subs.forEach(function (u) { addList(u.id, u.items); });
      addList(null, s.items);
    });
    return out;
  }
  function hash36(s) {
    var h1 = 0x811c9dc5, h2 = 0x9747b28c;
    for (var i = 0; i < s.length; i++) {
      var ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ ch, 1597334677) >>> 0;
    }
    return h1.toString(36) + h2.toString(36);
  }
  // Id-en til linjen som bærer den tapende siden av en konflikt.
  function conflictLineId(key, vals) { return 'k' + hash36(key + '|' + JSON.stringify(vals)).slice(0, 12); }
  function orderChanged(base, side) {
    var inBase = {}, inSide = {};
    base.forEach(function (id) { inBase[id] = 1; });
    side.forEach(function (id) { inSide[id] = 1; });
    return !same(side.filter(function (id) { return inBase[id]; }),
      base.filter(function (id) { return inSide[id]; }));
  }
  // Rekkefølgen i én liste. `members` er id-ene som skal stå i den.
  function mergeOrder(base, a, c, members) {
    var skeleton = !orderChanged(base, a) && orderChanged(base, c) ? c : a;
    var out = [], placed = {};
    skeleton.forEach(function (id) {
      if (members[id] && !placed[id]) { out.push(id); placed[id] = 1; }
    });
    [a, c].forEach(function (src) {
      src.forEach(function (id, i) {
        if (!members[id] || placed[id]) return;
        var at = -1, j;
        for (j = i - 1; j >= 0 && at === -1; j--) if (placed[src[j]]) at = out.indexOf(src[j]) + 1;
        for (j = i + 1; j < src.length && at === -1; j++) if (placed[src[j]]) at = out.indexOf(src[j]);
        out.splice(at === -1 ? out.length : at, 0, id);
        placed[id] = 1;
      });
    });
    return out;
  }
  function joinTexts(a, c) {
    if (!c || a.indexOf(c) > -1) return a;
    if (!a || c.indexOf(a) > -1) return c;
    return a + '\n\n' + c;
  }
  function mergeRecipeInfo(base, a, b) {
    var hasBase = !!base && typeof base === 'object';
    base = sanitizeRecipe(base); a = sanitizeRecipe(a); b = sanitizeRecipe(b);
    var B = flatRecipe(base), A = flatRecipe(a), C = flatRecipe(b);
    var lines = {}, order = [], copies = [], subs = {}, lost = false, conflicts = 0;

    // Linjene: hvilke som finnes, hva de inneholder, og hvor de står.
    A.keys.concat(C.keys).forEach(function (key) {
      if (lines[key] !== undefined) return;
      var x = hasBase ? B.lines[key] : null, y = A.lines[key], z = C.lines[key];
      if (y && z) {
        var vals = {}, clash = false;
        Object.keys(y.vals).forEach(function (f) {
          var p = pick3(!!x, x && x.vals[f], y.vals[f], z.vals[f]);
          vals[f] = p.v;
          if (p.conflict) clash = true;
        });
        lines[key] = { sec: y.sec, id: y.id, parent: pick3(!!x, x && x.parent, y.parent, z.parent).v, vals: vals };
        // En linje som ikke fantes i utgangspunktet, har ingen felles fortid å
        // flette mot: den ene siden laget den, og den andre har den fra en
        // synk. Da gjelder `a` sin versjon, og `b` sin tas vare på (`lost`).
        if (clash && !x) { lost = true; conflicts++; }
        else if (clash) { copies.push({ of: key, sec: y.sec, vals: z.vals }); conflicts++; }
      } else {
        var only = y || z;
        // Slettet på den andre siden og uendret her: slettingen gjelder.
        if (x && same(x.vals, only.vals)) { lines[key] = null; return; }
        lines[key] = { sec: only.sec, id: only.id, parent: only.parent, vals: only.vals };
      }
      order.push(key);
    });
    copies.forEach(function (cp) {
      var id = conflictLineId(cp.of, cp.vals);
      var key = cp.sec + '|' + id;
      // Finnes allerede (en tidligere fletting laget den), eller fantes og er
      // slettet med vilje: ingen ny.
      if (lines[key] || (hasBase && B.lines[key])) return;
      lines[key] = { sec: cp.sec, id: id, parent: lines[cp.of].parent, vals: cp.vals, after: cp.of };
      order.push(key);
    });
    var used = {};
    order.forEach(function (key) {
      var l = lines[key];
      if (l && l.parent) used[l.sec + '|' + l.parent] = 1;
    });

    // Underinndelingene: en som er slettet på den ene siden, blir stående når
    // den andre har gitt den nytt navn eller den fortsatt har en linje i seg.
    Object.keys(A.subs).concat(Object.keys(C.subs)).forEach(function (key) {
      if (subs[key] !== undefined) return;
      var x = hasBase ? B.subs[key] : null, y = A.subs[key], z = C.subs[key];
      if (y && z) {
        var p = pick3(!!x, x && x.name, y.name, z.name);
        if (p.conflict) { lost = true; conflicts++; }
        subs[key] = { sec: y.sec, id: y.id, name: p.v };
        return;
      }
      var only = y || z;
      subs[key] = x && x.name === only.name && !used[key] ? null : { sec: only.sec, id: only.id, name: only.name };
    });

    var serv = pick3(hasBase, base.serv, a.serv, b.serv);
    if (serv.conflict) { lost = true; conflicts++; }
    var desc = pick3(hasBase, base.desc, a.desc, b.desc);
    if (desc.conflict) conflicts++;
    var doc = { v: DOC_V, desc: desc.conflict ? joinTexts(a.desc, b.desc) : desc.v, serv: serv.v };

    SECTIONS.forEach(function (sec) {
      var subIds = {};
      Object.keys(subs).forEach(function (k) { if (subs[k] && subs[k].sec === sec) subIds[subs[k].id] = 1; });
      var subOrder = mergeOrder(B.lists[sec + '#subs'] || [], A.lists[sec + '#subs'] || [],
        C.lists[sec + '#subs'] || [], subIds);
      var listOfLines = function (subId) {
        var lk = sec + '|' + (subId || '');
        var members = {}, orphans = [], extra = [];
        order.forEach(function (key) {
          var l = lines[key];
          if (!l || l.sec !== sec) return;
          // En linje hvis underinndeling ikke finnes lenger, havner på
          // hovednivået — først, der en oppløst underinndeling legger dem.
          var parent = l.parent && subIds[l.parent] ? l.parent : null;
          if (parent !== (subId || null)) return;
          if (l.after) extra.push(l);
          else if (l.parent !== parent) orphans.push(l.id);
          else members[l.id] = 1;
        });
        var ids = orphans.concat(mergeOrder(hasBase ? B.lists[lk] || [] : [], A.lists[lk] || [],
          C.lists[lk] || [], members));
        // Konfliktlinjene rett under linjen de er en versjon av.
        extra.forEach(function (l) {
          var orig = lines[l.after].id;
          var at = ids.indexOf(orig);
          while (at > -1 && at + 1 < ids.length && lines[sec + '|' + ids[at + 1]] &&
                 lines[sec + '|' + ids[at + 1]].after === l.after) at++;
          ids.splice(at === -1 ? ids.length : at + 1, 0, l.id);
        });
        return ids.map(function (id) { return lineFrom(sec, id, lines[sec + '|' + id].vals); });
      };
      doc[sec] = {
        items: listOfLines(null),
        subs: subOrder.map(function (id) {
          return { id: id, name: subs[sec + '|' + id].name, items: listOfLines(id) };
        }),
      };
    });
    // Grensene (MAX) kan kutte det flettede: to lange beskrivelser satt
    // sammen, eller linjer fra begge sider over taket. Det som kuttes, kan
    // tilhøre hvem som helst av sidene — `cut` sier fra, så begge kan tas vare på.
    var out = sanitizeRecipe(doc);
    var cut = !same(out, doc);
    return { doc: out, lost: lost || cut, cut: cut, conflicts: conflicts };
  }
  function mergeRecipe(base, a, b) { return mergeRecipeInfo(base, a, b).doc; }

  /* ---------------- Ordene ----------------
     Nøklene i språkordboken (i18n.js) for de to hoveddelene. De står her
     fordi både appens redigering og den delte lesevisningen trenger dem —
     ett sett, så de to aldri kan kalle det samme ved to navn. */
  var LABELS = {
    ing: {
      title: 'recipes.ingredients', other: 'recipes.otherIngredients', empty: 'recipes.noIngredients',
      addLine: 'recipes.addIngredient', addLineIn: 'recipes.addIngredientIn',
      addSub: 'recipes.addIngredientGroup', subPlaceholder: 'recipes.ingredientGroupPlaceholder',
      subUntitled: 'recipes.ingredientGroupUntitled',
    },
    step: {
      title: 'recipes.steps', other: 'recipes.otherSteps', empty: 'recipes.noSteps',
      addLine: 'recipes.addStep', addLineIn: 'recipes.addStepIn',
      addSub: 'recipes.addStepGroup', subPlaceholder: 'recipes.stepGroupPlaceholder',
      subUntitled: 'recipes.stepGroupUntitled',
    },
  };
  // «4 porsjoner» — tellerformen fra ordboken, med språkets desimaltegn.
  function servingsText(n, tr, dec) {
    return tr('count.serving.' + (n === 1 ? 'one' : 'other'), { n: formatNumber(n, false, false, dec) });
  }
  function groupTitle(g, sec, tr) {
    return g.other ? tr(LABELS[sec].other) : (g.name || tr(LABELS[sec].subUntitled));
  }

  /* All lesbar tekst i én oppskrift. Uten `tr` er den søkets og utdragenes
     råtekst; med `tr` er den oppskriften slik den kopieres ut av Huskis —
     overskrifter, «- 2 dl melk» og nummererte steg. */
  function recipeText(doc, dec, tr) {
    if (!doc) return '';
    if (!tr) {
      var parts = [doc.desc || ''];
      SECTIONS.forEach(function (sec) {
        groups(doc, sec).forEach(function (g) {
          if (g.name) parts.push(g.name);
          g.items.forEach(function (l) {
            parts.push(sec === 'ing' ? ingredientText(l, 1, dec) : l.t);
          });
        });
      });
      return parts.filter(function (p) { return p; }).join('\n');
    }
    var out = [];
    if (doc.desc) out.push(doc.desc, '');
    if (doc.serv) out.push(servingsText(doc.serv, tr, dec), '');
    SECTIONS.forEach(function (sec) {
      out.push(tr(LABELS[sec].title));
      groups(doc, sec).forEach(function (g) {
        if (g.id || g.other) out.push('', groupTitle(g, sec, tr));
        g.items.forEach(function (l, i) {
          out.push(sec === 'ing' ? '- ' + ingredientText(l, 1, dec) : (i + 1) + '. ' + l.t);
        });
      });
      out.push('');
    });
    return out.join('\n').trim();
  }

  /* ---------------- Lesevisningen (DOM) ----------------
     ÉN byggefunksjon for oppskriften slik den LESES — i appen og på den
     offentlige lenken, så de to aldri kan vise den forskjellig. Nodene bygges
     én og én med `textContent`; innhold blir aldri markup. Bare ikonene (som
     er appens egne SVG-strenger, ikke innhold) settes som HTML.

       o.tr          ordboken (i18n.js)
       o.icons       ikonene (icons.js): servings, minus, plus
       o.dec         desimaltegnet
       o.chosen      valgt antall porsjoner — lokalt, LAGRES ALDRI
       o.onServings  kalles med nytt antall når brukeren endrer det

     Porsjonsvelgeren finnes bare når oppskriften har et antall porsjoner å
     regne fra. Mengdene skaleres med `chosen / serv`; en mengde som ikke er et
     tall («en klype») står urørt. */
  function renderReader(root, doc, o) {
    var d = root.ownerDocument;
    var tr = o.tr;
    var dec = o.dec || ',';
    function el(tag, cls, text) {
      var e = d.createElement(tag);
      if (cls) e.className = cls;
      if (text != null) e.textContent = text;
      return e;
    }
    function btn(cls, icon, label, fn, disabled) {
      var b = el('button', cls);
      b.type = 'button';
      if (icon) b.innerHTML = icon;
      if (label) { b.setAttribute('aria-label', label); b.title = label; }
      b.disabled = !!disabled;
      b.addEventListener('click', fn);
      return b;
    }
    doc = doc || emptyRecipe();
    root.textContent = '';
    if (doc.desc) root.appendChild(el('p', 'recipe-desc', doc.desc));
    var base = num(doc.serv);
    var chosen = base ? (num(o.chosen) || base) : null;
    var factor = scaleFactor(base, chosen);
    if (base) {
      var min = Math.min(1, base);
      var set = function (v) { o.onServings(Math.round(Math.max(min, v) * 100) / 100); };
      var bar = el('div', 'recipe-serv');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', tr('recipes.servingsLabel'));
      var ic = el('span', 'recipe-serv-icon');
      ic.setAttribute('aria-hidden', 'true');
      ic.innerHTML = o.icons.servings;
      var val = el('output', 'recipe-serv-value', servingsText(chosen, tr, dec));
      val.setAttribute('aria-live', 'polite');
      bar.appendChild(ic);
      bar.appendChild(btn('recipe-serv-btn recipe-serv-less', o.icons.minus, tr('recipes.servingsLess'),
        function () { set(chosen - 1); }, chosen - 1 < min - 1e-9));
      bar.appendChild(val);
      bar.appendChild(btn('recipe-serv-btn recipe-serv-more', o.icons.plus, tr('recipes.servingsMore'),
        function () { set(chosen + 1); }, chosen >= 999));
      if (Math.abs(chosen - base) > 1e-9) {
        var reset = btn('btn btn-ghost btn-small recipe-serv-reset', null, null, function () { set(base); });
        reset.textContent = tr('recipes.servingsReset', { n: servingsText(base, tr, dec) });
        bar.appendChild(reset);
      }
      root.appendChild(bar);
    }
    SECTIONS.forEach(function (sec) {
      var L = LABELS[sec];
      var box = el('section', 'recipe-sec');
      box.setAttribute('data-sec', sec);
      box.appendChild(el('h2', 'recipe-sec-title', tr(L.title)));
      if (!lineCount(doc, sec) && !doc[sec].subs.length) box.appendChild(el('p', 'recipe-empty', tr(L.empty)));
      groups(doc, sec).forEach(function (g) {
        if (g.id || g.other) {
          box.appendChild(el('h3', 'recipe-sub-name' + (g.other ? ' recipe-other-name' : ''), groupTitle(g, sec, tr)));
        }
        if (!g.items.length) return;
        // Stegene nummereres på nytt i hver underinndeling: «1.» er første
        // steg i DEN delen, slik en kokebok skriver det.
        var list = el(sec === 'ing' ? 'ul' : 'ol', sec === 'ing' ? 'recipe-ing-list' : 'recipe-step-list');
        g.items.forEach(function (l) {
          var li = el('li');
          if (sec === 'ing') {
            var head = [formatAmount(l, factor, dec), l.u].filter(function (x) { return x; }).join(' ');
            if (head) li.appendChild(el('span', 'recipe-amt', head));
            if (head && l.t) li.appendChild(d.createTextNode(' '));
            if (l.t) li.appendChild(el('span', 'recipe-ing-name', l.t));
          } else {
            li.appendChild(el('span', 'recipe-step-text', l.t));
          }
          list.appendChild(li);
        });
        box.appendChild(list);
      });
      root.appendChild(box);
    });
  }

  var api = {
    DOC_V: DOC_V, SECTIONS: SECTIONS, MAX: MAX,
    newId: newId, emptyRecipe: emptyRecipe, sanitizeRecipe: sanitizeRecipe,
    parseAmount: parseAmount, parseIngredientLine: parseIngredientLine, isUnit: isUnit,
    formatNumber: formatNumber, formatAmount: formatAmount, amountInputText: amountInputText,
    ingredientText: ingredientText, scaleFactor: scaleFactor,
    aggregateIngredients: aggregateIngredients,
    addLine: addLine, updateLine: updateLine, removeLine: removeLine, moveLine: moveLine,
    isEmptyLine: isEmptyLine,
    addSub: addSub, renameSub: renameSub, moveSub: moveSub,
    stepLine: stepLine, stepSub: stepSub,
    dissolveSub: dissolveSub, deleteSub: deleteSub, restoreSub: restoreSub,
    findSub: findSub, locate: locate, groups: groups, lineCount: lineCount,
    mergeRecipe: mergeRecipe, mergeRecipeInfo: mergeRecipeInfo,
    recipeText: recipeText, LABELS: LABELS, servingsText: servingsText, renderReader: renderReader,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HUSKIS_RECIPE = api;
})(typeof window !== 'undefined' ? window : this);
