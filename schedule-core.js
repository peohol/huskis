/* ============================================================
   Huskis — schedule-core.js

   Tidsplanens rene logikk (docs/scheduling.md): tidsverdiene
   (`'YYYY-MM-DD'` eller `'YYYY-MM-DDTHH:MM'`, lokal veggtid), den ENE
   omregningen `timeMs`, bøttene som chipene og «Kommende hendelser» deler,
   og den harde fristinvarianten. Ingen DOM og ingen apptilstand — den SAMME
   koden kjører i appen (app.js) og i MCP-serveren (supabase/functions/mcp/,
   docs/mcp.md), så en agent kan ikke sette en frist appen ville avvist.

   `timeMs` regner i kjøremiljøets lokale tid. I appen er det brukerens; på
   serveren (UTC) er alle tidsverdier og «nå» regnet om til brukerens
   veggtid FØR de sammenlignes, slik at rekkefølgen blir den samme.

   Lastes som et klassisk skript før app.js og definerer
   `window.HUSKIS_SCHEDULE`; i node er den en CommonJS-modul.
   ============================================================ */
(function (root) {
  'use strict';

  const live = (o) => !o.trashed && !o._pendingDelete;

  function catOf(cardData, catId) {
    return catId ? cardData.items.find((x) => x.id === catId && x.isCat) || null : null;
  }

  function timeDatePart(v) { return v ? String(v).slice(0, 10) : null; }
  function timeClockPart(v) { v = String(v || ''); return v.length > 10 ? v.slice(11, 16) : null; }
  function localDateStr(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') +
      '-' + String(d.getDate()).padStart(2, '0');
  }
  function todayStr() { return localDateStr(new Date()); }
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const WEEK_MS = 7 * DAY_MS;
  /* «En måned» er 30 døgn à 24 timer, akkurat som uka er 7 — ikke en
     kalendermåned. Da er grensene de samme uansett hvilken måned man står i,
     og de kan regnes ut uten en kalender. */
  const MONTH_MS = 30 * DAY_MS;
  /* Tidsverdi → millisekunder i lokal veggtid, eller null når verdien er tom.
     `field` er 'start' eller 'due' og avgjør hvilken ende av døgnet en dato
     uten klokkeslett betyr (se blokken over). */
  function timeMs(v, field) {
    const d = timeDatePart(v);
    if (!d) return null;
    const p = d.split('-').map(Number);
    const clock = timeClockPart(v);
    if (clock) {
      const c = clock.split(':').map(Number);
      return new Date(p[0], p[1] - 1, p[2], c[0] || 0, c[1] || 0, 0, 0).getTime();
    }
    return field === 'due'
      ? new Date(p[0], p[1] - 1, p[2], 23, 59, 59, 999).getTime()
      : new Date(p[0], p[1] - 1, p[2], 0, 0, 0, 0).getTime();
  }

  /* BØTTENE — den ENE inndelingen av tid i appen. Både indikator-chipene under
     navnet og gruppene i «Kommende hendelser» (docs/kommende-hendelser.md)
     bruker disse, så en frist som står «innen en uke» der ikke kan være rød i
     lista. Grensene er UTTØMMENDE og møtes uten hull: nøyaktig 7 døgn havner i
     «innen en måned», nøyaktig 30 i «om mer enn en måned», nøyaktig nå i «innen
     en uke».

     Starten speiler IKKE fristen ved `now`: et tidspunkt som er nøyaktig nå HAR
     begynt, mens en frist som er nøyaktig nå ennå ikke er oversittet.

     Chipene er en GROVERE lesning av de samme bøttene, ikke en annen inndeling:
     de slår `month` og `far` sammen til én tone (`CHIP_TONE`). Board-et skal si
     «dette haster ikke», ikke skille to grader av det. */
  function dueBucket(at, now) {   // 'over' | 'soon' | 'month' | 'far'
    if (at < now) return 'over';
    if (at < now + WEEK_MS) return 'soon';
    return at < now + MONTH_MS ? 'month' : 'far';
  }
  function startBucket(at, now) { // 'started' | 'soon' | 'month' | 'far'
    if (at <= now) return 'started';
    if (at < now + WEEK_MS) return 'soon';
    return at < now + MONTH_MS ? 'month' : 'far';
  }

  // Hva styrer et elements tider når `lockTimes` er på? Listen (kort) har
  // forrang; ellers en kategori elementet ligger i som selv låser tidene. Null
  // → elementet har sine egne tider. Returnerer kort-/kategori-objektet.
  function timeController(item, card) {
    if (!item || item.isCat) return null;
    if (card && card.lockTimes) return card;
    const cat = item.cat ? catOf(card, item.cat) : null;
    if (cat && cat.lockTimes) return cat;
    return null;
  }

  /* ---------------- Den harde fristinvarianten ----------------
     Et barn kan ALDRI ha en senere frist enn en forelder som selv har frist.
     Har forelderen ingen frist, er barnet ubundet. Foreldrekjeden for frist:

       kategori                → listen
       kategorisert listepunkt → kategorien → listen
       ukategorisert listepunkt→ listen

     Taket er den TIDLIGSTE fristen i kjeden, ikke bare den nærmeste
     forelderens: da holder regelen transitivt også når mellomleddet
     (kategorien) ikke har frist i det hele tatt.

     Regelen håndheves i `setObjectTime()` — den ene setteren alle kodeveier
     går gjennom — og gjelder BEGGE retninger: et barn kan ikke settes forbi
     forelderen, og en forelder kan ikke flyttes foran et barns gyldige frist.

     ELDRE DATA som allerede bryter regelen migreres ikke og muteres ikke (se
     docs/scheduling.md): et brudd blokkerer ikke forelderen sin, det vises som
     en tydelig beskjed i tidseditoren, og enhver ny skriving på det objektet
     må lande innenfor taket — så bruddet kan ikke bekreftes på nytt.

     LÅSTE TIDER teller ikke: er elementets tider styrt av listen eller en
     kategori (`timeController`), er dets egen verdi inert — den kan verken
     redigeres eller skape en konflikt så lenge låsen står. Verdien valideres
     igjen den dagen låsen tas av og feltet blir redigerbart. */

  // Forfedrene et objekts tider måles mot, nærmeste først. Kjeden er den samme
  // for frist og start (og for dedupliseringen i hendelsesmotoren).
  function timeAncestors(card, obj) {
    if (!card || !obj || obj === card) return [];
    if (obj.isCat) return [card];
    const cat = obj.cat ? catOf(card, obj.cat) : null;
    return cat && live(cat) ? [cat, card] : [card];
  }
  // Taket for objektets egen frist: den tidligste fristen blant forfedrene.
  // Null → ingen forelder har frist, og barnet er fritt.
  function dueCeiling(card, obj) {
    let best = null;
    timeAncestors(card, obj).forEach((p) => {
      const ms = timeMs(p.due, 'due');
      if (ms == null) return;
      if (!best || ms < best.ms) best = { ms: ms, obj: p, kind: p.isCat ? 'category' : 'card' };
    });
    return best;
  }
  // Objektene som er bundet av dette objektets frist. Kategoriene først: er det
  // en kategori som stopper en listeendring, er DEN den meningsfulle beskjeden.
  // Elementer med låste tider hopper vi over — verdien deres er inert.
  function dueDescendants(card, obj) {
    if (!card || !obj) return [];
    const rows = (card.items || []).filter(live);
    if (obj === card) {
      return rows.filter((r) => r.isCat)
        .concat(rows.filter((r) => !r.isCat && !timeController(r, card)));
    }
    if (obj.isCat) return rows.filter((r) => !r.isCat && r.cat === obj.id && !timeController(r, card));
    return [];
  }
  /* Ville `next` (rå tidsverdi) brutt invarianten som frist på objektet?
     Returnerer null når verdien er lovlig, ellers
       { dir: 'parent', obj, kind }  — barnet ville havnet etter forelderen
       { dir: 'child',  obj, kind }  — forelderen ville havnet foran et barn
     `dir` er også nøkkelvalget i feilmeldingen. */
  function dueConflict(card, obj, next) {
    const t = timeMs(next, 'due');
    if (t == null) return null;   // å fjerne en frist kan aldri bryte regelen
    const ceil = dueCeiling(card, obj);
    if (ceil && t > ceil.ms) return { dir: 'parent', obj: ceil.obj, kind: ceil.kind };
    for (const ch of dueDescendants(card, obj)) {
      const c = timeMs(ch.due, 'due');
      if (c == null || c <= t) continue;
      // Et barn som ALLEREDE bryter regelen (eldre data) blokkerer ikke: det
      // ville låst forelderen fast for en feil den ikke har gjort.
      const chCeil = dueCeiling(card, ch);
      if (chCeil && c > chCeil.ms) continue;
      return { dir: 'child', obj: ch, kind: ch.isCat ? 'category' : 'item' };
    }
    return null;
  }
  /* Ble en DATO uten klokkeslett avvist bare fordi døgnet varer LENGER enn
     forelderens frist samme dag? Da kan et klokkeslett fortsatt redde verdien,
     og feltet skal ikke tilbakestilles — ellers ville det vært umulig å skrive
     dato først og klokkeslett etterpå, som er den normale rekkefølgen i et
     dato+tid-par. */
  function dueNeedsClock(card, obj, value) {
    if (!value || timeClockPart(value)) return false;
    const ceil = dueCeiling(card, obj);
    return !!ceil && timeDatePart(value) === localDateStr(new Date(ceil.ms));
  }
  /* Bryter objektets EGEN frist allerede invarianten (eldre data)? Returnerer
     forelderen som er brutt, eller null. Låste elementer har ingen aktiv egen
     verdi og kan derfor ikke være i konflikt. */
  function dueLegacyConflict(card, obj) {
    if (!obj || !obj.due) return null;
    if (!obj.isCat && obj !== card && timeController(obj, card)) return null;
    const ceil = dueCeiling(card, obj);
    return ceil && timeMs(obj.due, 'due') > ceil.ms ? ceil : null;
  }

  const api = {
    live, catOf, timeDatePart, timeClockPart, localDateStr, todayStr,
    HOUR_MS, DAY_MS, WEEK_MS, MONTH_MS, timeMs, dueBucket, startBucket,
    timeController, timeAncestors, dueCeiling, dueDescendants, dueConflict,
    dueNeedsClock, dueLegacyConflict,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HUSKIS_SCHEDULE = api;
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
