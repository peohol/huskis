# Datamodell og arkitektur

Les denne når oppgaven berører state-strukturen, foreldre-peker-logikk, eller
per-enhet-minnet for aktiv mappe/område.

## Arkitektur

- **Ren statisk app**: `index.html` + `styles.css` + `app.js`. Ingen bundler og
  ingen rammeverk; `node build.js` stempler kun en build-ID inn i produksjons-
  kopien (`docs/auto-update.md`).
- **Vanilla JS**, uten klientavhengigheter i appkoden. Dra-og-slipp er det ene
  unntaket: gesten kjøres av dnd-kit gjennom Smett (`vendor/smett-0.2.0.js`, en
  innsjekket, låst kopi), mens hva et slipp BETYR ligger i `app.js` — se
  `docs/drag-and-drop.md`.
- **Persistens** i `localStorage` (offline-buffer per konto); sanntids-synk mot
  Supabase (Auth + relasjonelle tabeller) — se `docs/accounts.md`.

## State-form (nøstet i minnet for rendring, flat i synk-doc'et)

```js
state = {
  activeUniverse: <uniId>,     // aktiv posisjon (se under)
  activeGroup: <groupId>,      // aktiv posisjon (se under)
  activeGroups: { uniId: groupId }, // per enhet: sist aktive mappe per område
  universes: [
    { id, name, trashed, collapsed, pos,  // + registre: ts/org (innhold), posTs/posOrg (rekkefølge)
      groups: [
        { id, uni, name, trashed, pos, cat, isCat, collapsed,  // uni = område-forelder; cat/isCat = mappekategori
          cards: [                        // «lister»
            { id, group, title, color, trashed, k, p, // k/p: legacy, se docs/colors-and-labels.md
              responsible, start, due, lockTimes,     // ansvarlig + tidsplan for hele listen (docs/scheduling.md)
              collapsed,                              // rullgardin-kollaps av lista (innholds-register, se docs/design-system.md)
              items: [ { id, text, trashed, done, responsible, start, due, home, cat, isCat, lockTimes } ] } ] } ] } // done: avkrysset; responsible: ansvarlig bruker-id (delte lister); start/due: tidsplan; cat/isCat/lockTimes: kategorier (se under)
  ],
  ideas: [ { id, text, cat, isCat, collapsed, trashed } ],  // KONTOENS idéer, flatt — se docs/ideer.md
  // NOTATER (docs/notater-plan.md): kontoens andre hoveddel, Bokhylle > Notatbok > Notat
  // (identifikatorene heter fortsatt note_projects/note_folders — se planen)
  noteProjects: [ { id, name, trashed, archived, collapsed, folders: [ { id, project, name, trashed, archived } ] } ],
  notes: [ { id, project, folder, title, doc, trashed, archived } ], // folder = null → fritt notat i bokhyllen
  // KOBLINGER mellom de to hoveddelene (docs/notater-plan.md), flatt: én rad
  // per relasjon, med (type, id) på hver side. Ingen mutable felter.
  links: [ { id, noteType, noteId, listType, listId } ],
  activeProject: <projId>, activeFolder: <folderId|null>,  // aktiv posisjon i Notater (per enhet)
  activeFolders: { projId: folderId|null },                // per enhet: sist aktive notatbok per bokhylle
  _tomb: { universes:{}, groups:{}, cards:{}, items:{}, ideas:{},
           noteProjects:{}, noteFolders:{}, notes:{}, links:{} }, // gravsteiner: id → ts (permanent slettet)
  _base: { universes:[], groups:[], cards:[], items:[] }, // synk-base: forrige serverkjente doc
  _baseV: 1,                                              // basens versjon (BASE_VERSION)
}
```

`_tomb` og `_base`/`_baseV` er de eneste `_`-feltene (utenom `_hlc`/`_createdByMe`) som
lagres i cachen — de hører til synken, ikke til visningen. `_base` MÅ ligge i
samme localStorage-post som innholdet, ellers kan de to komme i utakt og
fletteren lese basens rader som «slettet lokalt». Se «Gjenoppstandelse» i
`docs/accounts.md` og `docs/trash.md`.

Forelder-peker på hvert nivå: `listepunkt.home → kort`, `kort.group → mappe`,
`mappe.uni → område`.

**`noteProjects`/`notes` står også utenfor hierarkiet.** Notatene er Huskis'
ANDRE hoveddel, ved siden av listene, og har sitt eget tre: **Bokhylle >
Notatbok > Notat**. Bokhyllene er nøstet (notatbøkene ligger i dem), mens
notatene er en FLAT liste med to forelder-pekere — `project` (alltid satt) og
`folder` (null = et fritt notat rett i bokhyllen). Et fritt notat har ingen
notatbok å ligge under, så nøsting ville krevd en syntetisk beholder på hver
bokhylle. Begge pekerne rir på posisjonsregisteret, som `home`/`cat` på et
listepunkt; et notat hvis notatbok ikke finnes leses som fritt, nøyaktig som et
listepunkt med en hengende `cat` leses som nivå 1.

**DE TO PEKERNE KAN IKKE MOTSI HVERANDRE.** Ligger notatet i en notatbok, ER
bokhyllen notatbokens. Invarianten håndheves SERVERSIDE, ikke bare i klienten:
`notes_fix_parent` utleder `project_id` av `folder_id` ved hver skriving, og
`note_folders_cascade` tar notatene med når en notatbok flyttes til en annen
bokhylle. Uten den kunne et notat blitt liggende i en bokhylle notatboken hadde
forlatt — og `notes.project_id` er `on delete cascade`, så notatet ville blitt
SLETTET når den bokhyllen forsvant. Klienten leser den samme regelen
(`pruneNoteParents`: notatbokens bokhylle vinner), så de to er aldri uenige.

Innholdet (`doc`) er et strukturert riktekstdokument, ikke HTML. Det rir på
innholdsregisteret som ÉN verdi, men det er PROJEKSJONEN av dokumentet —
lesbar tekst til søk, utdrag på kortet, utklippstavlen og offline-kopien — ikke
stedet innholdskonflikter avgjøres. Selve dokumentet er en CRDT med sin egen
append-only logg (`note_updates`), slik at to med skriverett kan skrive i det
samme notatet samtidig; se [`notater-plan.md`](notater-plan.md) → «Sanntids
samskriving». Innholdsregisteret styrer fortsatt tittelen,
`trashed`/`archived` og projeksjonen.

`doc` skrives derfor bare to steder: av editorens autosave (som leser det ut av
CRDT-en) og av `setNoteDoc()`, som er den ene veien noe annet kan bytte ut HELE
dokumentet — den skriver forskjellen inn i CRDT-en først og setter projeksjonen
etterpå. En `n.doc = …` uten den veien ville gjort de to uenige, og CRDT-en
ville vunnet ved neste åpning.
Notatene **deles på alle tre nivåene**, med de samme rollene, låsene og
capabilities som områder og mapper
([`rettigheter-og-deling.md`](rettigheter-og-deling.md) del 14): objektene bærer
`_role`, `_caps`, `_locked`/`_unlocked` og `_shared` som listesidens. Kategorier
finnes ikke, og `activeProject`/`activeFolder` huskes per enhet (og på kontoen,
se under). En notatbok eller et notat som er delt DIREKTE uten at bokhyllen er
lesbar, samles i én virtuell bokhylle (`__shared_notes__`) som aldri pushes —
`_canonProject`/`_canonFolder` bærer da den kanoniske plasseringen, som `_canon`
gjør for frie mapper. Autoritativt: [`notater-plan.md`](notater-plan.md).

**TO UAVHENGIGE TILSTANDER PÅ HVERT NOTATNIVÅ.** `trashed` er søppelkassen —
den samme som på de fire listenivåene ([`trash.md`](trash.md)) — og `archived`
er ARKIVET: objektet er levende innhold som bare er lagt til side. Begge rir på
INNHOLDS-registeret (`ts`/`org`), og de kan stå samtidig: et arkivert notat kan
legges i søppelkassen og komme tilbake til arkivet det lå i. Normalvisningen
viser det som verken er det ene eller det andre; flaggene ARVES IKKE nedover
(en bortlagt bokhylle skjuler notatbøkene og notatene sine uten å flagge dem,
som en slettet mappe skjuler listene sine).

**`links` står også utenfor hierarkiet.** En kobling er en RELASJON mellom ett
objekt på notatsiden (`noteProject`/`noteFolder`/`note`) og ett på listesiden
(`universe`/`group`/`card`) — mange-til-mange begge veier. Den flytter
ingenting og eier ingenting: begge objektene beholder foreldrene sine. Raden har
ingen mutable felter, så den finnes eller den finnes ikke; konflikter avgjøres
av gravsteinene, ikke av et register. I databasen er hver side sin egen
fremmednøkkel med `on delete cascade`, så en kobling til et objekt som slettes
for godt forsvinner av seg selv — det finnes ingen hengende koblinger å rydde.

**`favorites` står også utenfor hierarkiet.** En favoritt er kontoens egen
snarvei: `{ id, active, ts, org, pos, posTs, posOrg }`, der `id` er
`<type>:<uuid>` for målet. Fjernede favoritter blir stående med
`active: false`. Autoritativt: [`favoritter.md`](favoritter.md).

**`ideas` står UTENFOR hierarkiet.** Idéene hører til kontoen, ikke til et
område eller en mappe, så de har ingen forelder-peker — bare `cat` innen sin
egen liste. De er den femte radtypen i synk-doc'et og har sin egen tabell
(`ideas`), sin egen gravsteinsbøtte og sin egen søppelkasse. Autoritativt:
[`ideer.md`](ideer.md).

**Rolle- og capability-metadata (kontomodus)** legges på objektene av
`applyMyDoc`, utenfor synk-doc'et: `_type`, `_parent`, `_creator`,
`_createdByMe`, `_role` (`'owner'`/`'member'`/`null` — kun områder og mapper),
`_free`, `_caps`, `_shared`, `_locked`, `_unlocked`, `_invitePolicy`,
`_ownerKey`, `_memberCount`, `_ownerCount`. Myndighet kommer fra `_role`/`_caps`
— `_creator` er ren historikk. Se `docs/rettigheter-og-deling.md`.

**Personlig vs. kanonisk `pos`.** For områder (alltid) og FRIE mapper er
`.pos` brukerens PERSONLIGE rekkefølge (fra medlemskapsraden), mens den kanoniske
verdien ligger i `_canon` og skrives tilbake uendret. For alt annet er `.pos` den
delte, kanoniske posisjonen.

**Den virtuelle fri-beholderen.** Mapper som er delt direkte med meg uten at jeg
har noen rolle i deres kanoniske område (`_free`) samles i ett syntetisk
«område» med id `'__free__'` (`FREE_UNI_ID`, `_virtual: true`). Det finnes ikke i
databasen, pushes aldri (`flattenNested` hopper over det, og `restorePlaces`
kjenner det igjen når bufferen leses), og mappene i det
beholder sitt kanoniske `uni` i doc-et — områdets navn lekkes aldri.

Aktiv mappe settes ALLTID via `setActiveGroup()` /
`setActiveUniverse()` / `goToGroup()` så per-område-minnet (`activeGroups`)
holdes i takt (`goToGroup` brukes fra nav-modalen, der et mappevalg også kan
bytte område).

**Aktiv posisjon huskes på kontoen (kontomodus).** `activeUniverse`/`activeGroup`
lagres på selve brukerkontoen (Supabase Auth `user_metadata.nav = {u,g,np,nf}`
— `np`/`nf` er notatfanens bokhylle og notatbok), ikke i synk-doc'et. Skrives debouncet fra `setActiveGroup()` (`saveNavPref`), og
gjenopprettes i `cloudStart()` FØR første maling (`restoreNavPref`), så appen aldri
viser et annet sted mens den starter. Kjenner ikke bufferen stedet (ny enhet, eller
en mappe laget på en annen), vises enhetens eget siste sted, og resten tas ved første
pull (`applyMyDoc`, bak `navRestored`-flagget) — med mindre brukeren har navigert i
mellomtiden. Ble appen lukket før posisjonen nådde kontoen, vinner enhetens
(`state.navUnsaved` i bufferen), og den sendes på nytt. Løpende synk flytter IKKE
visningen, så to åpne enheter kan stå i hver sin mappe. `activeGroups`-minnet
ligger i bufferen og er alltid per enhet (synkes aldri).

**Hovedbryteren (`Lister ↔ Notater ↔ Oppskrifter`) er per ENHET og synkes ikke** — den ligger i
`localStorage['huskis-tab']`. Hvilken fane man sist så på er ikke innhold.
Hver fane husker sin egen rulleposisjon mens appen er åpen (kun i minnet):
fanene deler vinduets rulling, og et fanebytte setter den tilbake der man sist
var i fanen man kommer til.

Oppskriftene ligger i de samme `state.noteProjects`/`state.notes` som
notatene, merket `kind: 'recipe'`, med oppskriftsdokumentet i `note.recipe`
([oppskrifter.md](oppskrifter.md)).

## Hierarkiet: Område > Mappe > Liste > Listepunkt

De to øverste nivåene speiler de to nederste: **et område oppfører seg som en
liste og en mappe som et listepunkt** — samme rendring, samme kategori-modell og
samme dra-og-slipp-motor (se `docs/menus.md` og `docs/drag-and-drop.md`). Mapper
kan derfor flyttes fritt mellom områder, og en mappe sluppet utenfor alle
områder oppretter et NYTT område (som listepunkt-ekstrahering lager en ny
liste) — og mappen flyttes dit med `move_group`, ikke ved å skrive
`universe_id` direkte.
Alt liste-/listepunkt-UI er fortsatt scopet til den AKTIVE mappen.

- **Områder**: bytt/opprett/omdøp/slett/omrokkér i nav-modalen. Se `docs/menus.md`.
- **Mapper** (samme modal, som rader i områdekortet): samme CRUD + dra-og-slipp,
  inkl. overføring til et annet område og til/fra mappekategorier. Se `docs/menus.md`.
- **Mappekategorier** (`group.isCat` / `group.cat`): et område har TO nivåer,
  nøyaktig som en liste. En mappekategori lagres SOM en mappe (markert
  `isCat: true`, med `cards: []`), og vanlige mapper peker på den via `cat`
  (null = ukategorisert, nivå 1). Reglene er identiske med listepunkt-kategoriene
  under: nøstes aldri, `cat` rir på posisjonsregisteret (som `uni`), `isCat`/
  `collapsed` på innholds-registeret, og en mappe hvis `cat` peker på en
  kategori som ikke finnes rendres som ukategorisert. En mappekategori er ingen
  navigerbar plassering — `activeGroup`/`validateActive` hopper over `isCat`.
- **Lister** («kort», tidl. «kategorier») i hver mappe: samme CRUD + dra-og-slipp,
  inkl. overføring til annen mappe. Se `docs/drag-and-drop.md`.
- **Listepunkter** i hvert kort: samme CRUD + dra-og-slipp, inkl. overføring mellom
  lister i samme mappe. Se `docs/drag-and-drop.md`.
- Klikk på **tittelen** (område/mappe/liste/listepunkt/kategori) = omdøp inline.
  Global hover-affordans (bakgrunnen bak tittelen mørkner) + klikkflaten følger
  teksten (`align-self: flex-start`), så det er kun tittelen — ikke hele raden —
  som redigerer. I område-/mappe-modalene: tittel-klikk redigerer, klikk ellers
  på raden navigerer (se `docs/menus.md`). Se `docs/design-system.md`.
- **Lukketilstand for lister** (`card.collapsed`): klikk på korthodet (ikke
  meny/meta-chip) folder listen sammen som en rullgardin. Rir på innholds-
  registeret (`ts`/`org`, som `lockTimes`); lagres og synkes i DB via `save()`
  (optimistisk, ingen synlig forsinkelse). I kontomodus egen kolonne
  (`cards.collapsed`). Se `docs/design-system.md`.
  **Områder og mappekategorier har det samme feltet** (`universe.collapsed` /
  `group.collapsed`, kolonnene `universes.collapsed`/`groups.collapsed`) — et
  kollapset område viser [mappe-ikon] + antall mapper i stedet for «(N)».
- Søppelkasse på alle fire nivåer + idéene (`trashed`-flagg) — se `docs/trash.md`.
- **Avkryssing av listepunkter** (`item.done`): rir på innholds-registeret (`ts`/`org`,
  som `text`/`trashed`) — LWW ved samtidig endring. Avkryssede listepunkter flyttes
  (med FLIP, se `toggleItemDone`) til en egen **«Utført»-seksjon** nederst i kortet
  (en skuff som er lukket som standard; åpen/lukket er en visning på enheten og
  lagres ikke), med lavere bakgrunns-opacity + gjennomstreking. `pos`
  endres IKKE, så et reaktivert listepunkt sorterer tilbake til nøyaktig sin gamle
  plass blant de aktive (og skyver den som nå står der, ett hakk ned). ⟲-knappen
  på «Utført»-linja (`restoreAllDone`) gjør det samme for ALLE utførte i lista på
  én gang — samme semantikk per listepunkt (`pos` urørt, kategoriserte tilbake INN
  i kategorien sin via `placeItemBySection`), men i én felles FLIP. I kontomodus
  er `done` en egen kolonne (`items.done`, se `supabase/users-and-sharing.sql`).
- **Ansvarlig** (`item.responsible` og `card.responsible`): bruker-id-en til den
  som «tar oppgaven» i delt kontekst — nå både per listepunkt og for HELE listen.
  Rir på innholds-registeret (`ts`/`org`, som `text`/`done`) — LWW ved samtidig
  endring. Settes fra objektmenyens undermeny «Ansvarlig» eller ansvarlig-chipen
  (`docs/scheduling.md`); se `docs/accounts.md` for delegruppen. I kontomodus
  egne kolonner (`items.responsible`/`cards.responsible`, FK til `profiles`,
  `on delete set null`).
- **Tidsplan** (`start`/`due` på listepunkter og lister + `card.lockTimes`): lokal
  vegg-tid som tekst (`'YYYY-MM-DD'` evt. + `'THH:MM'`), rir på innholds-
  registeret. Se `docs/scheduling.md` for semantikk, chips og DB-kolonner.
- **`_pendingDelete`** (lokalt, `_`-prefiks → ikke synket): buffret sletting —
  objektet er skjult og «på vei til søppel», men ennå ikke `trashed`/skrevet til
  DB. Se `docs/trash.md` (delete-buffer).
- **Kategorier** (`item.isCat` / `item.cat`): en liste har nå TO nivåer. En
  kategori er en nivå-1-«rad» som grupperer listepunkter under en felles overskrift,
  men den **lagres som et listepunkt** i kortets `items` (markert `isCat: true`), så
  den rir på hele listepunkt-synken gratis. En kategori har navn (`text`), egen
  tidsplan (`start`/`due`) og kan låse tidene til listepunktene sine (`lockTimes`,
  som lister). Leaf-listepunkter peker på kategorien sin via `cat` (kategori-id;
  null/undefined = ukategorisert, nivå 1). Regler: kategorier nøstes ALDRI
  (`cat` alltid falsy på en `isCat`), krysses aldri av (`done`), og et listepunkt
  hvis `cat` peker på en kategori som ikke finnes (f.eks. oppløst på en annen
  enhet) rendres som ukategorisert (nivå 1). Nivå 1 = aktive listepunkter med `cat`
  falsy (ukategoriserte + kategorier), sortert på `pos`; en kategoris medlemmer =
  aktive leaf-listepunkter med `cat === kategori.id`. Begge nivåer deler samme
  `pos`-rom (filtreres til søskenmappen FØR sortering, så absolutte pos-verdier
  trenger ikke være globalt monotone). `cat` er et forelder-medlemskap → rir på
  posisjonsregisteret (som `home`); `isCat`/`lockTimes` på innholds-registeret.
  Opprettes via en egen **gul kategori-knapp** ved siden av ＋-knappen; se
  `docs/drag-and-drop.md` for nivå-2-dra-og-slipp og `docs/scheduling.md` for
  kategoriens tidsplan i objektmenyen. En kategori kan **kollapses** som en rullgardin
  (klikk på overskriftslinjen, `item.collapsed` — som `card.collapsed`); en grønn
  **＋-knapp nederst i kategorien** legger til et nytt (tomt, straks-fokusert)
  listepunkt direkte i den. Se `docs/design-system.md`.
- **Ekstrahering til ny liste** (`docs/drag-and-drop.md`): drar man en kategori
  eller et listepunkt UT av listene og slipper det i board-luften, opprettes en NY
  liste (kategori → samme tittel + medlemmene ukategorisert; listepunkt → bare seg
  selv, blank straks-fokusert tittel). Den som ekstraherer blir **oppretter**
  (`owner_id`) av den nye lista — den lages lokalt med ny id og pushes som en ny rad
  eid av gjeldende bruker, uansett hvem som eide kilde-lista. Umulig fra en låst
  (frosset) liste (selve draget er da avskrudd).
- **Kategori inn i en annen liste** (`moveCategoryToCard`, `docs/drag-and-drop.md`):
  en kategori kan dras inn i en annen eksisterende liste — den blir en nivå-1-kategori
  der (nøstes aldri), og medlemmene følger med (`cat` bevart, ny `home` = mål-lista).
  Dette er den ENESTE måten en kategori bytter liste på (utover ekstrahering til en ny).
- **Lukketilstand for kategorier** (`item.collapsed`): rir på innholds-registeret
  (`ts`/`org`, som `isCat`/`lockTimes`). Kun meningsfullt for `isCat`-rader. I
  kontomodus egen kolonne (`items.collapsed`).

Gotcha: den programmatiske `addGroup()` (feilsøking/tester) skal alltid bare
virke, selv uten område — standard-området opprettes i farten
(`ensureUniverse`). Dette bruker en NY tilfeldig id, ikke den faste
`uni-standard`-id-en (som kan ha gravstein fra migrering). UI-veien er ＋-knappen
i områdekortet, som i stedet oppretter mappen tom og navngir den på plassen
(`nameNewRow`, som listepunkter).
