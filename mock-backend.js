/* ============================================================
   Huskis — hermetisk mock-backend (KUN for testing, ?mock=1)
   ------------------------------------------------------------
   Etterligner den delmengden av Supabase-klienten appen bruker
   (auth, from().insert/update/delete, rpc, channel), med en
   «database» delt mellom faner via localStorage. Realtime
   simuleres med `storage`-hendelser. Sesjonen er PER FANE
   (sessionStorage), så to faner = to innloggede brukere.

   Fidelitet: nok til å kjøre hele rolle-/delingsmodellen (invitasjon →
   aksept → rolle, medeierskap, capabilities, effektivt mappemedlemskap,
   låser, forlat/utkast, mappeflytting med reparenting og kryssdomene-
   kopiering) + server-side felt-LWW og get_my_doc-synligheten.
   IKKE en full RLS-implementasjon.
   ============================================================ */
(function () {
  'use strict';
  var DB_KEY = 'hk-mock-db';
  var PING_KEY = 'hk-mock-ping';

  // Kunstig «server»-forsinkelse (ms) på alle RPC-/tabell-kall: ?mock=1&lag=800.
  // Brukes i tester for å bevise at UI-et er umiddelbart og operasjonskøen
  // serialiserer riktig selv når operasjonene er trege. 0 (av) uten parameter.
  var LAG = (function () {
    var m = /[?&]lag=(\d+)/.exec(location.search);
    return m ? Math.min(parseInt(m[1], 10) || 0, 10000) : 0;
  })();
  /* Kunstig forsinkelse på AUTH-initialiseringen alene: ?mock=1&authlag=3000.
     Modellerer det ekte supabase-js gjør offline med et token nær utløp —
     `__loadSession()` fornyer tokenet FØR sesjonen leveres, og retry-løkka kan
     bruke opptil 30 000 ms (docs/mobilapp-plan.md, «Hvorfor flymodus er det
     harde tilfellet»). Derfor forsinkes BEGGE veiene sesjonen kommer ut:
     `getSession()` og den første `INITIAL_SESSION`. Brukes til å måle at
     readiness-punktet ikke ligger bak den ventingen. */
  var AUTH_LAG = (function () {
    var m = /[?&]authlag=(\d+)/.exec(location.search);
    return m ? Math.min(parseInt(m[1], 10) || 0, 30000) : 0;
  })();
  function afterAuthLag(fn) {
    if (!AUTH_LAG) return setTimeout(fn, 0);
    return setTimeout(fn, AUTH_LAG);
  }

  /* NETTBRUDD PÅ BESTILLING (`HK_MOCK.setOffline(true)`). Et brudd er ikke det
     samme som en feilmelding fra serveren: forespørselen når aldri fram, og
     `fetch` avviser løftet. Mocken gjør nøyaktig det, med den meldingen
     `isNetworkError()` i app.js kjenner igjen — så klienten går i
     frakoblet-modus på ekte, og ikke bare later som.
     Realtime dør med det samme: en kanal uten forbindelse leverer ingenting. */
  var OFFLINE = false;
  function setOffline(v) { OFFLINE = !!v; }
  /* SERVERFEIL PÅ BESTILLING (`HK_MOCK.failRpc(navn, kode, antall)`): de neste
     `antall` kallene til RPC-en svarer med en feil med PostgREST-/SQL-koden,
     som et utløpt token (`PGRST301`) eller et tidsavbrudd (`57014`). Forskjellen
     fra et nettbrudd er at serveren SVARTE. */
  var RPC_FAULTS = {};
  function failRpc(name, code, n, message) { RPC_FAULTS[name] = { code: code, n: n == null ? 1 : n, message: message }; }
  /* SVAR SOM HENGER (`HK_MOCK.holdRpc(navn)` … `releaseRpc(navn)`): det neste
     kallet til RPC-en UTFØRES som vanlig, men svaret leveres først når testen
     slipper det — slik en test kan bytte konto eller slå av noe mens svaret
     er underveis, og se at klienten ikke bruker et svar som ikke lenger gjelder. */
  var RPC_HOLDS = {};
  function holdRpc(name) {
    var slipp;
    var vent = new Promise(function (r) { slipp = r; });
    RPC_HOLDS[name] = { vent: vent, slipp: slipp, brukt: false };
  }
  function releaseRpc(name) { var h = RPC_HOLDS[name]; delete RPC_HOLDS[name]; if (h) h.slipp(); }
  function heldRpc(name) {
    var h = RPC_HOLDS[name];
    if (!h || h.brukt) return null;
    h.brukt = true;
    return h.vent;
  }

  // Utfør et «server»-kall: run() kjøres ETTER forsinkelsen (som om forespørselen
  // var underveis), og resultatet leveres asynkront. Kastede feil → { error }.
  function serverCall(run) {
    if (OFFLINE) {
      return new Promise(function (_, reject) {
        setTimeout(function () { reject(new TypeError('Failed to fetch')); }, LAG || 0);
      });
    }
    /* Handleren kan svare med et LØFTE (låsen i `transact` er asynkron). En
       avvisning derfra skal bli det samme `{ error }` som et synkront kast —
       ellers ville en autorisasjonsfeil plutselig kastet hos kalleren, mens
       den samme feilen uten lås ga et pent svar. */
    function attempt() {
      try {
        var r = run();
        return (r && typeof r.then === 'function')
          ? r.catch(function (e) { return { data: null, error: { message: e.message, code: e.code } }; })
          : r;
      } catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
    }
    if (!LAG) return Promise.resolve(attempt());
    return new Promise(function (resolve) {
      setTimeout(function () { resolve(attempt()); }, LAG);
    });
  }

  function loadDB() {
    var db = null;
    try {
      var raw = localStorage.getItem(DB_KEY);
      // Speilet som `saveDB` sammenligner mot, hentet fra det som FAKTISK står
      // i lagringen nå — en annen fane kan ha skrevet siden sist.
      lastDbJson = raw;
      if (raw) db = JSON.parse(raw);
    } catch (e) {}
    if (!db) {
      db = {
        profiles: [],
        universes: [], groups: [], cards: [], items: [],
        // Idéene (docs/ideer.md): kontoens egne rader, uten forelder i
        // hierarkiet — eierskapet er hele autorisasjonen.
        ideas: [],
        // Notatene (docs/notater-plan.md): kontoens egne rader, Prosjekt >
        // Mappe > Notat. Ingen deling, ingen roller — eierskapet er hele
        // autorisasjonen, som for idéene.
        note_projects: [], note_folders: [], notes: [], object_links: [],
        // Samskrivingsloggen for ett notat (docs/notater-plan.md): append-only,
        // én rad per Yjs-oppdatering. `mark` speiler serverens xid-teller.
        note_updates: [], note_mark: 1,
        // Notathistorikken (docs/notater-plan.md, «Historikk»): ett
        // øyeblikksbilde av tittelen og dokumentet per rad.
        note_versions: [],
        memberships: [], share_invites: [], tombstones: [],
        notifications: [], notification_prefs: [],
        push_subscriptions: [], push_deliveries: [],
        // Supabase Auth eier `auth.sessions`; mocken må ha noe å eie den MED,
        // ellers kan ikke fjern-utlogging testes i det hele tatt. Sidebordet
        // (`device_sessions`) er vårt eget, som i users-and-sharing.sql.
        auth_sessions: [], device_sessions: [],
        // Android-appens varselkanal: statusen som gjør «Enheter med varsler»
        // sann også for native (docs/varsler.md).
        native_notif_devices: [],
        // Påminnelsene (docs/varsler.md, «Påminnelser»): brukerens egne.
        reminders: [],
      };
    }
    // En seedet eller eldre mock-database har ikke idé-tabellen; klienten leser
    // den ved hver runde, så den må alltid finnes.
    if (!Array.isArray(db.ideas)) db.ideas = [];
    // Samme grunn: en seedet eller eldre database har ikke notattabellene.
    if (!Array.isArray(db.note_projects)) db.note_projects = [];
    if (!Array.isArray(db.note_folders)) db.note_folders = [];
    if (!Array.isArray(db.object_links)) db.object_links = [];
    if (!Array.isArray(db.notes)) db.notes = [];
    if (!Array.isArray(db.note_updates)) db.note_updates = [];
    if (!Array.isArray(db.note_versions)) db.note_versions = [];
    // De offentlige oppskriftslenkene (docs/oppskrifter.md).
    if (!Array.isArray(db.recipe_links)) db.recipe_links = [];
    // Favorittene (docs/favoritter.md): kontoens egne, én rad per objekt.
    if (!Array.isArray(db.favorites)) db.favorites = [];
    // Hele kokebokbiblioteket delt (docs/oppskrifter.md, «Hele biblioteket»).
    if (!Array.isArray(db.recipe_library_shares)) db.recipe_library_shares = [];
    if (typeof db.note_mark !== 'number') db.note_mark = 1;
    return migrateRoles(db);
  }
  // Speiler rolle-backfillen i users-and-sharing.sql: en database fra FØR
  // rolle-omleggingen har objekter uten roller (og kanskje medlemskap/
  // invitasjoner på listenivå). Vi utleder rollene av oppretteren én gang og
  // markerer det, så en senere fjernet rolle aldri kommer tilbake.
  function migrateRoles(db) {
    db.memberships = db.memberships || [];
    db.share_invites = db.share_invites || [];
    // Varseltabellene kom til etter at testene begynte å seede `hk-mock-db`;
    // en seedet database uten dem skal virke som en tom (som `add column if
    // not exists` i users-and-sharing.sql).
    db.notifications = db.notifications || [];
    db.notification_prefs = db.notification_prefs || [];
    db.push_subscriptions = db.push_subscriptions || [];
    db.push_deliveries = db.push_deliveries || [];
    db.auth_sessions = db.auth_sessions || [];
    db.device_sessions = db.device_sessions || [];
    db.native_notif_devices = db.native_notif_devices || [];
    db.reminders = db.reminders || [];
    /* Notatsidens rolle-backfill (speiler users-and-sharing.sql del 11). Kjøres
       uavhengig av listesidens markør: en seedet database kan ha notatrader og
       likevel være «backfilled» fra en tidligere runde. Kriteriet «ingen rader
       i det hele tatt» gjør den naturlig idempotent og hindrer at en bevisst
       fjernet rolle kommer tilbake. */
    (db.note_projects || []).forEach(function (p) {
      var finnes = db.memberships.some(function (m) { return m.note_project_id === p.id; });
      if (finnes) return;
      db.memberships.push({ id: newId('mem'), user_id: p.owner_id,
        universe_id: null, group_id: null,
        note_project_id: p.id, note_folder_id: null, note_id: null,
        role: 'owner', pos: p.pos || 0, created_at: Date.now() });
    });
    // Eldre seedede rader mangler notatkolonnene helt; null dem eksplisitt så
    // oppslagene («m.note_id === id») ikke sammenligner mot undefined.
    db.memberships.forEach(function (m) {
      if (m.note_project_id === undefined) m.note_project_id = null;
      if (m.note_folder_id === undefined) m.note_folder_id = null;
      if (m.note_id === undefined) m.note_id = null;
    });
    db.share_invites.forEach(function (s) {
      if (s.note_project_id === undefined) s.note_project_id = null;
      if (s.note_folder_id === undefined) s.note_folder_id = null;
      if (s.note_id === undefined) s.note_id = null;
    });
    if (db._rolesBackfilled) return db;
    db._rolesBackfilled = true;
    var has = function (uid, col, id) {
      return db.memberships.some(function (m) { return m.user_id === uid && m[col] === id; });
    };
    (db.universes || []).forEach(function (u) {
      var row = db.memberships.find(function (m) { return m.user_id === u.owner_id && m.universe_id === u.id; });
      if (row) row.role = 'owner';
      else db.memberships.push({ id: newId('mem'), user_id: u.owner_id, universe_id: u.id,
        group_id: null, role: 'owner', pos: u.pos || 0, created_at: Date.now() });
    });
    (db.groups || []).forEach(function (g) {
      var isUniOwner = db.memberships.some(function (m) {
        return m.user_id === g.owner_id && m.universe_id === g.universe_id && m.role === 'owner';
      });
      if (isUniOwner) return;
      var row = db.memberships.find(function (m) { return m.user_id === g.owner_id && m.group_id === g.id; });
      if (row) row.role = 'owner';
      else db.memberships.push({ id: newId('mem'), user_id: g.owner_id, group_id: g.id,
        universe_id: null, role: 'owner', pos: g.pos || 0, created_at: Date.now() });
    });
    // Eksisterende medlemskap uten rolle er vanlige medlemmer; dedupliser dem
    // som allerede har arvet tilgang via området.
    db.memberships.forEach(function (m) { if (!m.role) m.role = 'member'; });
    db.memberships = db.memberships.filter(function (m) {
      if (m.card_id) return false;                 // lister deles ikke lenger
      if (!m.group_id || m.role !== 'member') return true;
      var g = (db.groups || []).find(function (x) { return x.id === m.group_id; });
      return !(g && has(m.user_id, 'universe_id', g.universe_id));
    });
    db.share_invites = db.share_invites.filter(function (s) { return !s.card_id; });
    db.share_invites.forEach(function (s) { if (!s.role) s.role = 'member'; });
    return db;
  }
  /* Pinget er realtime: den andre fanen leser det som «noe skjedde i
     databasen». Da må det bare gå ut når noe FAKTISK skjedde. En ren LESING
     (`get_my_doc`, `note_crdt_load` …) ender også her, fordi rpc-veien alltid
     lagrer til slutt — og et ping på en lesing gjør to faner til en evig
     ping-pong: A leser, B våkner og leser, A våkner og leser … Ekte Postgres
     sender ingen WAL-hendelse for en select, og mocken skal ikke gjøre det
     heller. Derfor sammenlignes den serialiserte databasen med den forrige:
     er den lik, er dette en lesing, og ingen skal vekkes. */
  var lastDbJson = null;
  function saveDB(db) {
    var json = JSON.stringify(db);
    if (json === lastDbJson) return;
    lastDbJson = json;
    localStorage.setItem(DB_KEY, json);
    localStorage.setItem(PING_KEY, String(Math.random()) + ':' + (window.__pingc = (window.__pingc || 0) + 1));
  }
  /* EN «TRANSAKSJON» OVER DEN DELTE LAGRINGEN.

     To faner er to ekte prosesser mot den samme `localStorage`. En
     les–endre–skriv uten vern kan derfor miste en skriving: begge leser den
     samme teksten, begge skriver, og den siste vinner. Ekte Postgres gjør ikke
     det, og en mock som gjør det ville latt et flerbrukerscenario feile av
     harnisket i stedet for av koden — og feile flakete, som er verre.

     Vernet er en EKTE LÅS på tvers av faner (`navigator.locks`): hver
     les–endre–skriv holder låsen fra første lesing til siste skriving, så to
     faner aldri står i den samme runden. Det er nødvendig, ikke pynt —
     nettleseren speiler `localStorage` i hver fane og oppdaterer speilet
     asynkront, så en optimistisk sjekk kan lese en fersk verdi som fortsatt
     ser gammel ut. En måling av to faner som gjorde 200 les–endre–skriv hver:
     264 av 400 uten lås, 400 av 400 med.

     I tillegg sjekkes teksten en gang til rett før skrivingen — uten en eneste
     `await` imellom — for å fange den som skriver UTENOM låsen: en test som
     redigerer databasen direkte med `_loadDB`/`_saveDB` mens en runde er i
     lufta.

     Kaster handleren (en autorisasjonsfeil), skrives ingenting og feilen går
     videre uendret. */
  function transactNow(run) {
    for (var i = 0; i < 12; i++) {
      var før = localStorage.getItem(DB_KEY);
      var db = loadDB();
      var ut = run(db);
      sweepRecipeLinks(db);
      sweepFavorites(db);
      // Ingen `await` mellom sjekken og skrivingen: den optimistiske sjekken
      // fanger den som skrev UTENOM låsen — en test som redigerer databasen
      // direkte med `_loadDB`/`_saveDB` mens en runde er i lufta.
      if (localStorage.getItem(DB_KEY) === før) { saveDB(db); return ut; }
    }
    throw new Error('for mange samtidige skrivinger mot mock-databasen');
  }
  function transact(run) {
    if (navigator.locks && navigator.locks.request) {
      return navigator.locks.request(DB_KEY, function () { return transactNow(run); });
    }
    return transactNow(run);
  }

  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  function hash(str) {
    var h = 0; str = String(str);
    for (var i = 0; i < str.length; i++) h = (Math.imul(h, 31) + str.charCodeAt(i)) >>> 0;
    return h.toString(16);
  }
  function uidFor(email) { return 'u-' + hash('user:' + String(email).toLowerCase()); }
  function newId(pfx) { return (pfx || 'id') + '-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6); }
  // Objekt-id-er må være ekte UUID-er (som i Postgres) — brukes av move_group.
  function newUuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
    });
  }
  function legacyId(uid, old) { return 'imp-' + hash(uid + ':' + old); }

  function regNewer(aTs, aOrg, bTs, bOrg) {
    aTs = aTs || 0; bTs = bTs || 0;
    if (aTs !== bTs) return aTs > bTs;
    return String(aOrg || '') > String(bOrg || '');
  }

  /* ---------------- Sesjon (per fane) ----------------
     Som ekte Supabase har hver innlogging en ØKT med sin egen id
     (`session_id`-claimet i access-tokenet), og den lever i den delte
     «databasen» — ikke bare i fanen. Det er nettopp fordi den er delt at
     fjern-utlogging kan testes: én fane sletter øktraden, og den andre fanen
     oppdager det i sin neste synk-runde (docs/accounts.md). */
  var SESS_KEY = 'hk-mock-session';
  function getSess() {
    try { return JSON.parse(sessionStorage.getItem(SESS_KEY) || 'null'); } catch (e) { return null; }
  }
  function setSess(user) {
    if (user) sessionStorage.setItem(SESS_KEY, JSON.stringify(user));
    else sessionStorage.removeItem(SESS_KEY);
  }
  /* Øktens id for DENNE fanen. En seedet sesjon uten `session_id` (testene fra
     før øktlaget) får en når den først brukes, så gamle fiksturer virker.

     Raden opprettes KUN i det øyeblikket id-en er ny. En økt som er slettet —
     fjern-utlogget fra en annen fane — skal ikke våkne igjen av at fanen
     ringer serveren; det er nettopp den situasjonen appen må oppdage. */
  function sessionId(db, u) {
    if (!u || u.session_id) return u ? u.session_id : null;
    u.session_id = newUuid();
    setSess(u);
    if (db) {
      db.auth_sessions.push({
        id: u.session_id, user_id: u.id,
        created_at: Date.now(), refreshed_at: Date.now(),
        // Ekte auth.sessions har begge. De ligger her nettopp fordi de ALDRI
        // skal komme ut igjen gjennom list_my_devices().
        user_agent: String(navigator.userAgent || ''), ip: '203.0.113.1',
      });
    }
    return u.session_id;
  }
  function sessionAlive(db, u) {
    if (!u) return false;
    if (!u.session_id) return true;   // ukjent økt er ikke en tilbakekalt økt
    return db.auth_sessions.some(function (x) {
      return x.id === u.session_id && x.user_id === u.id;
    });
  }

  /* ---------------- Rolle- og tilgangsmodell (speiler users-and-sharing.sql) ----------------
     Deling finnes KUN på områder og mapper. Myndighet kommer fra MUTABLE
     ROLLER i `memberships` (role 'owner' | 'member'); `owner_id` på objektradene
     er ren oppretter-historikk uten rettigheter. Områdeeiere er dynamiske
     supereiere av alle mapper i området. */
  function findU(db, id) { return db.universes.find(function (x) { return x.id === id; }) || null; }
  function findG(db, id) { return db.groups.find(function (x) { return x.id === id; }) || null; }
  function findC(db, id) { return db.cards.find(function (x) { return x.id === id; }) || null; }
  function findI(db, id) { return db.items.find(function (x) { return x.id === id; }) || null; }

  function findNP(db, id) { return (db.note_projects || []).find(function (x) { return x.id === id; }) || null; }
  function findNF(db, id) { return (db.note_folders || []).find(function (x) { return x.id === id; }) || null; }
  function findN(db, id) { return (db.notes || []).find(function (x) { return x.id === id; }) || null; }

  function uniMembership(db, uid, id) {
    return db.memberships.find(function (m) { return m.user_id === uid && m.universe_id === id; }) || null;
  }
  function grpMembership(db, uid, id) {
    return db.memberships.find(function (m) { return m.user_id === uid && m.group_id === id; }) || null;
  }
  function universeRole(db, id, uid) { var m = uniMembership(db, uid, id); return m ? m.role : null; }
  function groupRole(db, id, uid) { var m = grpMembership(db, uid, id); return m ? m.role : null; }
  function groupUniverse(db, id) { var g = findG(db, id); return g ? g.universe_id : null; }
  function isUniverseOwner(db, id, uid) { return universeRole(db, id, uid) === 'owner'; }
  function isUniverseMember(db, id, uid) { return universeRole(db, id, uid) !== null; }
  function isGroupOwner(db, id, uid) {
    return groupRole(db, id, uid) === 'owner' || isUniverseOwner(db, groupUniverse(db, id), uid);
  }
  function isGroupMember(db, id, uid) {
    return groupRole(db, id, uid) !== null || isUniverseMember(db, groupUniverse(db, id), uid);
  }
  function universeOwnerCount(db, id) {
    return db.memberships.filter(function (m) { return m.universe_id === id && m.role === 'owner'; }).length;
  }
  // En gjenværende eier av området (aldri uid) — speiler
  // public.surviving_universe_owner(). Null = området står uten eier når
  // brukeren er borte, og skal slettes med kontoen (se delete_account).
  function survivingOwner(db, id, uid) {
    var m = db.memberships.filter(function (x) {
      return x.universe_id === id && x.role === 'owner' && x.user_id !== uid;
    }).sort(function (a, b) { return (a.created_at || 0) - (b.created_at || 0); })[0];
    return m ? m.user_id : null;
  }
  function universeOwnerSet(db, id) {
    return db.memberships.filter(function (m) { return m.universe_id === id && m.role === 'owner'; })
      .map(function (m) { return m.user_id; }).sort().join(',');
  }
  function universeMemberCount(db, id) {
    return db.memberships.filter(function (m) { return m.universe_id === id; }).length;
  }
  function groupMemberCount(db, id) {
    var seen = {};
    db.memberships.forEach(function (m) {
      if (m.universe_id && m.universe_id === groupUniverse(db, id)) seen[m.user_id] = 1;
      if (m.group_id === id) seen[m.user_id] = 1;
    });
    return Object.keys(seen).length;
  }

  /* ---- Notatsidens roller (speiler users-and-sharing.sql del 5) ----
     Bokhylle > Notatbok > Notat, samme rolletabell og samme to roller. Arven
     går NEDOVER; en rolle på et notat gir ingenting oppover. */
  function noteProjectRole(db, id, uid) {
    var m = db.memberships.find(function (x) { return x.user_id === uid && x.note_project_id === id; });
    return m ? m.role : null;
  }
  function noteFolderRole(db, id, uid) {
    var m = db.memberships.find(function (x) { return x.user_id === uid && x.note_folder_id === id; });
    return m ? m.role : null;
  }
  function noteRole(db, id, uid) {
    var m = db.memberships.find(function (x) { return x.user_id === uid && x.note_id === id; });
    return m ? m.role : null;
  }
  function noteFolderProject(db, id) { var f = findNF(db, id); return f ? f.project_id : null; }
  function noteProjectOf(db, id) { var n = findN(db, id); return n ? n.project_id : null; }
  // Notatets VIRKELIGE forelder-notatbok: bare når raden faktisk finnes. En
  // hengende peker leses som «fritt notat», som i databasen.
  function noteParentFolder(db, id) {
    var n = findN(db, id);
    return n && n.folder_id && findNF(db, n.folder_id) ? n.folder_id : null;
  }
  function isNoteProjectOwner(db, id, uid) { return noteProjectRole(db, id, uid) === 'owner'; }
  function isNoteProjectMember(db, id, uid) { return noteProjectRole(db, id, uid) !== null; }
  function isNoteFolderOwner(db, id, uid) {
    return noteFolderRole(db, id, uid) === 'owner'
      || isNoteProjectOwner(db, noteFolderProject(db, id), uid);
  }
  function isNoteFolderMember(db, id, uid) {
    return noteFolderRole(db, id, uid) !== null
      || isNoteProjectMember(db, noteFolderProject(db, id), uid);
  }
  function isNoteOwner(db, id, uid) {
    var f = noteParentFolder(db, id);
    return noteRole(db, id, uid) === 'owner'
      || (!!f && isNoteFolderOwner(db, f, uid))
      || isNoteProjectOwner(db, noteProjectOf(db, id), uid);
  }
  function isNoteMember(db, id, uid) {
    var f = noteParentFolder(db, id);
    return noteRole(db, id, uid) !== null
      || (!!f && isNoteFolderMember(db, f, uid))
      || isNoteProjectMember(db, noteProjectOf(db, id), uid);
  }
  // ARVET medlemskap = tilgang som kommer OVENFRA. Det er dét som skiller et
  // rent direkte medlem (som aldri kan slette for alle) fra et arvet.
  function noteFolderInheritedMember(db, id, uid) {
    return isNoteProjectMember(db, noteFolderProject(db, id), uid);
  }
  function noteInheritedMember(db, id, uid) {
    var f = noteParentFolder(db, id);
    return f ? isNoteFolderMember(db, f, uid) : isNoteProjectMember(db, noteProjectOf(db, id), uid);
  }
  function resourceNoteProject(db, type, id) {
    if (type === 'note_project') return id;
    if (type === 'note_folder') return noteFolderProject(db, id);
    if (type === 'note') return noteProjectOf(db, id);
    return null;
  }
  function noteProjectOwnerCount(db, id) {
    return db.memberships.filter(function (m) { return m.note_project_id === id && m.role === 'owner'; }).length;
  }
  function survivingNoteProjectOwner(db, id, uid) {
    var m = db.memberships.filter(function (x) {
      return x.note_project_id === id && x.role === 'owner' && x.user_id !== uid;
    }).sort(function (a, b) { return (a.created_at || 0) - (b.created_at || 0); })[0];
    return m ? m.user_id : null;
  }
  function noteProjectMemberCount(db, id) {
    return db.memberships.filter(function (m) { return m.note_project_id === id; }).length;
  }
  function noteFolderMemberCount(db, id) {
    var seen = {}, proj = noteFolderProject(db, id);
    db.memberships.forEach(function (m) {
      if (proj && m.note_project_id === proj) seen[m.user_id] = 1;
      if (m.note_folder_id === id) seen[m.user_id] = 1;
    });
    return Object.keys(seen).length;
  }
  function noteMemberCount(db, id) {
    var seen = {}, proj = noteProjectOf(db, id), fol = noteParentFolder(db, id);
    db.memberships.forEach(function (m) {
      if (proj && m.note_project_id === proj) seen[m.user_id] = 1;
      if (fol && m.note_folder_id === fol) seen[m.user_id] = 1;
      if (m.note_id === id) seen[m.user_id] = 1;
    });
    return Object.keys(seen).length;
  }
  function canReadNoteProject(db, id, uid) { return !!findNP(db, id) && isNoteProjectMember(db, id, uid); }
  function canReadNoteFolder(db, id, uid) { return !!findNF(db, id) && isNoteFolderMember(db, id, uid); }
  function canReadNote(db, id, uid) { return !!findN(db, id) && isNoteMember(db, id, uid); }

  // Området leses KUN av områdemedlemmer — en direkte mappemottaker skal
  // aldri se områdets navn eller medlemsliste.
  function canReadUniverse(db, id, uid) { return isUniverseMember(db, id, uid); }
  function canReadGroup(db, id, uid) { return !!findG(db, id) && isGroupMember(db, id, uid); }
  function canReadCard(db, id, uid) {
    var c = findC(db, id);
    return !!c && canReadGroup(db, c.group_id, uid);
  }
  function canReadAny(db, type, id, uid) {
    if (type === 'universe') return canReadUniverse(db, id, uid);
    if (type === 'group') return canReadGroup(db, id, uid);
    if (type === 'card') return canReadCard(db, id, uid);
    if (type === 'item') { var i = findI(db, id); return !!i && canReadCard(db, i.card_id, uid); }
    if (type === 'note_project') return canReadNoteProject(db, id, uid);
    if (type === 'note_folder') return canReadNoteFolder(db, id, uid);
    if (type === 'note') return canReadNote(db, id, uid);
    return false;
  }
  var NOTE_TYPES = { note_project: 1, note_folder: 1, note: 1 };
  var SHAREABLE_TYPES = { universe: 1, group: 1, note_project: 1, note_folder: 1, note: 1 };
  function resourceGroup(db, type, id) {
    if (type === 'group') return id;
    if (type === 'card') { var c = findC(db, id); return c ? c.group_id : null; }
    if (type === 'item') { var i = findI(db, id); var c2 = i && findC(db, i.card_id); return c2 ? c2.group_id : null; }
    return null;
  }
  function resourceUniverse(db, type, id) {
    if (type === 'universe') return id;
    return groupUniverse(db, resourceGroup(db, type, id));
  }
  // PRIVILEGERT = eier på nivået som styrer objektet. Privilegerte påvirkes
  // aldri av en lås for egen redigering.
  function isPrivileged(db, type, id, uid) {
    if (type === 'universe') return isUniverseOwner(db, id, uid);
    if (type === 'note_project') return isNoteProjectOwner(db, id, uid);
    if (type === 'note_folder') return isNoteFolderOwner(db, id, uid);
    if (type === 'note') return isNoteOwner(db, id, uid);
    var g = resourceGroup(db, type, id);
    return !!g && isGroupOwner(db, g, uid);
  }

  // Ordnet kjede nærmeste-først [liste?, mappe?, område?].
  function lockChain(db, type, id) {
    var vCard = null, vGroup = null, vUniverse = null, r, chain = [];
    // Notatsidens kjede: notat → notatbok → bokhylle. Et FRITT notat hopper
    // over notatboken, og en hengende peker teller ikke som forelder.
    if (NOTE_TYPES[type]) {
      var vNote = null, vFolder = null, vProject = null;
      if (type === 'note') { vNote = id; vFolder = noteParentFolder(db, id); vProject = noteProjectOf(db, id); }
      else if (type === 'note_folder') { vFolder = id; vProject = noteFolderProject(db, id); }
      else vProject = id;
      if (vNote) { r = findN(db, vNote); if (r) chain.push({ type: 'note', row: r }); }
      if (vFolder) { r = findNF(db, vFolder); if (r) chain.push({ type: 'note_folder', row: r }); }
      if (vProject) { r = findNP(db, vProject); if (r) chain.push({ type: 'note_project', row: r }); }
      return chain;
    }
    if (type === 'item') { r = findI(db, id); vCard = r ? r.card_id : null; }
    else if (type === 'card') vCard = id;
    else if (type === 'group') vGroup = id;
    else if (type === 'universe') vUniverse = id;
    if (vCard) { r = findC(db, vCard); vGroup = r ? r.group_id : null; }
    if (vGroup) { r = findG(db, vGroup); vUniverse = r ? r.universe_id : null; }
    if (vCard) { r = findC(db, vCard); if (r) chain.push({ type: 'card', row: r }); }
    if (vGroup) { r = findG(db, vGroup); if (r) chain.push({ type: 'group', row: r }); }
    if (vUniverse) { r = findU(db, vUniverse); if (r) chain.push({ type: 'universe', row: r }); }
    return chain;
  }
  function effectiveLockSource(db, type, id) {
    var chain = lockChain(db, type, id);
    for (var k = 0; k < chain.length; k++) {
      var n = chain[k].row;
      if (n.locked || n.unlocked) return { type: chain[k].type, id: n.id, isLocked: !!n.locked };
    }
    return null;
  }
  function isEffectivelyLocked(db, type, id) { var s = effectiveLockSource(db, type, id); return !!(s && s.isLocked); }
  function inheritedLockSource(db, type, id) {
    var pt = null, pid = null, r;
    if (type === 'card') { pt = 'group'; r = findC(db, id); pid = r ? r.group_id : null; }
    else if (type === 'group') { pt = 'universe'; r = findG(db, id); pid = r ? r.universe_id : null; }
    else if (type === 'item') { pt = 'card'; r = findI(db, id); pid = r ? r.card_id : null; }
    else if (type === 'note_folder') { pt = 'note_project'; pid = noteFolderProject(db, id); }
    else if (type === 'note') {
      pid = noteParentFolder(db, id);
      if (pid) pt = 'note_folder';
      else { pt = 'note_project'; pid = noteProjectOf(db, id); }
    } else return null;
    return pid ? effectiveLockSource(db, pt, pid) : null;
  }
  // Unntak fra en ARVET lås: områdeeiere alltid; er låsen satt på en MAPPE,
  // også en EKSPLISITT mappeeier der. Uten arvet lås er «unntak» bare en
  // overflødig flaggverdi som objektets lås-eier kan rydde bort.
  function canManageLockException(db, type, id, uid) {
    var s = inheritedLockSource(db, type, id);
    if (NOTE_TYPES[type]) {
      if (isNoteProjectOwner(db, resourceNoteProject(db, type, id), uid)) return true;
      if (s && s.isLocked && s.type === 'note_folder') return noteFolderRole(db, s.id, uid) === 'owner';
      if (!(s && s.isLocked)) return isPrivileged(db, type, id, uid);
      return false;
    }
    if (isUniverseOwner(db, resourceUniverse(db, type, id), uid)) return true;
    if (s && s.isLocked && s.type === 'group') return groupRole(db, s.id, uid) === 'owner';
    if (!(s && s.isLocked)) return isPrivileged(db, type, id, uid);
    return false;
  }

  // Invitasjonspolicy (tretilstand med dynamisk arv) — kun område og mappe.
  function effectiveInviteSource(db, type, id) {
    var chain = [], r;
    if (NOTE_TYPES[type]) {
      lockChain(db, type, id).forEach(function (c) { chain.push(c); });
      for (var j = 0; j < chain.length; j++) {
        var p2 = chain[j].row.invite_policy;
        if (p2 === 'allow' || p2 === 'deny') return { type: chain[j].type, id: chain[j].row.id, pol: p2 };
      }
      return null;
    }
    if (type === 'group') {
      r = findG(db, id); if (r) chain.push({ type: 'group', row: r });
      var u = r && findU(db, r.universe_id); if (u) chain.push({ type: 'universe', row: u });
    } else if (type === 'universe') {
      r = findU(db, id); if (r) chain.push({ type: 'universe', row: r });
    }
    for (var k = 0; k < chain.length; k++) {
      var pol = chain[k].row.invite_policy;
      if (pol === 'allow' || pol === 'deny') return { type: chain[k].type, id: chain[k].row.id, pol: pol };
    }
    return null;
  }
  function effectiveInvitePolicy(db, type, id) {
    var s = effectiveInviteSource(db, type, id); return s ? s.pol === 'allow' : true;
  }
  function inheritedInviteSource(db, type, id) {
    if (type === 'note_folder') {
      var pr = noteFolderProject(db, id);
      return pr ? effectiveInviteSource(db, 'note_project', pr) : null;
    }
    if (type === 'note') {
      var fo = noteParentFolder(db, id);
      if (fo) return effectiveInviteSource(db, 'note_folder', fo);
      var pr2 = noteProjectOf(db, id);
      return pr2 ? effectiveInviteSource(db, 'note_project', pr2) : null;
    }
    if (type !== 'group') return null;
    var g = findG(db, id);
    return g ? effectiveInviteSource(db, 'universe', g.universe_id) : null;
  }

  /* ---- Capabilities ---- */
  function canEditContent(db, type, id, uid) {
    return canReadAny(db, type, id, uid) &&
      (isPrivileged(db, type, id, uid) || !isEffectivelyLocked(db, type, id));
  }
  function canCreateChild(db, type, id, uid) { return canEditContent(db, type, id, uid); }
  // Å opprette et NOTAT spør forelderen: notatboken hvis det skal ligge i én
  // (og den finnes), ellers bokhyllen.
  function canCreateNote(db, projectId, folderId, uid) {
    if (folderId && findNF(db, folderId)) return canCreateChild(db, 'note_folder', folderId, uid);
    return canCreateChild(db, 'note_project', projectId, uid);
  }
  // Posisjonen tilhører FORELDERENS organisering. Områdets toppnivåposisjon
  // er PERSONLIG (memberships.pos) og krever bare medlemskap.
  function canReorderInParent(db, type, id, uid) {
    var r;
    if (type === 'universe') return isUniverseMember(db, id, uid);
    if (type === 'group') { r = findG(db, id); return !!r && canEditContent(db, 'universe', r.universe_id, uid); }
    if (type === 'card') { r = findC(db, id); return !!r && canEditContent(db, 'group', r.group_id, uid); }
    if (type === 'item') { r = findI(db, id); return !!r && canEditContent(db, 'card', r.card_id, uid); }
    // Bokhyllens toppnivåposisjon er PERSONLIG, som områdets.
    if (type === 'note_project') return isNoteProjectMember(db, id, uid);
    if (type === 'note_folder') return canEditContent(db, 'note_project', noteFolderProject(db, id), uid);
    if (type === 'note') return canCreateNote(db, noteProjectOf(db, id), noteParentFolder(db, id), uid);
    return false;
  }
  function canDeleteObject(db, type, id, uid) {
    if (type === 'universe') return isUniverseOwner(db, id, uid);
    if (type === 'group') {
      return isGroupOwner(db, id, uid) ||
        (isUniverseMember(db, groupUniverse(db, id), uid) && !isEffectivelyLocked(db, 'group', id));
    }
    // Notatsiden, samme trapp: et rent DIREKTE medlem kan aldri slette for alle.
    if (type === 'note_project') return isNoteProjectOwner(db, id, uid);
    if (type === 'note_folder') {
      return isNoteFolderOwner(db, id, uid) ||
        (noteFolderInheritedMember(db, id, uid) && !isEffectivelyLocked(db, 'note_folder', id));
    }
    if (type === 'note') {
      return isNoteOwner(db, id, uid) ||
        (noteInheritedMember(db, id, uid) && !isEffectivelyLocked(db, 'note', id));
    }
    return isPrivileged(db, type, id, uid) ||
      (canReadAny(db, type, id, uid) && !isEffectivelyLocked(db, type, id));
  }
  function canLeave(db, type, id, uid) {
    if (type === 'universe') {
      var r = universeRole(db, id, uid);
      return r !== null && (r !== 'owner' || universeOwnerCount(db, id) > 1);
    }
    // En direkte mapperolle gir bare forlat-rett når den er ENESTE vei inn:
    // med en områderolle i tillegg forlater man i området (se can_leave).
    if (type === 'group') {
      return groupRole(db, id, uid) !== null &&
        universeRole(db, groupUniverse(db, id), uid) === null;
    }
    if (type === 'note_project') {
      var rp = noteProjectRole(db, id, uid);
      return rp !== null && (rp !== 'owner' || noteProjectOwnerCount(db, id) > 1);
    }
    if (type === 'note_folder') {
      return noteFolderRole(db, id, uid) !== null &&
        noteProjectRole(db, noteFolderProject(db, id), uid) === null;
    }
    if (type === 'note') {
      var fo = noteParentFolder(db, id);
      return noteRole(db, id, uid) !== null &&
        (!fo || noteFolderRole(db, fo, uid) === null) &&
        noteProjectRole(db, noteProjectOf(db, id), uid) === null;
    }
    return false;
  }
  function canManageMembers(db, type, id, uid) {
    if (type === 'universe') return isUniverseOwner(db, id, uid);
    if (type === 'group') return isGroupOwner(db, id, uid);
    if (type === 'note_project') return isNoteProjectOwner(db, id, uid);
    if (type === 'note_folder') return isNoteFolderOwner(db, id, uid);
    if (type === 'note') return isNoteOwner(db, id, uid);
    return false;
  }
  function canInviteTo(db, type, id, uid) {
    return canManageMembers(db, type, id, uid) ||
      (canReadAny(db, type, id, uid) && !!SHAREABLE_TYPES[type] &&
       effectiveInvitePolicy(db, type, id));
  }
  function canInviteOwner(db, type, id, uid) { return canManageMembers(db, type, id, uid); }
  function canManageLock(db, type, id, uid) { return isPrivileged(db, type, id, uid); }
  function canManageInvitePolicy(db, type, id, uid) {
    var s = inheritedInviteSource(db, type, id);
    if (s && s.pol === 'deny') {
      return NOTE_TYPES[type]
        ? isNoteProjectOwner(db, resourceNoteProject(db, type, id), uid)
        : isUniverseOwner(db, resourceUniverse(db, type, id), uid);
    }
    return canManageMembers(db, type, id, uid);
  }
  function canMoveGroup(db, id, uid) { return canDeleteObject(db, 'group', id, uid); }
  function canMoveNoteObject(db, type, id, uid) {
    return (type === 'note_folder' || type === 'note') && canDeleteObject(db, type, id, uid);
  }
  function directRole(db, type, id, uid) {
    if (type === 'universe') return universeRole(db, id, uid);
    if (type === 'group') return groupRole(db, id, uid);
    if (type === 'note_project') return noteProjectRole(db, id, uid);
    if (type === 'note_folder') return noteFolderRole(db, id, uid);
    if (type === 'note') return noteRole(db, id, uid);
    return null;
  }
  function ownerCountOf(db, type, id) {
    if (type === 'universe') return universeOwnerCount(db, id);
    if (type === 'note_project') return noteProjectOwnerCount(db, id);
    var key = type === 'group' ? 'group_id' : type === 'note_folder' ? 'note_folder_id' : 'note_id';
    return db.memberships.filter(function (m) { return m[key] === id && m.role === 'owner'; }).length;
  }
  function memberCountOf(db, type, id) {
    if (type === 'universe') return universeMemberCount(db, id);
    if (type === 'group') return groupMemberCount(db, id);
    if (type === 'note_project') return noteProjectMemberCount(db, id);
    if (type === 'note_folder') return noteFolderMemberCount(db, id);
    return noteMemberCount(db, id);
  }
  // Kolonnen medlemskapsraden bruker for hver delbar type.
  var MEMBER_COL = {
    universe: 'universe_id', group: 'group_id',
    note_project: 'note_project_id', note_folder: 'note_folder_id', note: 'note_id',
  };
  // Typene som HAR lås/unntak, og raden låsen står på.
  var LOCKABLE = { universe: 1, group: 1, card: 1, note_project: 1, note_folder: 1, note: 1 };
  // Nivået tilgangen kommer FRA, i bestemt form (som public.parent_word).
  function parentWord(type) {
    if (type === 'group') return 'området';
    if (type === 'note_folder') return 'bokhyllen';
    if (type === 'note') return 'notatboken eller bokhyllen';
    return 'nivået over';
  }
  // Objektet siste-eier-invarianten gjelder for, i bestemt form — samme ordlyd
  // som `memberships_before_update`/`_before_delete` gir.
  function topWord(type) { return type === 'note_project' ? 'bokhyllen' : 'området'; }
  function lockRow(db, type, id) {
    if (type === 'universe') return findU(db, id);
    if (type === 'group') return findG(db, id);
    if (type === 'card') return findC(db, id);
    if (type === 'note_project') return findNP(db, id);
    if (type === 'note_folder') return findNF(db, id);
    return findN(db, id);
  }

  function universeCaps(db, id, uid) {
    return {
      read: canReadUniverse(db, id, uid),
      editContent: canEditContent(db, 'universe', id, uid),
      createGroup: canCreateChild(db, 'universe', id, uid),
      reorderGroups: canEditContent(db, 'universe', id, uid),
      manageSettings: canManageMembers(db, 'universe', id, uid),
      delete: canDeleteObject(db, 'universe', id, uid),
      leave: canLeave(db, 'universe', id, uid),
      invite: canInviteTo(db, 'universe', id, uid),
      inviteOwner: canInviteOwner(db, 'universe', id, uid),
      manageMembers: canManageMembers(db, 'universe', id, uid),
      manageOwners: canManageMembers(db, 'universe', id, uid),
      manageLock: canManageLock(db, 'universe', id, uid),
      lockException: canManageLockException(db, 'universe', id, uid),
      managePolicy: canManageInvitePolicy(db, 'universe', id, uid),
      locked: isEffectivelyLocked(db, 'universe', id),
    };
  }
  function groupCaps(db, id, uid) {
    return {
      read: canReadGroup(db, id, uid),
      editContent: canEditContent(db, 'group', id, uid),
      createList: canCreateChild(db, 'group', id, uid),
      reorderInParent: canReorderInParent(db, 'group', id, uid),
      manageSettings: canManageMembers(db, 'group', id, uid),
      delete: canDeleteObject(db, 'group', id, uid),
      move: canMoveGroup(db, id, uid),
      leave: canLeave(db, 'group', id, uid),
      invite: canInviteTo(db, 'group', id, uid),
      inviteOwner: canInviteOwner(db, 'group', id, uid),
      manageMembers: canManageMembers(db, 'group', id, uid),
      manageOwners: canManageMembers(db, 'group', id, uid),
      manageLock: canManageLock(db, 'group', id, uid),
      lockException: canManageLockException(db, 'group', id, uid),
      managePolicy: canManageInvitePolicy(db, 'group', id, uid),
      locked: isEffectivelyLocked(db, 'group', id),
    };
  }

  function noteProjectCaps(db, id, uid) {
    return {
      read: canReadNoteProject(db, id, uid),
      editContent: canEditContent(db, 'note_project', id, uid),
      createChild: canCreateChild(db, 'note_project', id, uid),
      reorderInParent: canReorderInParent(db, 'note_project', id, uid),
      manageSettings: canManageMembers(db, 'note_project', id, uid),
      delete: canDeleteObject(db, 'note_project', id, uid),
      leave: canLeave(db, 'note_project', id, uid),
      invite: canInviteTo(db, 'note_project', id, uid),
      inviteOwner: canInviteOwner(db, 'note_project', id, uid),
      manageMembers: canManageMembers(db, 'note_project', id, uid),
      manageOwners: canManageMembers(db, 'note_project', id, uid),
      manageLock: canManageLock(db, 'note_project', id, uid),
      lockException: canManageLockException(db, 'note_project', id, uid),
      managePolicy: canManageInvitePolicy(db, 'note_project', id, uid),
      locked: isEffectivelyLocked(db, 'note_project', id),
    };
  }
  function noteFolderCaps(db, id, uid) {
    return {
      read: canReadNoteFolder(db, id, uid),
      editContent: canEditContent(db, 'note_folder', id, uid),
      createChild: canCreateChild(db, 'note_folder', id, uid),
      reorderInParent: canReorderInParent(db, 'note_folder', id, uid),
      manageSettings: canManageMembers(db, 'note_folder', id, uid),
      delete: canDeleteObject(db, 'note_folder', id, uid),
      move: canMoveNoteObject(db, 'note_folder', id, uid),
      leave: canLeave(db, 'note_folder', id, uid),
      invite: canInviteTo(db, 'note_folder', id, uid),
      inviteOwner: canInviteOwner(db, 'note_folder', id, uid),
      manageMembers: canManageMembers(db, 'note_folder', id, uid),
      manageOwners: canManageMembers(db, 'note_folder', id, uid),
      manageLock: canManageLock(db, 'note_folder', id, uid),
      lockException: canManageLockException(db, 'note_folder', id, uid),
      managePolicy: canManageInvitePolicy(db, 'note_folder', id, uid),
      locked: isEffectivelyLocked(db, 'note_folder', id),
    };
  }
  function noteCaps(db, id, uid) {
    return {
      read: canReadNote(db, id, uid),
      editContent: canEditContent(db, 'note', id, uid),
      reorderInParent: canReorderInParent(db, 'note', id, uid),
      manageSettings: canManageMembers(db, 'note', id, uid),
      delete: canDeleteObject(db, 'note', id, uid),
      move: canMoveNoteObject(db, 'note', id, uid),
      leave: canLeave(db, 'note', id, uid),
      invite: canInviteTo(db, 'note', id, uid),
      inviteOwner: canInviteOwner(db, 'note', id, uid),
      manageMembers: canManageMembers(db, 'note', id, uid),
      manageOwners: canManageMembers(db, 'note', id, uid),
      manageLock: canManageLock(db, 'note', id, uid),
      lockException: canManageLockException(db, 'note', id, uid),
      managePolicy: canManageInvitePolicy(db, 'note', id, uid),
      locked: isEffectivelyLocked(db, 'note', id),
    };
  }
  function capsOf(db, type, id, uid) {
    if (type === 'universe') return universeCaps(db, id, uid);
    if (type === 'group') return groupCaps(db, id, uid);
    if (type === 'note_project') return noteProjectCaps(db, id, uid);
    if (type === 'note_folder') return noteFolderCaps(db, id, uid);
    return noteCaps(db, id, uid);
  }

  // Hvilket objekt en invitasjonsrad peker på — type, id og navn, ett sted.
  function inviteType(s) {
    if (s.universe_id) return 'universe';
    if (s.group_id) return 'group';
    if (s.note_project_id) return 'note_project';
    if (s.note_folder_id) return 'note_folder';
    return 'note';
  }
  function inviteTarget(s) {
    return s.universe_id || s.group_id || s.note_project_id || s.note_folder_id || s.note_id;
  }
  function inviteName(db, s) {
    if (s.universe_id) return (findU(db, s.universe_id) || {}).name;
    if (s.group_id) return (findG(db, s.group_id) || {}).name;
    if (s.note_project_id) return (findNP(db, s.note_project_id) || {}).name;
    if (s.note_folder_id) return (findNF(db, s.note_folder_id) || {}).name;
    return (findN(db, s.note_id) || {}).title;
  }

  function emailOf(db, uid) {
    var p = db.profiles.find(function (x) { return x.id === uid; });
    return p ? p.email : null;
  }
  function nameOf(db, uid) {
    var p = db.profiles.find(function (x) { return x.id === uid; });
    return p ? (p.display_name || null) : null;
  }

  /* ---- Opprydding ved forlat/utkast (purge_*_access i SQL) ---- */
  function purgeUniverseAccess(db, uniId, userId) {
    var groupIds = db.groups.filter(function (g) { return g.universe_id === uniId; })
      .map(function (g) { return g.id; });
    db.memberships = db.memberships.filter(function (m) {
      if (m.user_id !== userId) return true;
      if (m.universe_id === uniId) return false;
      return groupIds.indexOf(m.group_id) === -1;
    });
    var em = emailOf(db, userId);
    db.share_invites.forEach(function (s) {
      if (s.status !== 'pending') return;
      var mine = s.invitee_id === userId || (em && String(s.invitee_email).toLowerCase() === em);
      if (!mine) return;
      if (s.universe_id === uniId || groupIds.indexOf(s.group_id) > -1) s.status = 'revoked';
    });
    var cardIds = db.cards.filter(function (c) { return groupIds.indexOf(c.group_id) > -1; })
      .map(function (c) { return c.id; });
    db.cards.forEach(function (c) {
      if (c.responsible === userId && groupIds.indexOf(c.group_id) > -1) { c.responsible = null; c.ts = Date.now(); c.org = 'server'; }
    });
    db.items.forEach(function (i) {
      if (i.responsible === userId && cardIds.indexOf(i.card_id) > -1) { i.responsible = null; i.ts = Date.now(); i.org = 'server'; }
    });
  }
  /* Notatsidens tre purge-veier (speiler purge_note_*_access i SQL-en):
     tilgangen fjernes NEDOVER, så ingen skjult rolle blir stående igjen. */
  function purgeNoteProjectAccess(db, pid, userId) {
    var folderIds = (db.note_folders || []).filter(function (f) { return f.project_id === pid; })
      .map(function (f) { return f.id; });
    var noteIds = (db.notes || []).filter(function (n) { return n.project_id === pid; })
      .map(function (n) { return n.id; });
    db.memberships = db.memberships.filter(function (m) {
      if (m.user_id !== userId) return true;
      if (m.note_project_id === pid) return false;
      if (m.note_folder_id && folderIds.indexOf(m.note_folder_id) > -1) return false;
      return !(m.note_id && noteIds.indexOf(m.note_id) > -1);
    });
    var em = emailOf(db, userId);
    db.share_invites.forEach(function (s) {
      if (s.status !== 'pending') return;
      var mine = s.invitee_id === userId || (em && String(s.invitee_email).toLowerCase() === em);
      if (!mine) return;
      if (s.note_project_id === pid
          || (s.note_folder_id && folderIds.indexOf(s.note_folder_id) > -1)
          || (s.note_id && noteIds.indexOf(s.note_id) > -1)) s.status = 'revoked';
    });
  }
  function purgeNoteFolderAccess(db, fid, userId) {
    var noteIds = (db.notes || []).filter(function (n) { return n.folder_id === fid; })
      .map(function (n) { return n.id; });
    db.memberships = db.memberships.filter(function (m) {
      if (m.user_id !== userId) return true;
      if (m.note_folder_id === fid) return false;
      return !(m.note_id && noteIds.indexOf(m.note_id) > -1);
    });
    var em = emailOf(db, userId);
    db.share_invites.forEach(function (s) {
      if (s.status !== 'pending') return;
      var mine = s.invitee_id === userId || (em && String(s.invitee_email).toLowerCase() === em);
      if (!mine) return;
      if (s.note_folder_id === fid || (s.note_id && noteIds.indexOf(s.note_id) > -1)) s.status = 'revoked';
    });
  }
  function purgeNoteAccess(db, nid, userId) {
    db.memberships = db.memberships.filter(function (m) {
      return !(m.user_id === userId && m.note_id === nid);
    });
    var em = emailOf(db, userId);
    db.share_invites.forEach(function (s) {
      if (s.status === 'pending' && s.note_id === nid &&
          (s.invitee_id === userId || (em && String(s.invitee_email).toLowerCase() === em))) s.status = 'revoked';
    });
  }
  function purgeAccess(db, type, id, userId) {
    if (type === 'universe') return purgeUniverseAccess(db, id, userId);
    if (type === 'group') return purgeGroupAccess(db, id, userId);
    if (type === 'note_project') return purgeNoteProjectAccess(db, id, userId);
    if (type === 'note_folder') return purgeNoteFolderAccess(db, id, userId);
    return purgeNoteAccess(db, id, userId);
  }

  function purgeGroupAccess(db, gid, userId) {
    db.memberships = db.memberships.filter(function (m) {
      return !(m.user_id === userId && m.group_id === gid);
    });
    var em = emailOf(db, userId);
    db.share_invites.forEach(function (s) {
      if (s.status === 'pending' && s.group_id === gid &&
          (s.invitee_id === userId || (em && String(s.invitee_email).toLowerCase() === em))) s.status = 'revoked';
    });
    if (isGroupMember(db, gid, userId)) return;
    var cardIds = db.cards.filter(function (c) { return c.group_id === gid; }).map(function (c) { return c.id; });
    db.cards.forEach(function (c) {
      if (c.responsible === userId && c.group_id === gid) { c.responsible = null; c.ts = Date.now(); c.org = 'server'; }
    });
    db.items.forEach(function (i) {
      if (i.responsible === userId && cardIds.indexOf(i.card_id) > -1) { i.responsible = null; i.ts = Date.now(); i.org = 'server'; }
    });
  }

  /* ---------------- Varsler (docs/varsler.md) ----------------
     Speiler notify_record()/notify_set_prefs() i users-and-sharing.sql:
     radene skrives KUN her (klienten har ingen insert-rett), identiteten er
     (user_id, key), og markøren går bare framover — aldri forbi «serverens»
     klokke. Taket er det samme som get_my_doc() leverer. */
  var NOTIF_KEEP = 200;
  /* Levetiden for en varselrad — speiler notify_max_age_ms() i SQL-en. Målt fra
     det SENESTE av `created_at` og `at`, altså fra da raden ble historikk: en
     planlagt rad ved horisontens ytterkant er allerede en måned gammel når den
     ringer, og en fersk rad om en gammel terskel er ikke gammel. En rad som
     ennå ikke har ringt (planen, «Utsett») har `at` foran nå og røres aldri. */
  var NOTIF_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
  function notifUtløpt(n, now) {
    return Math.max(n.at, n.created_at || 0) < now - NOTIF_MAX_AGE_MS;
  }
  var NOTIF_TYPES = { dueOver: 1, dueSoon: 1, startNow: 1, startSoon: 1,
                     remindAt: 1, remindDue: 1, remindStart: 1 };
  var NOTIF_OBJ_TYPES = { card: 1, category: 1, item: 1 };
  function notifPrefsRow(db, uid) {
    var row = db.notification_prefs.find(function (x) { return x.user_id === uid; });
    if (row) return row;
    row = { user_id: uid, due_over: true, due_soon: true, start_now: true, start_soon: true,
            cursor_at: 0, tz: null, tz_at: 0, updated_at: Date.now() };
    db.notification_prefs.push(row);
    return row;
  }
  function notifRecord(db, uid, rows, cursor) {
    var prefs = notifPrefsRow(db, uid);
    var now = Date.now();
    var lagt = 0;
    (rows || []).forEach(function (r) {
      if (!r || !r.key || r.at == null) return;
      if (!NOTIF_TYPES[r.type] || !NOTIF_OBJ_TYPES[r.obj_type]) return;
      // En påminnelse planlegges bare av serveren; fra klienten kommer den kun
      // som brukerens egen «Utsett»-kopi (som notify_record()).
      if (String(r.type).indexOf('remind') === 0 && !r.snoozed) return;
      var finnes = db.notifications.find(function (n) {
        return n.user_id === uid && n.key === r.key;
      });
      if (finnes) {
        /* Som serveren: en PLANLAGT rad (ennå ikke forfalt, ikke utsatt) skal
           bære et ferskt øyeblikksbilde av navn og sti — det er den teksten web
           push leverer når den forfaller. Historikk skrives aldri om. */
        if (finnes.at > now && !finnes.snoozed &&
            (finnes.name !== (r.name || '') || finnes.path !== (r.path || ''))) {
          finnes.name = r.name || '';
          finnes.path = r.path || '';
          lagt++;
        }
        return;
      }
      lagt++;
      db.notifications.push({
        id: newUuid(), user_id: uid, key: String(r.key), type: r.type,
        obj_type: r.obj_type, obj_id: r.obj_id || null,
        name: r.name || '', path: r.path || '', value: r.value == null ? null : r.value,
        at: r.at, snoozed: !!r.snoozed, created_at: now, read_at: null,
      });
    });
    prefs.cursor_at = Math.max(prefs.cursor_at || 0, Math.min(cursor || 0, now));
    prefs.updated_at = now;
    // LEVETIDEN først, som serveren: en rad som ble historikk for lenger siden
    // enn levetiden ryddes uansett hvor kort historikken er. Deretter taket.
    db.notifications = db.notifications.filter(function (n) {
      return n.user_id !== uid || !notifUtløpt(n, now);
    });
    var mine = db.notifications.filter(function (n) { return n.user_id === uid; })
      .sort(function (a, b) { return (b.created_at - a.created_at) || (a.id < b.id ? 1 : -1); });
    var doomed = {};
    mine.slice(NOTIF_KEEP).forEach(function (n) { doomed[n.id] = 1; });
    if (mine.length > NOTIF_KEEP) {
      db.notifications = db.notifications.filter(function (n) { return !doomed[n.id]; });
    }
    pushEnqueue(db, uid);
    return lagt;   // som serveren: hvor mange rader som FAKTISK ble lagt inn
  }

  /* ---------------- Påminnelser (docs/varsler.md, «Påminnelser») ----------------
     Speiler seksjon 8g i users-and-sharing.sql: reminder_upsert/_delete/
     _snooze/_list/_delivery_status, vurderingen (reminder_eval) og planen
     (reminder_plan). Ett avvik, og det er bevisst: mocken har ingen
     tidssonedatabase, så veggtid tolkes i NETTLESERENS sone — testene setter
     den med Playwrights `timezoneId`. Kjøreplanens tikk finnes ikke; planen
     legges i stedet på nytt ved hver get_my_doc(), som er mockens «minutt». */
  var REM_HORIZON_MS = 30 * 60 * 1000;
  var REM_MAX_PER_OBJECT = 20;
  var REM_TYPE = { at: 'remindAt', due: 'remindDue', start: 'remindStart' };
  var REM_TYPES = { remindAt: 1, remindDue: 1, remindStart: 1 };
  function remWall(v, field) {
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v || '');
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    var test = new Date(y, mo - 1, d);
    if (test.getFullYear() !== y || test.getMonth() !== mo - 1 || test.getDate() !== d) return null;
    if (m[4] != null) return [y, mo - 1, d, +m[4], +m[5], 0, 0];
    return field === 'due' ? [y, mo - 1, d, 23, 59, 59, 999] : [y, mo - 1, d, 0, 0, 0, 0];
  }
  function remInstant(anchor, v, offset, clock, snooze) {
    if (snooze != null) return snooze;
    var w = remWall(v, anchor === 'at' ? 'start' : anchor);
    if (!w) return null;
    if (anchor === 'at') return new Date(w[0], w[1], w[2], w[3], w[4]).getTime();
    var off = offset || 0, dager = Math.floor(off / 1440);
    if (clock) {
      var c = clock.split(':').map(Number);
      return new Date(w[0], w[1], w[2] - dager, c[0], c[1]).getTime();
    }
    if (off % 1440 === 0) return new Date(w[0], w[1], w[2] - dager, w[3], w[4], w[5], w[6]).getTime();
    return new Date(w[0], w[1], w[2], w[3], w[4], w[5], w[6]).getTime() - off * 60000;
  }
  function remObjReadable(db, type, id, uid) {
    if (type === 'card') return canReadCard(db, id, uid);
    var i = findI(db, id);
    if (!i || !!i.is_cat !== (type === 'category')) return false;
    return canReadCard(db, i.card_id, uid);
  }
  function remEval(db, r, now) {
    var out = { type: REM_TYPE[r.anchor], key: null, name: '', path: '', value: null, at: null, reason: null };
    var it = null, cat = null, c = null;
    if (r.obj_type === 'card') c = findC(db, r.obj_id);
    else {
      it = findI(db, r.obj_id);
      if (it && !!it.is_cat !== (r.obj_type === 'category')) it = null;
      if (it) {
        c = findC(db, it.card_id);
        cat = it.cat_id ? findI(db, it.cat_id) : null;
        if (cat && (!cat.is_cat || cat.card_id !== it.card_id)) cat = null;
      }
    }
    if (!c) { out.reason = 'missing'; return out; }
    if (!canReadCard(db, c.id, r.user_id)) { out.reason = 'no_access'; return out; }
    var g = findG(db, c.group_id), u = g && g.universe_id ? findU(db, g.universe_id) : null;
    out.name = (r.obj_type === 'card' ? c.title : it.text) || '';
    var sti = [];
    if (u && canReadUniverse(db, u.id, r.user_id)) sti.push(u.name || '');
    sti.push((g && g.name) || '');
    if (r.obj_type !== 'card') {
      sti.push(c.title || '');
      if (r.obj_type === 'item' && cat && !cat.trashed) sti.push(cat.text || '');
    }
    out.path = sti.join(' › ');
    var f = r.anchor === 'due' ? 'due_at' : 'start_at';
    var v;
    if (r.anchor === 'at') v = r.at_value;
    else if (r.obj_type === 'item' && c.lock_times) v = c[f];
    else if (r.obj_type === 'item' && cat && cat.lock_times) v = cat[f];
    else v = (r.obj_type === 'card' ? c : it)[f];
    out.value = v || null;
    out.at = remInstant(r.anchor, v, r.offset_min, r.clock, r.snooze_ms);
    out.key = out.type + '|' + r.obj_type + '|' + r.obj_id + '|' + (v || '') +
      '|r' + r.id + '.' + r.ts + (r.snooze_ms != null ? '.' + r.snooze_ms : '');
    var aktivt = function (x) { return !x.is_cat && !x.trashed && !x.done; };
    if (c.trashed || (g && g.trashed) || (u && u.trashed)) out.reason = 'inactive';
    else if (r.obj_type === 'item' && (it.trashed || it.done)) out.reason = 'inactive';
    else if (r.obj_type === 'category' && (it.trashed || !db.items.some(function (x) {
      return x.card_id === c.id && x.cat_id === it.id && aktivt(x);
    }))) out.reason = 'inactive';
    else if (r.obj_type === 'card' && !db.items.some(function (x) {
      return x.card_id === c.id && aktivt(x);
    })) out.reason = 'inactive';
    else if (out.at == null) out.reason = 'no_anchor';
    else if (out.at <= now) out.reason = 'past';
    return out;
  }
  function remJson(db, r, now) {
    var e = remEval(db, r, now);
    return {
      id: r.id, objType: r.obj_type, objId: r.obj_id, anchor: r.anchor, at: r.at_value,
      offsetMin: r.offset_min, clock: r.clock, snoozeMs: r.snooze_ms, tz: r.tz, ts: r.ts,
      name: e.reason === 'no_access' || e.reason === 'missing' ? null : e.name,
      anchorValue: e.value, nextAt: e.at, willFire: e.reason == null, reason: e.reason,
    };
  }
  // reminder_plan(): planlagte påminnelsesrader for utvalget gjøres sanne.
  function remPlan(db, uid, ids) {
    var now = Date.now();
    var want = {};
    var berørt = {};
    db.reminders.forEach(function (r) {
      if (r.deleted_at || (uid && r.user_id !== uid) || (ids && ids.indexOf(r.id) < 0)) return;
      var e = remEval(db, r, now);
      if (e.reason == null && e.at <= now + REM_HORIZON_MS) {
        want[r.user_id + '|' + e.key] = { r: r, e: e };
      }
    });
    db.notifications = db.notifications.filter(function (n) {
      if (!REM_TYPES[n.type] || !(n.at > now) || n.snoozed) return true;
      if (uid && n.user_id !== uid) return true;
      if (ids && !ids.some(function (x) { return n.key.indexOf('|r' + x + '.') > -1; })) return true;
      if (want[n.user_id + '|' + n.key]) return true;
      berørt[n.user_id] = 1;
      db.push_deliveries = db.push_deliveries.filter(function (d) { return d.notification_id !== n.id; });
      return false;
    });
    Object.keys(want).forEach(function (k) {
      var w = want[k];
      var finnes = db.notifications.find(function (n) {
        return n.user_id === w.r.user_id && n.key === w.e.key;
      });
      if (finnes) {
        if (finnes.at > now && !finnes.snoozed) {
          finnes.name = w.e.name; finnes.path = w.e.path;
          // Samme nøkkel, nytt tidspunkt (planens sone byttet): flytt raden og
          // den ventende leveringen, som reminder_plan().
          if (finnes.at !== w.e.at) {
            finnes.at = w.e.at;
            db.push_deliveries.forEach(function (d) {
              if (d.notification_id === finnes.id && d.status === 'pending') d.due_at = w.e.at;
            });
          }
        }
        return;
      }
      berørt[w.r.user_id] = 1;
      db.notifications.push({
        id: newUuid(), user_id: w.r.user_id, key: w.e.key, type: w.e.type,
        obj_type: w.r.obj_type, obj_id: w.r.obj_id, name: w.e.name, path: w.e.path,
        value: w.e.value, at: w.e.at, snoozed: false, created_at: now, read_at: null,
      });
    });
    Object.keys(berørt).forEach(function (u) { pushEnqueue(db, u); });
  }
  // Samme koder som SQL-en: P0002 = finnes ikke, 22023 = ugyldig verdi.
  function remErr(msg, code) { var e = new Error(msg); e.code = code; return e; }
  function remUpsert(db, uid, p) {
    var anchor = p.p_anchor, offs = p.p_offset_min || 0, clock = p.p_clock || null;
    if (!p.p_id || !p.p_obj_id) throw remErr('påminnelse: id mangler', '22023');
    if (!NOTIF_OBJ_TYPES[p.p_obj_type]) throw remErr('påminnelse: ugyldig objekttype', '22023');
    if (!REM_TYPE[anchor]) throw remErr('påminnelse: ugyldig anker (at, due eller start)', '22023');
    if (anchor === 'at') {
      if (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(p.p_at || '') || !remWall(p.p_at, 'start')) {
        throw remErr('påminnelse: tidspunktet må være YYYY-MM-DDTHH:MM', '22023');
      }
      if (offs || clock) throw remErr('påminnelse: et fast tidspunkt har verken forskyvning eller klokkeslett', '22023');
    } else {
      if (p.p_at) throw remErr('påminnelse: tidspunkt hører bare til anker at', '22023');
      if (offs < 0 || offs > 525600) throw remErr('påminnelse: forskyvningen må være mellom 0 og 525600 minutter', '22023');
      if (clock && !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) throw remErr('påminnelse: klokkeslettet må være HH:MM', '22023');
      if (clock && offs % 1440) throw remErr('påminnelse: med klokkeslett må forskyvningen være hele døgn', '22023');
    }
    if (!remObjReadable(db, p.p_obj_type, p.p_obj_id, uid)) throw remErr('påminnelse: objektet finnes ikke', 'P0002');
    var now = Date.now();
    var r = db.reminders.find(function (x) { return x.id === p.p_id; });
    if (r) {
      if (r.user_id !== uid) throw remErr('påminnelse: objektet finnes ikke', 'P0002');
      if (r.deleted_at) return { status: 'deleted' };
      if (p.p_ts != null && p.p_ts <= r.ts) return { status: 'stale', reminder: remJson(db, r, now) };
      if (r.obj_type !== p.p_obj_type || r.obj_id !== p.p_obj_id) throw remErr('påminnelse: kan ikke flyttes til et annet objekt', '22023');
      r.anchor = anchor; r.at_value = anchor === 'at' ? p.p_at : null; r.offset_min = offs; r.clock = clock;
      r.snooze_ms = null; r.tz = p.p_tz || r.tz; r.ts = Math.max(p.p_ts != null ? p.p_ts : now, r.ts + 1);
    } else {
      var n = db.reminders.filter(function (x) {
        return x.user_id === uid && !x.deleted_at && x.obj_id === p.p_obj_id;
      }).length;
      if (n >= REM_MAX_PER_OBJECT) throw remErr('påminnelse: for mange påminnelser på dette objektet', '22023');
      r = { id: p.p_id, user_id: uid, obj_type: p.p_obj_type, obj_id: p.p_obj_id, anchor: anchor,
            at_value: anchor === 'at' ? p.p_at : null, offset_min: offs, clock: clock, snooze_ms: null,
            tz: p.p_tz || null, ts: p.p_ts != null ? p.p_ts : now, created_at: now, deleted_at: null };
      db.reminders.push(r);
    }
    remPlan(db, null, [r.id]);
    return { status: 'ok', reminder: remJson(db, r, now) };
  }
  function remDelete(db, uid, p) {
    var r = db.reminders.find(function (x) { return x.id === p.p_id && x.user_id === uid; });
    if (!r) return { status: 'not_found' };
    if (!r.deleted_at) {
      r.deleted_at = Date.now();
      r.ts = Math.max(p.p_ts != null ? p.p_ts : Date.now(), r.ts + 1);
      remPlan(db, null, [r.id]);
    }
    return { status: 'ok' };
  }
  function remSnooze(db, uid, p) {
    var now = Date.now(), until = p.p_until_ms;
    if (until != null && (until <= now || until > now + 366 * 864e5)) {
      throw remErr('påminnelse: utsettelsen må være fram i tid, og innen et år', '22023');
    }
    var r = db.reminders.find(function (x) { return x.id === p.p_id && x.user_id === uid && !x.deleted_at; });
    if (!r) throw remErr('påminnelse: finnes ikke', 'P0002');
    r.snooze_ms = until == null ? null : until;
    r.ts = Math.max(now, r.ts + 1);
    remPlan(db, null, [r.id]);
    return { status: 'ok', reminder: remJson(db, r, now) };
  }

  /* ---------------- Web push (docs/varsler.md) ----------------
     Speiler push_enqueue()/push_subscribe()/push_unsubscribe(): utboksen får
     én rad per (PLANLAGT varsel, aktivt abonnement), og den unike paret er
     idempotensen. Serveren tolker ingen terskler — den leverer det klienten
     alt har logget. Selve sendingen finnes ikke i mock-backenden: det er en
     Edge-funksjon, og nettlesertestene har ingen pushtjeneste å sende til. */
  function pushEnqueue(db, uid) {
    var now = Date.now();
    var lagt = 0;
    db.notifications.forEach(function (n) {
      if (n.user_id !== uid || !(n.at > now)) return;
      db.push_subscriptions.forEach(function (sub) {
        if (sub.user_id !== uid || !pushActive(sub)) return;
        var finnes = db.push_deliveries.some(function (d) {
          return d.notification_id === n.id && d.subscription_id === sub.id;
        });
        if (finnes) return;
        lagt++;
        db.push_deliveries.push({
          id: db.push_deliveries.length + 1, notification_id: n.id,
          subscription_id: sub.id, user_id: uid, due_at: n.at,
          status: 'pending', attempts: 0, claimed_at: null, done_at: null, error: null,
        });
      });
    });
    return lagt;
  }
  /* Som serveren: en bruker får ha en håndfull nettlesere, ikke tusen. Uten
     taket multipliserer hvert endepunkt både utboksen og antallet HTTP-kall
     senderen gjør. */
  var PUSH_SUB_MAX = 20;
  // … og hvor lenge et spor som døde AV SEG SELV (404/410) blir liggende. Et
  // spor brukeren satte (`revoked_at`) ryddes aldri — se pushSubscribe().
  var PUSH_KEEP_DAYS = 90;
  var pushActive = function (x) { return !x.disabled_at && !x.revoked_at; };
  function pushSubscribe(db, uid, p) {
    var e = p.p_endpoint;
    /* Endepunktet blir målet for et HTTP-kall senderen gjør. Kravene er
       standardens egne — https, et vertsnavn, ingen kontrolltegn — pluss ett:
       verten skal være et NAVN. En bar IP eller `localhost` er ingen
       push-tjeneste. Ingen liste over pushleverandører: Web Push har ingen. */
    if (!e || !/^https:\/\/[A-Za-z0-9._~%-]+(:[0-9]{1,5})?([/?#]|$)/.test(e) ||
        /[\s\u0000-\u001f\u007f]/.test(e) || e.length > 2000) {
      throw new Error('ugyldig endepunkt');
    }
    var vert = (/^https:\/\/([^/?#]+)/.exec(e)[1] || '').split(':')[0].toLowerCase();
    if (/^[0-9.]+$/.test(vert) || vert === 'localhost' ||
        /\.(localhost|local)$/.test(vert)) throw new Error('ugyldig endepunkt');
    if (p.p_p256dh == null || p.p_auth == null) throw new Error('mangler nøkler');
    // RFC 8291-formen, romslig nok til padding: 65 byte og 16 byte, base64url.
    if (!/^[A-Za-z0-9_-]+=*$/.test(p.p_p256dh) || p.p_p256dh.length < 80 || p.p_p256dh.length > 200 ||
        !/^[A-Za-z0-9_-]+=*$/.test(p.p_auth) || p.p_auth.length < 16 || p.p_auth.length > 40) {
      throw new Error('ugyldige nøkler');
    }
    var row = db.push_subscriptions.find(function (x) { return x.endpoint === p.p_endpoint; });
    var mitt = !row || !row.user_id || row.user_id === uid;
    /* TILBAKEKALT AV BRUKEREN (som serveren): den automatiske fornyelsen skal
       ikke kunne oppheve et valg tatt på en annen enhet. Bare et EKSPLISITT
       «slå på varsler» på nettopp denne klienten tar det tilbake — og et
       eierskifte, siden tilbakekallingen var forrige brukers valg.

       To spørsmål, ikke ett: er ENDEPUNKTET slått av, eller er hele
       KLIENTKONTEKSTEN (`user_id` + `device_id` + `origin`) det? Det andre
       fanger et endepunkt nettleseren har rullert mens klienten lå ubrukt. */
    var avslatt = false;
    if (mitt) {
      avslatt = !!(row && row.revoked_at);
      if (!avslatt && p.p_device_id != null && p.p_origin != null) {
        avslatt = db.push_subscriptions.some(function (x) {
          return x.user_id === uid && x.revoked_at &&
                 x.device_id === p.p_device_id && x.origin === p.p_origin;
        });
        // Konteksten er avslått → ingen rad i den skal være aktiv.
        if (avslatt && row) pushRevoke(db, uid, row.id);
      }
    }
    if (avslatt && !p.p_explicit) {
      return { id: row ? row.id : null, revoked: true };
    }
    /* Et eksplisitt «slå på» gjelder KLIENTEN: gamle spor fra rullerte
       endepunkter i den samme konteksten har gjort jobben sin og slettes. */
    if (p.p_explicit && p.p_device_id != null && p.p_origin != null) {
      var vekk2 = {};
      db.push_subscriptions = db.push_subscriptions.filter(function (x) {
        if (x.user_id === uid && x.revoked_at && x.device_id === p.p_device_id &&
            x.origin === p.p_origin && x.endpoint !== p.p_endpoint) {
          vekk2[x.id] = 1; return false;
        }
        return true;
      });
      db.push_deliveries = db.push_deliveries.filter(function (d) { return !vekk2[d.subscription_id]; });
      row = db.push_subscriptions.find(function (x) { return x.endpoint === p.p_endpoint; });
    }
    if (!row) {
      row = { id: newUuid(), endpoint: p.p_endpoint, created_at: Date.now() };
      db.push_subscriptions.push(row);
    }
    /* EIERSKIFTE (som serveren): endepunktet ER nettleseren, så en ny
       innlogging flytter abonnementet i stedet for å lage en dublett — og et
       endepunkt som var slått av våkner, siden nettleseren nettopp sa at det
       virker. Men køen som lå der er den FORRIGE brukerens, og hver levering
       bærer et objektnavn. Den tømmes i samme operasjon. */
    if (row.user_id && row.user_id !== uid) {
      db.push_deliveries = db.push_deliveries.filter(function (d) { return d.subscription_id !== row.id; });
    }
    row.user_id = uid;
    row.p256dh = p.p_p256dh;
    row.auth = p.p_auth;
    row.labels = p.p_labels || {};
    row.tz = p.p_tz || null;
    // Gjenkjennelig metadata — aldri hele user-agenten (docs/accounts.md).
    if (p.p_browser != null) row.browser = p.p_browser;
    if (p.p_platform != null) row.platform = p.p_platform;
    if (p.p_origin != null) row.origin = p.p_origin;
    if (p.p_device_id != null) row.device_id = p.p_device_id;
    row.seen_at = Date.now();
    row.disabled_at = null;
    row.revoked_at = null;
    /* TAKET, som serveren: den eldst sette ryker, og den som NETTOPP meldte
       seg på ryker aldri — den er den brukeren står med i hånden. Det måles på
       de AKTIVE: forsterkeren er sendingen, og et tilbakekalt spor koster
       ingenting der. Telte vi det med, kunne tjue nye påmeldinger kastet ut
       nettopp raden som håndhever en avslåing. */
    var mine = db.push_subscriptions.filter(function (x) {
      return x.user_id === uid && x.id !== row.id && pushActive(x);
    }).sort(function (a, b) { return (b.seen_at || 0) - (a.seen_at || 0) ||
        (b.created_at || 0) - (a.created_at || 0); });
    if (mine.length > PUSH_SUB_MAX - 1) {
      var vekk = {};
      mine.slice(PUSH_SUB_MAX - 1).forEach(function (x) { vekk[x.id] = 1; });
      db.push_subscriptions = db.push_subscriptions.filter(function (x) { return !vekk[x.id]; });
      db.push_deliveries = db.push_deliveries.filter(function (d) { return !vekk[d.subscription_id]; });
    }
    /* OPPRYDNING, som serveren: kun 404/410-spor eldre enn horisonten. Et spor
       BRUKEREN satte blir stående for godt — ryddet vi det, ville den avslåtte
       nettleseren meldt seg på igjen av seg selv den dagen den ble åpnet. */
    var grense = Date.now() - PUSH_KEEP_DAYS * 86400000;
    var ryddet = {};
    db.push_subscriptions = db.push_subscriptions.filter(function (x) {
      if (x.user_id === uid && x.id !== row.id && !x.revoked_at &&
          x.disabled_at && x.disabled_at < grense) { ryddet[x.id] = 1; return false; }
      return true;
    });
    // Kaskaden fra `push_deliveries.subscription_id`, som i Postgres.
    db.push_deliveries = db.push_deliveries.filter(function (d) { return !ryddet[d.subscription_id]; });
    pushEnqueue(db, uid);
    return { id: row.id, revoked: false };
  }
  /* FJERN-AVSLÅING (push_revoke/push_revoke_others): raden blir stående som et
     spor, men er ikke aktiv — og det som lå i kø til den AVSLUTTES, ellers
     kom et varsel brukeren nettopp slo av fram noen minutter senere. */
  function pushEndQueue(db, subId) {
    db.push_deliveries.forEach(function (d) {
      if (d.subscription_id === subId && d.status === 'pending') {
        d.status = 'gone'; d.done_at = Date.now();
        d.error = d.error || 'slått av av brukeren';
      }
    });
  }
  /* Er de to radene den SAMME klienten? Konteksten er `user_id` + `device_id`
     + `origin` (serveren avgjør det samme spørsmålet i `push_revoke()`). En rad
     uten kontekst — en eldre klient sendte den ikke — er bare seg selv. */
  function sammeKlient(a, b) {
    return !!(a && b && a.user_id === b.user_id &&
      a.device_id != null && a.origin != null &&
      a.device_id === b.device_id && a.origin === b.origin);
  }
  function pushRevokeRad(db, row) {
    // Idempotent, som serveren: en rad som alt er tilbakekalt beholder
    // tidspunktet sitt.
    row.revoked_at = row.revoked_at || Date.now();
    /* Nøklene tømmes, som serveren: et abonnement brukeren har slått av skal
       ikke bli liggende med mottakernøklene sine i det uendelige. `endpoint`,
       `device_id` og `origin` blir stående — det er dem sporet kjennes igjen
       på, også når nettleseren har rullert endepunktet. */
    row.p256dh = ''; row.auth = ''; row.labels = {}; row.tz = null;
    pushEndQueue(db, row.id);
  }
  /* «Slå av» gjelder ENHETEN, ikke URL-en (som serveren). Etter en
     endepunktrullering kan den samme klienten ha to rader en stund; slo vi bare
     av den listen tilfeldigvis pekte på, ville nettleseren fortsatt fått
     varsler. Ingen lås her: mock-backenden kjører ett kall om gangen i én
     nettlesertråd, mens serveren må ta `push_lock()` for den samme garantien. */
  function pushRevoke(db, uid, id) {
    var row = db.push_subscriptions.find(function (x) { return x.id === id && x.user_id === uid; });
    if (!row) return false;      // en fremmed id røper aldri at raden finnes
    pushRevokeRad(db, row);
    db.push_subscriptions.forEach(function (x) {
      // De andre i konteksten: bare de AKTIVE. En rad som alt er død (404/410)
      // skal ikke gjøres om til et brukerinitiert, permanent spor.
      if (x.id !== row.id && pushActive(x) && sammeKlient(row, x)) pushRevokeRad(db, x);
    });
    return true;
  }
  function pushRevokeOthers(db, uid, endpoint) {
    var n = 0;
    /* Det som BLIR STÅENDE er klienten, ikke bare adressen den ringte fra:
       ellers ville en helt vanlig endepunktrullering på brukerens egen
       nettleser slått av hennes egen enhet. */
    var min = endpoint ? db.push_subscriptions.find(function (x) {
      return x.user_id === uid && x.endpoint === endpoint; }) : null;
    db.push_subscriptions.slice().forEach(function (x) {
      if (x.user_id !== uid || !pushActive(x)) return;
      if (endpoint && x.endpoint === endpoint) return;
      if (min && sammeKlient(min, x)) return;
      // Tallet er ENHETER, ikke rader: en rad som alt ble slått av sammen med
      // konteksten sin er allerede talt.
      if (pushActive(x) && pushRevoke(db, uid, x.id)) n++;
    });
    return n;
  }
  /* ---------------- Native varselenheter (docs/varsler.md) ----------------
     Speiler native_notif_touch()/_revoke()/notif_revoke_others(): Android
     planlegger LOKALE alarmer og har intet abonnement, så det serveren har er
     en STATUS per klientkontekst (`user_id` + `device_id` + `origin`) — den
     samme trekanten et avslått abonnement kjennes igjen på. */
  var nativeCtx = function (x, dev, org) {
    return !!(dev && org && x.device_id === dev && x.origin === org);
  };
  /* DE AKTIVE. Tre ledd, og det tredje er det som gjør listen sann: kanalen er
     på, brukeren har ikke slått den av fra en annen enhet, OG konteksten har
     fortsatt en levende økt. Uten det siste ville en app som ble logget ut
     blitt stående som en «enhet med varsler» til den ble åpnet igjen. */
  function nativeNotifActive(db, uid) {
    var levende = {};
    db.auth_sessions.forEach(function (x) { levende[x.id] = 1; });
    return db.native_notif_devices.filter(function (n) {
      if (n.user_id !== uid || !n.enabled || n.revoked_at) return false;
      return db.device_sessions.some(function (d) {
        return d.user_id === uid && levende[d.session_id] &&
               nativeCtx(d, n.device_id, n.origin);
      });
    });
  }
  // native_fetch_off(): en avslått eller fjern-avslått enhet har ingen hentenøkkel.
  function nativeFetchOff(row) {
    if (!row.enabled || row.revoked_at) { row.fetch_hash = null; row.fetch_session = null; }
  }
  function nativeNotifTouch(db, uid, p) {
    var dev = p.p_device_id, org = p.p_origin;
    if (!dev || !org) throw new Error('mangler klientkontekst');
    var vil = !!p.p_enabled;
    var row = db.native_notif_devices.find(function (x) {
      return x.user_id === uid && nativeCtx(x, dev, org);
    });
    /* FJERN-AVSLÅTT, og runden er ikke et eksplisitt «slå på». Da står valget:
       raden blir liggende avslått, og svaret sier fra slik at appen kan rigge
       ned sin egen ende (avlyse alarmene, sette bryteren av). */
    if (row && row.revoked_at && !p.p_explicit) {
      row.enabled = false;
      if (p.p_browser != null) row.browser = p.p_browser;
      if (p.p_platform != null) row.platform = p.p_platform;
      row.seen_at = Date.now();
      nativeFetchOff(row);
      return { id: row.id, revoked: true, enabled: false };
    }
    // En klient som aldri har hatt varsler på trenger ingen rad (som serveren).
    if (!row && !vil) return { id: null, revoked: false, enabled: false };
    if (!row) {
      row = { id: newUuid(), user_id: uid, device_id: dev, origin: org,
              created_at: Date.now(), revoked_at: null };
      db.native_notif_devices.push(row);
    }
    if (p.p_browser != null) row.browser = p.p_browser;
    if (p.p_platform != null) row.platform = p.p_platform;
    row.enabled = vil;
    row.seen_at = Date.now();
    // Bare et eksplisitt «slå PÅ» opphever en fjern-avslåing.
    if (p.p_explicit && vil) row.revoked_at = null;
    nativeFetchOff(row);
    return { id: row.id, revoked: false, enabled: vil };
  }
  /* Fjern-avslåing av ÉN native klient — som pushRevoke(), men uten løkke over
     konteksten: én kontekst ER én rad her (den unike indeksen i SQL-en).
     Idempotent: en rad som alt er avslått beholder tidspunktet sitt. */
  function nativeNotifRevoke(db, uid, id) {
    var row = db.native_notif_devices.find(function (x) {
      return x.id === id && x.user_id === uid;
    });
    if (!row) return false;   // en fremmed id røper aldri at raden finnes
    row.revoked_at = row.revoked_at || Date.now();
    row.enabled = false;
    nativeFetchOff(row);
    return true;
  }
  /* «Slå av varsler på alle andre enheter» — begge kanaltypene i én handling.
     Nettleserne tas av pushRevokeOthers(), som eier hele den semantikken fra
     før; her legges de native klientene til, alle unntatt kallerens egen. */
  function notifRevokeOthers(db, uid, p) {
    var n = pushRevokeOthers(db, uid, p && p.p_endpoint);
    var dev = p && p.p_device_id, org = p && p.p_origin;
    db.native_notif_devices.slice().forEach(function (x) {
      if (x.user_id !== uid || !x.enabled || x.revoked_at) return;
      if (nativeCtx(x, dev, org)) return;   // gjeldende klient beholdes
      if (nativeNotifRevoke(db, uid, x.id)) n++;
    });
    return n;
  }

  /* ---------------- Android henter påminnelser (seksjon 8h) ----------------
     Speiler native_fetch_key()/native_fetch(): én hentenøkkel per
     klientkontekst, bundet til økten som utstedte den, og bare så lenge raden
     er på og ikke fjern-avslått. Mocken lagrer nøkkelen med et prefiks i
     stedet for en SHA-256 — den skal speile REGLENE, ikke kryptografien.
     `p_tz` (telefonens sone) trengs ikke her: mocken regner alle forekomster
     i nettleserens egen lokale tid, som ER «telefonens» sone. */
  function nativeFetchKey(db, uid, sess, p) {
    if (!sess) return { key: null, reason: 'no_session' };
    var row = db.native_notif_devices.find(function (x) {
      return x.user_id === uid && nativeCtx(x, p.p_device_id, p.p_origin);
    });
    if (!row || !row.enabled || row.revoked_at) return { key: null, reason: 'inactive' };
    var key = (newUuid() + newUuid()).replace(/-/g, '').slice(0, 43);
    row.fetch_hash = 'h:' + key;
    row.fetch_session = sess;
    row.fetch_at = Date.now();
    return { key: key, issuedAt: row.fetch_at };
  }
  function nativeFetch(db, key) {
    var nei = function (why) { return { ok: false, reason: why }; };
    if (!key || key.length < 32 || key.length > 128) return nei('revoked');
    var row = db.native_notif_devices.find(function (x) { return x.fetch_hash === 'h:' + key; });
    if (!row) return nei('revoked');
    var lever = db.auth_sessions.some(function (x) {
      return x.id === row.fetch_session && x.user_id === row.user_id &&
        (x.not_after == null || Date.parse(x.not_after) > Date.now());
    });
    if (!lever || !row.enabled || row.revoked_at || !row.fetch_at ||
        row.fetch_at < Date.now() - 30 * 86400000) {
      row.fetch_hash = null; row.fetch_session = null;
      return nei('revoked');
    }
    var now = Date.now();
    if (row.fetch_seen_at && row.fetch_seen_at > now - 60000) return nei('throttled');
    row.fetch_seen_at = now;
    var ut = db.reminders.filter(function (r) { return r.user_id === row.user_id && !r.deleted_at; })
      .map(function (r) {
        var e = remEval(db, r, now);
        if (e.reason != null) return { rid: r.id, ts: r.ts };
        return { rid: r.id, ts: r.ts, key: e.key, type: e.type, objType: r.obj_type, objId: r.obj_id,
                 name: e.name, value: e.value, at: e.at };
      });
    return { ok: true, now: now, reminders: ut };
  }

  function pushUnsubscribe(db, uid, endpoint) {
    var doomed = {};
    db.push_subscriptions = db.push_subscriptions.filter(function (x) {
      if (x.user_id === uid && x.endpoint === endpoint) { doomed[x.id] = 1; return false; }
      return true;
    });
    db.push_deliveries = db.push_deliveries.filter(function (d) { return !doomed[d.subscription_id]; });
    return null;
  }

  /* notify_doc_rows(): KUN mine egne rader, nyeste først og med de samme to
     grensene som serveren — taket på antall OG levetiden (docs/varsler.md).
     `remind` velger påminnelsesradene eller de fire standardtypene. */
  function notifDocRows(db, uid, remind) {
    return db.notifications.filter(function (n) {
      return n.user_id === uid && !notifUtløpt(n, Date.now()) &&
        (String(n.type).indexOf('remind') === 0) === remind;
    })
      .sort(function (a, b) {
        return (b.at - a.at) || (b.created_at - a.created_at) || (a.id < b.id ? 1 : -1);
      }).slice(0, NOTIF_KEEP).map(function (n) {
        return { id: n.id, key: n.key, type: n.type, objType: n.obj_type, objId: n.obj_id,
                 name: n.name, path: n.path, value: n.value, at: n.at,
                 snoozed: !!n.snoozed, createdAt: n.created_at, readAt: n.read_at == null ? null : n.read_at };
      });
  }

  function getMyDoc(db, uid) {
    var myUni = db.universes.filter(function (u) { return isUniverseMember(db, u.id, uid); });
    var myUniIds = {}; myUni.forEach(function (u) { myUniIds[u.id] = 1; });
    var myGroups = db.groups.filter(function (g) {
      return myUniIds[g.universe_id] || grpMembership(db, uid, g.id);
    });
    var myGroupIds = {}; myGroups.forEach(function (g) { myGroupIds[g.id] = 1; });
    var myCards = db.cards.filter(function (c) { return myGroupIds[c.group_id]; });
    var myCardIds = {}; myCards.forEach(function (c) { myCardIds[c.id] = 1; });
    var myItems = db.items.filter(function (i) { return myCardIds[i.card_id]; });
    // Idéer henger på KONTOEN, ikke på hierarkiet: ingen join, bare eierskap.
    var myIdeas = (db.ideas || []).filter(function (d) { return d.owner_id === uid; });
    /* Notatene hentes på ROLLE, ikke eierskap (docs/rettigheter-og-deling.md
       del 14): bokhyller jeg har en rolle på, notatbøker i dem PLUSS
       notatbøker delt direkte med meg (`free`), og notater i lesbare
       bokhyller/notatbøker PLUSS notater delt direkte med meg. */
    var myNoteProjects = (db.note_projects || []).filter(function (p) {
      return isNoteProjectMember(db, p.id, uid);
    });
    var myNPIds = {};
    myNoteProjects.forEach(function (p) { myNPIds[p.id] = 1; });
    var myNoteFolders = (db.note_folders || []).filter(function (f) {
      return myNPIds[f.project_id] || noteFolderRole(db, f.id, uid) !== null;
    });
    var myNFIds = {};
    myNoteFolders.forEach(function (f) { myNFIds[f.id] = 1; });
    var myNotes = (db.notes || []).filter(function (n) {
      return myNPIds[n.project_id] || (n.folder_id && myNFIds[n.folder_id])
        || noteRole(db, n.id, uid) !== null;
    });
    // Koblingene mine (docs/notater-plan.md): eierskap alene, som notatene.
    var myLinks = (db.object_links || []).filter(function (l) { return l.owner_id === uid; });

    var email = emailOf(db, uid);
    var selfProf = db.profiles.find(function (x) { return x.id === uid; }) || {};
    return {
      user: { id: uid, email: email, display_name: selfProf.display_name || (email || '').split('@')[0],
        // Kontoens frist for søppelkassene (get_my_doc i users-and-sharing.sql).
        trash_retention: selfProf.user_metadata && selfProf.user_metadata.trash_retention != null
          ? selfProf.user_metadata.trash_retention : null },
      universes: myUni.map(function (u) {
        var m = uniMembership(db, uid, u.id);
        return {
          id: u.id, creator: u.owner_id, createdByMe: u.owner_id === uid,
          role: m ? m.role : null, personalPos: m ? m.pos : 0,
          name: u.name, collapsed: !!u.collapsed,
          trashed: !!u.trashed, locked: !!u.locked, unlocked: !!u.unlocked,
          invitePolicy: u.invite_policy || 'inherit', ts: u.ts, org: u.org,
          pos: u.pos, posTs: u.pos_ts, posOrg: u.pos_org,
          ownerCount: universeOwnerCount(db, u.id),
          ownerKey: universeOwnerSet(db, u.id),
          memberCount: universeMemberCount(db, u.id),
          shared: universeMemberCount(db, u.id) > 1,
          caps: universeCaps(db, u.id, uid),
        };
      }),
      groups: myGroups.map(function (g) {
        var m = grpMembership(db, uid, g.id);
        return {
          id: g.id, creator: g.owner_id, createdByMe: g.owner_id === uid,
          uni: g.universe_id, free: !myUniIds[g.universe_id],
          role: m ? m.role : null, personalPos: m ? m.pos : 0,
          name: g.name, cat: g.cat_id || null, isCat: !!g.is_cat, collapsed: !!g.collapsed,
          trashed: !!g.trashed, locked: !!g.locked, unlocked: !!g.unlocked,
          invitePolicy: g.invite_policy || 'inherit', ts: g.ts, org: g.org,
          pos: g.pos, posTs: g.pos_ts, posOrg: g.pos_org,
          memberCount: groupMemberCount(db, g.id),
          shared: groupMemberCount(db, g.id) > 1,
          caps: groupCaps(db, g.id, uid),
        };
      }),
      cards: myCards.map(function (c) {
        return {
          id: c.id, creator: c.owner_id, createdByMe: c.owner_id === uid, group: c.group_id, title: c.title,
          trashed: !!c.trashed, locked: !!c.locked, unlocked: !!c.unlocked,
          k: c.k !== false, p: c.p !== false,
          responsible: c.responsible || null,
          start: c.start_at || null, due: c.due_at || null, lockTimes: !!c.lock_times,
          collapsed: !!c.collapsed,
          labTs: c.lab_ts, labOrg: c.lab_org, ts: c.ts, org: c.org,
          pos: c.pos, posTs: c.pos_ts, posOrg: c.pos_org,
        };
      }),
      items: myItems.map(function (i) {
        return {
          id: i.id, creator: i.owner_id, createdByMe: i.owner_id === uid, home: i.card_id, text: i.text,
          cat: i.cat_id || null, isCat: !!i.is_cat, lockTimes: !!i.lock_times, collapsed: !!i.collapsed,
          trashed: !!i.trashed, done: !!i.done, responsible: i.responsible || null,
          start: i.start_at || null, due: i.due_at || null,
          ts: i.ts, org: i.org, pos: i.pos, posTs: i.pos_ts, posOrg: i.pos_org,
        };
      }),
      ideas: myIdeas.map(function (d) {
        return {
          id: d.id, creator: d.owner_id, createdByMe: true, text: d.text,
          cat: d.cat_id || null, isCat: !!d.is_cat, collapsed: !!d.collapsed,
          trashed: !!d.trashed,
          ts: d.ts, org: d.org, pos: d.pos, posTs: d.pos_ts, posOrg: d.pos_org,
        };
      }),
      noteProjects: myNoteProjects.map(function (p) {
        var m = db.memberships.find(function (x) {
          return x.user_id === uid && x.note_project_id === p.id;
        });
        return {
          id: p.id, creator: p.owner_id, createdByMe: p.owner_id === uid, name: p.name,
          role: m ? m.role : null, personalPos: m ? m.pos : 0,
          collapsed: !!p.collapsed, trashed: !!p.trashed, archived: !!p.archived,
          kind: p.kind || 'note',
          locked: !!p.locked, unlocked: !!p.unlocked,
          invitePolicy: p.invite_policy || 'inherit',
          ts: p.ts, org: p.org, pos: p.pos, posTs: p.pos_ts, posOrg: p.pos_org,
          ownerCount: noteProjectOwnerCount(db, p.id),
          memberCount: noteProjectMemberCount(db, p.id),
          shared: noteProjectMemberCount(db, p.id) > 1,
          public: recipeObjPublic(db, 'note_project', p),
          caps: noteProjectCaps(db, p.id, uid),
        };
      }),
      noteFolders: myNoteFolders.map(function (f) {
        var m = db.memberships.find(function (x) {
          return x.user_id === uid && x.note_folder_id === f.id;
        });
        return {
          id: f.id, creator: f.owner_id, createdByMe: f.owner_id === uid, project: f.project_id,
          free: !myNPIds[f.project_id],
          role: m ? m.role : null, personalPos: m ? m.pos : 0,
          name: f.name, trashed: !!f.trashed, archived: !!f.archived,
          kind: f.kind || 'note',
          locked: !!f.locked, unlocked: !!f.unlocked,
          invitePolicy: f.invite_policy || 'inherit',
          ts: f.ts, org: f.org, pos: f.pos, posTs: f.pos_ts, posOrg: f.pos_org,
          memberCount: noteFolderMemberCount(db, f.id),
          shared: noteFolderMemberCount(db, f.id) > 1,
          public: recipeObjPublic(db, 'note_folder', f),
          caps: noteFolderCaps(db, f.id, uid),
        };
      }),
      notes: myNotes.map(function (n) {
        var m = db.memberships.find(function (x) {
          return x.user_id === uid && x.note_id === n.id;
        });
        return {
          id: n.id, creator: n.owner_id, createdByMe: n.owner_id === uid,
          project: n.project_id, folder: n.folder_id || null,
          free: !myNPIds[n.project_id] && !(n.folder_id && myNFIds[n.folder_id]),
          role: m ? m.role : null, personalPos: m ? m.pos : 0,
          title: n.title, body: n.body, trashed: !!n.trashed, archived: !!n.archived,
          kind: n.kind || 'note', recipe: n.recipe == null ? null : clone(n.recipe),
          recipeSeen: clone(n.recipe_seen || {}),
          locked: !!n.locked, unlocked: !!n.unlocked,
          invitePolicy: n.invite_policy || 'inherit',
          ts: n.ts, org: n.org, pos: n.pos, posTs: n.pos_ts, posOrg: n.pos_org,
          memberCount: noteMemberCount(db, n.id),
          shared: noteMemberCount(db, n.id) > 1,
          public: recipeObjPublic(db, 'note', n),
          caps: noteCaps(db, n.id, uid),
        };
      }),
      links: myLinks.map(function (l) {
        return {
          id: l.id, creator: l.owner_id, createdByMe: true,
          noteType: l.note_project_id ? 'noteProject' : l.note_folder_id ? 'noteFolder' : 'note',
          noteId: l.note_project_id || l.note_folder_id || l.note_id,
          listType: l.universe_id ? 'universe' : l.group_id ? 'group' : 'card',
          listId: l.universe_id || l.group_id || l.card_id,
          ts: l.ts, org: l.org,
        };
      }),
      favorites: db.favorites.filter(function (f) {
        return f.user_id === uid && canFavorite(db, favTargetOf(f), uid);
      }).map(function (f) {
        return { id: f.id, active: !!f.active, ts: f.ts, org: f.org, pos: f.pos, posTs: f.pos_ts, posOrg: f.pos_org };
      }),
      invites_in: db.share_invites.filter(function (s) {
        return s.status === 'pending' && (s.invitee_id === uid ||
          (email && String(s.invitee_email).toLowerCase() === email.toLowerCase()));
      }).map(function (s) {
        var mål = s.note_project_id ? findNP(db, s.note_project_id)
          : s.note_folder_id ? findNF(db, s.note_folder_id) : s.note_id ? findN(db, s.note_id) : null;
        return { id: s.id, type: inviteType(s), role: s.role || 'member', name: inviteName(db, s),
                 kind: mål ? (mål.kind || 'note') : null,
                 from: emailOf(db, s.inviter_id), from_name: nameOf(db, s.inviter_id),
                 created_at: s.created_at };
      }),
      library_shares: libList(db, uid),
      invites_out: db.share_invites.filter(function (s) {
        return s.status === 'pending' && s.inviter_id === uid;
      }).map(function (s) {
        return { id: s.id, type: inviteType(s), role: s.role || 'member',
                 target_id: inviteTarget(s),
                 email: s.invitee_email, created_at: s.created_at };
      }),
      // Varsler: KUN mine egne rader, nyeste først og med de samme to grensene
      // som serveren — taket på antall OG levetiden (docs/varsler.md). RLS-en i
      // produksjon gjør det samme.
      notifications: notifDocRows(db, uid, false),
      // Påminnelsesradene under sin EGEN nøkkel, som get_my_doc(): en eldre
      // klient kjenner ikke typene.
      remind_notifications: notifDocRows(db, uid, true),
      reminders: db.reminders.filter(function (r) {
        return r.user_id === uid && !r.deleted_at;
      }).map(function (r) {
        return { id: r.id, objType: r.obj_type, objId: r.obj_id, anchor: r.anchor, at: r.at_value,
                 offsetMin: r.offset_min, clock: r.clock, snoozeMs: r.snooze_ms, ts: r.ts };
      }),
      notify_prefs: (function () {
        var p = db.notification_prefs.find(function (x) { return x.user_id === uid; });
        return p ? { dueOver: !!p.due_over, dueSoon: !!p.due_soon,
                     startNow: !!p.start_now, startSoon: !!p.start_soon,
                     cursor: p.cursor_at, tz: p.tz || null, tzAt: p.tz_at || 0 } : null;
      })(),
      /* Antall ENHETER med varsler på — nettlesere med web push OG
         Android-apper med den native kanalen på. Ett tall, ikke endepunktene.
         Begge teller, og det er ikke kosmetikk: tallet er også SIGNALET
         klientene bruker til å oppdage at noen slo dem av. */
      push_devices: db.push_subscriptions.filter(function (x) {
        return x.user_id === uid && !x.disabled_at && !x.revoked_at;
      }).length + nativeNotifActive(db, uid).length,
      /* Er DENNE klientens native varselkanal slått av fra en annen enhet? Et
         presist signal per klient, ikke et aggregat: telleren over står stille
         hvis én enhet slås av mens en annen slås på i det samme vinduet, og en
         åpen app hadde ventet ut kvarteret sitt med alarmer brukeren nettopp
         slo av. Kun den native kanalen — en nettleser kjenner igjen sitt eget
         abonnement på endepunktet, som doc-et ikke har. */
      notif_revoked: (function () {
        var u = getSess();
        var sid = u && u.session_id;
        var d = sid && db.device_sessions.find(function (x) {
          return x.session_id === sid && x.user_id === uid;
        });
        if (!d) return false;
        return db.native_notif_devices.some(function (n) {
          return n.user_id === uid && n.revoked_at && nativeCtx(n, d.device_id, d.origin);
        });
      })(),
      /* Lever økten vår ennå? Som serveren legger vi svaret i det pollede
         doc-et: det er slik en fjern-utlogget fane oppdager tilstanden uten å
         vente på at tokenet utløper (docs/accounts.md). */
      session_ok: sessionAlive(db, getSess()),
      account_ok: db.profiles.some(function (x) { return x.id === uid; }),
    };
  }

  /* ---------------- Enheter og økter (docs/accounts.md) ----------------
     Speiler list_my_devices()/session_touch()/revoke_my_session(): to lister,
     «denne enheten» satt av serveren, og ALDRI et endepunkt, en IP eller en
     hel user-agent den andre veien. */
  function sessionTouch(db, uid, p) {
    var u = getSess();
    var sid = u && u.session_id;
    if (!sessionAlive(db, u)) return { ok: false, session: sid };
    if (sid) {
      var row = db.device_sessions.find(function (x) { return x.session_id === sid; });
      if (!row) {
        row = { session_id: sid, user_id: uid, created_at: Date.now() };
        db.device_sessions.push(row);
      }
      row.user_id = uid;
      if (p.p_browser != null) row.browser = p.p_browser;
      if (p.p_platform != null) row.platform = p.p_platform;
      if (p.p_origin != null) row.origin = p.p_origin;
      if (p.p_device_id != null) row.device_id = p.p_device_id;
      row.seen_at = Date.now();
    }
    pruneDeviceSessions(db, uid);
    return { ok: true, session: sid };
  }
  function pruneDeviceSessions(db, uid) {
    var levende = {};
    db.auth_sessions.forEach(function (x) { levende[x.id] = 1; });
    db.device_sessions = db.device_sessions.filter(function (d) {
      return d.user_id !== uid || levende[d.session_id];
    });
  }
  function listMyDevices(db, uid, p) {
    var endpoint = p && p.p_endpoint;
    // Ingen luking her (som serveren): listen leses fra «auth.sessions», så en
    // foreldreløs sidebordsrad er allerede usynlig. session_touch() luker.
    var u = getSess();
    var sid = u && u.session_id;
    var sessions = db.auth_sessions.filter(function (x) { return x.user_id === uid; })
      .map(function (x) {
        var d = db.device_sessions.find(function (y) { return y.session_id === x.id; }) || {};
        return {
          id: x.id, current: !!sid && x.id === sid,
          browser: d.browser || null, platform: d.platform || null,
          origin: d.origin || null,
          createdAt: Math.min(d.created_at || x.created_at, x.created_at),
          seenAt: Math.max(d.seen_at || 0, x.refreshed_at || x.created_at || 0),
        };
      })
      .sort(function (a, b) {
        return (b.current ? 1 : 0) - (a.current ? 1 : 0) || (b.seenAt - a.seenAt) ||
          (a.id < b.id ? -1 : 1);
      });
    /* VARSELENHETENE — begge kanaltypene i ÉN liste, som serveren. `origin` er
       `null` på en native rad: appens vert er en KONTEKSTNØKKEL, ikke en
       adresse brukeren har vært på. `kind` er det klienten dispatcher på når
       raden slås av. */
    var push = db.push_subscriptions
      .filter(function (x) { return x.user_id === uid && !x.disabled_at && !x.revoked_at; })
      .map(function (x) {
        return {
          id: x.id, kind: 'web', current: !!endpoint && x.endpoint === endpoint,
          browser: x.browser || null, platform: x.platform || null,
          origin: x.origin || null,
          createdAt: x.created_at || 0, seenAt: x.seen_at || 0,
        };
      })
      .concat(nativeNotifActive(db, uid).map(function (x) {
        return {
          id: x.id, kind: 'native',
          current: nativeCtx(x, p && p.p_device_id, p && p.p_origin),
          browser: x.browser || null, platform: x.platform || null, origin: null,
          createdAt: x.created_at || 0, seenAt: x.seen_at || 0,
        };
      }))
      .sort(function (a, b) {
        return (b.current ? 1 : 0) - (a.current ? 1 : 0) || (b.seenAt - a.seenAt) ||
          (a.id < b.id ? -1 : 1);
      });
    return { sessions: sessions, push: push };
  }
  function revokeMySession(db, uid, id) {
    var finnes = db.auth_sessions.some(function (x) { return x.id === id && x.user_id === uid; });
    if (!finnes) return false;   // en fremmed id svarer det samme som en ukjent
    db.auth_sessions = db.auth_sessions.filter(function (x) { return x.id !== id; });
    db.device_sessions = db.device_sessions.filter(function (d) { return d.session_id !== id; });
    return true;
  }

  // Deduplisert, kategorisert medlemsliste. Presedens:
  //   1 områdeeier  2 eksplisitt mappeeier  3 områdemedlem  4 mappemedlem
  function getMembers(db, type, id, uid) {
    if (!SHAREABLE_TYPES[type]) throw new Error('typen har ingen medlemsliste');
    if (!canReadAny(db, type, id, uid)) throw new Error('ingen tilgang');
    var uni = resourceUniverse(db, type, id);
    var np = resourceNoteProject(db, type, id);
    var nf = type === 'note_folder' ? id : (type === 'note' ? noteParentFolder(db, id) : null);
    // Siste-eier-invarianten finnes bare på TOPPNIVÅENE (område og bokhylle).
    var top = type === 'universe' || type === 'note_project';
    var acc = [];
    db.memberships.forEach(function (m) {
      if ((type === 'universe' || type === 'group') && m.universe_id && m.universe_id === uni) {
        acc.push({ user_id: m.user_id, prec: m.role === 'owner' ? 1 : 3,
          category: m.role === 'owner' ? 'universeOwner' : 'universeMember',
          role: m.role, source: 'universe', direct: type === 'universe' });
      }
      if (type === 'group' && m.group_id === id) {
        acc.push({ user_id: m.user_id, prec: m.role === 'owner' ? 2 : 4,
          category: m.role === 'owner' ? 'groupOwner' : 'groupMember',
          role: m.role, source: 'group', direct: true });
      }
      // Notatsiden: bokhylle over notatbok over notat, samme presedens-idé.
      if (NOTE_TYPES[type] && np && m.note_project_id === np) {
        acc.push({ user_id: m.user_id, prec: m.role === 'owner' ? 1 : 4,
          category: m.role === 'owner' ? 'noteProjectOwner' : 'noteProjectMember',
          role: m.role, source: 'note_project', direct: type === 'note_project' });
      }
      if ((type === 'note_folder' || type === 'note') && nf && m.note_folder_id === nf) {
        acc.push({ user_id: m.user_id, prec: m.role === 'owner' ? 2 : 5,
          category: m.role === 'owner' ? 'noteFolderOwner' : 'noteFolderMember',
          role: m.role, source: 'note_folder', direct: type === 'note_folder' });
      }
      if (type === 'note' && m.note_id === id) {
        acc.push({ user_id: m.user_id, prec: m.role === 'owner' ? 3 : 6,
          category: m.role === 'owner' ? 'noteOwner' : 'noteMember',
          role: m.role, source: 'note', direct: true });
      }
    });
    var best = {};
    acc.forEach(function (a) { if (!best[a.user_id] || a.prec < best[a.user_id].prec) best[a.user_id] = a; });
    var canManage = canManageMembers(db, type, id, uid);
    var ownerCount = ownerCountOf(db, type, id);
    var members = Object.keys(best).map(function (k) { return best[k]; }).map(function (b) {
      var pr = db.profiles.find(function (x) { return x.id === b.user_id; }) || {};
      var lastOwner = top && b.role === 'owner' && ownerCount <= 1;
      return {
        id: b.user_id, email: pr.email, display_name: pr.display_name,
        avatar: pr.avatar || null,
        category: b.category, role: b.role, source: b.source, direct: b.direct,
        removable: b.direct && canManage && !lastOwner,
        removeHint: !b.direct ? 'Har tilgang via området og må fjernes der'
          : (lastOwner ? 'Siste eier kan ikke fjernes' : null),
        // Språknøytral kode ved siden av teksten — klienten oversetter selv.
        removeHintCode: !b.direct ? 'inherited' : (lastOwner ? 'lastOwner' : null),
        demotable: b.direct && b.role === 'owner' && canManage && !lastOwner &&
          !(type === 'note_project' && libOwnerHeld(db, id, b.user_id)),
        // Rolleløft går via en invitasjon mottakeren må godta — flagget speiler
        // retten til å invitere til eierskap, ikke retten til å skrive rollen.
        promotable: b.direct && b.role === 'member' && canInviteOwner(db, type, id, uid) &&
          !db.share_invites.some(function (s) {
            return s.status === 'pending' && s.role === 'owner' &&
              String(s.invitee_email).toLowerCase() === String(pr.email || '').toLowerCase() &&
              inviteType(s) === type && inviteTarget(s) === id;
          }),
        prec: b.prec,
      };
    }).sort(function (a, b) {
      if (a.prec !== b.prec) return a.prec - b.prec;
      return String(a.display_name || a.email || '').toLowerCase()
        .localeCompare(String(b.display_name || b.email || '').toLowerCase());
    });
    var self = type === 'universe' ? findU(db, id)
      : type === 'group' ? findG(db, id)
        : type === 'note_project' ? findNP(db, id)
          : type === 'note_folder' ? findNF(db, id) : findN(db, id);
    return {
      type: type,
      ownerCount: ownerCount,
      memberCount: memberCountOf(db, type, id),
      viewer: {
        id: uid,
        role: directRole(db, type, id, uid),
        caps: capsOf(db, type, id, uid),
      },
      invitePolicy: (self && self.invite_policy) || 'inherit',
      inviteEffective: effectiveInvitePolicy(db, type, id),
      members: members,
      pendingInvites: db.share_invites.filter(function (s) {
        return s.status === 'pending' && inviteType(s) === type && inviteTarget(s) === id;
      }).map(function (s) {
        return { id: s.id, email: s.invitee_email, role: s.role || 'member', created_at: s.created_at,
          by: s.inviter_id, by_name: nameOf(db, s.inviter_id), mine: s.inviter_id === uid };
      }),
    };
  }

  /* ---------------- Tabell-CRUD (med server-side LWW + vakter) ---------------- */
  // Ett sted for «passer raden filtrene?», så .eq() og .in() oppfører seg likt
  // i update, delete og select.
  function matches(row, filters) {
    for (var k in filters) {
      var f = filters[k];
      if (f.op === 'in') { if (f.val.indexOf(row[k]) === -1) return false; }
      else if (row[k] !== f.val) return false;
    }
    return true;
  }
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // `items.cat_id`/`groups.cat_id` er fremmednøkler til sin egen tabell. Ekte
  // Postgres avviser en rad som peker på en kategori som ikke finnes — og det
  // er nettopp den avvisningen som en gang låste synken i en usynlig
  // retry-løkke, så mocken må håndheve den for at testene skal være ekte.
  function catFkError(db, table, payload) {
    if (table !== 'items' && table !== 'groups' && table !== 'ideas') return null;
    var cat = payload && payload.cat_id;
    if (!cat) return null;
    var rows = db[table] || [];
    for (var i = 0; i < rows.length; i++) if (rows[i].id === cat) return null;
    return { code: '23503', message: 'insert or update on table "' + table +
      '" violates foreign key constraint "' + table + '_cat_id_fkey"' };
  }
  var TYPE_OF_TABLE = { universes: 'universe', groups: 'group', cards: 'card', items: 'item', ideas: 'idea',
    note_projects: 'note_project', note_folders: 'note_folder', notes: 'note',
    object_links: 'object_link' };
  // Speiler guard_object_insert: en gravlagt id kan ikke settes inn igjen.
  // Returneres som en feil (ikke et kast), med samme distinkte kode som
  // PostgREST gir for PT409, slik at klientens isTombstoneReject treffer.
  function tombstoneError(db, table, payload) {
    var type = TYPE_OF_TABLE[table];
    if (!type) return null;
    var rows = Array.isArray(payload) ? payload : [payload];
    for (var i = 0; i < rows.length; i++) {
      for (var j = 0; j < db.tombstones.length; j++) {
        if (db.tombstones[j].resource_type === type && db.tombstones[j].resource_id === rows[i].id) {
          return { code: 'PT409', message: 'gravlagt: ' + type + ' ' + rows[i].id + ' er permanent slettet' };
        }
      }
    }
    return null;
  }
  function applyInsert(db, table, uid, payload) {
    var rows = Array.isArray(payload) ? payload : [payload];
    // Objekt-tabellene har uuid-kolonner (som ekte Postgres): avvis ugyldige
    // id-er slik at klienten faktisk må generere UUID-er.
    var OBJ = { universes: 1, groups: 1, cards: 1, items: 1, ideas: 1,
      note_projects: 1, note_folders: 1, notes: 1, object_links: 1 };
    if (OBJ[table]) {
      for (var i = 0; i < rows.length; i++) {
        if (!UUID_RE.test(String(rows[i].id || ''))) {
          throw new Error('invalid input syntax for type uuid: "' + rows[i].id + '"');
        }
        for (var k = 0; k < db[table].length; k++) {
          if (db[table][k].id === rows[i].id) {
            throw new Error('duplicate key value violates unique constraint "' + table + '_pkey"');
          }
        }
      }
    }
    // Roller opprettes KUN av SECURITY DEFINER-veiene (aksept av invitasjon +
    // opprettelses-triggerne) — klienten har ingen INSERT-rett på memberships.
    if (table === 'memberships') throw new Error('permission denied for table memberships');
    rows.forEach(function (r) {
      var row = clone(r);
      row.owner_id = uid;
      // Opprettelse av subobjekt krever opprettelsesrett i forelderen.
      if (table === 'groups' && findU(db, row.universe_id) && !canCreateChild(db, 'universe', row.universe_id, uid))
        throw new Error('mangler tilgang til området');
      if (table === 'cards' && findG(db, row.group_id) && !canCreateChild(db, 'group', row.group_id, uid))
        throw new Error('mangler tilgang til mappen');
      if (table === 'items' && findC(db, row.card_id) && !canCreateChild(db, 'card', row.card_id, uid))
        throw new Error('mangler tilgang til listen');
      /* Notatene: å OPPRETTE spør FORELDEREN (docs/rettigheter-og-deling.md
         del 14). En notatbok krever opprettelsesrett i bokhyllen, et notat i
         notatboken sin — eller i bokhyllen, for et fritt notat. */
      if (table === 'note_folders') {
        if (findNP(db, row.project_id) && !canCreateChild(db, 'note_project', row.project_id, uid)) {
          throw new Error('mangler tilgang til bokhyllen');
        }
      }
      if (table === 'notes') {
        if ((findNP(db, row.project_id) || (row.folder_id && findNF(db, row.folder_id))) &&
            !canCreateNote(db, row.project_id, row.folder_id, uid)) {
          throw new Error('mangler tilgang til målet');
        }
      }
      /* Koblinger (docs/notater-plan.md): notatsiden må være MIN, listesiden
         må være LESBAR for meg, og begge målene må FINNES — fremmednøklene i
         databasen sier begge deler, og klienten skal møte det samme her. */
      if (table === 'object_links') {
        /* NØYAKTIG ÉN kolonne per side. Databasen har to `check`-vilkår
           (`object_links_one_note_side`/`object_links_one_list_side`), og uten
           dem her ville en rad med null eller to id-er på en side blitt tatt
           imot av mocken og avvist av produksjonen. */
        var antall = function (a) {
          return a.reduce(function (n, v) { return n + (v ? 1 : 0); }, 0);
        };
        if (antall([row.note_project_id, row.note_folder_id, row.note_id]) !== 1 ||
            antall([row.universe_id, row.group_id, row.card_id]) !== 1) {
          throw new Error('new row for relation "object_links" violates check constraint');
        }
        var noteRad = row.note_project_id
          ? (db.note_projects || []).find(function (x) { return x.id === row.note_project_id; })
          : row.note_folder_id
            ? (db.note_folders || []).find(function (x) { return x.id === row.note_folder_id; })
            : (db.notes || []).find(function (x) { return x.id === row.note_id; });
        var noteType = row.note_project_id ? 'note_project' : row.note_folder_id ? 'note_folder' : 'note';
        var noteId = row.note_project_id || row.note_folder_id || row.note_id;
        if (!noteRad) {
          throw new Error('insert or update on table "object_links" violates foreign key constraint');
        }
        // BEGGE sider må være LESBARE for meg. Koblingen er min egen, og en
        // snarvei til noe jeg ikke ser er enten støy eller en lekkasje.
        if (!canReadAny(db, noteType, noteId, uid)) throw new Error('mangler tilgang til notatobjektet');
        var listeType = row.universe_id ? 'universe' : row.group_id ? 'group' : 'card';
        var listeId = row.universe_id || row.group_id || row.card_id;
        var finnes = listeType === 'universe' ? findU(db, listeId)
          : listeType === 'group' ? findG(db, listeId) : findC(db, listeId);
        if (!finnes) {
          throw new Error('insert or update on table "object_links" violates foreign key constraint');
        }
        if (!canReadAny(db, listeType, listeId, uid)) throw new Error('mangler tilgang til listeobjektet');
      }
      if (table === 'notes' && row.folder_id) {
        var mappe = findNF(db, row.folder_id);
        /* Bokhyllen UTLEDES av notatboken (notes_fix_parent i
           users-and-sharing.sql): de to forelder-pekerne kan ikke motsi
           hverandre, ellers ville en kaskade fra feil bokhylle tatt notatet. */
        if (mappe) row.project_id = mappe.project_id;
      }
      /* Notat eller oppskrift (docs/oppskrifter.md): kokebokens `kind` er
         fasit, og kapitler og oppskrifter ARVER den — som note_child_kind i
         users-and-sharing.sql. Utledes, avvises ikke. */
      if (table === 'note_projects' || table === 'note_folders' || table === 'notes') {
        var kindFra = table === 'note_projects' ? null : findNP(db, row.project_id);
        row.kind = kindFra ? (kindFra.kind || 'note') : (row.kind === 'recipe' ? 'recipe' : 'note');
        if (table === 'notes' && row.recipe != null &&
            (typeof row.recipe !== 'object' || Array.isArray(row.recipe))) {
          throw new Error('new row for relation "notes" violates check constraint "notes_recipe_chk"');
        }
        if (table === 'notes' && !('recipe' in row)) row.recipe = null;
        // `recipe_base` er et argument til en oppdatering, aldri en lagret verdi
        // (notes_recipe_base_transient_chk).
        if (table === 'notes' && row.recipe_base != null) {
          throw new Error('new row for relation "notes" violates check constraint "notes_recipe_base_transient_chk"');
        }
        if (table === 'notes') { delete row.recipe_base; row.recipe_seen = {}; }
      }
      // Nye objekter arver invitasjonspolicy dynamisk → lagres som 'inherit'.
      if (!row.invite_policy && (table === 'universes' || table === 'groups'
          || table === 'note_projects' || table === 'note_folders' || table === 'notes')) {
        row.invite_policy = 'inherit';
      }
      db[table].push(row);
      // Opprettelses-triggerne: oppretteren blir eier — med mindre rollen alt
      // er ARVET ovenfra (da ville en egen rad bare duplisert medlemslisten).
      if (table === 'universes') seedRole(db, uid, { universe_id: row.id }, row.pos);
      if (table === 'groups' && !isUniverseOwner(db, row.universe_id, uid))
        seedRole(db, uid, { group_id: row.id }, row.pos);
      if (table === 'note_projects') {
        seedRole(db, uid, { note_project_id: row.id }, row.pos);
        libAfterBook(db, row);   // note_projects_recipe_library
      }
      if (table === 'note_folders' && !isNoteProjectOwner(db, row.project_id, uid))
        seedRole(db, uid, { note_folder_id: row.id }, row.pos);
      if (table === 'notes'
          && !(row.folder_id && isNoteFolderOwner(db, row.folder_id, uid))
          && !isNoteProjectOwner(db, row.project_id, uid))
        seedRole(db, uid, { note_id: row.id }, row.pos);
    });
  }
  function seedRole(db, uid, target, pos) {
    var dup = db.memberships.find(function (m) {
      return m.user_id === uid && m.universe_id === (target.universe_id || null) &&
             m.group_id === (target.group_id || null) &&
             m.note_project_id === (target.note_project_id || null) &&
             m.note_folder_id === (target.note_folder_id || null) &&
             m.note_id === (target.note_id || null);
    });
    if (dup) return;
    db.memberships.push({
      id: newId('mem'), user_id: uid,
      universe_id: target.universe_id || null, group_id: target.group_id || null,
      note_project_id: target.note_project_id || null,
      note_folder_id: target.note_folder_id || null,
      note_id: target.note_id || null,
      role: 'owner', pos: pos || 0, created_at: Date.now(),
    });
  }

  function applyUpdate(db, table, uid, patch, filters) {
    var list = db[table];
    list.forEach(function (row) {
      if (!matches(row, filters)) return;
      if (table === 'profiles') {
        // Som RLS-policyen: kun egen rad, og kun display_name/avatar kan endres
        // (e-post går via auth.updateUser).
        if (row.id !== uid) return;
        if ('display_name' in patch) row.display_name = patch.display_name;
        if ('avatar' in patch) row.avatar = patch.avatar;
        return;
      }
      if (table === 'notifications') {
        // Som kolonne-granten + RLS: kun mine egne rader, og kun `read_at`.
        if (row.user_id !== uid) return;
        if ('read_at' in patch) row.read_at = patch.read_at;
        return;
      }
      if (table === 'memberships') {
        // Kun egen rad, og kun den PERSONLIGE posisjonen. Roller endres via RPC.
        if (row.user_id !== uid) return;
        if ('role' in patch && patch.role !== row.role) throw new Error('roller endres kun via set_member_role()');
        if (('library_share_id' in patch && patch.library_share_id !== (row.library_share_id || null)) ||
            ('library_base_role' in patch && patch.library_base_role !== (row.library_base_role || null)))
          throw new Error('medlemskapets bibliotekmerke endres kun av serveren');
        if ('pos' in patch) row.pos = patch.pos;
        return;
      }
      if (table === 'ideas') {
        // Idéer deles aldri: RLS er `owner_id = auth.uid()`, og da står bare
        // registrene igjen (ideas_before_update i users-and-sharing.sql).
        if (row.owner_id !== uid) return;
        if ('owner_id' in patch && patch.owner_id !== row.owner_id) throw new Error('owner_id (oppretter) kan ikke endres');
        if (regNewer(patch.ts, patch.org, row.ts, row.org)) {
          if ('text' in patch) row.text = patch.text;
          if ('is_cat' in patch) row.is_cat = patch.is_cat;
          if ('collapsed' in patch) row.collapsed = patch.collapsed;
          if ('trashed' in patch) row.trashed = patch.trashed;
          row.ts = patch.ts; row.org = patch.org;
        }
        if (regNewer(patch.pos_ts, patch.pos_org, row.pos_ts, row.pos_org)) {
          if ('pos' in patch) row.pos = patch.pos;
          if ('cat_id' in patch) row.cat_id = patch.cat_id;
          row.pos_ts = patch.pos_ts; row.pos_org = patch.pos_org;
        }
        return;
      }
      /* Notatene: samme felt-LWW som listene, og fra og med delingsrunden de
         samme CAPABILITY-spørsmålene (*_before_update i users-and-sharing.sql).
         `archived` er INNHOLD (reversibelt, krever bare redigeringsrett);
         `trashed` krever SLETTERETT. Forelder-pekerne rir på
         posisjonsregisteret. */
      if (table === 'note_projects' || table === 'note_folders' || table === 'notes') {
        var ntype = table === 'note_projects' ? 'note_project'
          : table === 'note_folders' ? 'note_folder' : 'note';
        if (!canReadAny(db, ntype, row.id, uid)) return;   // usynlig rad → ingen skriving
        if ('owner_id' in patch && patch.owner_id !== row.owner_id) throw new Error('owner_id (oppretter) kan ikke endres');
        if ('locked' in patch && patch.locked !== row.locked && !canManageLock(db, ntype, row.id, uid))
          throw new Error('mangler myndighet til å låse/åpne');
        if ('unlocked' in patch && patch.unlocked !== row.unlocked && !canManageLockException(db, ntype, row.id, uid))
          throw new Error('mangler myndighet til å endre unntak');
        if ('invite_policy' in patch && patch.invite_policy !== row.invite_policy
            && !canManageInvitePolicy(db, ntype, row.id, uid))
          throw new Error('mangler myndighet til å endre invitasjonspolicy');
        if ('trashed' in patch && patch.trashed !== row.trashed && !canDeleteObject(db, ntype, row.id, uid))
          throw new Error('mangler myndighet til å slette objektet');
        /* EN FLYTTING er at notatboken endrer seg — eller bokhyllen for et
           FRITT notat. At bokhyllen alene endrer seg for et notat i en
           notatbok er invarianten (kaskaden), ikke brukerens handling. */
        var flyttet = table === 'note_folders'
          ? ('project_id' in patch && patch.project_id !== row.project_id)
          : (table === 'notes' && (('folder_id' in patch && (patch.folder_id || null) !== (row.folder_id || null))
             || (!row.folder_id && !patch.folder_id && 'project_id' in patch && patch.project_id !== row.project_id)));
        /* Ingen flytting mellom notater og oppskrifter (note_child_kind).
           `kind` selv er uforanderlig — en patch på den overses. */
        if (table !== 'note_projects') {
          var maalProsjekt = 'folder_id' in patch && patch.folder_id && findNF(db, patch.folder_id)
            ? findNF(db, patch.folder_id).project_id
            : ('project_id' in patch ? patch.project_id : row.project_id);
          var maal = findNP(db, maalProsjekt);
          if (maal && (maal.kind || 'note') !== (row.kind || 'note')) {
            throw new Error('kan ikke flytte mellom notater og oppskrifter');
          }
        }
        if (flyttet) {
          if (!canMoveNoteObject(db, ntype, row.id, uid)) throw new Error('mangler myndighet til å flytte');
          var okMaal = table === 'note_folders'
            ? canCreateChild(db, 'note_project', patch.project_id, uid)
            : canCreateNote(db, patch.project_id != null ? patch.project_id : row.project_id,
                            'folder_id' in patch ? patch.folder_id : row.folder_id, uid);
          if (!okMaal) throw new Error('mangler tilgang til målet');
        }
        var nContent = canEditContent(db, ntype, row.id, uid);
        var nReorder = canReorderInParent(db, ntype, row.id, uid);
        /* En oppskrift skrives bare over versjonen den er flettet mot
           (`recipe_base` i notes_before_update); uten argument gjelder LWW. */
        var utdatert = table === 'notes' && row.kind === 'recipe' && patch.recipe_base != null
          && patch.recipe_base !== (row.ts || 0) + ':' + (row.org || '');
        var forrige = table === 'notes' ? { title: row.title, recipe: row.recipe, org: row.org } : null;
        if (nContent && !utdatert && regNewer(patch.ts, patch.org, row.ts, row.org)) {
          if ('recipe' in patch && patch.recipe != null &&
              (typeof patch.recipe !== 'object' || Array.isArray(patch.recipe))) {
            throw new Error('new row for relation "notes" violates check constraint "notes_recipe_chk"');
          }
          ['name', 'title', 'body', 'recipe', 'collapsed', 'trashed', 'archived'].forEach(function (k) {
            if (k in patch) row[k] = patch[k];
          });
          if (table === 'notes') row.recipe_seen = row.kind === 'recipe' && patch.recipe_base == null ? {} : recipeSeenAdd(row);
          row.ts = patch.ts; row.org = patch.org;
        }
        /* `flyttet` er allerede godkjent (kilde + mål) over. Søsken-vakten
           spør den GAMLE forelderen, og ville ellers stille rullet flyttingen
           tilbake for den som eier objektet direkte uten å se nivået over —
           se kommentaren i note_folders_before_update. */
        if ((nReorder || flyttet) && regNewer(patch.pos_ts, patch.pos_org, row.pos_ts, row.pos_org)) {
          ['pos', 'project_id', 'folder_id'].forEach(function (k) {
            if (k in patch) row[k] = patch[k];
          });
          row.pos_ts = patch.pos_ts; row.pos_org = patch.pos_org;
        }
        if (forrige) recipeKeepOverwritten(db, row, forrige);
        /* SIST, på den ferdige raden — som notes_before_update: et notat i en
           notatbok ligger i notatbokens bokhylle, uansett hva klienten skrev. */
        if (table === 'notes' && row.folder_id) {
          var bok = (db.note_folders || []).find(function (f) { return f.id === row.folder_id; });
          if (bok) row.project_id = bok.project_id;
        }
        /* … og flyttes en NOTATBOK, følger notatene med (note_folders_cascade).
           `(pos_ts, pos_org)` er ETT register: hele paret velges atomisk, aldri
           tidsstempelet fra den ene og `org` fra den andre. */
        if (table === 'note_folders') {
          (db.notes || []).forEach(function (n) {
            if (n.folder_id !== row.id || n.project_id === row.project_id) return;
            n.project_id = row.project_id;
            if (regNewer(row.pos_ts, row.pos_org, n.pos_ts, n.pos_org)) {
              n.pos_ts = row.pos_ts;
              n.pos_org = row.pos_org;
            }
          });
        }
        return;
      }
      var type = table === 'universes' ? 'universe' : table === 'groups' ? 'group'
               : table === 'cards' ? 'card' : 'item';
      var canContent = canEditContent(db, type, row.id, uid);
      var canReorder = canReorderInParent(db, type, row.id, uid);
      // Oppretter (owner_id) er uforanderlig og gir ingen rettigheter.
      if ('owner_id' in patch && patch.owner_id !== row.owner_id) throw new Error('owner_id (oppretter) kan ikke endres');
      // Priviligerte kolonner — endres kun av rett autoritet.
      if ('locked' in patch && patch.locked !== row.locked && !canManageLock(db, type, row.id, uid)) throw new Error('mangler myndighet til å låse/åpne');
      if ('unlocked' in patch && patch.unlocked !== row.unlocked && !canManageLockException(db, type, row.id, uid)) throw new Error('mangler myndighet til å endre unntak');
      if ('invite_policy' in patch && patch.invite_policy !== row.invite_policy && !canManageInvitePolicy(db, type, row.id, uid)) throw new Error('mangler myndighet til å endre invitasjonspolicy');
      // Sletting til felles søppel krever destruktiv myndighet.
      if ('trashed' in patch && patch.trashed !== row.trashed && !canDeleteObject(db, type, row.id, uid))
        throw new Error('mangler myndighet til å slette objektet');
      // Mappen bytter område KUN via move_group().
      if (type === 'group' && 'universe_id' in patch && patch.universe_id !== row.universe_id)
        throw new Error('mapper flyttes mellom områder med move_group()');
      // Flytting av liste/listepunkt til ny forelder: rettigheter i BÅDE kilde og mål.
      var pcol = type === 'card' ? 'group_id' : type === 'item' ? 'card_id' : null;
      var ptype = type === 'card' ? 'group' : type === 'item' ? 'card' : null;
      if (pcol && pcol in patch && patch[pcol] !== row[pcol]) {
        if (!canEditContent(db, ptype, row[pcol], uid)) throw new Error('mangler tilgang til kilde-' + ptype);
        if (!canCreateChild(db, ptype, patch[pcol], uid)) throw new Error('mangler tilgang til mål-' + ptype);
      }
      // content-register: kun ved can_edit_content OG nyere register.
      if (canContent && regNewer(patch.ts, patch.org, row.ts, row.org)) {
        if ('name' in patch) row.name = patch.name;
        if ('title' in patch) row.title = patch.title;
        if ('text' in patch) row.text = patch.text;
        if ('done' in patch) row.done = patch.done;
        if ('responsible' in patch) row.responsible = patch.responsible;
        if ('start_at' in patch) row.start_at = patch.start_at;
        if ('due_at' in patch) row.due_at = patch.due_at;
        if ('lock_times' in patch) row.lock_times = patch.lock_times;
        if ('collapsed' in patch) row.collapsed = patch.collapsed;
        if ('is_cat' in patch) row.is_cat = patch.is_cat;
        if ('trashed' in patch) row.trashed = patch.trashed;
        row.ts = patch.ts; row.org = patch.org;
      }
      // label-register (cards): også innhold → can_edit_content.
      if (table === 'cards' && canContent && regNewer(patch.lab_ts, patch.lab_org, row.lab_ts, row.lab_org)) {
        if ('k' in patch) row.k = patch.k;
        if ('p' in patch) row.p = patch.p;
        row.lab_ts = patch.lab_ts; row.lab_org = patch.lab_org;
      }
      // pos-register (+ forelder følger posisjon): kun ved can_reorder OG nyere.
      if (canReorder && regNewer(patch.pos_ts, patch.pos_org, row.pos_ts, row.pos_org)) {
        if ('pos' in patch) row.pos = patch.pos;
        if ('group_id' in patch) row.group_id = patch.group_id;
        if ('card_id' in patch) row.card_id = patch.card_id;
        if ('cat_id' in patch) row.cat_id = patch.cat_id;
        row.pos_ts = patch.pos_ts; row.pos_org = patch.pos_org;
      }
    });
  }
  /* ---------------- Automatisk tømming av søppelkassene ----------------
     Speiler seksjon 9g i users-and-sharing.sql (docs/trash.md):
       • `stampTrashClock` er `stamp_trash_clock`-triggeren — serverens klokke
         settes når `trashed` blir sann, nullstilles når raden gjenopprettes,
         og det klienten selv sender overses. Den kjøres som en etterpass over
         alle søppeltabellene etter hver skriving (mockens tabeller er små).
       • `purgeExpiredTrash` er `purge_expired_trash`: fristen er valget til den
         som la raden i kassen (`trashed_by`, ellers `owner_id`), og den som
         slettet må FORTSATT ha sletterett. Selve slettingen er den vanlige
         veien (`applyDelete`): gravsteiner og kaskader som ved manuell tømming.
     `trashed_at` er millisekunder her, ikke timestamptz. */
  var TRASH_TABLES = ['universes', 'groups', 'cards', 'items', 'ideas',
    'note_projects', 'note_folders', 'notes'];
  var TRASH_DEFAULT_S = 30 * 24 * 3600;
  function stampTrashClock(db, uid, before) {
    TRASH_TABLES.forEach(function (t) {
      (db[t] || []).forEach(function (r) {
        var was = before && before[t] ? before[t][r.id] : undefined;
        if (!r.trashed) { delete r.trashed_at; delete r.trashed_by; return; }
        if (was && was.trashed) { r.trashed_at = was.trashed_at != null ? was.trashed_at : Date.now(); r.trashed_by = was.trashed_by || null; return; }
        r.trashed_at = Date.now();
        r.trashed_by = uid || null;
      });
    });
  }
  // Øyeblikksbildet `stampTrashClock` sammenligner mot: hva var allerede i kassen.
  function trashSnapshot(db) {
    var snap = {};
    TRASH_TABLES.forEach(function (t) {
      snap[t] = {};
      (db[t] || []).forEach(function (r) {
        if (r.trashed) snap[t][r.id] = { trashed: true, trashed_at: r.trashed_at, trashed_by: r.trashed_by };
      });
    });
    return snap;
  }
  function trashRetentionS(db, uid) {
    var p = (db.profiles || []).find(function (x) { return x.id === uid; });
    var v = p && p.user_metadata ? p.user_metadata.trash_retention : undefined;
    if (v == null || !/^[0-9]{1,9}$/.test(String(v))) return TRASH_DEFAULT_S;
    return Math.min(TRASH_DEFAULT_S, Number(v));
  }
  function purgeExpiredTrash(db, onlyUid) {
    var now = Date.now(), total = 0;
    TRASH_TABLES.forEach(function (t) {
      var type = TYPE_OF_TABLE[t];
      var doomed = (db[t] || []).filter(function (r) {
        if (!r.trashed || r.trashed_at == null) return false;
        var who = r.trashed_by || r.owner_id;
        if (onlyUid && who !== onlyUid) return false;
        if (r.trashed_at + trashRetentionS(db, who) * 1000 > now) return false;
        return type === 'idea' || canDeleteObject(db, type, r.id, who);
      });
      doomed.forEach(function (r) {
        // Kategorier tar ikke medlemmene med seg (`on delete set null`).
        if (t === 'groups' || t === 'items' || t === 'ideas') {
          db[t].forEach(function (x) { if (x.cat_id === r.id && x.id !== r.id) x.cat_id = null; });
        }
        applyDelete(db, t, r.trashed_by || r.owner_id, { id: { op: 'eq', val: r.id } });
        total++;
      });
    });
    return total;
  }

  // Gravstein (write_tombstone-triggeren). Idempotent, som `on conflict do update`.
  function writeTombstone(db, type, id) {
    // Koblingene til raden går med (`on delete cascade` på begge sider), og
    // hver kaskadert koblingsrad får sin EGEN gravstein — som i ekte Postgres,
    // der AFTER DELETE-triggeren fyrer per rad.
    if (type !== 'object_link') cascadeLinks(db, id);
    for (var i = 0; i < db.tombstones.length; i++) {
      if (db.tombstones[i].resource_type === type && db.tombstones[i].resource_id === id) {
        db.tombstones[i].ts = Date.now();
        return;
      }
    }
    db.tombstones.push({ resource_type: type, resource_id: id, ts: Date.now() });
  }
  // Fjern koblingene som peker på en rad som forsvinner, og gravlegg dem.
  function cascadeLinks(db, id) {
    if (!Array.isArray(db.object_links) || !db.object_links.length) return;
    var treff = db.object_links.filter(function (l) {
      return l.note_project_id === id || l.note_folder_id === id || l.note_id === id ||
             l.universe_id === id || l.group_id === id || l.card_id === id;
    });
    if (!treff.length) return;
    var vekk = {};
    treff.forEach(function (l) { vekk[l.id] = 1; });
    db.object_links = db.object_links.filter(function (l) { return !vekk[l.id]; });
    treff.forEach(function (l) { writeTombstone(db, 'object_link', l.id); });
  }
  function applyDelete(db, table, uid, filters) {
    // «Tøm varsler»: en ren sletting av MINE egne rader — ingen gravstein, og
    // ingen annen brukers historikk kan røres (RLS i produksjon).
    if (table === 'notifications') {
      var borte = {};
      db.notifications = db.notifications.filter(function (row) {
        if (row.user_id === uid && matches(row, filters)) { borte[row.id] = 1; return false; }
        return true;
      });
      // Som fremmednøkkelens kaskade: en avlyst plan tar leveringen med seg.
      db.push_deliveries = db.push_deliveries.filter(function (d) { return !borte[d.notification_id]; });
      return;
    }
    // «Slå av i denne nettleseren» — kun mine egne rader (RLS i produksjon).
    if (table === 'push_subscriptions') {
      var vekk = {};
      db.push_subscriptions = db.push_subscriptions.filter(function (row) {
        if (row.user_id === uid && matches(row, filters)) { vekk[row.id] = 1; return false; }
        return true;
      });
      db.push_deliveries = db.push_deliveries.filter(function (d) { return !vekk[d.subscription_id]; });
      return;
    }
    // Idéer: mine egne, uten capability-oppslag. `cat_id`-en er `on delete set
    // null` mot sin egen tabell — en oppløst kategori løsner medlemmene sine.
    if (table === 'ideas') {
      db.ideas = db.ideas.filter(function (row) {
        if (!matches(row, filters)) return true;
        if (row.owner_id !== uid) return true;
        writeTombstone(db, 'idea', row.id);
        db.ideas.forEach(function (d) { if (d.cat_id === row.id) d.cat_id = null; });
        return false;
      });
      return;
    }
    // Koblingene: mine egne. Ingen kaskade å gjøre — koblingen er en løvrad.
    if (table === 'object_links') {
      db.object_links = db.object_links.filter(function (row) {
        if (!matches(row, filters)) return true;
        if (row.owner_id !== uid) return true;
        writeTombstone(db, 'object_link', row.id);
        return false;
      });
      return;
    }
    /* Notatene: mine egne, uten capability-oppslag. `note_folders.project_id`
       og `notes.project_id` er `on delete cascade` (et notat uten prosjekt
       finnes ikke), mens `notes.folder_id` er `on delete set null` — en
       slettet mappe etterlater FRIE notater, den sletter dem ikke. */
    if (table === 'note_projects' || table === 'note_folders' || table === 'notes') {
      var kaskade = [];
      db[table] = db[table].filter(function (row) {
        if (!matches(row, filters)) return true;
        // Permanent sletting krever SLETTERETT (delete-policyen), ikke
        // eierskap på raden — notatene deles nå.
        if (!canDeleteObject(db, TYPE_OF_TABLE[table], row.id, uid)) return true;
        writeTombstone(db, TYPE_OF_TABLE[table], row.id);
        kaskade.push(row.id);
        return false;
      });
      kaskade.forEach(function (id) {
        if (table === 'note_projects') {
          db.note_folders = db.note_folders.filter(function (f) {
            if (f.project_id !== id) return true;
            writeTombstone(db, 'note_folder', f.id);
            return false;
          });
          db.notes = db.notes.filter(function (n) {
            if (n.project_id !== id) return true;
            writeTombstone(db, 'note', n.id);
            return false;
          });
        } else if (table === 'note_folders') {
          db.notes.forEach(function (n) { if (n.folder_id === id) n.folder_id = null; });
        }
      });
      // `note_updates.note_id` er `on delete cascade`: en logg uten notat
      // finnes ikke. Loggen har ingen egen gravstein — notatets holder.
      var levende = {};
      db.notes.forEach(function (n) { levende[n.id] = 1; });
      db.note_updates = db.note_updates.filter(function (u) { return levende[u.note_id]; });
      // Historikken hører til notatet på nøyaktig samme måte
      // (`note_versions.note_id` er `on delete cascade`).
      db.note_versions = (db.note_versions || []).filter(function (v) { return levende[v.note_id]; });
      return;
    }
    var type = table === 'universes' ? 'universe' : table === 'groups' ? 'group' : table === 'cards' ? 'card' : 'item';
    if (table === 'memberships') {
      db.memberships = db.memberships.filter(function (row) {
        if (!matches(row, filters)) return true;
        var mayManage = row.universe_id ? canManageMembers(db, 'universe', row.universe_id, uid)
                      : canManageMembers(db, 'group', row.group_id, uid);
        if (row.user_id !== uid && !mayManage) return true;
        // Siste-eier-invarianten gjelder også en rå sletting.
        if (row.universe_id && row.role === 'owner' && universeOwnerCount(db, row.universe_id) <= 1)
          throw new Error('området må ha minst én eier');
        return false;
      });
      return;
    }
    db[table] = db[table].filter(function (row) {
      if (!matches(row, filters)) return true;
      if (!canDeleteObject(db, type, row.id, uid)) return true; // behold (blokkert)
      writeTombstone(db, type, row.id);
      cascadeDelete(db, type, row.id);
      return false;
    });
  }
  // `on delete cascade` i ekte Postgres sletter barna RAD FOR RAD, så deres egen
  // AFTER DELETE-trigger fyrer og skriver gravstein for hvert enkelt barn.
  function cascadeDelete(db, type, id) {
    if (type === 'universe') {
      db.groups.filter(function (g) { return g.universe_id === id; }).forEach(function (g) { cascadeDelete(db, 'group', g.id); });
      db.groups = db.groups.filter(function (g) {
        if (g.universe_id !== id) return true;
        writeTombstone(db, 'group', g.id); return false;
      });
    } else if (type === 'group') {
      db.cards.filter(function (c) { return c.group_id === id; }).forEach(function (c) { cascadeDelete(db, 'card', c.id); });
      db.cards = db.cards.filter(function (c) {
        if (c.group_id !== id) return true;
        writeTombstone(db, 'card', c.id); return false;
      });
    } else if (type === 'card') {
      db.items = db.items.filter(function (i) {
        if (i.card_id !== id) return true;
        writeTombstone(db, 'item', i.id); return false;
      });
    }
    db.memberships = db.memberships.filter(function (m) {
      return !((type === 'universe' && m.universe_id === id) || (type === 'group' && m.group_id === id));
    });
    db.share_invites = db.share_invites.filter(function (s) {
      return !((type === 'universe' && s.universe_id === id) || (type === 'group' && s.group_id === id));
    });
  }

  /* ---------------- Samskrivingsloggen (docs/notater-plan.md) ----------------
     Speiler `note_crdt_load/_since/_push/_compact`: lesing krever
     `can_read_note`, skriving `can_edit_content('note', ...)`. Svaret bærer
     ALDRI forfatteren videre — i produksjon har klienten ikke engang
     kolonne-rettigheten til `author_id`.

     `mark` er mockens motstykke til `pg_snapshot_xmin(pg_current_snapshot())`.
     Her er alt serialisert i én tråd, så en enkel teller holder: en rad får
     tellerens verdi, og merket som gis ut er tellerens NESTE verdi. */
  function noteCrdtDenied(db, id, uid, write) {
    if (!canReadNote(db, id, uid)) throw new Error('ingen lesetilgang til notatet');
    if (write && !canEditContent(db, 'note', id, uid)) throw new Error('mangler skriverett i notatet');
  }
  function noteCrdtRows(db, id, mark) {
    return db.note_updates
      .filter(function (u) { return u.note_id === id && (mark == null || u.xid >= Number(mark)); })
      .sort(function (a, b) { return a.xid - b.xid; })
      .map(function (u) { return { id: u.id, u: u.payload }; });
  }
  function noteCrdtLoad(db, id, uid, mark) {
    noteCrdtDenied(db, id, uid, false);
    return { mark: String(db.note_mark), updates: noteCrdtRows(db, id, mark) };
  }
  function noteCrdtPush(db, id, uid, rows) {
    noteCrdtDenied(db, id, uid, true);
    var n = 0;
    (rows || []).forEach(function (r) {
      if (!r || !r.id || typeof r.u !== 'string') return;
      if (db.note_updates.some(function (u) { return u.id === r.id; })) return;  // on conflict do nothing
      db.note_updates.push({ id: r.id, note_id: id, author_id: uid, payload: r.u, xid: db.note_mark });
      n++;
    });
    db.note_mark++;
    return { written: n, mark: String(db.note_mark) };
  }
  function noteCrdtCompact(db, id, uid, rowId, snapshot, ids) {
    noteCrdtDenied(db, id, uid, true);
    if (!db.note_updates.some(function (u) { return u.id === rowId; })) {
      db.note_updates.push({ id: rowId, note_id: id, author_id: uid, payload: snapshot, xid: db.note_mark });
    }
    var vekk = {};
    (ids || []).forEach(function (x) { if (x !== rowId) vekk[x] = 1; });
    var f = db.note_updates.length;
    db.note_updates = db.note_updates.filter(function (u) { return !(u.note_id === id && vekk[u.id]); });
    db.note_mark++;
    return { removed: f - db.note_updates.length, mark: String(db.note_mark) };
  }


  /* ---------------- Notathistorikken (docs/notater-plan.md) ----------------
     Speiler `note_versions_list/_get/_save/_pin`: lesing krever
     `can_read_note`, skriving `can_edit_content('note', ...)`. Forfatteren
     følger aldri med ut — i produksjon returnerer ingen av de fire
     `author_id`.

     `fingerprint` gjør skrivingen idempotent mot det FERSKESTE bildet, og
     uttynningen er den samme tre-lags regelen som i SQL-en: alt den siste
     timen, ett per time det siste døgnet, ett per døgn eldre enn det — og et
     hardt tak. Merkede bilder står utenfor alle fire. */
  var NOTE_VERSIONS_KEEP = 60;
  var NOTE_VERSIONS_PIN_MAX = 20;

  function noteVersionDenied(db, id, uid, write) {
    if (!canReadNote(db, id, uid)) throw kode(new Error('ingen lesetilgang til notatet'), '42501');
    if (write && !canEditContent(db, 'note', id, uid)) {
      throw kode(new Error('mangler skriverett i notatet'), '42501');
    }
  }
  function kode(err, c) { err.code = c; return err; }
  function noteVersionRows(db, id) {
    return db.note_versions.filter(function (v) { return v.note_id === id; })
      .sort(function (a, b) { return b.created_at - a.created_at || (a.id < b.id ? 1 : -1); });
  }
  function noteVersionFingerprint(title, doc) {
    var s = (title || '') + '\n' + JSON.stringify(doc);
    var h1 = 2166136261, h2 = 5381;
    for (var i = 0; i < s.length; i++) {
      h1 = (h1 ^ s.charCodeAt(i)) >>> 0;
      h1 = (h1 + ((h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24))) >>> 0;
      h2 = (((h2 << 5) + h2) + s.charCodeAt(i)) >>> 0;
    }
    return s.length + ':' + h1.toString(36) + h2.toString(36);
  }
  function noteVersionBucket(at, naa) {
    var d = new Date(at);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var dag = d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());
    return at > naa - 24 * 3600 * 1000 ? dag + pad(d.getUTCHours()) : dag;
  }
  function noteVersionsPrune(db, id) {
    var naa = Date.now();
    var rader = noteVersionRows(db, id);
    var vekk = {};
    var sett = {};
    rader.forEach(function (v) {
      if (v.pinned) return;
      if (v.created_at > naa - 3600 * 1000) return;      // den siste timen står urørt
      var b = noteVersionBucket(v.created_at, naa);
      if (sett[b]) vekk[v.id] = 1; else sett[b] = 1;     // radene er nyeste først
    });
    var igjen = 0;
    rader.forEach(function (v) {
      if (v.pinned || vekk[v.id]) return;
      igjen++;
      if (igjen > NOTE_VERSIONS_KEEP) vekk[v.id] = 1;
    });
    db.note_versions = db.note_versions.filter(function (v) { return !vekk[v.id]; });
  }
  function noteVersionsList(db, id, uid) {
    noteVersionDenied(db, id, uid, false);
    return {
      versions: noteVersionRows(db, id).map(function (v) {
        return { id: v.id, at: v.created_at, title: v.title,
                 excerpt: v.excerpt, chars: v.chars, pinned: !!v.pinned };
      }),
      pinMax: NOTE_VERSIONS_PIN_MAX,
    };
  }
  function noteVersionGet(db, id, uid, vid) {
    noteVersionDenied(db, id, uid, false);
    var v = db.note_versions.filter(function (r) { return r.id === vid && r.note_id === id; })[0];
    if (!v) return null;
    return { id: v.id, at: v.created_at, title: v.title, doc: v.doc,
             chars: v.chars, pinned: !!v.pinned };
  }
  function noteVersionPinnedCount(db, id, unntatt) {
    return db.note_versions.filter(function (v) {
      return v.note_id === id && v.pinned && v.id !== unntatt;
    }).length;
  }
  function noteVersionSave(db, id, uid, p) {
    noteVersionDenied(db, id, uid, true);
    if (!p.p_doc || typeof p.p_doc !== 'object') {
      throw kode(new Error('et bilde uten dokument'), '22023');
    }
    var merk = !!p.p_pinned;
    if (merk && noteVersionPinnedCount(db, id, null) >= NOTE_VERSIONS_PIN_MAX) {
      throw kode(new Error('for mange merkede bilder'), '54000');
    }
    var fp = noteVersionFingerprint(p.p_title, p.p_doc);
    var siste = noteVersionRows(db, id)[0];
    if (siste && siste.fingerprint === fp) {
      if (merk && !siste.pinned) siste.pinned = true;
      return { id: siste.id, created: false, pinned: merk || !!siste.pinned };
    }
    var nyId = p.p_id;
    // `on conflict (id) do nothing`, som serveren: den samme id-en to ganger
    // legger ikke inn en dublett.
    if (db.note_versions.some(function (v) { return v.id === nyId; })) {
      return { id: nyId, created: false, pinned: merk };
    }
    db.note_versions.push({
      id: nyId, note_id: id, author_id: uid,
      title: String(p.p_title == null ? '' : p.p_title).slice(0, 2000),
      doc: p.p_doc,
      excerpt: String(p.p_excerpt == null ? '' : p.p_excerpt).slice(0, 400),
      chars: Math.max(0, p.p_chars || 0),
      fingerprint: fp, pinned: merk, created_at: Date.now(),
    });
    noteVersionsPrune(db, id);
    return { id: nyId, created: true, pinned: merk };
  }
  // recipe_seen_add: stemplene til versjonene raden bygger på, de 20 nyeste.
  function recipeSeenAdd(row) {
    var seen = Object.assign({}, row.recipe_seen);
    seen[row.org || ''] = row.ts || 0;
    return Object.fromEntries(Object.entries(seen)
      .sort(function (a, b) { return b[1] - a[1]; }).slice(0, 20));
  }
  /* notes_recipe_keep: skrev en ANNEN enhet over oppskriften, legges den
     forrige versjonen i historikken — uten forfatter, med det samme
     fingeravtrykket som en lagring fra klienten. */
  function recipeKeepOverwritten(db, row, forrige) {
    if (row.kind !== 'recipe' || forrige.recipe == null || row.org === forrige.org) return;
    if (JSON.stringify(row.recipe) === JSON.stringify(forrige.recipe) && row.title === forrige.title) return;
    var fp = noteVersionFingerprint(forrige.title, forrige.recipe);
    var siste = noteVersionRows(db, row.id)[0];
    if (siste && siste.fingerprint === fp) return;
    var tekst = recipePlainText(forrige.recipe);
    db.note_versions.push({
      id: newUuid(), note_id: row.id, author_id: null,
      title: String(forrige.title || '').slice(0, 2000), doc: clone(forrige.recipe),
      excerpt: tekst.replace(/\s+/g, ' ').slice(0, 400), chars: tekst.length,
      fingerprint: fp, pinned: false, created_at: Date.now(),
    });
    noteVersionsPrune(db, row.id);
  }
  // recipe_plain_text: lesestrømmen — beskrivelsen, underinndelingene med
  // linjene sine og hovednivået sist.
  function recipePlainText(doc) {
    var deler = [];
    var arr = function (x) { return Array.isArray(x) ? x : []; };
    var linje = function (l) {
      return [l.q != null ? String(l.q) : (l.qs || ''), l.u || '', l.t || ''].filter(Boolean).join(' ');
    };
    if (doc && doc.desc) deler.push(doc.desc);
    ['ing', 'step'].forEach(function (k) {
      var sec = doc && doc[k] && typeof doc[k] === 'object' ? doc[k] : {};
      arr(sec.subs).forEach(function (u) {
        if (u && u.name) deler.push(u.name);
        arr(u && u.items).forEach(function (l) { if (l && linje(l)) deler.push(linje(l)); });
      });
      arr(sec.items).forEach(function (l) { if (l && linje(l)) deler.push(linje(l)); });
    });
    return deler.join('\n');
  }
  function noteVersionPin(db, id, uid, vid, pinned) {
    noteVersionDenied(db, id, uid, true);
    var merk = !!pinned;
    if (merk && noteVersionPinnedCount(db, id, vid) >= NOTE_VERSIONS_PIN_MAX) {
      throw kode(new Error('for mange merkede bilder'), '54000');
    }
    var v = db.note_versions.filter(function (r) { return r.id === vid && r.note_id === id; })[0];
    if (v) v.pinned = merk;
    if (v && !merk) noteVersionsPrune(db, id);
    return { id: vid, pinned: merk, changed: !!v };
  }

  /* ---------------- Kokebokbiblioteket (docs/oppskrifter.md, «Hele biblioteket») ----------------
     Speiler seksjon 9h i users-and-sharing.sql: en deling er en OPPSKRIFT på
     vanlige bokroller, ikke en rolle selv. Vanlig deling gir MEDLEM på alle
     eierens kokebøker; felles (`mutual`) gir EIER begge veier. Nye kokebøker
     deles i det de lages. En rad merkes (`library_share_id`) bare når
     biblioteket gir MER enn den individuelle rollen (`library_base_role`), og
     en avslutning setter raden tilbake til den — aldri den siste eieren. */
  function libShares(db) {
    if (!Array.isArray(db.recipe_library_shares)) db.recipe_library_shares = [];
    return db.recipe_library_shares;
  }
  function libFind(db, id) { return libShares(db).find(function (s) { return s.id === id; }) || null; }
  function libIsInvitee(db, s, uid) {
    if (s.member_id) return s.member_id === uid;
    return String(s.invitee_email).toLowerCase() === String(emailOf(db, uid) || '').toLowerCase();
  }
  function libBooksOf(db, owner) {
    // Bare det oppretteren FORTSATT eier (recipe_library_apply).
    return (db.note_projects || []).filter(function (p) {
      return p.owner_id === owner && p.kind === 'recipe' && isNoteProjectOwner(db, p.id, owner);
    })
      .map(function (p) { return p.id; });
  }
  function libGrantBook(db, bookId, userId, role, shareId) {
    if (!userId) return;
    var ex = db.memberships.find(function (m) { return m.user_id === userId && m.note_project_id === bookId; });
    if (!ex) {
      db.memberships.push({ id: newId('mem'), user_id: userId,
        universe_id: null, group_id: null, note_project_id: bookId, note_folder_id: null, note_id: null,
        role: role, pos: nextPersonalPos(db, userId), created_at: Date.now(),
        library_share_id: shareId, library_base_role: null });
    } else if (role === 'owner' && ex.role === 'member') {
      if (!ex.library_share_id) { ex.library_base_role = ex.role; ex.library_share_id = shareId; }
      ex.role = 'owner';
    }
  }
  function libApply(db, s) {
    if (!s || s.status !== 'accepted') return;
    libBooksOf(db, s.owner_id).forEach(function (b) {
      libGrantBook(db, b, s.member_id, s.mutual ? 'owner' : 'member', s.id);
    });
    if (s.mutual) libBooksOf(db, s.member_id).forEach(function (b) { libGrantBook(db, b, s.owner_id, 'owner', s.id); });
  }
  function libTakeBack(db, shareId) {
    db.memberships.filter(function (m) { return m.library_share_id === shareId; }).forEach(function (m) {
      var sisteEier = m.role === 'owner' && noteProjectOwnerCount(db, m.note_project_id) <= 1;
      if (!sisteEier && !m.library_base_role) {
        db.memberships = db.memberships.filter(function (x) { return x !== m; });
        return;
      }
      if (!sisteEier) m.role = m.library_base_role;
      m.library_share_id = null; m.library_base_role = null;
    });
  }
  // Kontosletting (recipe_library_end_account): det den slettede delte, tas
  // tilbake; i et felles bibliotek beholder den andre eierskapet, individuelt.
  function libEndAccount(db, uid) {
    var em = String(emailOf(db, uid) || '').toLowerCase();
    libShares(db).forEach(function (s) {
      if (s.status !== 'accepted' || !(s.owner_id === uid || s.member_id === uid)) return;
      if (s.mutual) {
        db.memberships.forEach(function (m) {
          if (m.library_share_id === s.id && m.user_id !== uid) { m.library_share_id = null; m.library_base_role = null; }
        });
      } else libTakeBack(db, s.id);
    });
    db.recipe_library_shares = libShares(db).filter(function (s) {
      return !(s.owner_id === uid || s.member_id === uid ||
               (s.status === 'pending' && !s.member_id && String(s.invitee_email).toLowerCase() === em));
    });
  }
  function libAfterBook(db, book) {
    if (!book || book.kind !== 'recipe' || !book.owner_id) return;
    if (!isNoteProjectOwner(db, book.id, book.owner_id)) return;
    libShares(db).forEach(function (s) {
      if (s.status !== 'accepted') return;
      if (s.owner_id === book.owner_id) libGrantBook(db, book.id, s.member_id, s.mutual ? 'owner' : 'member', s.id);
      else if (s.mutual && s.member_id === book.owner_id) libGrantBook(db, book.id, s.owner_id, 'owner', s.id);
    });
  }
  // Gir et aktivt bibliotek brukeren eierskap på kokeboken nå, merket rad
  // eller ikke (recipe_library_owner_held)? Nedgraderes ikke enkeltvis.
  function libOwnerHeld(db, bookId, userId) {
    if (db.memberships.some(function (m) {
      return m.note_project_id === bookId && m.user_id === userId && m.role === 'owner' && m.library_share_id;
    })) return true;
    var b = (db.note_projects || []).find(function (p) { return p.id === bookId; });
    if (!b || b.kind !== 'recipe' || !isNoteProjectOwner(db, b.id, b.owner_id)) return false;
    return libShares(db).some(function (s) {
      return s.status === 'accepted' && s.mutual && libPair(s, b.owner_id, userId);
    });
  }
  // En INDIVIDUELL bokrolle — ikke bare en bibliotekets (note_project_individual_member).
  function noteProjectIndividualMember(db, bookId, userId) {
    return db.memberships.some(function (m) {
      return m.note_project_id === bookId && m.user_id === userId &&
        (!m.library_share_id || m.library_base_role);
    });
  }
  function libPair(s, a, b) {
    return (s.owner_id === a && s.member_id === b) || (s.owner_id === b && s.member_id === a);
  }
  function libInvite(db, uid, email, mutual) {
    var em = String(email || '').toLowerCase().trim();
    mutual = !!mutual;
    if (em === '' || em.indexOf('@') < 0) throw new Error('ugyldig e-postadresse');
    if (em === String(emailOf(db, uid) || '').toLowerCase()) throw new Error('kan ikke dele med deg selv');
    var target = (db.profiles.find(function (x) { return String(x.email).toLowerCase() === em; }) || {}).id || null;
    if (target) {
      if (libShares(db).some(function (x) { return x.status === 'accepted' && x.mutual && libPair(x, uid, target); }))
        throw new Error('dere har allerede et felles kokebokbibliotek');
      if (!mutual && libShares(db).some(function (x) {
        return x.status === 'accepted' && x.owner_id === uid && x.member_id === target;
      })) throw new Error('du deler allerede kokebokbiblioteket med denne personen');
    }
    // Én ventende per adresse; en ny FORM får en ny id (mottakeren godtar
    // bare nøyaktig det hen så).
    var s = libShares(db).find(function (x) {
      return x.status === 'pending' && x.owner_id === uid && String(x.invitee_email).toLowerCase() === em;
    });
    if (s && s.mutual !== mutual) { s.status = 'revoked'; s.responded_at = Date.now(); s = null; }
    if (s) { if (target) s.member_id = target; }
    else {
      s = { id: newId('lib'), owner_id: uid, invitee_email: em, member_id: target, mutual: mutual,
            status: 'pending', created_at: Date.now(), responded_at: null };
      libShares(db).push(s);
    }
    return { id: s.id, mutual: s.mutual, status: s.status, email: s.invitee_email };
  }
  function libAccept(db, uid, id, mutual) {
    if (mutual !== true && mutual !== false) throw new Error('delingsformen mangler');
    var s = libFind(db, id);
    if (!s) throw new Error('invitasjonen finnes ikke');
    if (s.status !== 'pending') throw new Error('invitasjonen er ikke lenger åpen');
    if (!libIsInvitee(db, s, uid)) throw new Error('invitasjonen er ikke til deg');
    if (!!s.mutual !== mutual) throw new Error('invitasjonen er endret');
    var andre = libShares(db).filter(function (x) { return x.status === 'accepted' && libPair(x, s.owner_id, uid); });
    if (!s.mutual && andre.some(function (x) { return x.mutual; }))
      throw new Error('dere har allerede et felles kokebokbibliotek');
    andre.forEach(function (x) {
      if (!(s.mutual || x.owner_id === s.owner_id)) return;
      db.memberships.forEach(function (m) { if (m.library_share_id === x.id) m.library_share_id = s.id; });
      x.status = 'revoked'; x.responded_at = Date.now();
    });
    s.status = 'accepted'; s.member_id = uid; s.responded_at = Date.now();
    libApply(db, s);
    return { id: s.id, mutual: s.mutual, status: 'accepted' };
  }
  function libDecline(db, uid, id) {
    var s = libFind(db, id);
    if (!s || s.status !== 'pending') throw new Error('invitasjonen er ikke åpen');
    if (!libIsInvitee(db, s, uid)) throw new Error('invitasjonen er ikke til deg');
    s.status = 'declined'; s.member_id = uid; s.responded_at = Date.now();
    return null;
  }
  function libEnd(db, uid, id) {
    var s = libFind(db, id);
    if (!s || (s.status !== 'pending' && s.status !== 'accepted'))
      throw new Error('fant ingen aktiv deling av kokebokbiblioteket');
    if (s.status === 'pending') {
      if (s.owner_id === uid) { s.status = 'revoked'; s.responded_at = Date.now(); return null; }
      if (libIsInvitee(db, s, uid)) {
        s.status = 'declined'; s.member_id = uid; s.responded_at = Date.now(); return null;
      }
      throw new Error('invitasjonen er ikke din');
    }
    if (uid !== s.owner_id && uid !== s.member_id) throw new Error('du er ikke med i denne delingen');
    libTakeBack(db, s.id);
    s.status = 'revoked'; s.responded_at = Date.now();
    return null;
  }
  // Det get_my_doc leverer (recipe_library_list): ventende og godtatte, begge
  // veier — og navnet på den andre først når den har godtatt.
  function libList(db, uid) {
    return libShares(db).filter(function (s) {
      if (s.status === 'accepted') return s.owner_id === uid || s.member_id === uid;
      if (s.status === 'pending') return s.owner_id === uid || libIsInvitee(db, s, uid);
      return false;
    }).sort(function (a, b) { return a.created_at - b.created_at; }).map(function (s) {
      var ut = s.owner_id === uid;
      return {
        id: s.id, dir: ut ? 'out' : 'in', status: s.status, mutual: !!s.mutual,
        email: !ut ? emailOf(db, s.owner_id)
          : s.status === 'accepted' ? (emailOf(db, s.member_id) || s.invitee_email) : s.invitee_email,
        name: !ut ? nameOf(db, s.owner_id) : s.status === 'accepted' ? nameOf(db, s.member_id) : null,
        created_at: s.created_at,
      };
    });
  }

  /* ---------------- RPC-er ---------------- */
  function nextPersonalPos(db, uid) {
    return db.memberships.filter(function (m) { return m.user_id === uid; })
      .reduce(function (a, m) { return Math.max(a, m.pos || 0); }, 0) + 1;
  }

  /* ---------------- Offentlige oppskriftslenker (docs/oppskrifter.md) ----------------
     Speiler seksjon 9f i users-and-sharing.sql: eiere lager, leser og trekker
     tilbake; alle (også uten innlogging) leser innholdet bak en gyldig
     nøkkel. En lenke lever bare så lenge målet finnes, ikke ligger i
     søppelkassen, og oppretteren fortsatt er eier. */
  var LINK_COL = { note_project: 'note_project_id', note_folder: 'note_folder_id', note: 'note_id' };
  function liveRow(r) { return !!r && !r.trashed && !r.archived; }
  function recipeObjLive(db, type, id) {
    if (type === 'note_project') {
      var p = findNP(db, id);
      return liveRow(p) && p.kind === 'recipe';
    }
    if (type === 'note_folder') {
      var f = findNF(db, id);
      return liveRow(f) && f.kind === 'recipe' && liveRow(findNP(db, f.project_id));
    }
    if (type === 'note') {
      var n = findN(db, id);
      return liveRow(n) && n.kind === 'recipe' && liveRow(findNP(db, n.project_id)) &&
        (!n.folder_id || !findNF(db, n.folder_id) || liveRow(findNF(db, n.folder_id)));
    }
    return false;
  }
  function recipeLinkRow(db, type, id) {
    var col = LINK_COL[type];
    return col ? (db.recipe_links || []).find(function (l) { return l[col] === id; }) || null : null;
  }
  /* Er objektet offentlig — gjennom sin egen lenke eller en lenger opp? Speiler
     `public` i get_my_doc. */
  function recipeObjPublic(db, type, o) {
    if (o.kind !== 'recipe' || !recipeObjLive(db, type, o.id)) return false;
    var up = type === 'note' ? [[type, o.id], ['note_folder', o.folder_id], ['note_project', o.project_id]]
      : type === 'note_folder' ? [[type, o.id], ['note_project', o.project_id]] : [[type, o.id]];
    return up.some(function (t) {
      var l = t[1] && recipeLinkRow(db, t[0], t[1]);
      return !!l && canManageMembers(db, t[0], t[1], l.created_by);
    });
  }
  /* Speiler triggerne `memberships_recipe_links`, `note_folders_recipe_links`
     og `notes_recipe_links`: en lenke hvis oppretter ikke lenger er eier av
     objektet, dør MED EN GANG — også om eierskapet kommer tilbake senere.
     Alle skrivinger går gjennom `transact`, så feiingen etter hver runde
     treffer det samme øyeblikket som triggerne. */
  function sweepRecipeLinks(db) {
    if (!Array.isArray(db.recipe_links) || !db.recipe_links.length) return;
    db.recipe_links = db.recipe_links.filter(function (l) {
      var type = l.note_project_id ? 'note_project' : l.note_folder_id ? 'note_folder' : 'note';
      return canManageMembers(db, type, l.note_project_id || l.note_folder_id || l.note_id, l.created_by);
    });
  }
  /* ---------------- Favoritter (users-and-sharing.sql 2d og 9f-2) ----------------
     `favoriteWrite` er `favorites_before_write` + RLS, `sweepFavorites` er
     fremmednøklenes kaskade og de utsatte triggerne: et slettet mål tar raden
     med seg, og tapt lesetilgang slår den av for godt. */
  var FAV_COL = { universe: 'universe_id', group: 'group_id', card: 'card_id',
    note_project: 'note_project_id', note_folder: 'note_folder_id', note: 'note_id' };
  var FAV_PREFIX = { universe: 'universe', group: 'group', card: 'card',
    note_project: 'noteProject', note_folder: 'noteFolder', note: 'note' };
  function favTargetOf(f) {
    var types = Object.keys(FAV_COL).filter(function (t) { return f[FAV_COL[t]]; });
    return types.length === 1 ? { type: types[0], id: f[FAV_COL[types[0]]] } : null;
  }
  function favExists(db, t) {
    return t.type === 'universe' ? !!findU(db, t.id) : t.type === 'group' ? !!findG(db, t.id)
      : t.type === 'card' ? !!findC(db, t.id) : t.type === 'note_project' ? !!findNP(db, t.id)
      : t.type === 'note_folder' ? !!findNF(db, t.id) : !!findN(db, t.id);
  }
  function canFavorite(db, t, uid) {
    return favExists(db, t) && canReadAny(db, t.type, t.id, uid) && !(t.type === 'group' && findG(db, t.id).is_cat);
  }
  function favoriteWrite(db, uid, row, patch) {
    var fail = function (code, message) { return { data: null, error: { code: code, message: message } }; };
    if (!row) {
      var t = favTargetOf(patch);
      if (patch.user_id !== uid) return fail('42501', 'new row violates row-level security policy for table "favorites"');
      if (!t || patch.id !== FAV_PREFIX[t.type] + ':' + t.id) return fail('23514', 'new row for relation "favorites" violates check constraint');
      if (!canFavorite(db, t, uid)) return fail('42501', 'objektet kan ikke være en favoritt');
      db.favorites.push(clone(patch));
      return { data: null, error: null };
    }
    var next = Object.assign({}, row);
    if (regNewer(patch.ts, patch.org, row.ts, row.org)) {
      next.active = patch.active; next.ts = patch.ts; next.org = patch.org;
    }
    if (regNewer(patch.pos_ts, patch.pos_org, row.pos_ts, row.pos_org)) {
      next.pos = patch.pos; next.pos_ts = patch.pos_ts; next.pos_org = patch.pos_org;
    }
    if (next.active && !row.active && !canFavorite(db, favTargetOf(row), uid)) return fail('42501', 'objektet kan ikke være en favoritt');
    Object.assign(row, next);
    return { data: null, error: null };
  }
  function sweepFavorites(db) {
    if (!db.favorites.length) return;
    db.favorites = db.favorites.filter(function (f) { return favExists(db, favTargetOf(f)); });
    db.favorites.forEach(function (f) {
      if (!f.active || canFavorite(db, favTargetOf(f), f.user_id)) return;
      f.active = false; f.ts = Math.max(Date.now(), (f.ts || 0) + 1); f.org = 'server';
    });
  }
  function recipeLinkAuthorize(db, type, id, uid) {
    if (!LINK_COL[type]) throw new Error('ukjent type: ' + type);
    if (!canManageMembers(db, type, id, uid)) {
      var e = new Error('bare en eier kan styre den offentlige lenken'); e.code = '42501'; throw e;
    }
    var o = type === 'note_project' ? findNP(db, id) : type === 'note_folder' ? findNF(db, id) : findN(db, id);
    if (!o || o.kind !== 'recipe') throw new Error('bare kokebøker, kapitler og oppskrifter kan få en offentlig lenke');
  }
  function recipeLinkGet(db, type, id, uid) {
    recipeLinkAuthorize(db, type, id, uid);
    var l = recipeLinkRow(db, type, id);
    if (!l) return null;
    if (!canManageMembers(db, type, id, l.created_by)) {
      db.recipe_links = db.recipe_links.filter(function (x) { return x !== l; });
      return null;
    }
    return l.token;
  }
  function recipeToken() {
    var a = new Uint8Array(24);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode.apply(null, a)).replace(/=+$/, '')
      .replace(/\+/g, '-').replace(/\//g, '_');
  }
  function recipeLinkCreate(db, type, id, uid) {
    recipeLinkAuthorize(db, type, id, uid);
    if (!recipeObjLive(db, type, id)) throw new Error('objektet er slettet');
    var t = recipeLinkGet(db, type, id, uid);
    if (t) return t;
    var row = { token: recipeToken(), note_project_id: null, note_folder_id: null, note_id: null,
                created_by: uid, created_at: Date.now() };
    row[LINK_COL[type]] = id;
    db.recipe_links.push(row);
    return row.token;
  }
  function recipeLinkRevoke(db, type, id, uid) {
    recipeLinkAuthorize(db, type, id, uid);
    var col = LINK_COL[type];
    var før = db.recipe_links.length;
    db.recipe_links = db.recipe_links.filter(function (l) { return l[col] !== id; });
    return db.recipe_links.length < før;
  }
  /* LØS OPP ET KAPITTEL — speiler `recipe_chapter_dissolve`: alle
     rettighetene sjekkes FØR noe endres, og en avvisning kaster, så `transact`
     ikke skriver noe (alt eller ingenting). */
  function recipeChapterDissolve(db, folderId, ts, org, uid) {
    var nekt = function (msg) { var e = new Error(msg); e.code = '42501'; return e; };
    var f = findNF(db, folderId);
    if (!f || f.kind !== 'recipe') throw new Error('kapittelet finnes ikke');
    if (f.trashed || f.archived) throw new Error('kapittelet ligger i søppelkassen');
    if (!canDeleteObject(db, 'note_folder', f.id, uid)) throw nekt('mangler myndighet til å løse opp kapittelet');
    if (!canCreateNote(db, f.project_id, null, uid)) throw nekt('mangler tilgang til å legge oppskrifter rett i kokeboken');
    var members = db.notes.filter(function (n) { return n.folder_id === f.id; });
    if (members.some(function (n) { return !canMoveNoteObject(db, 'note', n.id, uid); })) {
      throw nekt('mangler myndighet til å flytte alle oppskriftene i kapittelet');
    }
    // Oppskriftene arver kapitlets plass: jevnt i gapet til neste rad på bokens
    // øverste nivå (kapittel eller fri oppskrift), som serveren.
    var fp = f.pos || 0;
    var next = db.notes.filter(function (n) { return n.project_id === f.project_id && !n.folder_id; })
      .concat(db.note_folders.filter(function (g) { return g.project_id === f.project_id && g !== f; }))
      .reduce(function (m, x) { return (x.pos || 0) > fp ? Math.min(m, x.pos || 0) : m; }, Infinity);
    var step = ((next === Infinity ? fp + members.length + 1 : next) - fp) / (members.length + 1);
    var p = fp;
    var out = members.sort(function (a, b) { return (a.pos - b.pos) || (a.id < b.id ? -1 : 1); })
      .map(function (n) {
        n.folder_id = null;
        n.pos = p += step;
        n.pos_ts = Math.max(ts || 0, (n.pos_ts || 0) + 1);
        n.pos_org = org || '';
        return { id: n.id, pos: n.pos, posTs: n.pos_ts, posOrg: n.pos_org };
      });
    db.note_folders = db.note_folders.filter(function (x) { return x !== f; });
    writeTombstone(db, 'note_folder', f.id);
    db.memberships = db.memberships.filter(function (m) { return m.note_folder_id !== f.id; });
    db.recipe_links = (db.recipe_links || []).filter(function (l) { return l.note_folder_id !== f.id; });
    return out;
  }
  function recipePublicItem(n) { return { title: n.title || '', recipe: clone(n.recipe || {}) }; }
  function recipePublicItems(db, projectId, folderId) {
    return (db.notes || []).filter(function (n) {
      return n.project_id === projectId && n.kind === 'recipe' && liveRow(n) &&
        (folderId ? n.folder_id === folderId : !n.folder_id);
    }).sort(function (a, b) { return (a.pos - b.pos) || (a.id < b.id ? -1 : 1); }).map(recipePublicItem);
  }
  function recipePublicGet(db, token) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
    var l = (db.recipe_links || []).find(function (x) { return x.token === token; });
    if (!l) return null;
    var type = l.note_project_id ? 'note_project' : l.note_folder_id ? 'note_folder' : 'note';
    var id = l.note_project_id || l.note_folder_id || l.note_id;
    if (!recipeObjLive(db, type, id) || !canManageMembers(db, type, id, l.created_by)) return null;
    if (type === 'note_project') {
      var p = findNP(db, id);
      return {
        type: 'book', name: p.name || '',
        chapters: (db.note_folders || []).filter(function (f) {
          return f.project_id === id && f.kind === 'recipe' && liveRow(f);
        }).sort(function (a, b) { return (a.pos - b.pos) || (a.id < b.id ? -1 : 1); }).map(function (f) {
          return { name: f.name || '', recipes: recipePublicItems(db, id, f.id) };
        }),
        recipes: recipePublicItems(db, id, null),
      };
    }
    if (type === 'note_folder') {
      var f = findNF(db, id);
      return { type: 'chapter', name: f.name || '', chapters: [],
               recipes: recipePublicItems(db, f.project_id, f.id) };
    }
    var n = findN(db, id);
    return { type: 'recipe', name: n.title || '', chapters: [], recipes: [recipePublicItem(n)] };
  }

  function rpcHandlers(db, uid) {
    return {
      recipe_link_get: function (p) { return recipeLinkGet(db, p.p_type, p.p_id, uid); },
      login_request_start: function (p) { return loginRequestStart(db, p); },
      login_request_status: function (p) { return loginRequestStatus(db, p); },
      login_request_info: function (p) {
        var r = loginRequest(db, p.p_code);
        if (!r || r.claimed_at || r.expires_at <= Date.now() || (r.approved_by && r.approved_by !== uid)) return { status: 'gone' };
        return { status: r.approved_by ? 'approved' : 'pending', code: r.code, device: r.device,
          ageSeconds: Math.max(0, Math.floor((Date.now() - r.created_at) / 1000)) };
      },
      login_request_approve: function (p) {
        if (loginDb(db).login_requests.filter(function (x) { return x.approved_by === uid && x.expires_at > Date.now(); }).length >= LOGIN_MAX_APPROVED) {
          throw kode(new Error('for mange innloggingsforespørsler akkurat nå'), '53400');
        }
        var r = loginRequest(db, p.p_code);
        if (!r || r.approved_by || r.claimed_at || r.expires_at <= Date.now()) return false;
        r.approved_by = uid; r.approved_at = Date.now(); r.sender = null; r.expires_at = Date.now() + LOGIN_CLAIM_TTL_MS;
        return true;
      },
      recipe_link_create: function (p) { return recipeLinkCreate(db, p.p_type, p.p_id, uid); },
      recipe_link_revoke: function (p) { return recipeLinkRevoke(db, p.p_type, p.p_id, uid); },
      recipe_public_get: function (p) { return recipePublicGet(db, p.p_token); },
      native_fetch: function (p) { return nativeFetch(db, p.p_key); },
      native_fetch_key: function (p) { var u = getSess(); return nativeFetchKey(db, uid, u && u.session_id, p); },
      recipe_chapter_dissolve: function (p) {
        return recipeChapterDissolve(db, p.p_folder, p.p_ts, p.p_org, uid);
      },
      // Mockens «minutt»: planen legges på nytt før hvert doc (reminder_tick).
      get_my_doc: function () { remPlan(db, null, null); return getMyDoc(db, uid); },
      reminder_upsert: function (p) { return remUpsert(db, uid, p); },
      reminder_delete: function (p) { return remDelete(db, uid, p); },
      reminder_snooze: function (p) { return remSnooze(db, uid, p); },
      reminder_list: function (p) {
        var now = Date.now();
        return db.reminders.filter(function (r) {
          return r.user_id === uid && !r.deleted_at &&
            (!p.p_obj_type || r.obj_type === p.p_obj_type) && (!p.p_obj_id || r.obj_id === p.p_obj_id);
        }).map(function (r) { return remJson(db, r, now); });
      },
      reminder_delivery_status: function () {
        var web = db.push_subscriptions.filter(function (x) {
          return x.user_id === uid && !x.disabled_at && !x.revoked_at;
        }).length;
        var nat = nativeNotifActive(db, uid);
        var bak = nat.filter(function (n) {
          return n.fetch_hash && n.fetch_seen_at > Date.now() - 3600000;
        }).length;
        return { webPush: web, androidApps: nat.length, androidBackground: bak, inApp: true,
                 zone: null, closedDelivery: web > 0 || bak > 0 };
      },
      // KI-assistentene (seksjon 9i).
      mcp_auth_request_get: function (p) {
        var r = mcpRequest(db, p.p_id);
        if (!r) return { status: 'expired' };
        var m = mcpDb(db);
        var c = m.clients.find(function (x) { return x.id === r.client_id; }) || {};
        var g = m.grants.find(function (x) { return x.user_id === uid && x.client_id === r.client_id && !x.revoked_at; });
        var host = (/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/.exec(r.redirect_uri) || [])[1] || null;
        return { status: 'pending', id: r.id, client: { id: c.id, kind: c.kind, name: c.name || '', uri: c.client_uri || null },
          redirect_uri: r.redirect_uri, redirect_host: host, scope: r.scope || '', expires_at: r.expires_at,
          existing: g ? { id: g.id, label: g.label, perms: g.perms.slice(), scope: clone(g.scope), created_at: g.created_at } : null };
      },
      mcp_auth_approve: function (p) {
        var r = mcpRequest(db, p.p_id);
        if (!r) throw new Error('forespørselen er utløpt — start tilkoblingen på nytt fra assistenten');
        if (!mcpPermsValid(p.p_perms)) throw new Error('ugyldige fullmakter');
        var scope = mcpScopeClean(db, p.p_scope, uid);
        var m = mcpDb(db);
        var c = m.clients.find(function (x) { return x.id === r.client_id; }) || {};
        var label = String(p.p_label || '').trim();
        var g = m.grants.find(function (x) { return x.user_id === uid && x.client_id === r.client_id && !x.revoked_at; });
        var now = new Date().toISOString();
        if (!g) {
          g = { id: newUuid(), user_id: uid, client_id: r.client_id, label: (label || c.name || '').slice(0, 80),
            perms: p.p_perms.slice(), scope: scope, created_at: now, updated_at: now };
          m.grants.push(g);
        } else {
          Object.assign(g, { perms: p.p_perms.slice(), scope: scope, updated_at: now, label: (label || g.label).slice(0, 80) });
        }
        r.status = 'approved'; r.user_id = uid; r.grant_id = g.id;
        return { redirect: mcpRedirect(r, 'code=mock-' + newUuid()), grant_id: g.id };
      },
      mcp_auth_deny: function (p) {
        var r = mcpDb(db).requests.find(function (x) { return x.id === p.p_id; });
        if (!r || r.status !== 'pending') return { redirect: null };
        r.status = 'denied'; r.user_id = uid;
        return { redirect: mcpRedirect(r, 'error=access_denied') };
      },
      mcp_grants_list: function () { return mcpGrantsList(db, uid); },
      mcp_grant_update: function (p) {
        if (!mcpPermsValid(p.p_perms)) throw new Error('ugyldige fullmakter');
        var scope = mcpScopeClean(db, p.p_scope, uid);
        var g = mcpDb(db).grants.find(function (x) { return x.id === p.p_id && x.user_id === uid && !x.revoked_at; });
        if (!g) throw new Error('fant ikke tilkoblingen');
        var label = String(p.p_label || '').trim();
        Object.assign(g, { perms: p.p_perms.slice(), scope: scope, updated_at: new Date().toISOString(),
          label: (label || g.label).slice(0, 80) });
        return mcpGrantsList(db, uid);
      },
      mcp_grant_revoke: function (p) {
        var g = mcpDb(db).grants.find(function (x) { return x.id === p.p_id && x.user_id === uid && !x.revoked_at; });
        if (g) g.revoked_at = new Date().toISOString();
        return mcpGrantsList(db, uid);
      },
      mcp_prefs_get: function () { return mcpPrefsGet(db, uid); },
      mcp_prefs_set: function (p) {
        var inn = p.p;
        if (!inn || typeof inn !== 'object' || Array.isArray(inn)) throw new Error('ugyldig');
        var m = mcpDb(db);
        var cur = m.prefs[uid] || (m.prefs[uid] = {});
        Object.keys(inn).forEach(function (k) {
          var v = inn[k];
          if (k === 'tz') { cur.tz = v || null; return; }
          if (MCP_PREF_KEYS.indexOf(k) < 0) throw new Error('ukjent innstilling: ' + k);
          if (v != null && !mcpPrefOk(db, k, v, uid)) throw new Error('plasseringen finnes ikke eller er ikke tilgjengelig');
          cur[k] = v == null ? null : v;
        });
        cur.updated_at = new Date().toISOString();
        return mcpPrefsGet(db, uid);
      },
      mcp_activity_list: function (p) {
        var lim = Math.min(200, Math.max(1, Number(p.p_limit) || 50));
        var før = p.p_before ? Date.parse(p.p_before) : Infinity;
        var grense = Date.now() - 30 * 86400000;
        return mcpDb(db).activity.filter(function (a) {
          var t = Date.parse(a.created_at);
          return a.user_id === uid && t < før && t > grense;
        }).sort(function (a, b) { return Date.parse(b.created_at) - Date.parse(a.created_at); }).slice(0, lim)
          .map(function (a) {
            return { id: a.id, grant_id: a.grant_id || null, client_label: a.client_label || '', tool: a.tool,
              summary: clone(a.summary || {}), objects: clone(a.objects || []),
              undoable: !!a.undo && !a.undone_at && !a.undo_of, undone_at: a.undone_at || null,
              undo_of: a.undo_of || null, created_at: a.created_at,
              undo_state: a.undone_at ? 'undone'
                : mcpDb(db).activity.some(function (u) { return u.undo_of === a.id; }) ? 'partly_undone' : null };
          });
      },

      recipe_library_invite: function (p) { return libInvite(db, uid, p.p_email, p.p_mutual); },
      recipe_library_accept: function (p) { return libAccept(db, uid, p.p_share, p.p_mutual); },
      recipe_library_decline: function (p) { return libDecline(db, uid, p.p_share); },
      recipe_library_end: function (p) { return libEnd(db, uid, p.p_share); },
      // «Tøm det som er utløpt av MITT, nå» (purge_my_expired_trash).
      purge_my_expired_trash: function () { return purgeExpiredTrash(db, uid); },
      note_crdt_load: function (p) { return noteCrdtLoad(db, p.p_note, uid, null); },
      note_crdt_since: function (p) { return noteCrdtLoad(db, p.p_note, uid, p.p_mark); },
      note_crdt_push: function (p) { return noteCrdtPush(db, p.p_note, uid, p.p_updates); },
      note_crdt_compact: function (p) {
        return noteCrdtCompact(db, p.p_note, uid, p.p_id, p.p_snapshot, p.p_ids);
      },
      note_versions_list: function (p) { return noteVersionsList(db, p.p_note, uid); },
      note_version_get: function (p) { return noteVersionGet(db, p.p_note, uid, p.p_id); },
      note_version_save: function (p) { return noteVersionSave(db, p.p_note, uid, p); },
      note_version_pin: function (p) {
        return noteVersionPin(db, p.p_note, uid, p.p_id, p.p_pinned);
      },
      notify_record: function (p) { return notifRecord(db, uid, p.p_rows || [], p.p_cursor || 0); },
      push_subscribe: function (p) { return pushSubscribe(db, uid, p); },
      push_unsubscribe: function (p) { return pushUnsubscribe(db, uid, p.p_endpoint); },
      push_revoke: function (p) { return pushRevoke(db, uid, p.p_id); },
      push_revoke_others: function (p) { return pushRevokeOthers(db, uid, p.p_endpoint); },
      native_notif_touch: function (p) { return nativeNotifTouch(db, uid, p); },
      native_notif_revoke: function (p) { return nativeNotifRevoke(db, uid, p.p_id); },
      notif_revoke_others: function (p) { return notifRevokeOthers(db, uid, p); },
      session_touch: function (p) { return sessionTouch(db, uid, p); },
      list_my_devices: function (p) { return listMyDevices(db, uid, p); },
      revoke_my_session: function (p) { return revokeMySession(db, uid, p.p_session_id); },
      /* Tidssonen planen tilhører. Som serveren: hevdelsen går bare gjennom når
         sonen er tom, er vår egen, eller den forrige er gammel nok — det er den
         som hindrer to enheter i ulike soner fra å planlegge om hverandre. */
      notify_claim_tz: function (p) {
        var row = notifPrefsRow(db, uid);
        var tz = p.p_tz;
        if (!tz || tz.length > 64) throw new Error('ugyldig tidssone');
        var now = Date.now();
        if (row.tz == null || row.tz === tz || now - (row.tz_at || 0) >= (p.p_min_age_ms || 0)) {
          row.tz = tz;
          row.tz_at = now;
        }
        return row.tz;
      },
      notify_set_prefs: function (p) {
        var row = notifPrefsRow(db, uid);
        var want = p.p_prefs || {};
        if ('dueOver' in want) row.due_over = !!want.dueOver;
        if ('dueSoon' in want) row.due_soon = !!want.dueSoon;
        if ('startNow' in want) row.start_now = !!want.startNow;
        if ('startSoon' in want) row.start_soon = !!want.startSoon;
        // Som serveren: et bytte flytter markøren til nå, så en terskel som
        // passerte mens typen var av ikke velter inn når den slås på igjen.
        row.cursor_at = Math.max(row.cursor_at || 0, Date.now());
        row.updated_at = Date.now();
        return null;
      },
      import_doc: function (p) {
        var doc = p.p_doc || {};
        var imported = {};
        ['universes', 'groups', 'cards', 'items'].forEach(function (k) {
          (doc[k] || []).forEach(function (r) { imported[legacyId(uid, r.id)] = 1; });
        });
        db.tombstones = db.tombstones.filter(function (t) { return !imported[t.resource_id]; });
        function up(list, table, mapRow) {
          (list || []).forEach(function (r) {
            var id = legacyId(uid, r.id);
            var existing = db[table].find(function (x) { return x.id === id && x.owner_id === uid; });
            var row = mapRow(r, id);
            if (existing) Object.assign(existing, row);
            else {
              db[table].push(row);
              if (table === 'universes') seedRole(db, uid, { universe_id: id }, row.pos);
              if (table === 'groups' && !isUniverseOwner(db, row.universe_id, uid))
                seedRole(db, uid, { group_id: id }, row.pos);
            }
          });
        }
        up(doc.universes, 'universes', function (r, id) {
          return { id: id, owner_id: uid, name: r.name || '', trashed: !!r.trashed, locked: false, invite_policy: 'inherit',
            collapsed: !!r.collapsed,
            ts: r.ts || 0, org: r.org || '', pos: r.pos || 0, pos_ts: r.posTs || 0, pos_org: r.posOrg || '' };
        });
        up(doc.groups, 'groups', function (r, id) {
          return { id: id, owner_id: uid, universe_id: legacyId(uid, r.uni), name: r.name || '', trashed: !!r.trashed,
            cat_id: r.cat ? legacyId(uid, r.cat) : null, is_cat: !!r.isCat, collapsed: !!r.collapsed,
            locked: false, invite_policy: 'inherit', ts: r.ts || 0, org: r.org || '', pos: r.pos || 0, pos_ts: r.posTs || 0, pos_org: r.posOrg || '' };
        });
        up(doc.cards, 'cards', function (r, id) {
          return { id: id, owner_id: uid, group_id: legacyId(uid, r.group), title: r.title || '', trashed: !!r.trashed,
            locked: false, k: r.k !== false, p: r.p !== false, lab_ts: r.labTs || 0, lab_org: r.labOrg || '',
            responsible: r.responsible || null,
            start_at: r.start || null, due_at: r.due || null, lock_times: !!r.lockTimes,
            collapsed: !!r.collapsed,
            ts: r.ts || 0, org: r.org || '', pos: r.pos || 0, pos_ts: r.posTs || 0, pos_org: r.posOrg || '' };
        });
        up(doc.items, 'items', function (r, id) {
          return { id: id, owner_id: uid, card_id: legacyId(uid, r.home),
            cat_id: r.cat ? legacyId(uid, r.cat) : null, is_cat: !!r.isCat, lock_times: !!r.lockTimes,
            collapsed: !!r.collapsed,
            text: r.text || '', trashed: !!r.trashed,
            done: !!r.done, responsible: r.responsible || null,
            start_at: r.start || null, due_at: r.due || null,
            ts: r.ts || 0, org: r.org || '', pos: r.pos || 0, pos_ts: r.posTs || 0, pos_org: r.posOrg || '' };
        });
        return { universes: (doc.universes || []).length, groups: (doc.groups || []).length,
                 cards: (doc.cards || []).length, items: (doc.items || []).length };
      },
      create_share_invite: function (p) {
        var role = p.p_role || 'member';
        if (!SHAREABLE_TYPES[p.p_type])
          throw new Error('lister kan ikke deles — de arver mappens tilgang (fikk: ' + p.p_type + ')');
        if (['member', 'owner'].indexOf(role) < 0) throw new Error('ugyldig rolle: ' + role);
        var em = String(p.p_email).toLowerCase().trim();
        if (em === '' || em.indexOf('@') < 0) throw new Error('ugyldig e-postadresse');
        if (role === 'owner') {
          if (!canInviteOwner(db, p.p_type, p.p_id, uid)) throw new Error('bare eiere kan invitere til eierskap');
        } else if (!canInviteTo(db, p.p_type, p.p_id, uid)) {
          throw new Error('mangler myndighet til å invitere til dette objektet');
        }
        if (em === emailOf(db, uid)) throw new Error('kan ikke dele med deg selv');
        var target = (db.profiles.find(function (x) { return x.email === em; }) || {}).id || null;
        if (target) {
          if (role === 'member' && canReadAny(db, p.p_type, p.p_id, target))
            throw new Error('brukeren har allerede tilgang');
          if (role === 'owner' && isPrivileged(db, p.p_type, p.p_id, target))
            throw new Error('brukeren er allerede eier');
        }
        var col = MEMBER_COL[p.p_type];
        // Som serveren: en ventende invitasjon oppdateres i stedet for å feile,
        // og rollen kan bare gå OPP (member → owner).
        var dup = db.share_invites.find(function (s) {
          return s.status === 'pending' && String(s.invitee_email).toLowerCase() === em && s[col] === p.p_id;
        });
        if (dup) {
          // Avsenderen overtas bare når kalleren selv er autorisert for rollen
          // invitasjonen ender opp med — `inviter_id` gir rett til å trekke den
          // tilbake, og den retten skal ikke kunne kapres med en
          // medlemsinvitasjon til en ventende eierinvitasjon.
          if (role === 'owner' || dup.role !== 'owner') dup.inviter_id = uid;
          if (role === 'owner') dup.role = 'owner';
          if (target) dup.invitee_id = target;
          return dup;
        }
        var inv = { id: newId('inv'), inviter_id: uid, invitee_email: em, invitee_id: target,
          universe_id: null, group_id: null,
          note_project_id: null, note_folder_id: null, note_id: null,
          role: role, status: 'pending', created_at: Date.now() };
        inv[col] = p.p_id;
        db.share_invites.push(inv);
        return inv;
      },
      accept_share_invite: function (p) {
        var inv = db.share_invites.find(function (s) { return s.id === p.p_invite; });
        if (!inv || inv.status !== 'pending') throw new Error('invitasjonen er ikke lenger åpen');
        var em = emailOf(db, uid);
        if (inv.invitee_id && inv.invitee_id !== uid) throw new Error('invitasjonen er ikke til deg');
        if (!inv.invitee_id && String(inv.invitee_email).toLowerCase() !== String(em).toLowerCase())
          throw new Error('invitasjonen er ikke til deg');
        var role = inv.role || 'member';
        var itype = inviteType(inv);
        var col = MEMBER_COL[itype];
        var targetId = inviteTarget(inv);
        var existing = db.memberships.find(function (m) { return m.user_id === uid && m[col] === targetId; });
        var mem;
        if (existing) {
          // En rolle personen har godtatt selv, er individuell (seksjon 9h):
          // dekker den alt raden gir, er ingenting lenger bibliotekets; gir
          // biblioteket fortsatt mer, husker raden det nye individuelle nivået.
          if (existing.library_share_id) {
            if (role === 'owner' || existing.role !== 'owner') {
              existing.library_share_id = null; existing.library_base_role = null;
            } else existing.library_base_role = 'member';
          }
          if (role === 'owner') existing.role = 'owner';
          mem = existing;
        } else {
          mem = { id: newId('mem'), user_id: uid,
            universe_id: null, group_id: null,
            note_project_id: null, note_folder_id: null, note_id: null,
            role: role,
            pos: p.p_pos != null ? p.p_pos : nextPersonalPos(db, uid), created_at: Date.now() };
          mem[col] = targetId;
          db.memberships.push(mem);
        }
        if (inv.universe_id) {
          // Områdemedlemskapet gjør ordinære DIREKTE mappemedlemskap i
          // området redundante; eksplisitte mappeeierroller beholdes.
          var gids = db.groups.filter(function (g) { return g.universe_id === inv.universe_id; })
            .map(function (g) { return g.id; });
          db.memberships = db.memberships.filter(function (m) {
            return !(m.user_id === uid && m.role === 'member' && gids.indexOf(m.group_id) > -1);
          });
        }
        if (inv.note_project_id) {
          // Det samme på notatsiden: ordinære direkte roller på notatbøker og
          // notater i bokhyllen blir redundante ved aksept.
          var fids = (db.note_folders || []).filter(function (f) { return f.project_id === inv.note_project_id; })
            .map(function (f) { return f.id; });
          var nids = (db.notes || []).filter(function (n) { return n.project_id === inv.note_project_id; })
            .map(function (n) { return n.id; });
          db.memberships = db.memberships.filter(function (m) {
            if (m.user_id !== uid || m.role !== 'member') return true;
            return !(fids.indexOf(m.note_folder_id) > -1 || nids.indexOf(m.note_id) > -1);
          });
        }
        if (inv.note_folder_id) {
          var nids2 = (db.notes || []).filter(function (n) { return n.folder_id === inv.note_folder_id; })
            .map(function (n) { return n.id; });
          db.memberships = db.memberships.filter(function (m) {
            return !(m.user_id === uid && m.role === 'member' && nids2.indexOf(m.note_id) > -1);
          });
        }
        inv.status = 'accepted'; inv.invitee_id = uid;
        return mem;
      },
      decline_share_invite: function (p) {
        var inv = db.share_invites.find(function (s) { return s.id === p.p_invite; });
        if (inv) { inv.status = 'declined'; inv.invitee_id = uid; }
        return null;
      },
      revoke_share_invite: function (p) {
        var inv = db.share_invites.find(function (s) { return s.id === p.p_invite && s.status === 'pending'; });
        if (!inv) throw new Error('fant ingen ventende invitasjon');
        var it = inviteType(inv);
        var iid = inviteTarget(inv);
        if (inv.inviter_id !== uid && !canManageMembers(db, it, iid, uid))
          throw new Error('mangler myndighet til å trekke tilbake denne invitasjonen');
        inv.status = 'revoked';
        return null;
      },
      revoke_share: function (p) {
        if (!SHAREABLE_TYPES[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (!canManageMembers(db, p.p_type, p.p_id, uid)) throw new Error('mangler myndighet til å fjerne medlemmer');
        if (directRole(db, p.p_type, p.p_id, p.p_user) === null) {
          // Tilgang uten direkte rolle kommer OVENFRA — og da er det DER den
          // må fjernes. En forklarende feil, ikke en stille no-op.
          if (canReadAny(db, p.p_type, p.p_id, p.p_user))
            throw new Error('brukeren har tilgang via ' + parentWord(p.p_type) + ' og må fjernes der');
          throw new Error('brukeren er ikke medlem her');
        }
        if ((p.p_type === 'universe' || p.p_type === 'note_project') &&
            directRole(db, p.p_type, p.p_id, p.p_user) === 'owner' &&
            ownerCountOf(db, p.p_type, p.p_id) <= 1) {
          throw new Error(topWord(p.p_type) + ' må ha minst én eier');
        }
        purgeAccess(db, p.p_type, p.p_id, p.p_user);
        return null;
      },
      set_member_role: function (p) {
        if (!SHAREABLE_TYPES[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (['member', 'owner'].indexOf(p.p_role) < 0) throw new Error('ugyldig rolle: ' + p.p_role);
        if (!canManageMembers(db, p.p_type, p.p_id, uid)) throw new Error('mangler myndighet til å endre roller');
        var cur = directRole(db, p.p_type, p.p_id, p.p_user);
        if (cur === null) throw new Error('brukeren har ingen rolle her');
        if (p.p_role === 'owner' && cur !== 'owner')
          throw new Error('eierskap gis via en eierskapsinvitasjon mottakeren må godta');
        if (cur === p.p_role) return null;
        var col = MEMBER_COL[p.p_type];
        var rad = db.memberships.find(function (m) {
          return m.user_id === p.p_user && m[col] === p.p_id;
        });
        if (p.p_type === 'note_project' && libOwnerHeld(db, p.p_id, p.p_user))
          throw new Error('eierskapet kommer fra et felles kokebokbibliotek');
        if (p.p_type === 'universe' || p.p_type === 'note_project') {
          if (ownerCountOf(db, p.p_type, p.p_id) <= 1) {
            throw new Error(topWord(p.p_type) + ' må ha minst én eier');
          }
          rad.role = p.p_role;
          return null;
        }
        // En degradert eier som ellers har tilgang ovenfra trenger ingen rad —
        // men på notatsiden bare når den tilgangen er INDIVIDUELL: tilgang fra
        // et kokebokbibliotek er midlertidig, og rollen skal stå etter det.
        var noteFolder = p.p_type === 'note' ? noteParentFolder(db, p.p_id) : null;
        var arvet = p.p_type === 'group' ? isUniverseMember(db, groupUniverse(db, p.p_id), p.p_user)
          : p.p_type === 'note_folder'
            ? noteProjectIndividualMember(db, noteFolderProject(db, p.p_id), p.p_user)
            : (!!noteFolder && db.memberships.some(function (m) {
              return m.note_folder_id === noteFolder && m.user_id === p.p_user;
            })) || noteProjectIndividualMember(db, noteProjectOf(db, p.p_id), p.p_user);
        if (arvet) {
          db.memberships = db.memberships.filter(function (m) {
            return !(m.user_id === p.p_user && m[col] === p.p_id);
          });
        } else {
          rad.role = p.p_role;
        }
        return null;
      },
      leave_share: function (p) {
        if (!SHAREABLE_TYPES[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (p.p_type === 'universe' || p.p_type === 'note_project') {
          if (directRole(db, p.p_type, p.p_id, uid) === null) throw new Error('du har ingen rolle her');
          if (!canLeave(db, p.p_type, p.p_id, uid))
            throw new Error('du er siste eier — gi eierskap til noen andre først');
        } else if (!canLeave(db, p.p_type, p.p_id, uid)) {
          if (canReadAny(db, p.p_type, p.p_id, uid))
            throw new Error('du har tilgang via ' + parentWord(p.p_type) + ' — forlat der i stedet');
          throw new Error('du har ingen rolle her');
        }
        purgeAccess(db, p.p_type, p.p_id, uid);
        return null;
      },
      set_locked: function (p) {
        if (!LOCKABLE[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (!canManageLock(db, p.p_type, p.p_id, uid)) throw new Error('mangler myndighet til å låse/åpne');
        var r = lockRow(db, p.p_type, p.p_id);
        if (r) { r.locked = p.p_locked; if (p.p_locked) r.unlocked = false; }
        return null;
      },
      set_unlocked: function (p) {
        if (!LOCKABLE[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (!canManageLockException(db, p.p_type, p.p_id, uid)) throw new Error('mangler myndighet til å endre unntak');
        var r = lockRow(db, p.p_type, p.p_id);
        if (r) { r.unlocked = p.p_unlocked; if (p.p_unlocked) r.locked = false; }
        return null;
      },
      set_invite_policy: function (p) {
        if (!SHAREABLE_TYPES[p.p_type]) throw new Error('ugyldig type: ' + p.p_type);
        if (['inherit', 'allow', 'deny'].indexOf(p.p_policy) < 0) throw new Error('ugyldig policy');
        if (!canManageInvitePolicy(db, p.p_type, p.p_id, uid)) throw new Error('mangler myndighet til å endre invitasjonspolicy');
        var r = lockRow(db, p.p_type, p.p_id);
        if (r) r.invite_policy = p.p_policy;
        return null;
      },
      get_members: function (p) { return getMembers(db, p.p_type, p.p_id, uid); },
      // Sletter kontoen og alle spor av den — speiler public.delete_account()
      // steg for steg (rekkefølgen betyr noe: invitasjonene ryddes FØR
      // områdene, som ellers ville tatt dem med i kaskaden).
      delete_account: function () {
        var me = db.profiles.find(function (x) { return x.id === uid; });
        if (!me) throw new Error('fant ingen profil for kontoen');
        var em = String(me.email).toLowerCase();
        var now = Date.now();
        var heir = function (uni) { return survivingOwner(db, uni, uid); };

        // 0. de offentlige oppskriftslenkene jeg har laget (`created_by` kaskaderer)
        db.recipe_links = (db.recipe_links || []).filter(function (l) { return l.created_by !== uid; });
        // 0b. bibliotekene mine avsluttes før noe slettes eller arves (steg 1b)
        libEndAccount(db, uid);
        // 1. invitasjoner begge veier (også de som bare er adressert til e-posten)
        db.share_invites = db.share_invites.filter(function (s) {
          return !(s.inviter_id === uid || s.invitee_id === uid ||
                   String(s.invitee_email).toLowerCase() === em);
        });
        // 2. områder jeg er knyttet til som står uten eier etter meg
        db.universes.filter(function (u) {
          return heir(u.id) === null && (u.owner_id === uid || isUniverseMember(db, u.id, uid));
        }).map(function (u) { return u.id; }).forEach(function (id) {
          writeTombstone(db, 'universe', id);
          cascadeDelete(db, 'universe', id);
          db.universes = db.universes.filter(function (x) { return x.id !== id; });
        });
        // 2b. BOKHYLLER etter nøyaktig samme regel: den som står uten eier
        //     når jeg er borte, er min og følger med — med hele undertreet.
        (db.note_projects || []).filter(function (p2) {
          return survivingNoteProjectOwner(db, p2.id, uid) === null &&
            (p2.owner_id === uid || isNoteProjectMember(db, p2.id, uid));
        }).map(function (p2) { return p2.id; }).forEach(function (id) {
          writeTombstone(db, 'note_project', id);
          (db.note_folders || []).filter(function (f) { return f.project_id === id; })
            .forEach(function (f) { writeTombstone(db, 'note_folder', f.id); });
          (db.notes || []).filter(function (n) { return n.project_id === id; })
            .forEach(function (n) { writeTombstone(db, 'note', n.id); });
          db.note_folders = (db.note_folders || []).filter(function (f) { return f.project_id !== id; });
          db.notes = (db.notes || []).filter(function (n) { return n.project_id !== id; });
          db.note_projects = db.note_projects.filter(function (x) { return x.id !== id; });
        });
        // 3. oppretter-arv på alt som overlever
        db.universes.forEach(function (u) { if (u.owner_id === uid) u.owner_id = heir(u.id); });
        var nHeir = function (pid) { return survivingNoteProjectOwner(db, pid, uid); };
        (db.note_projects || []).forEach(function (p2) {
          if (p2.owner_id !== uid) return;
          p2.owner_id = nHeir(p2.id);
          libAfterBook(db, p2);   // arvingens bibliotek får den (UPDATE OF owner_id)
        });
        (db.note_folders || []).forEach(function (f) { if (f.owner_id === uid) f.owner_id = nHeir(f.project_id); });
        (db.notes || []).forEach(function (n) { if (n.owner_id === uid) n.owner_id = nHeir(n.project_id); });
        db.groups.forEach(function (g) { if (g.owner_id === uid) g.owner_id = heir(g.universe_id); });
        db.cards.forEach(function (c) {
          if (c.owner_id === uid) c.owner_id = heir(groupUniverse(db, c.group_id));
        });
        db.items.forEach(function (i) {
          if (i.owner_id !== uid) return;
          var c = findC(db, i.card_id);
          i.owner_id = heir(c ? groupUniverse(db, c.group_id) : null);
        });
        // 4. ansvarstildelinger + rollene mine. Stempelet slår radens EGET
        //    register, ikke bare klokka (som i SQL-en: en rad fra en enhet med
        //    klokka foran serverens ville ellers vunnet LWW-en tilbake).
        var stamp = function (r) { r.ts = Math.max(now, (r.ts || 0) + 1); r.org = 'server'; };
        db.cards.forEach(function (c) {
          if (c.responsible === uid) { c.responsible = null; stamp(c); }
        });
        db.items.forEach(function (i) {
          if (i.responsible === uid) { i.responsible = null; stamp(i); }
        });
        db.memberships = db.memberships.filter(function (m) { return m.user_id !== uid; });
        // 4a. idéene er MINE ALENE — de deles aldri, så de skal bort, ikke arves.
        db.ideas = db.ideas.filter(function (d) {
          if (d.owner_id !== uid) return true;
          writeTombstone(db, 'idea', d.id);
          return false;
        });
        // 4a2. KOBLINGENE er mine alene (min egen krysshenvisning, ikke delt
        //      innhold). Notatobjektene er det derimot ikke lenger: de som sto
        //      uten eier etter meg er alt slettet i steg 2b, og resten
        //      overlever med en arvet oppretter (steg 3).
        db.favorites = db.favorites.filter(function (f) { return f.user_id !== uid; });
        db.object_links = (db.object_links || []).filter(function (r) {
          if (r.owner_id !== uid) return true;
          writeTombstone(db, 'object_link', r.id);
          return false;
        });
        // 4b. varselhistorikken, preferansene, push-abonnementene og utboksen —
        //     alt sammen mitt alene (som kaskaden i delete_account()).
        db.notifications = db.notifications.filter(function (n) { return n.user_id !== uid; });
        db.notification_prefs = db.notification_prefs.filter(function (n) { return n.user_id !== uid; });
        db.reminders = db.reminders.filter(function (r) { return r.user_id !== uid; });
        db.push_deliveries = db.push_deliveries.filter(function (d) { return d.user_id !== uid; });
        db.push_subscriptions = db.push_subscriptions.filter(function (x) { return x.user_id !== uid; });
        // … og statusen til de native varselkanalene: en rad som ble stående
        // ville vært en «enhet med varsler» for en konto som ikke finnes.
        db.native_notif_devices = db.native_notif_devices.filter(function (x) { return x.user_id !== uid; });
        // 4c. øktene og den gjenkjennelige metadataen om dem.
        db.auth_sessions = db.auth_sessions.filter(function (x) { return x.user_id !== uid; });
        db.device_sessions = db.device_sessions.filter(function (x) { return x.user_id !== uid; });
        // 5. profilen og selve kontoen (mocken har ingen auth.users-tabell —
        //    profilen ER kontoen her), og passkeyene som hørte til den
        db.profiles = db.profiles.filter(function (x) { return x.id !== uid; });
        loginDb(db).passkeys = db.passkeys.filter(function (x) { return x.user_id !== uid; });
        delete db.otp[em];
        return null;
      },
      // Den ENESTE veien en mappe bytter område. Samme domene → reparenting;
      // ulikt domene → kopier-og-slett med nye id-er + gravsteiner.
      move_group: function (p) {
        var g = findG(db, p.p_group);
        if (!g) throw new Error('mappen finnes ikke');
        if (g.is_cat) throw new Error('en mappekategori kan ikke flyttes til et annet område');
        if (!findU(db, p.p_universe)) throw new Error('målområdet finnes ikke');
        var cat = p.p_cat || null;
        if (cat) {
          var cg = findG(db, cat);
          if (!cg || !cg.is_cat || cg.universe_id !== p.p_universe)
            throw new Error('ugyldig mappekategori for målområdet');
        }
        var now = Date.now();
        var mapping = {};
        if (g.universe_id === p.p_universe) {
          if (!canReorderInParent(db, 'group', p.p_group, uid))
            throw new Error('mangler myndighet til å endre rekkefølgen i området');
          g.cat_id = cat; g.pos = p.p_pos || 0; g.pos_ts = now; g.pos_org = 'server';
          return { mode: 'reorder', group: p.p_group, mapping: mapping };
        }
        if (!canMoveGroup(db, p.p_group, uid))
          throw new Error('mangler myndighet til å flytte mappen ut av området');
        if (!canCreateChild(db, 'universe', p.p_universe, uid))
          throw new Error('mangler myndighet til å opprette mapper i målområdet');

        if (universeOwnerSet(db, g.universe_id) === universeOwnerSet(db, p.p_universe)) {
          g.universe_id = p.p_universe; g.cat_id = cat;
          g.pos = p.p_pos || 0; g.pos_ts = now; g.pos_org = 'server';
          db.cards.filter(function (c) { return c.group_id === g.id; }).forEach(function (c) {
            if (c.responsible && !isGroupMember(db, g.id, c.responsible)) { c.responsible = null; c.ts = now; c.org = 'server'; }
            db.items.filter(function (i) { return i.card_id === c.id; }).forEach(function (i) {
              if (i.responsible && !isGroupMember(db, g.id, i.responsible)) { i.responsible = null; i.ts = now; i.org = 'server'; }
            });
          });
          return { mode: 'reparent', group: p.p_group, mapping: mapping };
        }

        // Kryssdomene: nytt undertre med nye id-er, aktøren som oppretter/eier,
        // og det gamle treet permanent slettet (gravsteiner) i samme operasjon.
        var newG = newUuid();
        mapping[g.id] = newG;
        db.groups.push({
          id: newG, owner_id: uid, universe_id: p.p_universe, cat_id: cat, is_cat: false,
          name: g.name, trashed: !!g.trashed, locked: !!g.locked, unlocked: !!g.unlocked,
          collapsed: !!g.collapsed, invite_policy: g.invite_policy || 'inherit',
          ts: now, org: 'server', pos: p.p_pos || 0, pos_ts: now, pos_org: 'server',
        });
        if (!isUniverseOwner(db, p.p_universe, uid)) seedRole(db, uid, { group_id: newG }, p.p_pos || 0);
        var srcCards = db.cards.filter(function (c) { return c.group_id === g.id; });
        srcCards.forEach(function (c) {
          var nc = newUuid();
          mapping[c.id] = nc;
          db.cards.push(Object.assign({}, c, {
            id: nc, owner_id: uid, group_id: newG, ts: now, org: 'server',
            lab_ts: now, lab_org: 'server', pos_ts: now, pos_org: 'server',
            responsible: c.responsible && isGroupMember(db, newG, c.responsible) ? c.responsible : null,
          }));
        });
        var srcItems = db.items.filter(function (i) { return mapping[i.card_id]; })
          .slice().sort(function (a, b) { return (b.is_cat ? 1 : 0) - (a.is_cat ? 1 : 0); });
        srcItems.forEach(function (i) {
          var ni = newUuid();
          mapping[i.id] = ni;
          db.items.push(Object.assign({}, i, {
            id: ni, owner_id: uid, card_id: mapping[i.card_id],
            cat_id: i.cat_id ? mapping[i.cat_id] : null,
            ts: now, org: 'server', pos_ts: now, pos_org: 'server',
            responsible: i.responsible && isGroupMember(db, newG, i.responsible) ? i.responsible : null,
          }));
        });
        // Favorittene følger med til de nye id-ene for den som fortsatt kan lese dem.
        db.favorites.slice().forEach(function (f) {
          var t = favTargetOf(f), til = t && mapping[t.id] && { type: t.type, id: mapping[t.id] };
          if (!til || !canFavorite(db, til, f.user_id)) return;
          var kopi = Object.assign({}, f, { id: FAV_PREFIX[t.type] + ':' + til.id });
          kopi[FAV_COL[t.type]] = til.id;
          db.favorites.push(kopi);
        });
        writeTombstone(db, 'group', g.id);
        cascadeDelete(db, 'group', g.id);
        db.groups = db.groups.filter(function (x) { return x.id !== g.id; });
        return { mode: 'copy', group: newG, mapping: mapping };
      },
    };
  }


  /* ---------------- KI-assistentene (users-and-sharing.sql seksjon 9i) ----------------
     Speiler RPC-ene appen bruker: godkjenningen, tilkoblingene, standard-
     plasseringene og aktiviteten. MCP-serveren selv finnes ikke i mocken; en
     test legger inn en forespørsel eller en aktivitet med `_edit` og ser
     hvordan appen viser den. Angringen (MCP-funksjonens /api/undo) speiles av
     `functions.invoke` i klienten under. */
  var MCP_PERMS = ['read', 'create', 'edit', 'delete', 'shared', 'reminders', 'favorites'];
  var MCP_ISS = 'https://huskis.no';
  function mcpDb(db) {
    if (!db.mcp) db.mcp = { clients: [], grants: [], requests: [], prefs: {}, activity: [] };
    return db.mcp;
  }
  function mcpPermsValid(p) {
    return Array.isArray(p) && p.indexOf('read') > -1 && p.every(function (x) { return MCP_PERMS.indexOf(x) > -1; });
  }
  function mcpScopeClean(db, scope, uid) {
    if (scope == null) return [];
    if (!Array.isArray(scope)) throw new Error('avgrensningen må være en liste');
    if (scope.length > 50) throw new Error('for mange avgrensninger');
    var out = [];
    scope.forEach(function (e) {
      var t = e && e.type;
      if (t === 'ideas') { if (!out.some(function (x) { return x.type === 'ideas'; })) out.push({ type: 'ideas' }); return; }
      if (['universe', 'group', 'note_project', 'note_folder'].indexOf(t) < 0) throw new Error('ukjent avgrensning: ' + (t || '(tom)'));
      var ok = t === 'note_project' ? canReadNoteProject(db, e.id, uid)
        : t === 'note_folder' ? canReadNoteFolder(db, e.id, uid) : canReadAny(db, t, e.id, uid);
      if (!ok) throw new Error('avgrensningen peker på noe du ikke har tilgang til');
      if (!out.some(function (x) { return x.type === t && x.id === e.id; })) out.push({ type: t, id: e.id });
    });
    return out;
  }
  function mcpGrantsList(db, uid) {
    var m = mcpDb(db);
    return m.grants.filter(function (g) { return g.user_id === uid && !g.revoked_at; }).map(function (g) {
      var c = m.clients.find(function (x) { return x.id === g.client_id; }) || {};
      return { id: g.id, label: g.label, client_name: c.name || '', client_kind: c.kind || 'dcr', client_uri: c.client_uri || null,
        perms: g.perms.slice(), scope: clone(g.scope), created_at: g.created_at, updated_at: g.updated_at,
        last_used_at: g.last_used_at || null };
    });
  }
  function mcpRequest(db, id) {
    var r = mcpDb(db).requests.find(function (x) { return x.id === id; });
    return r && r.status === 'pending' && Date.parse(r.expires_at) > Date.now() ? r : null;
  }
  function mcpRedirect(r, query) {
    var st = r.state != null ? '&state=' + encodeURIComponent(r.state) : '';
    return r.redirect_uri + (r.redirect_uri.indexOf('?') > -1 ? '&' : '?') + query + st + '&iss=' + encodeURIComponent(MCP_ISS);
  }
  var MCP_PREF_KEYS = ['shopping_list', 'todo_list', 'list_folder', 'note_project', 'note_folder',
    'recipe_book', 'recipe_chapter', 'idea_category'];
  function mcpPrefsGet(db, uid) {
    var p = mcpDb(db).prefs[uid];
    return p ? clone(p) : {};
  }
  function mcpPrefOk(db, k, v, uid) {
    var np = findNP(db, v), nf = findNF(db, v);
    switch (k) {
      case 'shopping_list': case 'todo_list': return canReadCard(db, v, uid);
      case 'list_folder': return canReadGroup(db, v, uid) && !findG(db, v).is_cat;
      case 'note_project': return canReadNoteProject(db, v, uid) && (np.kind || 'note') === 'note';
      case 'note_folder': return canReadNoteFolder(db, v, uid) && (nf.kind || 'note') === 'note';
      case 'recipe_book': return canReadNoteProject(db, v, uid) && np.kind === 'recipe';
      case 'recipe_chapter': return canReadNoteFolder(db, v, uid) && nf.kind === 'recipe';
      case 'idea_category': return db.ideas.some(function (i) { return i.id === v && i.owner_id === uid && i.is_cat; });
    }
    return false;
  }

  /* ---------------- Innlogging uten passord (users-and-sharing.sql 8i) ----------------
     Engangskoden, passkeyene og «Logg inn med mobilen» slik appen ser dem.
     Koden som «sendes» kan en test lese med `HK_MOCK.otp(e-post)`; passkeyene
     bruker nettleserens ekte WebAuthn (en virtuell autentikator i testene),
     men mocken sjekker ikke signaturen — det er Supabase sin jobb. QR-kodens
     RPC-er og edge-funksjonen `login-qr` speiler SQL-en. */
  var OTP_TTL_MS = 10 * 60 * 1000;
  var LOGIN_TTL_MS = 3 * 60 * 1000;
  // (SQL-ens tak per IPv6-nett og vernet for hele tabellen har ingen mening her.)
  var LOGIN_MAX_OPEN = 1000, LOGIN_MAX_OPEN_SENDER = 20, LOGIN_MAX_APPROVED = 20;
  var LOGIN_SENDER = 'her';   // adressen serveren ser; HK_MOCK.setLoginSender bytter den (null = ukjent)
  var LOGIN_CLAIM_TTL_MS = 2 * 60 * 1000;
  var LOGIN_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function loginDb(db) {
    if (!db.otp) db.otp = {};
    if (!db.passkeys) db.passkeys = [];
    if (!db.login_requests) db.login_requests = [];
    if (!db.login_tokens) db.login_tokens = {};
    return db;
  }
  // SHA-256 (hex) — synkront, fordi mockens «server» er det. Bare til å
  // sammenligne QR-hemmeligheten med hashen klienten sendte.
  function sha256Hex(str) {
    var K = [], H = [], i, j;
    var isPrime = function (n) { for (var f = 2; f * f <= n; f++) if (n % f === 0) return false; return true; };
    for (var n = 2, c = 0; c < 64; n++) if (isPrime(n)) {
      if (c < 8) H[c] = (Math.pow(n, 1 / 2) * 4294967296) | 0;
      K[c++] = (Math.pow(n, 1 / 3) * 4294967296) | 0;
    }
    var bytes = Array.from(new TextEncoder().encode(str));
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 0xff);
    var ror = function (x, r) { return (x >>> r) | (x << (32 - r)); };
    for (i = 0; i < bytes.length; i += 64) {
      var w = [];
      for (j = 0; j < 16; j++) w[j] = (bytes[i + 4 * j] << 24) | (bytes[i + 4 * j + 1] << 16) | (bytes[i + 4 * j + 2] << 8) | bytes[i + 4 * j + 3];
      for (j = 16; j < 64; j++) {
        var s0 = ror(w[j - 15], 7) ^ ror(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        var s1 = ror(w[j - 2], 17) ^ ror(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      var a = H.slice();
      for (j = 0; j < 64; j++) {
        var t1 = (a[7] + (ror(a[4], 6) ^ ror(a[4], 11) ^ ror(a[4], 25)) + ((a[4] & a[5]) ^ (~a[4] & a[6])) + K[j] + w[j]) | 0;
        var t2 = ((ror(a[0], 2) ^ ror(a[0], 13) ^ ror(a[0], 22)) + ((a[0] & a[1]) ^ (a[0] & a[2]) ^ (a[1] & a[2]))) | 0;
        a = [(t1 + t2) | 0, a[0], a[1], a[2], (a[3] + t1) | 0, a[4], a[5], a[6]];
      }
      for (j = 0; j < 8; j++) H[j] = (H[j] + a[j]) | 0;
    }
    return H.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }
  function loginCodeNorm(c) { return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function loginRequest(db, code) {
    var c = loginCodeNorm(code);
    return loginDb(db).login_requests.find(function (r) { return r.code === c; }) || null;
  }
  // Speiler login_device_norm(): bare kjente navn, aldri fri tekst.
  var LOGIN_BROWSERS = ['Edge', 'Opera', 'Samsung Internet', 'Firefox', 'Chrome', 'Safari', 'Huskis'];
  var LOGIN_PLATFORMS = ['Android', 'iPadOS', 'iOS', 'Windows', 'ChromeOS', 'macOS', 'Linux'];
  function loginDeviceNorm(d) {
    var deler = String(d || '').split(' · ');
    var finn = function (liste) { return deler.find(function (x) { return liste.indexOf(x) >= 0; }); };
    return [finn(LOGIN_BROWSERS), finn(LOGIN_PLATFORMS)].filter(Boolean).join(' · ');
  }
  function loginRequestStart(db, p) {
    if (!/^[0-9a-f]{64}$/.test(String(p.p_secret_hash || ''))) throw new Error('ugyldig forespørsel');
    var now = Date.now();
    loginDb(db).login_requests = db.login_requests.filter(function (r) { return r.expires_at > now - 3600 * 1000; });
    var open = db.login_requests.filter(function (r) { return r.expires_at > now; });
    var mine = open.filter(function (r) { return (r.sender || null) === LOGIN_SENDER && !r.approved_by; }).length;
    if (mine >= (LOGIN_SENDER ? LOGIN_MAX_OPEN_SENDER : LOGIN_MAX_OPEN)) {
      throw kode(new Error('for mange innloggingsforespørsler akkurat nå'), '53400');
    }
    var code;
    do {
      code = '';
      for (var i = 0; i < 8; i++) code += LOGIN_ABC[Math.floor(Math.random() * 32)];
    } while (loginRequest(db, code));
    var device = loginDeviceNorm(p.p_device);
    db.login_requests.push({ code: code, secret_hash: p.p_secret_hash, device: device, sender: LOGIN_SENDER, created_at: now,
      expires_at: now + LOGIN_TTL_MS, approved_by: null, approved_at: null, claimed_at: null });
    return { code: code, expiresAt: new Date(now + LOGIN_TTL_MS).toISOString() };
  }
  function loginRequestStatus(db, p) {
    var r = loginRequest(db, p.p_code);
    if (!r || r.secret_hash !== sha256Hex(String(p.p_secret || ''))) return 'unknown';
    if (r.claimed_at) return 'claimed';
    if (r.expires_at <= Date.now()) return 'expired';
    return r.approved_by ? 'approved' : 'pending';
  }
  // Innlogging som en gitt profil: en ny økt, som hos Supabase. Hendelsen
  // sendes av kalleren ETTER transaksjonen (som kan kjøres flere ganger).
  function signInProfile(db, p) {
    var user = { id: p.id, email: p.email, user_metadata: clone(p.user_metadata) || {} };
    setSess(user);
    sessionId(db, user);
    return user;
  }
  // Kontoen opprettes når koden bekreftes (handle_new_user): profil med navnet
  // fra registreringen, og ventende invitasjoner kobles på e-posten.
  function createProfile(db, email, meta) {
    var uid = uidFor(email);
    var dn = (meta.display_name && String(meta.display_name).trim()) || email.split('@')[0];
    var p = { id: uid, email: email, display_name: dn, user_metadata: clone(meta) };
    db.profiles.push(p);
    db.share_invites.forEach(function (s) {
      if (s.status === 'pending' && !s.invitee_id && String(s.invitee_email).toLowerCase() === email) s.invitee_id = uid;
    });
    return p;
  }
  function webauthnError(e) {
    return { message: (e && e.message) || 'WebAuthn ceremony failed', name: 'WebAuthnError',
      code: 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY', cause: e };
  }
  function b64url(buf) {
    var s = '';
    new Uint8Array(buf).forEach(function (b) { s += String.fromCharCode(b); });
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomBytes(n) { var b = new Uint8Array(n); crypto.getRandomValues(b); return b; }
  /* Utfordringene ligger i minnet, som hos Supabase: én bruk, og bare for
     seremonien (og kontoen) de ble laget for. */
  var passkeyChallenges = {};
  function passkeyChallenge(type, userId) {
    var id = newUuid();
    var challenge = b64url(randomBytes(32));
    passkeyChallenges[id] = { type: type, challenge: challenge, user_id: userId };
    return { challenge_id: id, options: { challenge: challenge } };
  }
  function passkeyVerify(o, type, userId) {
    var c = o && passkeyChallenges[o.challengeId];
    if (o) delete passkeyChallenges[o.challengeId];
    var bad = { message: 'WebAuthn verification failed', code: 'webauthn_verification_failed', status: 400 };
    if (!c || c.type !== type || c.user_id !== userId || !o.credential || !o.credential.response) return bad;
    var data = null;
    try {
      var s = o.credential.response.clientDataJSON.replace(/-/g, '+').replace(/_/g, '/');
      data = JSON.parse(atob(s + '==='.slice((s.length + 3) % 4)));
    } catch (e) { return bad; }
    return data && data.type === type && data.challenge === c.challenge ? null : bad;
  }
  function passkeyRow(x) {
    return { id: x.id, friendly_name: x.friendly_name || undefined, created_at: x.created_at, last_used_at: x.last_used_at || undefined };
  }

  /* ---------------- Klient-fabrikk ---------------- */
  function createClient() {
    var authListeners = [];
    function emitAuth(event, session) { authListeners.forEach(function (cb) { try { cb(event, session); } catch (e) {} }); }
    function sessionObj() { var u = getSess(); return u ? { user: u } : null; }
    // Et vellykket innloggingssvar → SIGNED_IN, som i supabase-js.
    function signedIn(res) {
      if (res && res.data && res.data.session) setTimeout(function () { emitAuth('SIGNED_IN', res.data.session); }, 0);
      return res;
    }

    var channels = [];
    function fireChannels() {
      if (OFFLINE) return;   // ingen forbindelse, ingen hendelser
      channels.forEach(function (ch) { ch._handlers.forEach(function (h) { try { h(); } catch (e) {} }); });
    }
    /* Som i supabase-js: å fjerne en kanal går via `unsubscribe()`, og den
       melder `CLOSED` tilbake. Klienten svarer på det med å subscribe på nytt
       (`startCloudRealtime`), så en mock som bare tømmer lista ville skjult at
       realtime kommer TILBAKE etter at noen har tatt den bort. */
    function closed(list) {
      list.forEach(function (ch) {
        if (ch._statusCb) setTimeout(function () { ch._statusCb('CLOSED'); }, 0);
      });
    }
    window.addEventListener('storage', function (ev) {
      if (ev.key === PING_KEY) fireChannels();
    });

    function thenable(fn) {
      // Awaitbar builder som utfører fn() ved await (etter ev. ?lag=-forsinkelse);
      // .eq()/.in() kjeder filtre (.in = «kolonnen er én av disse verdiene»,
      // brukt av gravsteins-oppslaget i synken).
      var filters = {};
      var returning = null;   // .select(kolonner) etter en update: radene slik de står etterpå
      var builder = {
        eq: function (col, val) { filters[col] = { op: 'eq', val: val }; return builder; },
        in: function (col, vals) { filters[col] = { op: 'in', val: vals || [] }; return builder; },
        select: function (cols) { returning = String(cols || '*'); return builder; },
        then: function (resolve, reject) {
          return serverCall(function () { return fn(filters, returning); }).then(resolve, reject);
        },
      };
      return builder;
    }

    var client = {
      auth: {
        /* Engangskode på e-post. `shouldCreateUser: false` gir samme feil som
           Supabase når kontoen ikke finnes; ellers «sendes» en ny kode. */
        signInWithOtp: function (opts) {
          return serverCall(function () {
            return transact(function (db) {
              var email = String(opts.email || '').toLowerCase().trim();
              var o = opts.options || {};
              var p = db.profiles.find(function (x) { return x.email === email; });
              if (!p && o.shouldCreateUser === false) {
                return { data: null, error: { message: 'Signups not allowed for otp', code: 'otp_disabled', status: 422 } };
              }
              var code = String(100000 + Math.floor(Math.random() * 900000));
              loginDb(db).otp[email] = { code: code, expires: Date.now() + OTP_TTL_MS, data: clone(o.data || {}) };
              return { data: { user: null, session: null }, error: null };
            });
          });
        },
        verifyOtp: function (opts) {
          return serverCall(function () {
            return transact(function (db) {
              loginDb(db);
              var bad = { data: null, error: { message: 'Token has expired or is invalid', code: 'otp_expired', status: 403 } };
              var p;
              if (opts.token_hash) {
                var t = db.login_tokens[opts.token_hash];
                delete db.login_tokens[opts.token_hash];
                if (!t || t.expires < Date.now()) return bad;
                p = db.profiles.find(function (x) { return x.id === t.user_id; });
                if (!p) return bad;
              } else {
                var email = String(opts.email || '').toLowerCase().trim();
                var o = db.otp[email];
                if (!o || o.expires < Date.now() || o.code !== String(opts.token || '')) return bad;
                delete db.otp[email];
                p = db.profiles.find(function (x) { return x.email === email; }) || createProfile(db, email, o.data || {});
              }
              var user = signInProfile(db, p);
              return { data: { user: user, session: { user: user } }, error: null };
            });
          }).then(signedIn);
        },
        /* Passkeys som i supabase-js: `registerPasskey`/`signInWithPasskey`
           er nettleserens seremoni mellom to serverkall (`passkey.start…` og
           `passkey.verify…`). Android-appen kaller de fire selv og lar
           Credential Manager signere (docs/innlogging.md). Mocken sjekker
           utfordringen og typen i `clientDataJSON` — en gammel eller fremmed
           signatur blir ikke en innlogging. */
        registerPasskey: function () {
          var api = this.passkey;
          return api.startRegistration().then(function (start) {
            if (start.error || !start.data) return { data: null, error: start.error };
            return navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(start.data.options) })
              .then(function (cred) {
                return api.verifyRegistration({ challengeId: start.data.challenge_id, credential: cred.toJSON() });
              }, function (e) { return { data: null, error: webauthnError(e) }; });
          });
        },
        signInWithPasskey: function () {
          var api = this.passkey;
          return api.startAuthentication().then(function (start) {
            if (start.error || !start.data) return { data: null, error: start.error };
            return navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(start.data.options) })
              .then(function (cred) {
                return api.verifyAuthentication({ challengeId: start.data.challenge_id, credential: cred.toJSON() });
              }, function (e) { return { data: null, error: webauthnError(e) }; });
          });
        },
        passkey: {
          startRegistration: function () {
            return serverCall(function () {
              var u = getSess();
              if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              var start = passkeyChallenge('webauthn.create', u.id);
              start.options = {
                rp: { name: 'Huskis', id: location.hostname },
                user: { id: b64url(new TextEncoder().encode(u.id)), name: u.email, displayName: u.email },
                challenge: start.options.challenge,
                pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
                authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
              };
              return { data: start, error: null };
            });
          },
          verifyRegistration: function (o) {
            return serverCall(function () {
              var u = getSess();
              var feil = passkeyVerify(o, 'webauthn.create', u && u.id);
              if (feil) return { data: null, error: feil };
              return transact(function (db) {
                var row = { id: newUuid(), user_id: u.id, credential_id: o.credential.id,
                  friendly_name: null, created_at: new Date().toISOString(), last_used_at: null };
                loginDb(db).passkeys.push(row);
                return { data: { id: row.id, created_at: row.created_at }, error: null };
              });
            });
          },
          startAuthentication: function () {
            return serverCall(function () {
              var start = passkeyChallenge('webauthn.get', null);
              start.options.rpId = location.hostname;
              start.options.userVerification = 'preferred';
              return { data: start, error: null };
            });
          },
          verifyAuthentication: function (o) {
            return serverCall(function () {
              var feil = passkeyVerify(o, 'webauthn.get', null);
              if (feil) return { data: null, error: feil };
              return transact(function (db) {
                var row = loginDb(db).passkeys.find(function (x) { return x.credential_id === o.credential.id; });
                var p = row && db.profiles.find(function (x) { return x.id === row.user_id; });
                if (!p) return { data: null, error: { message: 'Passkey not found', code: 'webauthn_credential_not_found', status: 404 } };
                row.last_used_at = new Date().toISOString();
                var user = signInProfile(db, p);
                return { data: { user: user, session: { user: user } }, error: null };
              });
            }).then(signedIn);
          },
          list: function () {
            return serverCall(function () {
              var u = getSess();
              if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              var db = loginDb(loadDB());
              return { data: db.passkeys.filter(function (x) { return x.user_id === u.id; }).map(passkeyRow), error: null };
            });
          },
          update: function (o) {
            return serverCall(function () {
              var u = getSess();
              return transact(function (db) {
                var row = u && loginDb(db).passkeys.find(function (x) { return x.id === o.passkeyId && x.user_id === u.id; });
                if (!row) return { data: null, error: { message: 'Passkey not found', code: 'webauthn_credential_not_found' } };
                row.friendly_name = String(o.friendlyName || '').slice(0, 120);
                return { data: passkeyRow(row), error: null };
              });
            });
          },
          delete: function (o) {
            return serverCall(function () {
              var u = getSess();
              return transact(function (db) {
                loginDb(db).passkeys = db.passkeys.filter(function (x) { return !(u && x.id === o.passkeyId && x.user_id === u.id); });
                return { data: null, error: null };
              });
            });
          },
        },
        updateUser: function (attrs) {
          var u = getSess();
          if (u && (attrs.data || attrs.email)) {
            var db = loadDB();
            if (attrs.data) {
              // Supabase MERGER `data` inn i metadataen brukeren har NÅ, og den
              // levende brukeren er sesjonen — ikke profilraden. Flettet vi fra
              // profilen, ville felter sesjonen bærer men profilen ennå ikke har
              // sett (en seedet test, en annen fane som skrev) forsvunnet ved
              // neste skriving: en `updateUser({ data: { lang } })` kunne da
              // stryke `onboarding` og starte demoen midt i noe.
              u.user_metadata = Object.assign({}, u.user_metadata, attrs.data);
              var p = db.profiles.find(function (x) { return x.id === u.id; });
              if (p) p.user_metadata = clone(u.user_metadata);
              setSess(u); // hold denne fanens sesjon i takt
            }
            if (attrs.email) {
              // E-postendring — ekte Supabase sender bekreftelseslenke; mocken
              // endrer direkte (som handle_user_email_change etter bekreftelse).
              var ne = String(attrs.email).toLowerCase().trim();
              var mine = db.profiles.find(function (x) { return x.id === u.id; });
              var taken = db.profiles.some(function (x) { return x.email === ne && x.id !== u.id; });
              if (!mine || taken) {
                return Promise.resolve({ data: null, error: { message: 'E-postadressen er allerede i bruk' } });
              }
              mine.email = ne;
              u.email = ne;
              setSess(u);
            }
            saveDB(db);
          }
          return Promise.resolve({ data: { user: u }, error: null });
        },
        /* SCOPE, som i supabase-js: `local` avslutter BARE denne økten,
           `others` alle de andre og lar denne stå, `global` (standarden i
           biblioteket) alle. Huskis kaller alltid `local` fra «Logg ut», og
           `others` fra «Logg ut på alle andre enheter» — og at de to faktisk
           gjør forskjellig ting er noe testene skal kunne bevise. */
        signOut: function (opts) {
          var scope = (opts && opts.scope) || 'global';
          var db = loadDB();
          var u = getSess();
          var sid = u && u.session_id;
          if (u) {
            db.auth_sessions = db.auth_sessions.filter(function (x) {
              if (x.user_id !== u.id) return true;
              if (scope === 'local') return x.id !== sid;
              if (scope === 'others') return x.id === sid;
              return false;   // global
            });
            var levende = {};
            db.auth_sessions.forEach(function (x) { levende[x.id] = 1; });
            db.device_sessions = db.device_sessions.filter(function (d) { return levende[d.session_id]; });
            saveDB(db);
          }
          // `others` logger IKKE ut her — det er hele forskjellen fra global.
          if (scope === 'others') return Promise.resolve({ error: null });
          setSess(null);
          setTimeout(function () { emitAuth('SIGNED_OUT', null); }, 0);
          return Promise.resolve({ error: null });
        },
        getSession: function () {
          if (!AUTH_LAG) return Promise.resolve({ data: { session: sessionObj() }, error: null });
          return new Promise(function (resolve) {
            afterAuthLag(function () { resolve({ data: { session: sessionObj() }, error: null }); });
          });
        },
        onAuthStateChange: function (cb) {
          authListeners.push(cb);
          afterAuthLag(function () { cb('INITIAL_SESSION', sessionObj()); });
          return { data: { subscription: { unsubscribe: function () {} } } };
        },
      },
      from: function (table) {
        return {
          insert: function (payload) {
            return thenable(function () {
              var u = getSess(); if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              return transact(function (db) {
                var tomb = tombstoneError(db, table, payload);
                if (tomb) return { data: null, error: tomb };
                var fk = catFkError(db, table, payload);
                if (fk) return { data: null, error: fk };
                var førInsert = trashSnapshot(db);
                applyInsert(db, table, u.id, payload);
                stampTrashClock(db, u.id, førInsert);
                return { data: null, error: null };
              });
            });
          },
          // Bare favorittene skrives slik (`onConflict: 'user_id,id'`).
          upsert: function (payload) {
            return thenable(function () {
              var u = getSess(); if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              if (table !== 'favorites') throw new Error('mocken kan bare upserte favoritter');
              return transact(function (db) {
                var row = db.favorites.find(function (f) { return f.user_id === u.id && f.id === payload.id; });
                // Vakten for nye rader kjører før konflikten avgjøres, også på en avslått rad.
                if (row && !canFavorite(db, favTargetOf(row), u.id)) return { data: null, error: { code: '42501', message: 'objektet kan ikke være en favoritt' } };
                return favoriteWrite(db, u.id, row, clone(payload));
              });
            });
          },
          update: function (payload) {
            return thenable(function (filters, returning) {
              var u = getSess(); if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              return transact(function (db) {
                if (table === 'favorites') {
                  var fav = db.favorites.find(function (f) { return f.user_id === u.id && matches(f, filters); });
                  return fav ? favoriteWrite(db, u.id, fav, clone(payload)) : { data: null, error: null };
                }
                var fk = catFkError(db, table, payload);
                if (fk) return { data: null, error: fk };
                var førUpdate = trashSnapshot(db);
                applyUpdate(db, table, u.id, clone(payload), filters);
                stampTrashClock(db, u.id, førUpdate);
                if (!returning) return { data: null, error: null };
                /* PostgREST svarer med radene ETTER triggerne — en skriving
                   databasen beholdt sin egen versjon over, kommer tilbake med
                   den versjonens verdier. */
                var cols = returning === '*' ? null : returning.split(',').map(function (c) { return c.trim(); });
                var rows = db[table].filter(function (r) { return matches(r, filters); }).map(function (r) {
                  if (!cols) return clone(r);
                  var o = {}; cols.forEach(function (c) { o[c] = clone(r[c]); }); return o;
                });
                return { data: rows, error: null };
              });
            });
          },
          delete: function () {
            return thenable(function (filters) {
              var u = getSess(); if (!u) return { data: null, error: { message: 'ikke innlogget' } };
              return transact(function (db) {
                applyDelete(db, table, u.id, filters);
                return { data: null, error: null };
              });
            });
          },
          select: function () {
            return thenable(function (filters) {
              var db = loadDB(); var rows = db[table].filter(function (r) {
                return matches(r, filters);
              });
              return { data: clone(rows), error: null };
            });
          },
        };
      },
      /* Edge-funksjonene. Bare MCP-funksjonens angring finnes i mocken: den
         speiler /api/undo så langt appen ser den — handlingen markeres som
         angret og en angrerad legges til. Selve angringen av radene er
         serverens (supabase/functions/mcp/lib/activity.ts) og testes der. */
      functions: {
        invoke: function (name, opts) {
          return serverCall(function () {
            // QR-innløsningen (supabase/functions/login-qr): uten sesjon, kode +
            // hemmelighet mot en engangs innlogging (token_hash) for den som godkjente.
            if (name === 'login-qr') {
              var q = (opts && opts.body) || {};
              return transact(function (db) {
                var r = loginRequest(db, q.code);
                if (!r || r.secret_hash !== sha256Hex(String(q.secret || '')) || !r.approved_by || r.claimed_at || r.expires_at <= Date.now()) {
                  return { data: null, error: { message: 'not_approved', context: { status: 409 } } };
                }
                r.claimed_at = Date.now();
                var th = b64url(randomBytes(24));
                loginDb(db).login_tokens[th] = { user_id: r.approved_by, expires: Date.now() + 60 * 1000 };
                return { data: { token_hash: th, type: 'magiclink' }, error: null };
              });
            }
            var u = getSess();
            if (!u) return { data: null, error: { message: 'ikke innlogget' } };
            if (name !== 'mcp/api/undo') return { data: null, error: { message: 'ukjent funksjon: ' + name } };
            var body = (opts && opts.body) || {};
            return transact(function (db) {
              var m = mcpDb(db);
              var a = m.activity.find(function (x) { return x.id === body.activity_id && x.user_id === u.id; });
              // Feilen har samme form som supabase-js gir for et svar ≠ 2xx:
              // `context` er svaret, og kroppen leses med `.json()`.
              var feil = function (code, details) {
                var b = { error: code, message: code, details: details || null };
                return { data: null, error: { message: code, context: { json: function () { return Promise.resolve(b); } } } };
              };
              if (!a) return feil('not_found');
              if (a.undone_at || !a.undo || a.undo_of) return feil('not_undoable');
              // Slettevernet ved angring (activity.ts): legger angringen noe i en
              // søppelkasse som tømmes innen en time, kreves et uttrykkelig ja.
              var kaster = (a.undo.entries || []).some(function (e) {
                return e.op === 'insert' || (e.op === 'update' && e.before && e.before.trashed === true);
              });
              var frist = trashRetentionS(db, u.id);
              if (kaster && frist < 3600 && body.confirm_purge !== true) return feil('purge_confirm', { retention_seconds: frist });
              if (a.mock_conflict && !body.partial) return feil('undo_conflict', { conflicts: clone(a.mock_conflict) });
              // Ingenting kunne angres: ingenting registreres (activity.ts).
              if (a.mock_stuck) return feil('undo_conflict', { conflicts: clone(a.mock_conflict || []), nothing_undone: true });
              // Delvis angret: handlingen står igjen og kan angres senere; bare angreraden legges til.
              var delvis = !!(a.mock_conflict && a.mock_conflict.length);
              if (!delvis) a.undone_at = new Date().toISOString();
              m.activity.push({ id: newUuid(), user_id: u.id, grant_id: null, client_label: '', tool: 'undo',
                summary: delvis ? { verb: 'undo', of_tool: a.tool, partial: true, remaining: a.mock_conflict.length }
                  : { verb: 'undo', of_tool: a.tool }, objects: [], undo: null, undo_of: a.id,
                created_at: new Date().toISOString() });
              return { data: { undone: 1, conflicts: clone(a.mock_conflict || []), activity_id: a.id,
                remaining: delvis ? a.mock_conflict.length : 0, state: delvis ? 'partly_undone' : 'undone' }, error: null };
            });
          });
        },
      },
      rpc: function rpc(name, params) {
        var holdt = heldRpc(name);
        if (holdt) {
          return rpc(name, params).then(function (svar) { return holdt.then(function () { return svar; }); });
        }
        return serverCall(function () {
          var feil = RPC_FAULTS[name];
          if (feil && feil.n > 0) {
            feil.n--;
            return { data: null, error: { message: feil.message || 'simulert serverfeil', code: feil.code } };
          }
          var u = getSess();
          // Den ENE RPC-en anon får kalle: lesingen bak en offentlig lenke.
          if (!u && name === 'recipe_public_get') {
            return { data: recipePublicGet(loadDB(), (params || {}).p_token), error: null };
          }
          // … QR-innloggingens to (den nye enheten er ikke logget inn ennå) …
          if (!u && (name === 'login_request_start' || name === 'login_request_status')) {
            return transact(function (db) {
              try { return { data: rpcHandlers(db, null)[name](params || {}), error: null }; }
              catch (e) { return { data: null, error: { message: e.message, code: e.code } }; }
            });
          }
          // … og Android-appens bakgrunnshenting, som sjekker nøkkelen selv.
          if (!u && name === 'native_fetch') {
            return transact(function (db) { return { data: nativeFetch(db, (params || {}).p_key), error: null }; });
          }
          if (!u) return { data: null, error: { message: 'ikke innlogget' } };
          /* Databasen leses FØRST når kallet «når serveren» (etter
             forsinkelsen), så serialiserte kall ser hverandres skrivinger — som
             ekte Postgres. `transact` gjør i tillegg les–endre–skriv trygg mot
             en annen FANE som skriver i det samme øyeblikket. */
          return transact(function (db) {
            /* Økten registreres når den først RØRER serveren. En test som seedet
               `hk-mock-session` selv (tests/CLAUDE.md) har ingen `session_id`;
               her får den en, slik at «Innloggede enheter» virker uten at hver
               eneste fikstur må kjenne øktlaget. */
            sessionId(db, u);
            var h = rpcHandlers(db, u.id)[name];
            if (!h) return { data: null, error: { message: 'ukjent rpc: ' + name } };
            var førRpc = trashSnapshot(db);
            var svar = h(params || {});
            stampTrashClock(db, u.id, førRpc);
            return { data: svar, error: null };
          });
        });
      },
      channel: function (nm) {
        var ch = { _handlers: [], _statusCb: null,
          on: function () { var cb = arguments[arguments.length - 1]; ch._handlers.push(cb); return ch; },
          subscribe: function (statusCb) { ch._statusCb = statusCb || null; channels.push(ch); if (statusCb) setTimeout(function () { statusCb('SUBSCRIBED'); }, 0); return ch; },
        };
        return ch;
      },
      removeChannel: function (ch) { channels = channels.filter(function (c) { return c !== ch; }); closed([ch]); },
      // Samme flate som supabase-js: den er det en feilsøkingsøkt tar realtime
      // ut av bildet med (docs/mobilapp-plan.md, «Sonden»).
      getChannels: function () { return channels.slice(); },
      removeAllChannels: function () { var old = channels; channels = []; closed(old); },
    };
    return client;
  }

  window.HK_MOCK = {
    createClient: createClient, _loadDB: loadDB, _saveDB: saveDB,
    // Den siste engangskoden som ble «sendt» til en e-post (null om ingen).
    otp: function (email) {
      var o = loginDb(loadDB()).otp[String(email || '').toLowerCase().trim()];
      return o ? o.code : null;
    },
    /* Les–endre–skriv fra en TEST, med den samme låsen appen bruker. Står det
       mer enn én fane åpen, er dette veien inn: `_loadDB` + `_saveDB` er to
       skritt, og en runde fra den andre fanen imellom overskriver endringen. */
    _edit: function (fn) { return transact(function (db) { return fn(db); }); },
    // Nettbrudd på bestilling — se serverCall(). Brukes av
    // tests/notes-collab.test.js til å måle reconnect etter et kort brudd.
    setOffline: setOffline, isOffline: function () { return OFFLINE; },
    setLoginSender: function (v) { LOGIN_SENDER = v; },
    failRpc: failRpc, holdRpc: holdRpc, releaseRpc: releaseRpc,
    /* Kjøreplanens tikk (`purge_expired_trash()` hvert minutt i produksjon).
       Mocken har ingen klokke som går av seg selv, så en test som vil se den
       automatiske tømmingen, tikker selv — gjerne etter å ha flyttet
       `trashed_at` bakover med `_edit`. */
    purgeExpiredTrash: function () { return transact(function (db) { return purgeExpiredTrash(db, null); }); },
  };
})();
