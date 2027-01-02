# Dra-og-slipp-logikk

Les denne når oppgaven berører reorder, overføring mellom lister/mapper/områder,
ekstrahering, peek eller søppelkassene som slippmål.

Dra-og-slipp er delt i to eierskap, og det skillet forklarer nesten alt i dette
dokumentet:

- **Gesten er dnd-kits.** Aktivering, løft, plassering underveis, auto-scroll,
  drop-animasjon og opprydding kommer fra
  [dnd-kit](https://github.com/clauderic/dnd-kit) gjennom
  [Smett](https://github.com/peohol/smett), som ligger i repoet som en
  innsjekket, låst kopi (`vendor/smett-0.2.0.js`, den globale `Smett` — se
  [`sikkerhetsheadere.md`](sikkerhetsheadere.md)).
- **Betydningen er Huskis'.** Hva et slipp GJØR — ny `pos`, hvilken container
  raden havner i, hvem som får lov, hva som slettes, hva som opprettes — ligger
  i `app.js`, i seksjonen «DELT DnD-POLITIKK». Den er DELT av alle nivåene: en
  endring der treffer hovedsiden, nav-modalen OG idémodalen.

Smett er ikke en motor, men et politikklag: hver regel Smett beholdt er en
Huskis-regel, og standardverdiene ER Huskis' egne tall (`swapRatio` 0.2,
`reverseRatio` 0.5, `reverseLockMs` 300, `mouseDistance` 5, `holdMs` 200,
`holdTolerance` 10). Huskis sender derfor ingen av dem inn — de står i Smett.

## De åtte board-ene

Områder og mapper har ingen egen kode: et område ER et kort, en mappe ER en rad,
en mappekategori ER en kategori. Idéene og idékategoriene er de samme radene
igjen ([`ideer.md`](ideer.md)), og notatenes prosjekter og mapper er de samme
kortene og radene en gang til ([`notater-plan.md`](notater-plan.md)). Forskjellen
er hvilket state-tre man slår opp i (`boardScope` / `navScope` / `ideaScope` /
`notesScope` / `notesNavScope`) og hvor draget foregår.

| Board | Elementer | Containere | Dra-sone | Soner |
|---|---|---|---|---|
| `navCardBoard` | `.card` (områder) | `.board-col` | `.card-head` | `#uni-trash-btn` |
| `navRowBoard` | `.item`, `.category` (mapper, mappekategorier) | `.items-container`, `.cat-items` | `.item`, `.cat-head` | `.group-trash-btn` |
| `boardCardBoard` | `#board .card` (lister) | `#board .board-col` | `.card-head` | `#trash-btn`, `#nav-crumb` |
| `boardRowBoard` | `.items-container > .item`, `.items-container > .category`, `.cat-items > .item` | `.items-container`, `.cat-items` | `.item`, `.cat-head` | `.item-trash-btn` |
| `ideaRowBoard` | de samme radene, i idémodalen | `.items-container`, `.cat-items` | `.item`, `.cat-head` | `.item-trash-btn` |
| `notesCardBoard` | `#notes-board .note-card` (notater) | `#notes-board .board-col` | `.note-card` (hele kortet) | `#note-trash-btn`, `#note-archive-btn` |
| `notesNavCardBoard` | `#notes-nav-board .card` (bokhyller) | `#notes-nav-board .board-col` | `.card-head` | `#note-project-trash-btn`, `#note-project-archive-btn` |
| `notesNavRowBoard` | `#notes-nav-board .item` (notatbøker) | `#notes-nav-board .items-container` | `.item` | `.note-folder-trash-btn`, `.note-folder-archive-btn` |

**Oppskriftsfanen har tre board-er til**, i sine egne scope
(`recipesScope`, `recipesNavScope`, `recipeEditScope`): `recipesCardBoard`
(oppskriftskortene på flaten), `recipesNavCardBoard` (kokebokmenyen —
kokebøker som kort, kapitler og oppskrifter som rader) og `recipeEditBoard`
(ingrediensene, stegene og underinndelingene i redigeringen). Hva som kan
slippes hvor, står i [oppskrifter.md](oppskrifter.md); limkoden er den samme.
Kokebokmenyens to board kommer fra den SAMME fabrikken som nav-modalens
(`buildNavBoards(S, …)`), og hele nav-maskineriet leser modalen, rullefeltet og
board-ene fra scopet (`S.modal`, `S.scroller`, `S.cardBoard`, `S.rowBoard`).

**Favorittvinduet** har ett board (`favBoard`, scope `favScope`): én kolonne,
loddrett låst, ingen soner — raden kan bare sorteres
([`favoritter.md`](favoritter.md)). Radene er merket `data-dnd-ignore` mens lista
er filtrert.

**Notat-scopene har ingen kategorier og ingen ekstrahering**, så et slipp kan
bety tre ting: ny plass i rekka (for en notatbok i tillegg en ny bokhylle),
SLETTING når det lander i kassen, eller ARKIVERING når det lander i arkivet.
Notatsiden er den eneste som har to kasser per nivå, og de er samme
sone-maskineri ([`trash.md`](trash.md)): begge foldes ut av draget, begge
markeres når man sikter, og bare betydningen skiller dem.

**Men notatene deles, og da er det myndighet å spørre om.** Alle tre nivåene —
bokhylle, notatbok og notat — har roller, låser og capabilities som resten av
appen ([`rettigheter-og-deling.md`](rettigheter-og-deling.md) del 14). De to
kassene spør derfor HVER SIN rett, og feiler lukket: arkivet
`can_edit_content` (`draggedCanBeArchived`), søppelkassen `can_delete_object`
(`draggedCanBeTrashed`). Et rent direkte medlem som lovlig kan redigere et delt
notat, men ikke ta det fra alle andre, får arkivmålet foldet ut og
søppelkassen ikke — den samme forskjellen objektmenyens «Arkiver»- og
«Slett»-rader gjør. En ren leser får ingen av dem. NOTATKORTET
er sin egen dra-sone i sin helhet: kortet har ingen indre kontroller å treffe, så
klikk åpner editoren og klikk-og-hold løfter — dnd-kits egen aktiveringsterskel
skiller de to, og klikk-vakten svelger klikket som ellers ville fulgt et slipp.
Notatkortene fordeles av den SAMME kolonnemotoren som listene
([`board-layout.md`](board-layout.md)); `.note-card` bærer derfor også klassen
`.card`, som er det `boardRows` teller.

Flytter en notatbok til en annen bokhylle, følger notatene med: de peker på
notatboken, og `noteFolderMoved` retter `project`-pekeren deres i samme slipp,
slik at plasseringen er hel i begge ender. Serveren gjør det samme uavhengig av
klienten (`note_folders_cascade`), for enheten kan miste nettet mellom de to
skrivingene — se [`arkitektur-brukere-deling.md`](arkitektur-brukere-deling.md).

Raden «Frie notater» øverst i hver bokhylle er IKKE en rad i modellen: den har
en syntetisk id (`free:<bokhylle>`) som aldri finnes i `rowPool()`, og bærer
`data-dnd-ignore`, så den kan verken løftes eller telles med når rekkefølgen
leses tilbake fra DOM-en.

**Idé-scopet har ingen kortnivå-board**, og trenger ikke ett: det finnes
nøyaktig ÉN beholder (`ideasCont`, id `__ideas__`), og den er ikke en `.card`.
Et kort betyr en liste (eller et område), og den betydningen skal ikke utvannes
av en beholder som ikke er noen av delene — hverken for koden som teller kort
eller for et menneske som leser DOM-en. Den delte politikken spør derfor scopet
om selektoren, `S.contSelector` (`.card` i de to andre, `.ideas-card` her), i
stedet for å anta `.card`. Ekstrahering finnes ikke der (det er ingenting å
ekstrahere TIL), og det eneste et slipp kan bety er ny plass i rekka, inn i
eller ut av en kategori. **Ingen sletting**: idémodalen har ingen `zoneSelector`,
og kassen der er bare veien tilbake (`ideer.md`). Og **bare én akse**, som
nav-modalen: lista er én smal kolonne uten et eneste vannrett slippmål (se
«Én akse» under).

**Ett board per hierarkinivå, hver med sin egen manager.** dnd-kit stempler
`pointerdown` med sensoren som tok den, så det INNERSTE board-et vinner et delt
trykk: et trykk på en mapperad løfter mappen, ikke området den ligger i. Egne
managere gir dessuten hvert nivå sine EGNE soner — område-kassen finnes ikke for
et mappe-drag, og omvendt. Board-ene er dessuten scopet til hver sin ROT
(`#board`, `#notes-board`, nav-modalenes og idémodalens kropper), så to board kan
aldri registrere det samme elementet.

**Roten følger sonene, ikke board-et.** `boardCardBoard` har `document.body` som
rot, fordi liste-søppelkassen og 📁-breadcrumben ligger i toppmenyen, utenfor
`#board`, og Smett registrerer bare soner under board-ets rot. Selektorene er da
scopet til `#board` selv, ellers ville nav-modalens kort havnet i det samme
registeret — to board som registrerer det samme elementet kjemper om det.
`boardRowBoard` har `board` som rot (element-kassene ligger inne i kortene), og
nav-board-ene har HELE nav-modalen (område-kassen ligger i modalens egen fot,
utenfor både `#nav-board` og modalens rullende kropp).

`notesCardBoard` er det samme tilfellet som `boardCardBoard`: notatenes arkiv og
søppelkasse står i den FASTE FOTEN nederst på siden, så roten er `document.body`
og selektorene er scopet til `#notes-board`. Notat-nav-board-ene har hele `#notes-nav-modal` (bokhylle-kassen
ligger i modalens egen fot; notatbok-kassen inne i bokhyllekortet). Ligger roten
for trangt, blir sonen aldri MÅLT, og et slipp i kassen leses som en helt
vanlig omrokkering — uten et eneste signal om at noe gikk galt.

**Dra-tilstandene males på `.dnd-surface`.** Hver dra-rot — nøyaktig de
elementene `scope.root` peker på (`#board`, `#notes-board`, `#nav-board`,
`#notes-nav-board`, `#ideas-body`) — bærer
markørklassen `.dnd-surface`, og HELE dra-blokken i `styles.css` er scopet til
den (det løftede objektet, hullet, søppel-vasken, kategoriens kompakte
løfteform). Reglene sto tidligere på `.board`, og da fantes de bare der et board
fantes: idémodalen er ingen board, så et drag der hadde hverken et malt hull
eller en ugjennomsiktig løftet kategori — bare dnd-kits egne standarder. Får
appen en fjerde dra-flate, er markørklassen det ene den må ha.

**`.items-done` er ikke en container.** Selektorene er barn-selektorer, så
«Utført»-radene registreres aldri: de deltar ikke i rekkefølgen, og et trykk på
dem løfter ingenting.

Identiteten leses fra DOM-en (`idAttribute: 'data-id'`). Containerne bærer
`data-dnd-container`: nav-kolonnen `nav-col`, notat-navigasjonens kolonne
`notes-nav-col` (og hvert prosjekts `.items-container` prosjektets egen id),
board-kolonnene sin INDEKS
(`stampBoardColumns`), hvert områdes/korts `.items-container` sin egen id, hver
kategoris `.cat-items` kategoriens id. Kassene og 📁-breadcrumben bærer
`data-dnd-zone`.

## `drag` — den ene posten om draget som pågår

`drag` fylles fra dnd-kits `dragOperation` (`dndSyncIntent`), og alt Huskis-eid
leser den: `draggedRect`, `dragOverCard`/`cardBand`, peek-lagene, skillelinjene,
søppelkassen, `finishDrag`. Det er også den som holder `relayoutBoard` frosset
gjennom draget og hindrer at et board-drag starter oppå et nav-drag.

`Smett.intentRectangle()` gir den UKLEMTE boksen. **Intensjonsboksen må være
LAYOUT-boksen**: `intentRectangle` er målt på elementet slik det MALES, og vi
skalerer det 1,02/1,03 mens det er løftet. To piksler der er forskjellen på å
være i lista og å falle ut av den — en peek rakk ikke å åpne fordi den nedre 1/3
lå 0,3 px for lavt. `dndSyncIntent` beholder derfor SENTERET (skalaen er
sentrert) og bytter størrelsen mot objektets egen `offsetWidth`/`offsetHeight`,
målt ved løft (`dndNoteLiftedBox`).

## Aktivering: trykk-og-hold på touch, avstand på mus

Dra-håndtakene finnes ikke; draging inviteres på objektets navn-/tittelsone
(`handleSelector`). To modi etter inn-enhet:

- **Touch/pen (mobil)**: trykk og HOLD (200 ms) løfter — nødvendig for å skille
  drag fra scroll på en berøringsskjerm. Beveger fingeren seg mer enn 10 px FØR
  holdet er ferdig, tolkes det som scroll/sveip og avbrytes.
- **Mus (desktop)**: INGEN delay — draget starter idet pekeren beveger seg forbi
  5 px med knappen nede. En mus har ikke fingerens naturlige vandring, så
  terskelen kan være lavere uten at et vanlig klikk blir et drag.

Et rent klikk (ingen bevegelse) gjør fortsatt det klikket pleide — omdøp, bytt,
kryss av, kollaps.

**Sonene og unntakene.** Hvert objekt har nøyaktig én knapp til høyre
(`.obj-menu-btn`, se [`menus.md`](menus.md)), så unntaket er det samme overalt:

| Nivå | Dra-sone |
|---|---|
| område / liste | hele korthodet (`.card-head`) |
| mappe / listepunkt | hele raden (`.item`) |
| kategori / mappekategori | hele overskriftslinjen (`.cat-head`) |

Kategorien drar bare på OVERSKRIFTEN, ikke på hylla under: der ligger medlemmene,
og et trykk der skal ikke løfte kategorien.

**«Skal ikke starte et drag» uttrykkes som `data-dnd-ignore`** på det som ikke
skal løfte noe: menyknappen, avmerkingsboksen, ＋-raden i en kategori,
meta-chipene (`fillMetaRow` — et tregt trykk skal ÅPNE dem), det åpne navnefeltet
(`editText` → `.edit-input`, der et hold ville blokkert caret-plassering og
markering), et avkrysset listepunkt (det ligger i «Utført» og deltar ikke i
rekkefølgen), og hele dra-sonen på et objekt man ikke har lov til å omrokkere:
en låst mappe på raden, en låst mappekategori på `.cat-head` (ikke på hele
kategorien — det ville tatt mappene inni med seg), fri-beholderen på korthodet,
korthodet i en frossen liste.

Gatingen er `canReorderObj`, og den feiler LUKKET: mangler capability, står
`data-dnd-ignore`. Den spør **FORELDEREN** der plasseringen tilhører den — et
listekort krever i tillegg `canAddList(activeGroupObj())`, siden rekkefølgen
blant søskenlistene er mappens struktur, akkurat som mapperadene krever
`reorderInParent` på området. Uten det kunne en liste med lås-unntak i en låst
mappe dras rundt mens serveren forkastet hver posisjons-skriving.

**Cursor:** dra-sonene for listepunkt/kategori får `cursor: grab` (åpen hånd —
«klikk-og-hold/dra drar»), mens område/mappe/liste har `cursor: pointer` (der er
klikk den primære handlingen: bytt/kollaps). Mens holdet registreres (KUN
touch/pen, der holdet tar tid) får objektet et lite «press» (`.drag-hold`, scale)
— hoppes over ved `prefers-reduced-motion`.

**Klikket etter draget.** dnd-kit binder `preventDefault` på `click`, men ikke
`stopPropagation` — og våre egne klikk-lyttere (korthodet kollapser
lista/området, mapperaden navigerer) fyrer likevel. Vakten tar klikket på
DOKUMENTET, i capture-fasen, for det første klikket etter et drag
(`dndInstallClickGuard`, delt av alle board-ene). En vakt på KILDENS sone holder
ikke: et ekte slipp over en ANNEN rad gir et tiltrodd klikk på DEN raden.

## Det som dras er KOMPAKT (`dndCompactLift`)

Det løftede objektet krymper i BEGGE retninger ved løft. Det ligger oppå det man
sikter mot, og alt det dekker er svar man trenger — hullet, ny-liste-stripa,
skillelinja, søppelkassen — så jo mindre det er, jo mer ser man.

Igjen står **tittelen og ikonene til VENSTRE for den**: typeikonet, delt-merket,
avkryssingsboksen. Det er de som sier HVA man holder i. Alt til høyre for
tittelen (menyknappen, «(N)»-telleren, «sist endret», meta-chipene) og hele
kortkroppen foldes bort. Bredden faller til innholdets egen (`fit-content`), som
har containerens bredde som tak — objektet blir aldri BREDERE enn det var, bare
smalere når det kan. Reglene står i `styles.css` på klassen `.dnd-compact`.

**Krympingen er ASYMMETRISK vannrett.** Tar man tak i høyre kant av en bred rad,
ville en symmetrisk krymping revet raden ut av fingeren og lagt den til venstre
for den. Boksen sentreres derfor på GREPET — dnd-kits eget aktiveringspunkt
(`position.initial`), altså nøyaktig det punktet dnd-kit regner sin forflytning
fra, så senteret blir liggende under pekeren hele draget.

Skiftet skrives som `translate` FØR dnd-kit måler:

- en marg ville flyttet naboene i det ene bildet før løftet; `translate` er ren
  maling og rører ingen layout, men er likevel med i `getBoundingClientRect()` —
  altså i den ene målingen dnd-kit gjør;
- det som males og det politikken regner på blir da det SAMME: `--dnd-left`,
  `intentRectangle` (og dermed `draggedRect`, 1/3-tersklene, kolonnevalget) og
  viewport-klemma ser alle den sentrerte boksen;
- klonen får `translate: none !important` (som `scale` over den), og
  objektet får skiftet fjernet i det draget er over — ellers ville det blitt lagt
  på en gang til.

**Kun VANNRETT.** Et loddrett skift ville flyttet objektet langs SORTERINGENS
egen akse: dnd-kit måler den forskjøvne boksen som objektets utgangspunkt, og et
grep nede i et høyt notatkort ville byttet plass med naboen i samme øyeblikk som
løftet — uten at fingeren hadde beveget seg. Loddrett står objektet der det sto;
det er kollapsen og [dra-ankeret](#dra-ankeret-layouten-flytter-seg-bort-fra-siktet)
som holder layouten i ro.

**Hullet er like stort som det som dras.** Det er ikke en smakssak: dnd-kit
forankrer det løftede objektets geometri i KLONENS boks, så et hull tvunget
tilbake til full bredde ville blåst objektet opp igjen og tatt sentreringen med
seg. Klonen arver `.dnd-compact` som alt annet.

**Naboene kollapser som før, og bare LODDRETT** (`navCollapseCardsForDrag`,
`boardCollapseCardsForDrag`, `dndCollapseCategory`): det er kortere vei å dra.
Vannrett krymping gjelder kun objektet man holder i.

En følge er verdt å kjenne: den kompakte boksen er nær kvadratisk, mens en bred
rad ble målt med en ROTERT boks som var titalls piksler høyere enn seg selv.
Sorteringen treffer derfor nå Smetts egen `swapRatio` (0.2) mye nøyaktigere — et
objekt bytter plass når det har flyttet seg en femtedel inn i naboen, slik tallet
alltid har lovet.

## Plassering underveis

Bytte utløses av **overlapp**, ikke av et punkt. Den måler hvor mye av naboen
det løftede objektet dekker langs dra-aksen, og tar den nærmeste naboen som
slipper gjennom:

- **Fremover er ivrig**: ≥ **20 %** av naboen er nok.
- **Å angre siste bytte er det ikke.** Rett etter et bytte ligger geometrien ofte
  slik at det MOTSATTE byttet straks trigges igjen (naboen har nettopp relokert),
  og objektene hopper frem og tilbake. Reverseringen av forrige bytte — samme
  nabo, motsatt side — møter derfor to hindre; vanlige bytter er urørt:
  (a) **tidslås** — reverseringen avvises i 300 ms etter byttet; (b)
  **overlapp-hysterese** — etterpå krever den ≥ 50 % overlapp, ikke bare 20 %
  (med ett unntak: er 50 % uoppnåelig for paret, senkes den — se under).
  Asymmetrien er poenget: én høy terskel ville kjøpt den samme stabiliteten ved å
  gjøre HVER omrokkering treg, mens dette bare krever noe av det tilfellet som
  vanligvis er en rykning. Det er dessuten bevisst mildere enn full
  senter-kryssing (som overskjøt inn i NESTE nabo), så en bevisst tilbakeføring
  er fortsatt lett.

**RETUR-TERSKELEN MÅ VÆRE OPPNÅELIG.** Smetts egen detektor deler overlappet på
NABOENS utstrekning, og det holder så lenge de to er omtrent like store. Det er
de ikke: `dndCompactLift` krymper det løftede objektet til hodet sitt, mens
naboen står i full høyde. Da er det HØYESTE oppnåelige forholdet
`kompaktHøyde / naboHøyde` — MÅLT på to notatkort: 53/226 = 0,23. Det er over
de 20 % som trengs fremover, men under de 50 % som trengs tilbake, så et bytte
gikk den ene veien og var **umulig å angre i det samme draget**. Hvilken vei
som virket avhang av hvor høy naboen var, altså av tittel- og utdragslengde — en
sorteringsregel ingen kan se.

**Nevneren står, men RETUR-TERSKELEN senkes når den er uoppnåelig.**
`dndSortCollision` regner overlappet som Smett selv gjør — på NABOENS
utstrekning — og `dndHyst` senker `reverseRatio` for akkurat det paret der
taket `min(dragHøyde, naboHøyde) / naboHøyde` ligger under den, ned til
`taket × 0,9`, men aldri under fremover-terskelen: da ville det vært lettere å
angre et bytte enn å gjøre det, og hysteresen sto på hodet. Fremover-terskelen
og tidslåsen er urørt i alle tilfeller, og ligger taket over terskelen — det
normale — står Smetts egen 0,5.

**EN NABO SOM ER FOR HØY TIL Å DEKKES, BYTTES PÅ MIDTEN** (`dndMidtBytte`).
Ligger taket under FREMOVER-terskelen, er 20 % uoppnåelig også første vei: en
sammenfoldet kategori kom ikke forbi en kategori med et par punkter i, og kunne
ikke legges øverst. Da byttes det når PEKEREN når naboens midte — nøyaktig det
slippet avgjøres av (`insertByPoint`), så hullet står der raden lander. Byttet skjer litt før (`DND_MIDT_IVER`, 0,3 av det løftedes
høyde), så en kategori ført nøyaktig tilbake til plassen sin havner der. Det
trengs ingen lås: byttet flytter naboen en hel hullhøyde bort, som er mer enn
iveren begge veier til sammen. To kategorier byttes ALLTID slik, også når naboen
er lav eller lukket. Et listepunkt over en kategori følger sine egne regler (se
«Politikken som måtte uttrykkes som kollisjonsdetektorer»). Vaktes av
`dnd-category-reorder`.

Å SKALERE ALLTID var galt, og det er målt: en kompakt kategori som ikke trengte
hjelp fikk retur-terskelen senket fra 0,5 til 0,34, byttet forbi naboen og sprang
rett tilbake igjen. Å DELE PÅ DEN MINSTE AV DE TO var også galt: det gjorde
sorteringen mer ivrig over hele linja, og en bevisst liten dytt begynte å bytte.
Hjelpen skal treffe bare det tilfellet som faktisk er ute av rekkevidde.
Tersklene ellers hentes fra Smetts `DEFAULT_HYSTERESIS`, så de ikke kan komme i
utakt.

Hysteresen føres av Huskis selv (`dndSwapRemember`, av det samme
`dragover`-signalet og med avgrensning til sorterbare mål), fordi Smetts egen
plugin bare husker bytter der detektoren ER Smetts — en erstatning uten dette
ville stille mistet reverseringslåsen og gjort alt til 20 %.

Låsen kan ikke leses av DOM-en, og det er verdt å vite hvorfor: mens den holder
igjen, godtas INGEN mål, og forhåndsvisningen faller da tilbake til
utgangspunktet — nøyaktig den samme rekkefølgen et fullført bytte tilbake ville
gitt. Avgjørelsen ligger derfor i ÉN ren funksjon, `dndSortAdmits`, som både
sorteringen, proben og testen kaller: tilstanden inn, svaret ut. Da kan
`dnd-sort-reversible` sette klokken selv og kreve nøyaktig svar — rikelig
overlapp innenfor 300 ms avvises, over 300 ms med overlapp over terskelen
godtas, og et uoppnåelig tak senker terskelen, men ikke tiden. Ekte pekertiming
duger ikke til det: én CDP-berøring pluss en avlesning tar lengre tid enn låsen
på touch. `dndSortProbe` leser den samme tilstanden fra et ekte drag, og vokter
det andre leddet — at naboen i det hele tatt kjennes igjen som reversering.
104 ms-regresjonen over var usynlig for enhver DOM-basert test.

- **Retningen er borte, og reverseringslåsen gjør jobben den gjorde.**
  Detektoren har ingen retningsinngang — den tar nærmeste godkjente nabo. Det er
  en bevisst forenkling i Smett, og den koster ikke noe her: låsen er nettopp det
  som hindret at man byttet tilbake med den man kom fra.
- **Kolonneporten**: en nabo må dele ≥ **50 %** på TVERS av dra-aksen (Smetts
  `crossAxisRatio`) for å telle i det hele tatt. Et kort i nabokolonnen ligger i
  samme loddrette bånd, og uten porten leser dets vertikale overlapp som et
  bytte.

**Board-ets kolonner er ekte containere** (`.board-col`, se
[`board-layout.md`](board-layout.md)), og fordelingen er FROSSET mens et drag
pågår. Det er en DnD-forutsetning, ikke bare layout: med CSS multi-column kunne
en plassholder i én kolonne dytte et kort over i en annen, og siden svaret på
«hvilken liste er objektet i?» leses av nettopp den layouten, vekslet
plasseringen frem og tilbake for hver piksel.

**Plasseringen mellom rader er overlapp-basert hele veien.** Et lavt listepunkt
rekker ikke 20 % av en høy kategori, og da flytter hullet seg ikke — men slippet
lander riktig, se neste avsnitt.

### Forhåndsvisningen når ikke alltid fram; slippet gjør det

dnd-kits optimistiske sortering flytter raden UNDERVEIS bare når den overlapper
en RAD. Er det ingen rad å overlappe — stripen over første rad, stripen under
siste, en kategori som er for høy til at et listepunkt dekker en femtedel av
den — er CONTAINEREN selv slippmålet, og plasseringen avgjøres først ved SLIPPET
(Smetts `AuthoritativeDrop` → `insertByPoint`, som er punktbasert). Slippet
lander riktig; ved kantene flytter Huskis hullet selv («Hullet ved kantene»
under).

Det er derfor kollisjonsdetektorene under finnes: de gjør containeren til et
svar, slik at slippet har et mål å lande i.

**Hullet ved kantene** (`dndPreviewKantHull`, fra `dndRowPolicy`). Inntil en
kategori, og over første eller under siste rad i en kategorihylle, finnes det
ingen rad å bytte med, og
hullet ble liggende der det sist var — ofte INNE i en kategori, mens slippet la
raden utenfor. Der flyttes hullet til mellomrommet pekeren står i, i containeren
slippet gjelder. Regelen er KANTBASERT, ikke senterbasert, og det er det som
gjør den stabil: hullet som settes inn skyver radene under ned, men pekeren
står fortsatt i det samme mellomrommet, så neste runde gir samme svar — og det
samme som `insertByPoint` ved slippet. Mellom to vanlige rader, og ytterst i
en liste, gjør den ingenting; der sorterer dnd-kit, og dra-ankeret er stemt
etter når hullet kommer (`dnd-layout-anchor`).

**Kantreglene gjelder nav-modalene** — områder/mapper, bokhyller/notatbøker og
kokebøker/kapitler — der kategoriene (mapper, kapitler) står med rader rundt
seg og hullet ellers havnet feil. Scopet sier det selv (`edgeHole: true`,
lest av `dndEdgeRules`): hullet ved kantene, hodehalvdelen, byttet mot pekeren,
vakten for rader i en kategori og etterslepsrunden (alle under). Listetavla og
idéene har dnd-kits egne regler, med hele kategorien som mål og ingen kanthull;
der er linjene rundt kategoriene stemt etter dem (`dnd-separators-preview`).

**Hullet følger pekeren inn i og ut av kategorier der også**
(`dndPreviewKategoriskifte`). Står pekeren inne i en åpen kategori, legges hullet
inn der slippet ville lagt det, straks. UT på nivå 1 legges det først når
pekeren står i ro: på vei mot en lukket kategori passerer den mellomrommet, og et
hull der skjøv målet unna fingeren. Hullet flytter radene under en peker som
står stille, så svaret regnes om når de har lagt seg, inntil to ganger
(`dndKategoriskifteVedRo`) — og aldri igjen for samme punkt, ellers kunne to like
gyldige plasser byttet på. Vaktes av `dnd-preview-category`.

**Det man så, er det man får.** Gjelder rader, kategorier og kort på flatene uten
kantregler. Ved `pointerup` sorterer dnd-kit én gang til og kan flytte hullet. Plassen hullet viste noteres derfor i fangstfasen, før dnd-kit
ser hendelsen (`dndVist`), og slippet bruker den når fingeren ikke har flyttet seg siden
(`dndSettleAtRelease`, for kort `dndSettleCardAtRelease`). Står hullet i en annen
container enn den fingeren er i, gjelder fingeren.

**Løftet skal ikke flytte innholdet.** Idévinduet er sentrert og ble lavere da den
løftede kategorien foldet seg sammen, så alt gled vekk under pekeren. Høyden
holdes derfor gjennom draget (`holdIdeasHeight`).

**Opplesningen følger hullet**, ikke treffet (`dndSpeakSelf`): er treffet en
beholder, sier biblioteket «sist», mens raden lander der pekeren er.

**Rulling er en bevegelse.** Ruller siden under en finger som står stille, kommer
ingen `dragmove`, så `scroll` ber selv om en ny politikkrunde: hullet følger inn i
kategoriene som glir forbi, og modusen «ny liste» skrus av når en liste kommer inn
under fingeren. Ankerets egen scroll teller ikke (`dndInnholdTopp`). Til svaret har
falt til ro (`dndRuller`), gjelder plassen hullet viser i hele lista fingeren er i,
også når neste kategori eller et mellomrom glir inn under den. Tre ting skrur
rullingen ALDRI på, i noen av flatene: ny liste/nytt område, søppelkassen og
arkivet. Glir de inn under en finger som venter nederst, blir raden der hullet står
til fingeren selv flytter seg (`dndVenterPåRulling`). Lå kassen der fingeren er også
før rullingen, gikk fingeren dit selv (`dndSikterPåKasse`). Da må ikke draget selv
rulle siden: et hull som lukker seg, gir tilbake hele plassen sin, også
skillemargene (`holeSepPx`), ellers klemmes scrollen nederst på siden. Et fingerskjelv er ikke en flytting, hverken her eller når
hullet venter på ro (`dndNær`). Går den siste bevegelsen inn i en liste, skrur
etterslepsrunden modusen av på samme vis. Den veien ut av lista venter på neste
bevegelse: til da er plassen i lista den trygge.

**Unntaket er en TOM container** — en tom liste, en tom kategori. Der finnes det
ingen rad å overlappe i det hele tatt, så hullet ville aldri kommet etter, og
draget ga ingen tilbakemelding før man slapp. Smett kjører derfor den samme
`insertByPoint` underveis når slippmålet er en tom container, slik at hullet
ligger der før man slipper.

Og bare der. En container som fortsatt har rader er dnd-kits å sortere i, også i
de rammene der en høy nabo lar containeren vinne runden. To regler på samme
liste er verre enn én: `insertByPoint` leser naboenes sentre i en layout hullet
ennå ikke er en del av, så flyttingen den gjør skyver hvert eneste senter den
nettopp leste — og dnd-kits overlapp-regel fører så raden videre forbi det
punktet ba om. MÅLT: et sikte 18 px under en nabos senter havnet en hel rad OVER
den. Slippet er autoritativt der, og det måles én gang, når ingenting lenger
flytter seg under det (`peohol/smett#9`).

**Sluttplasseringen er autoritativ.** Den løpende plasseringen er
overlapp-basert, og den SISTE bevegelsen før et slipp kan være koalescert bort
eller helt utelatt (rask gest, eller en peker som bare hoppet fra nedtrykk til
slipp) — hullet kunne da bli stående fra nest siste bevegelse. Ved slippet
kjøres derfor én siste plassering fra de FAKTISKE slipp-koordinatene, for alle
fem nivåene. Den er **ren punktbasert** (`insertByPoint`): hverken 20 %-terskelen
eller reverseringslåsen gjelder der — slipp-punktet ER brukerens tydelige
sluttintensjon, og et raskt slipp skal lande der, ikke ett hakk unna.

**Naboer med LIK posisjon** (to enheter la til hver sin rad samtidig) har ikke
noe tall mellom seg. `dndDropPos` lar da det slupne og de LIKE radene under dele
rommet fram til neste ledige plass; en rad med egen plass skrives aldri. Radene
som viker, stemples bare ett hakk nyere enn før (`dndSkyvPlass`): posisjonen
reiser sammen med forelderen, og en ekte flytting fra en annen enhet skal alltid
vinne, også med likt stempel (`DND_VIKER_ORG`). Kan en av dem ikke flyttes av meg, røres ingen. Alle slipp i rekkene, av
rader og kort, og uttrekk til en ny liste eller et nytt område regner `pos` der.
**Svaret på «hvilken kategori?» regnes om der fingeren slapp**
(`dndSettleAtRelease`): politikken kan være én bevegelse gammel. Begge vaktes av
`dnd-drop-position`.

### Politikken regnes om på BÅDE `dragmove` og `dragover`

dnd-kit oppdaterer sin egen posisjon og kjører sin egen kollisjonsrunde uten
alltid å melde en `dragmove`: etter en peek-utvidelse er pekeren målt å flytte
seg 100–400 px, `dragOperation.position` følge med og `dragover` fyre — men ingen
`dragmove`. Da ville peek-laget og ekstraheringsmodusen blitt stående på forrige
posisjon. `dndRowPolicy` henger derfor på begge krokene.

Testene merker det samme fra utsiden, og sender hver bevegelse som TO punkter —
som `travel()` i `tests/dnd-gestures.js` gjør, av samme grunn.

**Men et drag som er OVER har ingen politikk.** De samme to krokene kan fyre
ETTER `dragend` — typisk mens en avbrutt gests retur-animasjon fortsatt går — og
en runde der malte ekstraheringsmodusen på nytt PÅ ET BOARD I HVILE:
`is-extracting` og ny-liste-stripa ble stående etter at `finishDrag` hadde
ryddet, og NESTE drag startet i feil modus (målt: en rad sluppet i en tom liste
landet ikke der). `dndRowPolicy` returnerer derfor med én gang når `drag.active`
er falsk. Måles i `dnd-extract-thresholds` (E0).

**Står pekeren stille, står svaret stille.** Det er ikke en optimalisering, det
er hele stabiliteten: vår egen plassering flytter radene, og en ny runde på det
SAMME punktet leser den nye layouten som en ny intensjon (målt: en rad lagt inn
over en kategori dyttet kategorien ned under pekeren, og neste runde leste det
som «legg raden i kategorien i stedet»).

Endrer svaret på «hvilken container?» seg, ber vi om en NY kollisjonsrunde
(`dndSetRowTarget`): dnd-kits runde løper FØR våre lyttere, så runden som nettopp
gikk brukte det forrige svaret — og står pekeren stille etterpå, kommer det ingen
ny.

## `beforedragstart` er den eneste kroken før målingen

dnd-kit måler det løftede objektet ÉN gang (`shape.initial`, som
`intentRectangle` regner ut fra). Alt som endrer objektets størrelse ved løft må
derfor skje FØR den målingen, og `beforedragstart` er den eneste kroken som
kjører der: kollapsen av alle kort, og kategoriens sammenfolding.

**Lister og områdekort kollapser mens ett dras**
(`boardCollapseCardsForDrag` / `navCollapseCardsForDrag` →
`restoreCardsAfterDrag`): BÅDE det dratte kortet og alle de andre foldes til bare
korthodet → board-et blir kompakt og dra-avstanden kort. MOMENTANT, ingen
animasjon (samme som rullgardinen, se `collapseCardBody`/`expandCardBody` i
[`design-system.md`](design-system.md)). `card.collapsed` røres IKKE under draget;
ved slipp gjenopprettes hver liste til sin lagrede lukketilstand — robust mot en
samtidig synk-rebuild, som uansett bygger kortene fra `card.collapsed`.

**Kategorien folder sammen hylla si MOMENTANT** (`dndCollapseCategory`), av samme
grunn: en boks som krymper etter målingen ville latt treffdeteksjonen sikte med
en kategori som ikke lenger er så høy som den ble målt. Ved slipp folder
`dndSettleCategory` den ut igjen — MED MINDRE kategorien er klikk-kollapset
(rullgardin, `item.collapsed`), da beholdes den kollapset. Ekstraheringen bruker
den animerte `expandCategory` i stedet, siden den nye lista bygges opp rundt en
kategori som skal folde seg ut. Dette (drag-kollapsen) er en EGEN mekanikk fra
rullgardin-kollapsen (`collapseCatBody`/`expandCatBody`, se
[`design-system.md`](design-system.md)).

### Board-vakten: grepet holder, og bunnen synker ikke

dnd-kit maler det løftede objektet fra der elementet FAKTISK LÅ da det ble målt —
ikke fra grepet. Kollapsen flytter nettopp det kortet man tok tak i, så uten
kompensasjon løsner kortet fra fingeren med akkurat den avstanden. Vakten gjør
derfor to jobber på én gang, for ALLE inputtyper og ALLE layouter:

1. **Grepet holder.** `padding-top` på board-et legger tilbake nøyaktig det
   kortet flyttet seg: toppen måles FØR kollapsen og skiftet ETTER, så
   regnestykket gjelder uansett kolonne og kolonneantall. Board-et er
   `box-sizing: border-box`, så padding-en spiser av innholdet og totalhøyden står
   stille.
2. **Board-bunnen synker ikke** (`min-height` = board-høyden før kollaps).
   Krymper board-INNHOLDET mens fingeren er nede, faller sidens maks-scroll brått
   under gjeldende `scrollY`; Android Chrome klemmer da `scrollY` oppover, og en
   slik scroll-klemme avbryter touch-en (`pointercancel` → draget dør).

Punkt 2 gjelder RADNIVÅET også, av en annen grunn: en kategori folder sammen
hylla si ved løft, og en full hylle er lett hundrevis av piksler.
`boardFreezeForRowDrag` holder board-høyden på samme måte. Kategorien trenger
derimot ingen padding-kompensasjon — hylla ligger UNDER overskriften, så
kategoriens egen topp flytter seg ikke.

I nav-modalen (`navCollapseCardsForDrag`) er regnestykket det samme, men grunnen
en annen: modalen er loddrett sentrert og re-sentrerer når innholdet blir
kortere, så kortet ville løsnet fra fingeren med opptil ~100 px. Board-høyden
fryses (modalen re-sentrerer da ikke) og kompenseres med `padding-top`.

**Og kollapsen er bare den ene halvdelen der.** Område-kassen ligger i modalens
egen fot og er skjult når den er tom, så et drag som avdekker den gjør HELE
modalen høyere — og en sentrert modal flytter da innholdet oppover. MÅLT: kortet
hoppet 37 px opp under fingeren i det draget startet. Kompensasjonen
(`navHoldGrab`) måles derfor ETTER `armDragTrash`, ikke bare etter kollapsen, og
gjelder både kort- og raddrag. For et raddrag er board-høyden ikke frosset, så
padding-en gjør board-et høyere og den sentrerte modalen gir halvparten tilbake;
målingen gjentas derfor til gapet er lukket (tak: tre runder).
`dnd-nav-engine` sjekk 11 er vakten, og den må kjøre mens modalen er KORTERE enn
sin maks-høyde: en full modal ruller kroppen i stedet, og skiftet finnes ikke.

`boardReleaseBoard` / `navReleaseBoard` (kalt fra `onCommit`/`onZoneDrop`/
`dragend` MOMENTANT rett etter `restoreCardsAfterDrag`) fjerner `min-height` +
`padding-top` i samme oppgave → én reflow maler den ferdige layouten uten et
mellomsteg. `overflowAnchor: none` på `<html>` under draget hindrer at
nettleserens scroll-anchoring rykker siden når kortene kollapser; `finishDrag`
slipper den igjen.

## Politikken som måtte uttrykkes som kollisjonsdetektorer

dnd-kits containere treffes normalt av `pointerIntersection` mot sin egen boks.
Huskis' regler er ikke boks-regler, så containerne har egne detektorer. Tre ting
om mekanikken: en `collisionPriority` på ENTITETEN overstyrer prioriteten
detektoren svarte, så en droppable som trenger to prioriteter får
`collisionPriority = null` og bestemmer selv; radene inne i en container er
dnd-kits egne (hysterese-detektoren, Normal prioritet), så containeren er bare
fallbacken under dem; og detektorene settes på nytt for hver bevegelse
(`dndTuneRowCollisions` fra `dndRowPolicy`), ikke bare ved løft. Det siste er
Smetts: den skriver detektoren på hver RAD ved hver `sync()` — en rad som holder
en container av sitt eget (altså kategorien) får Smetts egen vertsdetektor — og
den synker midt i gesten når den forhåndsviser et slipp i en tom container.
Containernes egne detektorer og prioriteter rører den ikke.

Smetts vertsdetektor sier omtrent det samme som vår, men ikke det samme: den lar
en kategori som er KOLLAPSET konkurrere som en vanlig nabo, og den regner
overskriften som en del av kategori-raden. Begge deler er Huskis-regler den ikke
kan kjenne (peek, og «overskriften er en vei INN»), så vår detektor er den som
skal stå der.

- **KORTET velger container, ikke pekeren** (`dndPickRowContainer`,
  `dndLevel1Collision`). Først «hvilket kort er objektet i?» — avgjort av
  objektets egen boks mot kortets kant (1/3-tersklene under), ikke av
  pekeren — og så, inne i det kortet, velger pekeren mellom nivå 1 og en
  kategoris hylle. Et sikte rett under siste rad, på ＋-knapperaden, er innenfor
  kortet men utenfor `.items-container`; med ren boks-testing traff det
  ingenting, og raden ble liggende igjen.

  Svaret regnes ut ÉN gang per pekerbevegelse: `dragOverCard` har hukommelse
  (`drag.overCard`), og et svar regnet på nytt midt i en frame ville lest en
  annen layout enn den bevegelsen svarte på — da skifter bevegelsen og
  kollisjonen på å ha rett, én gang per frame.

  **Og den bevegelsen er den SISTE.** dnd-kit sender `dragmove` før den skriver
  den nye posisjonen (den settes i en mikrooppgave etterpå), så runden
  `dragmove` gir, leser forrige posisjon. Der ingen ny kollisjon gir et
  `dragover` — over øverste kategori, ved kanten av en liste — ble svaret
  stående én bevegelse bak pekeren; på telefon er det en hel fingerbevegelse.
  `dndRowPolicy` tar derfor én runde til etter dnd-kits mikrooppgave
  (`dndRowPolicyCatchUp`, i nav-modalene); samme punkt gir samme svar, så runden er gratis når
  ingenting har flyttet seg.

- **Kategoriens OVERSKRIFT er en vei INN i kategorien** (`dndShelfCollision`).
  Pekeren inne i en kategori — den nedre halvdelen av overskriften like mye som
  hylla — betyr «legg raden i kategorien». Den ØVRE halvdelen er kanten over
  kategorien (`dndCatEdgeTop`/`dndPointerInCat`): der lander raden foran den, på
  nivå 1 — se «Hullet ved kantene» over (nav-modalene; på listetavla er hele
  overskriften en vei inn). For dnd-kit er overskriften en del av kategori-RADEN, så
  et sikte der ville lest som «bytt plass med kategorien». Hylla svarer derfor på
  overskriften også, med høy prioritet; står pekeren i selve hylla, svarer den
  med lav, slik at radene der bestemmer plassen. En KOLLAPSET kategori er unntatt
  — der er hylla uten høyde, og nivå 1 gjelder til peek har foldet den ut.

- **Et listepunkt bytter bare plass med en kategori MOT pekeren**
  (`dndCategoryRowCollision` → `dndCatSwapTowardPointer`). Kategorien er den
  eneste raden som også er en container, og hysteresen byttet det løftede
  listepunktet med kategori-RADEN: med pekeren inne i kategorien hoppet
  kategorien en radhøyde oppover og raden landet ved siden av den i stedet for
  i den. Står pekeren inne i kategorien, er den derfor MÅLET, ikke en nabo. I
  nav-modalene byttes det i tillegg utenfor den bare når byttet legger hullet på pekerens side — står
  hullet over kategorien, bare med pekeren under den, og omvendt. Et bytte den
  andre veien ville lagt hullet på motsatt side av pekeren, og
  `dndPreviewKantHull` hadde flyttet det tilbake.

- **En rad i en kategori er bare en nabo når pekeren er inne i kategorien**
  (`dndRowInCatOffPointer`, i `dndSortCollision`; nav-modalene). Uten den kunne det løftede
  objektets nedre kant overlappe første rad i en kategori mens pekeren sto på
  kanten over den, og hullet havnet i kategorien der slippet ikke lander.

  **Svaret må leses av pekeren dnd-kit selv holder**
  (`dragOperation.position.current`), i detektoren. En vakt hengt på `dragmove`
  svarer på FORRIGE bevegelse, siden den kroken løper ETTER kollisjonsrunden — og
  en vakt som leser forrige bevegelse er ikke en sen vakt, den er en gal en. Det
  ble først prøvd med et NOTAT i stedet («radene konkurrerer bare inne i
  containeren totrinnsregelen valgte»), og det gjorde vondt verre: et for gammelt
  svar ble til et VETO, og et slipp nederst i en liste sluttet å bytte plass med
  siste rad. Begge vaktene over leser derfor pekeren i detektoren. Gjelder bare
  listepunkt-drag — en kategori kan ikke ligge i en kategori.

- **En KOLLAPSET kategori er ingen nabo for et LISTEPUNKT** (for en annen
  kategori er den en nabo som andre) — samme detektor, samme grunn. Se
  stabilitets-vakten under [«Peek»](#peek-åpning-av-kollapsede-dra-mål-updatepeek-peek_ms--200-ms).

- **Kolonnen er siste utvei.** Et slipp NEDENFOR alt innhold i en kolonne betyr
  «sist i den kolonnen», ikke «ingenting» — og `pointerIntersection` mot
  kolonnens egen boks sier «ingenting» der, for kolonnen slutter der innholdet
  slutter. Nav-modalen har nøyaktig én kolonne og kan svare ubetinget
  (`navColumnCollision`); hovedsidens to kortboard har flere, og bare ÉN av dem
  kan være svaret, ellers ville alle meldt seg samtidig for et slipp i lufta
  under board-et. Hvilken avgjøres av KORTETS EGEN BOKS (`dndPickColumn`, regnet
  ut én gang per bevegelse), ikke av pekeren. Prioriteten er den lavest mulige,
  så kolonnen aldri vinner over et kort eller en sone.

- **En kolonne som ikke finnes er ikke et mål** (`dndLiveColumns`). Kolonnene
  lages av BREDDEN (`boardColumnCount`), ikke av innholdet, så et bredt vindu har
  flere `.board-col` enn det er kort å fylle dem med — de tomme står helt til
  høyre. Pakkingen er grådig (kolonne 1 fylles helt før kolonne 2 oppstår), så et
  kort sluppet i en tom kolonne faller tilbake til den siste som HAR innhold: en
  plassholder der lover en plassering som ikke finnes. Grensen måles ÉN gang, ved
  løft, og fryses som resten av fordelingen — den siste kolonnen som hadde et
  kort da draget startet. Kolonner utenfor den melder seg aldri, heller ikke på
  et pekertreff. Regelen er DELT av listeboardet og notatboardet
  (`dndColumnCollision`); de fordeles av den samme kolonnemotoren
  ([`board-layout.md`](board-layout.md)) og skal oppføre seg likt.

- **Kortet legges tilbake BLANT kortene** (`navSettleCardInColumn`) — ikke en
  detektor, men den samme saken: sluttplasseringen legger kortet sist i
  containeren når slippet er nedenfor alle kort, og sist i nav-kolonnen er etter
  seksjonsoverskriften for neste seksjon.

## Kategorier: to nivåer i en liste ([`data-model.md`](data-model.md))

En liste har nivå 1 (ukategoriserte listepunkter + kategorier, om hverandre) og
nivå 2 (listepunktene inne i hver kategori). DOM: kortets `.items-container`
holder nivå-1-radene (`.item` og `.category`); hver `.category` har en overskrift
på listeflaten + en nøstet `.cat-items`-liste (nivå 2) som er en innrykket
fordypning («hylle», se [`design-system.md`](design-system.md)).

**Ett board, to containernivåer.** `.items-container` og `.cat-items` er
containere i det SAMME board-et. Det er det som gjør at et listepunkt kan dras
fra én liste til en annen, og inn og ut av en kategori, uten å krysse en
board-grense.

**Kategorien er både rad og container.** `itemType` gir den typen `category`
(`groupcat` i nav-scopet), og `containerAccept` sier at `.cat-items` bare tar
`item` (`group`) — kategorier nøstes aldri. Regelen avvises dermed UNDER draget,
av dnd-kits egen `accept`-port, ikke etter slippet.

Ikonet vises fra det øyeblikket objektet er løftet (`.dnd-compact
.cat-drag-icon`), ikke først når dnd-kit har satt `data-dnd-dragging`: dnd-kit
måler den kompakte bredden ved løft, og et ikon som kom etterpå presset
tittelen sammen til én bokstav per linje.

Ved slipp bygges kortets `items` fra HELE DOM-treet (`reconcileRows`: nivå 1 +
hver kategoris `.cat-items`), og `it.cat` settes; kun det flyttede listepunktets
`home`/`cat`/`pos` stemples (kirurgisk — `cat` rir på posisjonsregisteret som
`home`).

**Utseendet under draging.** Det løftede objektet skal lese som en kompakt rad,
ikke et stort felt: kategori-ikonet (`.cat-drag-icon`, `ICONS.category`, skjult i
hvile) vises til venstre for tittelen; tittelen blir SVART uten skygge
(hvit-på-hvit var uleselig mot den hvite dra-flaten); menyknappen og ＋-raden
skjules `display: none` (ikke bare opacity) så overskriften får element-høyde;
`::before`/`::after`-skillelinjene skjules (`content: none`) så de ikke males på
det løftede objektet; polstring/radius = et listepunkt (6 px / 10 px) + `gap: 0`.
Uten de fire siste leser objektet som en beholder med luft i.

**Oppløs kategori** (`dissolveCategory`, boble-sprekk-knappen): listepunktene blir
ukategoriserte og «arver» kategoriens plass i nivå-1-lista (fordeles jevnt i
pos-gapet mellom kategorien og neste nivå-1-rad, rekkefølge bevart), og selve
kategori-raden tombstones + fjernes.

## «Hvilken liste er objektet i?» — 1/3-terskler (`dragOverCard`)

Grensen mellom lister avgjøres av det LØFTEDE OBJEKTETS boks (`draggedRect()`,
uklemt), ikke av pekeren. Pekeren sitter der man tok tak, så et pekerbasert svar
gjorde ny-liste-placeholderen mye lettere å få frem oppover enn nedover.

Referanselinjen er **kortets egen kant** — de SAMME linjene inn og ut. «1/3 har
passert» = 1/3-linja ligger på andre siden av kanten:

| Bevegelse | Modusen skifter når … |
|---|---|
| INN, nedover | objektets **øvre 1/3** har passert kortets **overkant** |
| UT, oppover | objektets **øvre 1/3** har passert kortets **overkant** |
| INN, oppover | objektets **nedre 1/3** har passert kortets **underkant** |
| UT, nedover | objektets **nedre 1/3** har passert kortets **underkant** |

Det er altså én regel: **objektet er i lista når dets midtre 1/3 ligger innenfor
kortet** (`cardBand` + `inCard` i `dragOverCard`). Sagt motsatt: raden forlater
lista først når en tredjedel av den stikker utenfor kanten. Reglene er rent
loddrette — **flerkolonne** (desktop) håndteres av pekerens x. Innenfor en liste
er det fortsatt PEKEREN som velger rad/kategori. Valget henger igjen i
`drag.overCard`; er flere kort aktuelle, vinner det man alt er i.

**Sonen var en gang INNHOLDSSONEN** — fra midt i listetittelen til midt i
＋-knapperaden — med rammeradene regnet som «ikke innhold» og halve rammeraden som
slark. Det gjorde at raden var utenfor lista mens den fortsatt lå tydelig oppå
den: allerede over knapperaden, og et godt stykke før søppelkassen, sto
ny-liste-stripa og lovet en ny liste. Og kassen er nettopp der man skal kunne
sikte (se [«Kassen slår ekstraheringen»](#kassen-slår-ekstraheringen)). Rammen er
en del av kortet man ser, så den er en del av lista man er i.

**Ingen dødbånd, og ingen hysterese å regne på.** Både inn- og ut-terskelen er den
samme kanten, og et modusbytte flytter ingenting: ny-liste-stripa tar ingen plass
(se under), og dnd-kits klone blir liggende i lista raden kom fra. En monoton
bevegelse gir derfor nøyaktig `reorder(A)` → `extract` → `reorder(B)`, uten at
noe kort rykker.

Slik var det ikke. Ny-liste-placeholderen var kort-formet, altså 72+ px, og hvert
modusbytte skjøv alt under den i kolonnen. Maskineriet som holdt det i sjakk —
`MIN_BAND_SLACK`, `noteOverShift`, `drag.overGrace` — kompenserte for ETT slikt
hopp om gangen, og det holdt ikke: dro man videre ned i lista under, forsvant
placeholderen, kortet smatt oppover, og raden havnet UNDER sonen den nettopp
siktet på. Man måtte dra oppover igjen for å treffe. Med en stripe som ikke tar
plass finnes hoppet ikke, og hele det maskineriet er borte.

Peek-åpning av kollapsede mål bruker samme `dragOverCard`, ellers kunne
plasseringen stå og vente på en peek som aldri startet fordi pekeren ennå ikke var
inne i kortet.

## Dra-ankeret: layouten flytter seg BORT fra siktet

Mens en rad dras, vokser og krymper containerne: kasseraden kommer i lista
objektet er i og forsvinner fra den det forlot, og hullet bytter liste. I normal
flyt absorberes hver slik endring NEDOVER — alt under den flytter seg — og da
smetter nettopp det man sikter på unna fingeren i samme øyeblikk som det ble
laget.

Ankeret snur retningen: **den nærmeste FASTE kanten på eller under siktet skal
stå stille, og board-et gjør jobben OVER den i stedet.** Sagt som regelen
brukeren ser: det som kommer, kommer MOT deg; resten av siden — det du uansett
ikke sikter på — forskyver seg og lager rommet.

- **Siktet** er objektets eget senter (`draggedRect`), samme referanse som
  1/3-tersklene. Objektet ligger i top layer og følger pekeren, så siktelinjen er
  en VIEWPORT-linje: den flytter seg ikke av at vi scroller.
- **Faste kanter** er de som ikke rører seg av en ren OMROKKERING: kortkantene,
  ＋-raden og kasseraden. Radene selv er ikke med — bytter hullet plass med en
  nabo, er det forhåndsvisningen, ikke et hopp som skal settes av.

**To knapper, i denne rekkefølgen.** `padding-top` på board-et skyver innholdet
NED; den er vår egen, koster ingen scrollposisjon, og er det synlige «ekstra
rommet over lista». Skal innholdet OPP og padding-en er tom, scroller vi i
stedet. Board-toppen går da opp forbi toppmenyen — men `anchorMakeRoom` hever
board-ets `min-height` først, så scrollområdet vokser like mye og toppen er
fortsatt å nå. Gulvet senkes aldri under draget: en side som blir kortere mens
fingeren er nede får scrollen klemt, og en klemt scroll avbryter touchen (se
[Board-vakten](#board-vakten-grepet-holder-og-bunnen-synker-ikke)). Rekkefølgen
gjør turen reversibel — ned fyller padding først, opp tømmer padding først — så
et drag som snur går samme vei tilbake. MÅLT (`dnd-layout-anchor` sjekk 6): fram
og tilbake mellom to lister fire ganger gir en stabil syklus, ikke et board som
vandrer.

**Kompensasjonen måles på ankerets DOKUMENTposisjon** (boks + scroll), som bare
endrer seg av layout. En scroll — brukerens egen eller dnd-kits auto-scroll — går
derfor rett gjennom uten å bli tatt for et hopp.

### To deler, med hver sin rekkevidde

1. **VÅRE EGNE endringer** — kasseraden som dukker opp eller forsvinner — måles
   rundt selve endringen (`withAnchor`) og settes av uansett hvor i layouten de
   skjer, også inne i kortet man svever over. Vi vet hva de er og når de skjer.
2. **dnd-kits egne** — hullet som bytter liste — fanges av en `ResizeObserver`,
   og da BARE for kort som ligger HELT OVER siktet.

Grensen i punkt 2 er målt fram. Endrer kortet man er INNE I høyde, er det
motorens egen forhåndsvisning av slippet, og å kompensere for den flytter radene
under fingeren — som motoren så leser som en ny intensjon neste runde. MÅLT: en
rad dratt opp forbi en kategori landet én plass for lavt, hver eneste gang
(`dnd-separators-preview` sjekk 3). Av samme grunn rører **politikkrunden ikke
ankeret i det hele tatt**: en tvungen layout midt i runden endrer det dnd-kit
selv leser rett etterpå.

### Hva det gir, retning for retning

| Situasjon | Hva som står stille |
|---|---|
| Ned mot neste liste: kasseraden forlater lista over | målkortets overkant, og kildekortets underkant (ekstraher-terskelen) |
| Ned videre: hullet forlater lista over | målkortet — det rykker ikke oppover under fingeren |
| Ned inn i neste liste: kasseraden opprettes der | kortets overkant; kassen vokser nedover, bort fra siktet |
| Opp inn i lista over: kasseraden opprettes der | kortet UNDER; kassen vokser OPPOVER, og siktet lander inni den |

Rommet som blir til overs legger seg øverst i board-et, og rommet som trengs tas
derfra igjen når draget snur. `dnd-layout-anchor` måler alle fire radene, på
desktop og mobil.

**En kompensasjon er et LÅN, og lån skal gjøres opp.** Ankeret holder én kant i
ro, og hvilken kant velges av hvor siktet er akkurat da. Går layouten tilbake til
en tilstand den har vært i før, mens siktet har flyttet seg i mellomtiden, ser
regelen ingen kant som må stå i ro, og skiftet blir stående. MÅLT: uten
bokføring vokste polstringen til 893 px etter fire turer opp og ned — «luften
over den øverste lista» som bare blir større. Hver kilde fører derfor sitt eget
lån og gjør det opp i det tilstanden er tilbake der den startet:

| Kilde | Lånet gjøres opp når |
|---|---|
| Kasseraden bytter kort (`retargetDragTrash`) | kassa er tilbake i lista draget startet i |
| Hullet forlater et kort HELT OVER siktet (motorens egen flytting) | raden er tilbake i det kortet — ett lån per liste, siden raden kan gå L1 → L2 → L3 og tilbake i motsatt rekkefølge |
| Sammentrekningen av et hull (`syncHoleSpace`) | ingen: den er en TILSTAND på kolonnen, ikke et skift, og finnes nøyaktig så lenge hullet er lukket |

Og paret polstring/scroll må være reversibelt: et negativt skift som polstringen
ikke rakk over ble til en scroll nedover, mens et positivt skift bare la seg på
polstringen igjen. Et positivt skift ruller derfor VÅR EGEN scroll tilbake først.
`dnd-layout-anchor` sjekk 11 måler at ankerets eget bidrag holder seg under det
som faktisk kan mangle over siktet, gjennom fire turer over alle listene.

## Ekstrahering til ny container (rad → nytt kort)

Drar man en **kategori** eller et **listepunkt** UT av listene og holder det over,
under eller mellom dem (dvs. i board-luften, ikke over noe kort), males en flat
stripe i gapet mellom kortene (`.new-list-placeholder`) — slipp der oppretter en
NY liste. Det samme gjelder i nav-modalen: en mappe eller mappekategori dratt ut
i lufta blir et nytt OMRÅDE.

**Stripa SVEVER — den tar ingen plass** (`height: 0`, ingen marg; selve stripa
males av `::before`, løftet opp så den ligger midt i gapet som allerede er der).
Avstanden mellom kortene er nøyaktig den samme med og uten den.

Den var en kort-formet slot med et ＋ i, altså 72+ px, og det var selve
problemet: hvert modusbytte skjøv alt under den. Drar man videre ned i lista
under, forsvinner stripa — og med den gamle placeholderen smatt kortet da
oppover, slik at raden havnet UNDER sonen den nettopp siktet på. Man måtte dra
oppover igjen for å treffe det man alt siktet på. ＋-ikonet er borte med samme
begrunnelse: stripa er et sted, ikke en knapp, og på 10 px er det ikke plass til
et ikon som betyr noe. Dekket av sjekk A6 i
`tests/dnd-extract-thresholds.test.js` (gapet er det samme gjennom hele draget).

`drag.phMode` (`'reorder'` | `'extract'`) styrer modusen;
`*SetExtractMode`/`*SetReorderMode` bytter. `dragOverCard()` avgjør modus hver
runde: er objektet «i» en liste → reorder, ingen liste → extract.
`extractionPos` gir den nye containeren en `pos` mellom placeholderens naboer i
leserekkefølge.

**Slik slås reorder av:** mens modusen står på svarer `*RowAccept` med TOM liste
— ingen container tar imot, dnd-kit finner ikke noe mål, sorteringen står stille,
og plasseringen er vår. Det er Smetts eget svar på «slå av reorder akkurat nå».

## Ett malt hull om gangen

**Bare ETT sted får love en plassering av gangen.** Et malt hull sier «her lander
raden»; ny-liste-stripa sier «her blir den sin egen liste»; en markert kasse sier
«her slettes den». To av dem samtidig lover hver sin plassering, og bare den ene
er sann.

**I ekstraheringsmodus** er stripa plassen som kommer, men dnd-kits klone blir
liggende igjen der raden lå: motoren flytter den bare ved å bytte med en RAD, og
i denne modusen tar ingen container imot. Klonen males derfor ikke mens modusen
står på (dnd-kits egen standard, som `styles.css` ellers slår av).

**På kassen** gjelder det samme: der SLETTER slippet, og verken stripa eller
klonen skal love en plassering. `body.is-over-trash` slår av malingen av begge.
Rødvasken på det som dras og et malt hull utelukker dermed hverandre.

**Og hullet males bare DER RADEN LANDER** (`setHoleAstray` →
`body.is-hole-astray`). Sorteringen flytter klonen bare ved å bytte med en RAD,
og over ＋-raden finnes det ingen: drar man en rad ned i lista under og opp igjen,
blir klonen liggende der nede mens slippet lander i lista man er i
(`dragOverCard`, som kollisjonsdetektorene leser via `dndRowTargetCont`). MÅLT:
et vindu på ~35 px over ＋-raden der klonen sto i lista under og slippet la raden
i lista over. Der males den ikke.

`dnd-trash` sjekk 13 måler hele turen — ned i lista under, opp igjen og fram til
knappen: aldri rødvask og malt hull samtidig, og males hullet, ligger det i lista
slippet faktisk lander i. Males det ikke, tar det heller ingen plass (under).

### Et hull som ikke lover noe tar heller ingen plass (`syncHoleSpace`)

**Listene er alltid maksimalt komprimert.** Males hullet ikke, står lista heller
ikke åpen for det: en rad uten en plassholder i lover en plassering som ikke
finnes. Regelen gjelder alle tre tilfellene likt — ekstrahering, sikte på en
kasse, og et hull som ligger igjen i en annen liste.

Plassen tas av en negativ `margin-bottom` på klonen, som en ARVET variabel fra
containeren (`--hole-shrink`) — ikke som en inline-stil på klonen selv. Klonen er
en kopi av raden som dras, og dnd-kit bygger den om fra originalens
`style`-attributt på nytt hver frame. MÅLT: attributtet ble skrevet i sin
helhet, og en «margin-bottom: -56px» lagt der forsvant med den neste — lista sto
med en åpen rad til neste runde.

**Klonens boks er DRA-OBJEKTETS GEOMETRI**, og derfor må plassen tas med margin
og ingenting annet. dnd-kit speiler mål, plassering OG viewport-klemme fra
klonens boks hver frame. MÅLT: `display: none` krympet dra-objektet til 12×12 px;
fryser man målene i stedet, slipper klemmen objektet 269 px utenfor skjermkanten
(`dnd-viewport-clamp`).

Marginene på et skjult hull er Huskis' egne: kategoriens skillemarger
(`.sep-above`/`.sep-below`, 25 px) er en del av løftet om hvor raden lander, og
et hull som ikke lover noe bærer dem ikke.

#### Kompensasjonen: kolonnens polstring, målt hver runde

Kortet krymper med en radhøyde, og alt under det ville rykket opp under
fingeren. **Kolonnen** får derfor en `padding-top` på nøyaktig det den ble
kortere: alt over hullet flyttes ned, alt under står stille.

- **Kolonnen, ikke kortet.** En `margin-top` på kortet selv holdt riktig kant i
  ro, men bare kortet flyttet seg: listene OVER ble stående, og gapet mellom dem
  vokste med en hel radhøyde (MÅLT: 28 → 84 px).
- **Kolonnen, ikke board-et.** Kolonnene er ekte containere som lever uavhengig
  ([`board-layout.md`](board-layout.md)), så en liste som krymper i kolonne 2
  flytter ingenting i kolonne 1. Skyver man board-et, flytter man kolonnene man
  ikke rørte — MÅLT: ny-liste-stripa forsvant fordi kortet i NABOkolonnen kom ned
  over siktet (`board-columns` 3 og 4).
- **Beløpet måles, det gjettes ikke** (`holeMissingPx`): hvor mye mindre plass
  hullet tar nå enn om det sto åpent, regnet på containerens INNHOLD mot dens
  min-høyde. Er raden den eneste i lista, stopper containeren på min-høyden, og
  svaret er mindre enn en radhøyde. Gjettet man hele radhøyden, ble kortet 22 px
  for langt ned, kassa gled ut under fingeren, hullet kom tilbake — og så igjen:
  flimring (MÅLT med pekeren i ro).
- **Det er en TILSTAND, ikke et skift.** Polstringen regnes ut på nytt hver
  runde og finnes nøyaktig så lenge sammentrekningen finnes. Legger man delta på
  delta i stedet, teller man med motorens egne flyttinger, og en polstring lagt
  på for forrige liste blir stående som ren luft (MÅLT: kortet man svever over
  rykket 56 px ned, `dnd-layout-anchor` sjekk 4).
- **Mål FØRST, skriv så — og skriv begge i samme omgang.** Måler man MELLOM
  sammentrekningen og polstringen, tvinger man fram en layout der lista er
  krympet og polstringen ennå ikke lagt på: siden er 56 px kortere i det
  øyeblikket, og er man scrollet til bunnen, klemmer nettleseren scrollen ned —
  permanent. MÅLT på den nederste lista: scrollen hoppet 56 px i det kassa ble
  armert, auto-scrollen dro den tilbake ~10 px per frame, kassa vandret under
  fingeren, og markeringen slo av og på 20 ganger på 500 piksler sakte
  innmarsj (`dnd-layout-anchor` sjekk 12).
- **Retningen:** bare når hullet ligger OVER siktet. Ligger det under — man drar
  oppover, bort fra det — krymper lista nedenfra, og alt over siktet står stille
  av seg selv. Kompenserer man likevel, kommer kanten man sikter MOT nærmere
  fingeren, og ekstraher-terskelen slår inn for tidlig (MÅLT: 30 px,
  `dnd-extract-thresholds` B3).

Ankeret ser bort fra denne sammentrekningen når det måler korthøyder
(`anchorOuterH`): den er alt kompensert der den ble gjort. Trakk man den fra ved
å nullstille høydene i stedet, svelget man motorens endring i det samme kortet i
den samme frame-en.

`dnd-layout-anchor` sjekk 8 måler at ingen container har plass som ingen malt rad
fyller, sjekk 9 at kassa står bom stille med pekeren i ro, sjekk 10 at gapene
mellom listene er de samme som i hvile, og sjekk 12 at en sakte innmarsj mot
kassa i den nederste lista verken får markeringen til å vippe eller scrollen til
å hoppe. `dnd-trash` sjekk 13 måler at et skjult
hull ikke tar plass i NOEN liste. Sjekk A5 i `dnd-extract-thresholds.test.js`
måler at bare ett hull males.

`placeNewListPlaceholder` plasserer stripa:

- **KOLONNEN** etter pekerens x (±8 px slingring). Ingen kolonnetreff (pekeren i et
  kolonnegap) → behold kolonnen placeholderen alt står i. Klemmes til siste kolonne
  som har kort: en tom kolonne lenger til høyre finnes bare fordi vinduet er bredt,
  og en ny liste havner aldri der før kolonnene til venstre er fulle
  ([`board-layout.md`](board-layout.md)).
- **PLASSEN i kolonnen** etter det LØFTEDE OBJEKTETS y-senter — ikke pekerens:
  ut-terskelen (1/3) slår inn mens pekeren fortsatt kan være inne i lista man
  forlot, og et pekerbasert y-valg la da stripa på feil side av den. Målt mot den
  layouten man SER.

**To veier til samme plass:** bunnen av kolonne k og toppen av kolonne k+1 er samme
plass i rekkefølgen, men to ulike containere. Sikter man under siste liste i
kolonne k, havner placeholderen der; sikter man over første liste i kolonne k+1,
havner den der. Sluttresultatet er identisk. Dekket av punkt 4 i
`tests/board-columns.test.js`.

Hva slippet gjør:

- **Kategori → ny liste** (`extractCategoryToNewContainer`): ny liste med samme
  tittel; medlemmene flyttes inn ukategorisert (`cat = null`, `home` = ny liste),
  aktive får `pos` 0..n i bevart rekkefølge, avkryssede/slettede løsnes bare fra
  kategorien. Kategori-raden tombstones + fjernes fra kilde-lista. `render()`
  rebygger board-et rent.
- **Listepunkt → ny liste** (`extractRowToNewContainer`): ny liste med BARE dette
  listepunktet (`cat = null`), tittelen **blank og straks fokusert** så den kan
  navngis med en gang.
- **Oppretter = den som ekstraherer**: den nye containeren lages lokalt med ny id
  og pushes som en ny rad eid av gjeldende bruker (`insertPayload` → `owner_id` =
  meg), uansett hvem som eide kilde-containeren.
- **Låst kilde-liste**: umulig — selve draget er avskrudd (`data-dnd-ignore`), så
  ingen egen vakt trengs i drop-flyten.
- **Opprettelsesrett i FORELDEREN** (`S.canExtract(row)`, sjekket via
  `canExtractDragged()`): ekstrahering LAGER en container, og den myndigheten
  ligger på mappen/området, ikke på det løftede objektet. Board-scopet spør
  `canAddList(activeGroupObj())`; nav-scopet svarer `cap(row, 'move')` — det NYE
  området blir alltid mitt, men å ta mappen UT av det gamle er en flytting
  `move_group` krever destruktiv myndighet i kilden for. Uten retten dukker
  ny-liste-placeholderen aldri opp, og et slipp i board-luften legger objektet
  tilbake der det kom fra. Det er ikke bare teoretisk: et **lås-unntak** på én
  liste i en låst mappe gjør nettopp at objektet kan dras (lista er redigerbar)
  uten at en ny søskenliste kan opprettes.

## Kategori → en annen liste (`moveCategoryToCard`)

En kategori kan dras INN i en annen eksisterende liste (ikke bare reorderes i sin
egen eller ekstraheres til en helt ny). Tre-veis, med mål-lista fra
`dragOverCard`: KILDE-lista → reorder på nivå 1; en ANNEN liste → nivå 1 der
(kategorier nøstes aldri, så alltid `.items-container`); board-luft → ekstraher.

Ved slipp i en annen liste (mål-kort ≠ kilde-kort) flytter `moveCategoryToCard`
kategorien OG alle medlemmene (aktive + avkryssede + slettede) til mål-kortet:
medlemmene beholder `cat`-pekeren, både kategori og medlemmer får ny `home`
(= mål-kortet) og stemples (`home` rir på posisjonsregisteret), kategoriens `pos`
settes mellom slipp-naboene. Board-et rebygges rent med `render()`, så
«Utført»-medlemmer i andre DOM-seksjoner følger korrekt med.

## Peek-åpning av kollapsede dra-mål (`updatePeek`, `PEEK_MS` = 200 ms)

Drar man et **listepunkt** over en KOLLAPSET liste eller kategori — eller en hel
**kategori** over en kollapset liste — og BLIR VÆRENDE der i `PEEK_MS`, åpnes målet
MIDLERTIDIG (peek) så man ser hvor objektet vil lande. Flytter man videre uten å
slippe, kollapses målet tilbake. Peek er ren forhåndsvisning: den rører IKKE
`card.collapsed`/`item.collapsed` og lagrer ikke.

- **To lag samtidig** (`drag.peekCard` + `drag.peekCat`, kun kategori-laget for
  listepunkt-drag): «listen OG/ELLER kategorien» åpnes progressivt — først lista, så
  en kollapset kategori inne i den. Hvert lag har en 200 ms-timer (`setPeekLayer`); et
  allerede peek-åpnet mål (ikke lenger `.collapsed`) beholdes så lenge det er målet.
  Liste-laget bruker `dragOverCard()` (samme 1/3-terskler som plasseringen);
  kategori-laget velges av pekeren, som all annen plassering innenfor en liste.
  `peekExpand`/`peekCollapse` bruker de momentane body-veksel-funksjonene
  (`expandCardBody`/`collapseCardBody`, `expandCatBody`/`collapseCatBody`) + skjuler/viser
  «(N)»-telleren (`peekChip`).
- **Stabilitets-vakt**: MENS et kollapset mål (ennå ikke peek-åpnet) hoveres, skal
  ingenting flytte seg — flyttet vi raden inn nå, ville kilden krympet med en
  radhøyde og målet (særlig en liste UNDER kilden i énkolonne) stukket vekk under
  pekeren, så 200 ms-timeren aldri rakk å løpe ut. Det sies to steder, fordi de to
  slagene mål feiler på hver sin måte:

  **(a) en kollapset LISTE tar ikke imot** — `*RowAccept` svarer tomt for
  containere i et kollapset kort (`dndInCollapsedTarget`), og svaret leses på
  hver `sync()`, altså før draget begynner;
  **(b) en kollapset KATEGORI er ingen NABO for et listepunkt** — den ligger som en rad på nivå 1,
  og hysteresen byttet plass med den, så kategorien flyktet oppover før pekeren
  nådde den. En vakt hengt på pekeren kommer for sent (kollisjonsrunden løper før
  våre `dragmove`-lyttere), så den sies i en kollisjonsdetektor:
  `dndCategoryRowCollision` er ikke et treff mens kategorien er kollapset.

  Ved selve SLIPPET lander raden i målet uansett (`dndLandInPeekTarget`), så et
  raskt slipp før peek rakk fortsatt havner der.
- **Ved slipp** (`resolvePeekOnDrop`): et peek-åpnet mål slippet LANDET i forblir åpent
  (persisteres `collapsed = false` + stemples), et peek-åpnet mål man IKKE landet i
  kollapses tilbake. Kategori-slipp INN i en annen liste rebygger med `render()` og
  setter mål-listas `collapsed = false` når den var peek-åpnet. `refreshAllCollapseCounts`
  oppdaterer «(N)» på lister/kategorier som fikk et raskt slipp uten peek.
- **Opprydding**: `clearAllPeeks(recollapse)` river ned begge lag (kalt av `finishDrag`
  som sikkerhetsnett → kollapser tilbake ved avbrudd), og hvert board nullstiller
  `drag.peekCard`/`peekCat` ved løft.

## Skillelinjene forhåndsvises under draget (`applyDragSeparators`)

I hvile males linjene rundt en kategoris hylle av pseudo-elementer på selve
kategorien (`.category::before/::after`, se
[`design-system.md`](design-system.md)): en linje mellom to nabo-rader på nivå 1
når minst én av dem er en kategori. De reglene holder ikke under et drag — de
kjenner ikke den KOMMENDE plassen, og de teller det LØFTEDE objektet som nabo
selv om det ligger i top layer, ute av flyten (som ga fantom-linjer).

Under listepunkt- og kategori-draging tar JS derfor over linjene i de
nivå-1-containerne draget berører: containeren får `.seps-managed` (slår av
pseudo-reglene) og hver rad som skal ha en linje OVER seg får `.sep-above`.
Klonen teller som den raden den representerer, så man ser skillelinjene slik de
BLIR hvis man slipper der hullet står.

- Linjene uttrykkes som **klasser på radene**, ikke innsatte linje-elementer:
  radenes DOM-naboskap brukes av pos-logikken (`rowPos`) og av dnd-kits egen
  sortering, og et element mellom radene ville forstyrret den.
- **Klonen speiler det LØFTEDE objektet.** dnd-kit bygger klonen på nytt av
  objektet ved HVER sortering, og den arver klassene og inline-stilene DENS. En
  linje som skal males på hullet må derfor settes på OBJEKTET (`addSep`), som
  klonen kopierer den fra — og der er den skrudd av i CSS, siden objektet ligger i
  top layer og ikke er en rad i lista. Satt på klonen alene overlever den ikke
  neste bevegelse.
- **Linjene tegnes ÉN GANG TIL på neste frame** (`applyDragSeparatorsSoon`):
  dnd-kit avgjør plasseringen i kollisjonsrunden, men SKRIVER den asynkront, så
  `dragover` fyrer mens radene fortsatt står som før.
- **En rad som er FORFAR til det løftede objektet får aldri `.sep-above`** —
  linja males i stedet speilvendt fra raden OVER (`.sep-below`, `margin-bottom:
  25px` + linja 16 px under raden; identisk geometri). `.sep-above` setter
  `position: relative`, og en posisjonert forfar blir containing block for
  absolutt posisjonerte etterkommere; symptomet var at et listepunkt dratt UT av
  en kategori til nivå 1 i samme liste forsvant. Top layer gjør at nettopp det
  symptomet ikke kan gjenta seg, men speilingen står — geometrien er identisk
  uansett hvilken av de to radene som bærer linja, og det er den formen
  `dnd-separators-preview` måler. Raden over er aldri en forfar (det løftede
  objektet hører til nøyaktig én nivå-1-rad), så byttet er trygt.
- Ryddes med `clearAllDragSeparators` i `finishDrag` og i hver commit. Geometrien
  er identisk i hvile og forhåndsvisning (33 px total luft, linja midt i), så
  byttet er usynlig.

## Søppelkassen er et slippmål mens draget varer

Idet et drag starter, vises kassen for NIVÅET fram (`armDragTrash` — den er
ellers skjult når den er tom), den markeres når man sikter på den, og et slipp i
den SLETTER objektet i stedet for å flytte det.

**På notatsiden gjelder nøyaktig det samme for ARKIVET** (`armDragArchive`), som
står ved siden av kassen på alle tre nivåene. Det er den samme knappen, den
samme sonen og den samme utfoldingen — bare betydningen og fargen er en annen:
`--drag-archive-face` i stedet for `--drag-danger-face`, fordi arkivering ikke er
en fare.
RETTEN ER EN ANNEN. Å arkivere er å legge bort — reversibelt INNHOLD, og det
krever redigeringsrett (`draggedCanBeArchived` → `canEditNoteObj`). Å slette er
destruktivt og tar objektet fra alle andre med tilgang, og krever sletterett
(`draggedCanBeTrashed` → `caps.delete`). Nå som notatene kan deles på alle tre
nivåene ([`rettigheter-og-deling.md`](rettigheter-og-deling.md) del 14), er de
to ikke lenger det samme spørsmålet: et medlem som lovlig kan redigere et delt
notat, men ikke slette det for alle, får arkivmålet og ikke søppelkassen — den
samme forskjellen objektmenyens «Arkiver»- og «Slett»-rader gjør. Opprydningen
er derimot felles: `disarmDragTrash` rydder BEGGE kassene, begge fargene og
etiketten på alle veier ut av et drag, også avbrutte.

Kassene er **soner** (`zoneSelector` + `onZoneDrop`), og Smett ruller raden
tilbake dit den kom fra FØR handlingen kalles — nøyaktig semantikken vi vil ha:
ingen ny `pos` skrives, slettingen tar over. Treffsonen er knappen selv; sonen er
en droppable, og dnd-kit måler dens egen boks.

**ALLE kassene er radbrede OG dobbelt så høye mens draget står på.** Knappen er
~48 px i hvile: den forsvinner under en fingertupp, og på berøring finnes ingen
peker som viser hvor man egentlig sikter. Bredden tar hele raden — listepunkt-
kassen nederst i lista, mappe-kassen nederst i området, og kassene i fotene
(`.item-trash` i `styles.css`); står det TO kasser i en fot, deler de bredden
likt. Høyden dobles oppover, mot fingeren.

For KORTENE tas den ekstra høyden av en negativ toppmarg, så kortets egen boks
er uendret: `cardBand` og ekstraher-terskelen står stille, og dra-ankeret slipper
å sette av enda en knapperad midt i draget. Kassen legger seg da over ＋-raden,
som skjules imens (`visibility`, plassen består). `dnd-trash` sjekk 11 måler både
bredden og høyden, og treffer ytterkanten av raden (kortene) og feltet (fotene).

Sikter man på en kasse, får det løftede objektet i tillegg en ETIKETT
(`data-drop-label`): «Slett», eller «Arkiver» i notatenes arkiv. Den males på
objektet, som ligger i top layer og derfor ikke kan dekkes av noe — en etikett på
kassen ville havnet under både fingeren og det man drar. Se
[`trash.md`](trash.md).

**Etiketten er ÉN tilstand for hele draget** (`refreshDropLabel`), ikke én per
kasse. De to siktesetterne kalles etter hverandre i samme politikkrunde, og da
de skrev etiketten hver for seg, vant den som kjørte SIST: søppel → arkiv virket,
arkiv → søppel tømte «Slett» i samme åndedrag som den ble satt. Etiketten utledes
derfor av begge flaggene ETTER at begge er oppdatert, og de to retningene er den
samme koden. `dnd-trash` måler begge veier i det samme draget.

- **Kassen FØLGER objektet**: for et listepunkt/en mappe står den i containeren
  objektet er i NÅ (`retargetDragTrash` flytter `drag.trashHost` på hver
  politikkrunde), ikke i den det kom fra. Uten det måtte en rad dratt til en
  annen liste dras hele veien tilbake for å slettes.

  **«Hvilken liste er objektet i?» besvares ÉTT sted.** Kassen bruker
  `dragOverCard` — objektets midtre 1/3 innenfor kortet, [samme
  regel](#hvilken-liste-er-objektet-i--13-terskler-dragovercard) som
  plasseringen og ekstraheringen. En egen terskel for kassen ville vært en andre
  regel på det samme spørsmålet, og da kunne knappen stått i en annen liste enn
  raden ville landet i. Svaret kommer altså FØR dnd-kit flytter raden inn blant
  radene i den nye lista — det er DOM-forelderen, og den skifter først når
  objektet svever over selve radene. `dnd-layout-anchor` sjekk 1 måler nettopp
  den forskjellen.

  Det er den SAMME kassen som flytter seg. Hva slippet BETYR er uendret: raden
  slettes i sin EGEN container — `dropIntoTrash` leser `it.home`, og draget er
  rullet tilbake før den kalles — akkurat som menyens «Slett». Verten er bare
  hvor knappen står mens man drar, og derfor er det fortsatt radens egen
  slette-rett som avgjør om noen kasse armes (`draggedCanBeTrashed`), ikke
  rettighetene i containeren man svever over.

  Et slipp på en ANNEN synlig kasse — en man ikke svever over, eller
  mappe-kassen under et kategori-drag — ruller raden tilbake i stedet for å
  omrokkere den. `*ZoneDrop` sammenligner sone-id-en med `dragTrashBtn()`, som
  leser den nye verten, så vakten holder uendret.

  **En container som ikke tar imot raden får heller ingen kasse.** Sikter man
  mot en LÅST liste eller et låst område, blir slippet der avvist og rullet
  tilbake med en beskjed (se [«Slipp i en LÅST
  mål-container»](#slipp-i-en-låst-mål-container)) — men kassen fulgte etter
  dit og foldet seg ut som et slippmål rett under siktet, og et slipp som
  bommet med noen piksler SLETTET raden i stedet. Én gest, to helt
  forskjellige utfall, og ingenting som skilte dem. `retargetDragTrash` spør
  derfor `S.refusesRow` — det SAMME spørsmålet slippet stiller
  (`navRejectTarget` / `boardRejectTarget`: låst, virtuell, uten
  opprettelsesrett). Det er en regel om MÅL-containeren; radens egen
  slette-rett (`draggedCanBeTrashed`) er uendret.

  Verten velges i tre trinn, og spørsmålet stilles på nytt hver politikkrunde —
  også om VERTEN, ikke bare om den man svever over:

  1. containeren raden svever over, når den tar imot raden;
  2. ellers der kassen står — men bare så lenge DEN fortsatt tar imot raden.
     Et mål kan bli låst MENS draget pågår (en synk-runde), og det er nettopp
     det commit-vakten finnes for. Uten trinnet ville en vert som begynte å
     avvise raden ETTER at kassen flyttet dit blitt stående med et slette-mål
     slippet ikke kan lande i — den samme fella, bare med en annen rekkefølge;
  3. ellers hjem til kilden, som aldri avvises (`*RejectTarget` svarer null for
     containeren raden kom fra). Er kilden borte fra DOM-en, svarer
     `dragTrashBtn()` null og ingenting armes: ingen kasse er det riktige
     svaret når ingen container kan ha den.

  Trinn 2 er også regelen om at kassen aldri slippes helt: forlater raden alle
  containere, blir den stående der den er. MÅLT i begge scopene: `dnd-trash`
  sjekk 14 (både mål som er låst på forhånd og vert som låses midt i draget) og
  `nav-modal` sjekk 9.

  **Raden den forlot forsvinner helt** (`hideRevealedTrash`) — den holder ingen
  plass. Kortet krymper med en hel knapperad, og alt under det ville rykket
  OPPOVER midt under fingeren; det er nettopp den bevegelsen
  [dra-ankeret](#dra-ankeret-layouten-flytter-seg-bort-fra-siktet) tar. MÅLT
  (`dnd-layout-anchor` sjekk 2–3): kildekortets underkant og målkortets overkant
  står begge på pikselen gjennom byttet, og de 59 px kasseraden ga fra seg
  legger seg som `padding-top` OVER lista i stedet.

  **En skjult sone må måles på nytt.** dnd-kit måler en droppable én gang og
  beholder boksen; en kasse vi nettopp skjulte står da igjen med boksen den
  HADDE, og et slipp der leses som et slipp i kassen. `refreshTrashZones` ber om
  målingen selv (en skjult knapp måler 0×0). MÅLT i nav-modalen: en mappe sluppet
  på en rad i området UNDER landet i den skjulte kassen til området den kom fra,
  og ble rullet tilbake uten beskjed (`nav-modal` sjekk 9).

  **Kassen slippes aldri helt.** Forlater objektet alle containere
  (ekstraheringsmodus), svarer `dragOverCard` null og kassen blir stående der den
  var — det er ingen container å flytte den til, og en kasse må finnes til enhver
  tid. `dnd-trash` sjekk 12 måler at den står i ro gjennom 60 frames.

  En LISTE og et OMRÅDE har ingen vert å bytte: de slippes i kassen i sidens
  faste fot respektive nav-modalens.
- **Kategorier har ingen kasse.** En kategori slettes ikke — den LØSES OPP
  (listepunktene blir stående), fra objektmenyen. `dragTrashBtn()` svarer null for
  dem, og ingenting armes.
- **Feiler LUKKET** (`draggedCanBeTrashed` for kassen, `draggedCanBeArchived`
  for arkivet): samme capabilities som menyens «Slett»- og «Arkiver»-rader.
  Uten rett vises ikke det slippmålet i det hele tatt, så man kan ikke sikte på
  noe serveren ville avvist — og de to spørres hver for seg, så en som kan
  arkivere uten å kunne slette får nøyaktig det ene målet.

### Kassen og ekstraheringen

Element-kassen ligger nederst i kortet, under ＋-raden. Det gjorde den uråelig så
lenge sonen var listas INNHOLDSSONE: raden var «utenfor alle lister» et stykke FØR
pekeren var framme ved kassen, ekstraheringsmodusen sto alt på når man kom fram,
og siden ingen container tar imot i den modusen lagde et slipp som bommet på
knappen en NY LISTE i stedet for å slette. MÅLT: 34 px under knappens senter.

Sonen er nå kortets egen kant, og kassen ligger inne i kortet. Dermed er modusen
`reorder` hele veien ned til kassen — stripa lover ingen ny liste mens man sikter
på den, uten at noe måtte fryses.

To ting står igjen, og begge handler om RINGEN rundt knappen
(`pointerOnDragTrash` + `DRAG_TRASH_PAD`, 12 px — knappen er et lite mål, og en
finger treffer den ikke på pikselen):

- **Slippet sletter i hele ringen.** Treffer man knappen, er det Smetts sone
  (`onZoneDrop`). Ringen rundt er `*CommitRow`, som spør kassen FØR den spør
  ekstraheringen: draget rulles tilbake som et avbrutt drag, og slettingen tar
  over — samme vei som sone-slippet. Slipp-punktet leses av Smetts operasjon,
  ikke av vår egen mellomlagring, som kan være koalescert bort i en rask gest.
- **Ingen plassholder lover noe i ringen** (`setTrashHold` →
  `body.is-over-trash`). Ringen kan stikke litt utenfor kortkanten, og der ville
  stripa lovet en ny liste et sted slippet sletter. Det samme gjelder HULLET
  raden kom fra — se [«Ett malt hull om
  gangen»](#ett-malt-hull-om-gangen). Kun
  malingen skrus av; stripa er null uansett, og hullets plass beholdes.

**Markeringen settes begge veier fra `dndRowPolicy`.** Smetts `onDropTarget` fyrer
bare når MÅLET endrer seg, og i ringen er målet null hele tiden — ingen ville da
tatt markeringen av igjen, og kassen ble stående som om den var klar til å ta imot
mens raden lå nede ved ny-liste-stripa.

Dekket av sjekk 10 i `tests/dnd-trash.test.js` (egen økt, begge viewportene).

Autoritativt: [`trash.md`](trash.md) («Slett ved å dra objektet i kassen»).

## Slipp i en LÅST mål-container

DB-vaktene (`*_before_update`) krever redigeringsrett på BÅDE gammel og ny
forelder. Uten en klient-sjekk ville et slipp inn i en frossen liste/et frossent
område sett ut til å lykkes og så blitt snappet tilbake ved neste synk.

**Board-scopet avviser UNDER draget.** Der er regelen om CONTAINEREN alene —
radene i en låst liste kan ikke løftes (`data-dnd-ignore`), så kilden er aldri
selv låst, og hovedsiden har ingen virtuell beholder som må kunne omrokkeres
innvendig men ikke tas imot utenfra. `boardRowAccept` svarer derfor tomt for
containere i en frossen liste: hullet dukker aldri opp der, og raden blir liggende
i stedet for å flytte inn og snappe tilbake. Slippet sier likevel HVORFOR
(`boardWarnLockedTarget`) — uten en forklaring ser det bare ut som om det ikke
virket.

**I nav-scopet avgjøres den ved SLIPPET**, fordi regelen der er
KILDE-avhengig: en fri mappe kan omrokkeres i fri-seksjonen, men ingen mappe kan
flyttes INN i den, og `containerAccept` kjenner bare containeren, ikke kilden.
Skal den også bli en drag-tid-regel, krever det et kilde-argument i Smetts
`containerAccept` — en Smett-endring i egen rett.

Commit-sjekken (`navRejectTarget` / `boardRejectTarget`) står uansett igjen som
vakten for containeren som ble låst MENS draget pågikk. Den **kaster**: Smett
ruller da rekkefølgen tilbake til der draget startet, og en toast sier fra —
`S.lockedTargetMsg`, «Listen er låst – du kan ikke flytte noe hit» på board-et og
«Området er låst – du kan ikke flytte noe hit» i nav-modalen.

Det samme svaret gjelder SØPPELKASSEN: en container som avviser raden får ingen
kasse mens draget varer (`S.refusesRow` i `retargetDragTrash`, se [«Søppelkassen
er et slippmål mens draget
varer»](#søppelkassen-er-et-slippmål-mens-draget-varer)). Ellers sto slette-målet
midt i det ene stedet slippet uansett blir avvist.

## `pos`-regnestykket ved slippet

Ny `pos` regnes mellom naboene i leserekkefølge (`dndDropPos`,
`dndCardNeighbourEl`, `dndRowSibling`). Tre ting gjør regnestykket vanskeligere enn
det ser ut:

**Klonen er ikke en nabo.** dnd-kit holder plassen med en KLONE av det løftede
objektet, og den ligger rett etter det med de samme klassene.
`previousElementSibling`/`nextElementSibling` leser den da som naboen, og svarer
«ingen nabo på den siden», altså «sist i lista», uansett hvor man faktisk slapp.
`boardRows`/`isBoardRow`, `dndRowSibling`, `sepRows` og `restoreCardsAfterDrag`
hopper derfor over `[data-dnd-placeholder]`.

**Board-ets kolonner er egne containere.** Naboen over den ØVERSTE raden i en
kolonne ligger nederst i kolonnen FØR, ikke i samme container.
`boardRows()`/`boardRowSibling()` leser derfor på tvers av kolonnene, i
leserekkefølge.

**Områdenes `pos` regnes ALLTID innenfor sin egen seksjon.** Nav-modalen deler
områdene i tre seksjoner, og `renderNav` sorterer på seksjon FØR `pos`. En `pos`
hentet over en seksjonsgrense flytter ingenting dit man ser — den importerer bare
en fremmed verdi inn i seksjonen og stokker om på resten. Det virtuelle «Mapper
delt med meg»-kortet er dessuten aldri en nabo: det har `pos: Infinity`, og
`between(Infinity, null)` er `Infinity`, en verdi som ikke overlever JSON —
slippet ville lagret `pos: null` på medlemskapsraden og slettet brukerens egen
rekkefølge. `dndCardNeighbourEl` er regelen ett sted: den går utover i
leserekkefølge og HOPPER OVER både det virtuelle kortet og kort i en annen
seksjon. Både slippet og ekstraheringen bruker den, og tastaturet har alltid
fulgt den samme regelen (`moveCtx`).

**Seksjonsoverskriftene** i nav-modalen ligger i den samme `.board-col` som
kortene, men `boardRows` filtrerer på `.card`/`.card-placeholder`, så de er aldri
dra-mål.

**Posisjonsbasert farge reindekseres alltid ved en fullført omrokkering** (ikke
bare ved add/slett): commit-en kaller `reindexContainerColors`, som går gjennom
den sorterte lista (samme kilde som render bruker) og setter `colorForIndex(i)` +
oppdaterer CSS-variablene direkte på de allerede eksisterende DOM-nodene —
kirurgisk, ingen full re-rendring (som ville kuttet drop-animasjonen).

## En ombygging må meldes til dnd-kit

Et slipp rendrer board-et eller nav-modalen på nytt, og da byttes hvert eneste
kort og hver eneste rad ut. dnd-kit har fortsatt de GAMLE elementene i registeret
sitt, og de finnes ikke i dokumentet lenger — da er det ingenting igjen å løfte.

Smett følger med på DOM-et selv (`MutationObserver`), men bare mens ingen drar:
endringene som skjer mens en gest står på er dnd-kits egne, og den lar dem være i
fred. Ombyggingen etter et slipp faller nøyaktig mellom de to — den kommer mens
dnd-kit ennå avslutter draget (slippanimasjonen), og etterpå kommer det ingen ny
endring å reagere på.

`renderNav` avslutter derfor med `navSyncBoards()`, som kaller Smetts `sync()`
(«public for a render you know about») på begge nav-board-ene; `renderBoard` gjør
det samme med `boardSyncBoards()`. Mens et drag FAKTISK pågår gjør de ingenting —
da er DOM-et dnd-kits.

Uten den virker det neste løftet først når noe annet tilfeldigvis rendrer på
nytt, som en synkrunde. På mus rakk det ofte akkurat; på touch gjorde det ikke
det, og et andre drag var umulig. `dnd-nav-engine` sjekk 9 er vakten.

### En AVVIST synk er utsatt, ikke forkastet

At synken lar motoren være i fred når den ikke er i ro, er halve regelen.
Rendringen som ba om synken HAR allerede byttet ut nodene — blir synken bare
droppet, står registeret igjen med de gamle, og feilen over er tilbake i full
bredde.

MÅLT: slipp en rad, og løft den igjen mens lagringen fra det første slippet er i
lufta. Svaret fra skyen rendrer board-et mens dnd-kit fortsatt står i `dropped`,
den ene synken faller, og raden lar seg ikke løfte igjen før neste lagring
rendrer på nytt. Sikkerhetsnettene etter et slipp (`boardRelayoutAfter*Drop`)
dekker det ikke: de kjører ÉN gang, og rendringen fjernet nettopp den klonen de
venter på.

`noteSyncOwed` husker derfor den avviste synken og tilbyr begge på nytt hver
frame til de går gjennom. Begge, ikke bare den som ble avvist: `sync()` er
idempotent, og to flagg for det samme er to ting som kan komme i utakt.
`dnd-activation` sjekk 5 er vakten — den rendrer hver frame så lenge motoren står
i `dropped`, og krever at raden både står i registeret og lar seg løfte etterpå.

## Etterarbeidet ved slippet

**Fordelingen må kjøres ved SLIPPET.** Kolonnene er frosset gjennom draget, og et
kort som bytter kolonne endrer som regel den grådige pakkingen. `boardCommitCard`
kjører derfor `relayoutBoardNow` (den samme fordelingen uten drag-vakten):
dnd-kit regner ut hvor det løftede kortet skal fly, og sikter på KLONENS boks.
Kjøres fordelingen først etterpå, flyr kortet til den frosne sloten og
teleporterer så til sin endelige plass — målt til ~1000 px.

Fordelingen må da regne med det løftede kortets **hvilehøyde**. dnd-kit pinner
den KOLLAPSEDE høyden på elementet gjennom hele animasjonen, så `offsetHeight`
svarer feil for nettopp den raden: pakkingen ville fordelt kolonnene på et kort
som «veier» et korthode. Hvilehøyden måles rett før kollapsen
(`boardLiftedRow`/`boardLiftedRowH`, lest av `boardRowHeight`) — den eneste
gangen den er å se. `board-columns` sjekk 9 følger selve flukten: den skal gå mot
hvileplassen hele veien, og ende der.

To ting må vente til draget ikke maler noe mer (`dndAfterCloneGone`, som
`boardRelayoutAfterDrop` og `navScrollAfterDrop` deler). Den venter på BEGGE
merkene, ikke bare klonen: `[data-dnd-placeholder]` holder plassen med den
KOLLAPSEDE boksen, og `[data-dnd-dragging]` sitter på det løftede objektet
gjennom hele drop-animasjonen — der det ligger i top layer og ikke har noen plass
i flyten å måle.

- **Scroll til det slupne kortet.** Klonen holder plassen med den KOLLAPSEDE
  boksen, så innholdet er kortere enn det blir — og scrollen klemmes mot nettopp
  den høyden. `scrollDroppedIntoView` kjøres derfor én frame etter at merkene er
  borte, og slår opp kortet på ID: en synk-runde kan ha rendret board-et i
  mellomtiden, og en frakoblet node måler 0 (scrollen ville da sendt siden til
  toppen).
- **Bunn-luften og en siste synk.** `fixBoardBottomGap` måler kortenes bokser, og
  slettingen («dra lista i kassen») kan ha rendret board-et mens dnd-kit ennå
  avsluttet draget. Kun på hovedsiden; nav-modalen har verken kolonnefordeling
  eller bunn-luft å rette opp.

**Scrollen er så lite påtrengende som mulig.** Ligger kortet allerede HELT
innenfor det trygge området, er funksjonen en **no-op** — et kort som var synlig
hele tiden skal ikke rykke rundt bare fordi det ble omrokkert. Ellers scrolles det
KORTEST MULIGE avstanden inn i området, men aldri så langt at toppen forsvinner
over kanten. `behavior: 'smooth'`, `'auto'` ved `prefers-reduced-motion`. Hoppes
over når kortet slippes på nav-knappen eller i kassen (begge er soner og går aldri
gjennom `onCommit`).

**Og den måles av LAYOUTEN, ikke av maleriet.** `getBoundingClientRect()` gir den
malte boksen, og rett etter et slipp er den ikke kortets plass: en FLIP-tween
eller drop-animasjonen kan ha skalert den. `layoutRect` retter opp
forskyvningen, men ikke skalaen. MÅLT på en firedobbelt strupet maskin: kortet
malte 7,5 × 12,6 px, 162 px OVER modalkroppen, mens FLIP-en fløy — regnestykket
leste det som «allerede synlig», gjorde ingenting, og kortet ble liggende 791 px
under folden da flyten tok det tilbake. `layoutTop` (summen av `offsetTop` opp
`offsetParent`-kjeden) og `offsetHeight` er layout og rører ingen transform, og
alt regnes derfor i scrollerens egen innholds-Y.

**Scrolleren er scopets egen**, samme deling som `anchorScroller` gjør under selve
draget:

| Scope | Scroller | Trygt område |
|---|---|---|
| `boardScope` | vinduet | toppmenyen (+ board-gapet) → viewportbunnen − `--safe-bottom` − gapet (gestelinjen dekker de nederste pikslene, og er 0 i en nettleser — [`design-system.md`](design-system.md)) |
| `navScope` | `#nav-modal-body` | modalkroppens egen boks, minus gapet i hver ende |

Nav-modalen trenger den mest: draget kollapser ALLE områdekortene, og slippet
folder dem ut igjen — et kort som lander under noen høye kort havner da langt
under folden. Uten scrollen forsvant området man nettopp flyttet ut av syne
(`dnd-nav-engine` sjekk 10).

## Et avbrutt drag er ikke et slipp

Smett ruller rekkefølgen tilbake selv og kaller aldri `onCommit`, så `pos` skrives
uansett ikke. Men `finishDrag()` teller ETHVERT drag som avsluttes som et slipp
(`dropSeq`), og den telleren er blind for tilstand med vilje: demoen har steg der
selve slippet ER handlingen, også når objektet lander på samme plass, der verken
`pos` eller rekkefølge endrer seg og en tilstandssjekk derfor ikke ville sett noe.

Hvert board sier derfor fra om avbruddet før det rydder (`dndNoteCanceled(event)`
→ `dragRolledBack`), av dnd-kits egen `dragend.canceled`. Uten det kvitterte en
`pointercancel` — typisk Android Chrome som klemmer scrollen — ut «dra
raden»-steget i demoen uten at brukeren hadde flyttet noe
(`tests/onboarding.test.js`, «11 avbrudd»).

`restoreDraggedToOrigin` er rollback-veien Huskis selv tar når en commit ikke lar
seg fullføre (f.eks. ekstrahering uten en aktiv mappe): den setter
`dragRolledBack`, fører elementet tilbake til den registrerte sloten
(`drag.origParent`/`origNext`) og rydder sikte-klassene. Geometrien er dnd-kits og
ryddes av dnd-kit. En node som alt er ute av dokumentet settes IKKE inn igjen —
DOM-en har gått videre uten den, og en re-innsetting ville gitt et
spøkelses-duplikat ved siden av de ferske nodene.

## Én akse: når draget låses loddrett

En vannrett komponent i draget har bare mening når det finnes noe vannrett å
sikte på — en **nabokolonne**. Finnes den ikke, kan sidelengs bevegelse bare
bomme: fingeren som glir litt på en telefon drar objektet ut av kolonnen uten at
det betyr noe.

Låsen spør derfor det SAMME regnestykket som layouten fordeler kortene etter
(`boardColumnCount`), og gjelder alle fem nivåene:

| Board | Låst? |
|---|---|
| `navCardBoard`, `navRowBoard` | alltid — nav-modalen er `singleColumn` |
| `ideaRowBoard` | alltid — idémodalen er `singleColumn` |
| `boardCardBoard`, `boardRowBoard` | når board-et FAKTISK står i én kolonne |
| `notesCardBoard`, `notesNavCardBoard`, `notesNavRowBoard` | aldri — scopet har `sideTargets` |

Grensen er ellers kolonnetallet, ikke skjermbredden og ikke pekertypen: en bred
skjerm som likevel bare får plass til én kolonne er låst
(`dnd-vertical-axis` sjekk 3).

**Unntaket er scopene med TO SLIPPMÅL ved siden av hverandre** (`sideTargets` på
`notesScope` og `notesNavScope`). Notatene har både et arkiv og en søppelkasse,
og de står side om side — nederst på siden og i notatenes nav-modal. Der BETYR
sidelengs bevegelse noe også i én kolonne: den er hele forskjellen på «legg bort»
og «slett». Listesiden og nav-modalen har bare den ene kassen, og der er låsen
som før.

**Oppskriftsredigeringen er låst HELT** (`strictAxis` på `recipeEditScope` →
`drag.oneAxis === 'strict'`): x nulles uten ledesnor, og linjen står i ro
sidelengs. Linjene der løftes uten kompakt-krymping, så fingeren holder alltid
i den.

**Avgjørelsen tas ÉN gang per drag**, i `beforedragstart` (`dndLockAxis` →
`drag.oneAxis`) — før dnd-kit har malt en eneste frame. Selve låsingen av x
gjør en modifikator som leser det flagget, og alle fem board-ene får den samme
listen (`dndModifiers`, installert av `dndTuneManager`). Listen ERSTATTER Smetts
standardliste, så viewport-klemma må skrives ut igjen der; rekkefølgen er
virksom — klemma først, akselåsen sist.

**Låsen er en LEDESNOR, ikke en spiker.** En ren nulling av x holdt objektet i ro
uansett hvor fingeren gikk, og det holdt så lenge objektet var like bredt som
kolonnen. Det løftede objektet er nå kompakt og sentrert på grepet
([«Det som dras er KOMPAKT»](#det-som-dras-er-kompakt-dndcompactlift)), og en
nulling slapp da fingeren ut av objektet så snart den flyttet seg en halv
objektbredde sidelengs: man drar noe som ligger et godt stykke ved siden av
fingeren. Snoren gir det samme som før for det låsen faktisk er til for —
fingerskjelvet flytter ingenting — og gir etter først når fingeren ellers ville
forlatt objektet; da følger objektet akkurat så mye at pekeren blir liggende
innenfor kanten (`DND_LEASH_PAD`). MÅLT i `dnd-vertical-axis`: en liten gest
flytter ingenting, en stor lar objektet henge etter uten å slippe fingeren.

**Låsen er MALINGEN, ikke politikken.** Smetts `intentRectangle` er regnet ut av
`position.delta`, som ingen modifikator rører: `draggedRect()` og `drag.lastX`
beskriver derfor fortsatt fingeren, og 1/3-tersklene, kolonnevalget og sonene
svarer nøyaktig som før. Det er bare objektet som står stille sidelengs.


## Viewport-klemmen

Det løftede objektet holdes innenfor det BRUKBARE feltet av Smetts
`SafeViewport`, matet med `safeInsets()`. «Brukbart» = viewporten minus den sikre
sonen: et hakk i siden er en del av `innerWidth`, og et objekt som stopper der
ville lagt seg delvis under det mens board-et det kom fra står innenfor
([`design-system.md`](design-system.md)). Sonen er 0 i en nettleser, så klemmen
regner ut nøyaktig det samme der.

**Det finnes ingen dynamisk rotasjon.** Den fantes — ±5° ut fra objektets
vannrette posisjon — og er fjernet. Et rotert lag rasteriseres og resamples av
kompositoren: subpiksel-antialiasingen faller bort, og både tittelen i det som
dras og slippetiketten over det ble merkbart uklare. Det finnes ingen
kryssnettleser-måte å beholde skarp tekst i et vilkårlig rotert lag, og skarp
tekst er verdt mer enn vinkelen. Løftet er fortsatt kompakt løft, skala og
translasjon — alt sammen ting som ikke koster lesbarhet. `dnd-vertical-axis`
måler at ingenting noen gang settes i `rotate`.

### Ingen tekstmarkering mens et drag pågår

Gesten er pekerbasert: knappen er nede og pekeren beveger seg, som er nøyaktig
den gesten en nettleser ellers markerer tekst med. `body.is-dragging` slo av
markering på body, men tre regler setter `user-select: text` PÅ etterkommere
(`.item-text`, `.card-title`, `.edit-input`), og en eksplisitt verdi på et barn
slår arven — så titler ble markert av selve draget, og markeringen ble stående
blå etterpå. Under et aktivt drag overstyres derfor markering for hele flaten
(`body.is-dragging *`, med `!important`), og en markering som alt LÅ der ryddes
i det draget begynner (`beginDragBody`). Utenfor draget er markering urørt.
`dnd-selection.test.js` er nettet.

### Alt som dras er halvgjennomsiktig

Det løftede objektet ligger oppå det man sikter mot, og det man sikter mot ER
svaret på hvor slippet lander: hullet, ny-liste-stripa, skillelinja,
søppelkassen. Stripa er 10 px og ligger mellom to kort — altså akkurat der
fingeren, og dermed objektet, er. Flaten beholder derfor sin egen farge (kortets
palettfarge, radens plate) og slipper bare lys gjennom; `backdrop-filter:
blur(2px)` gir den et tynt slør, så teksten på objektet ikke leses rett mot
mønsteret under. Det er BAKGRUNNEN som er gjennomsiktig — `opacity` står på 1,
så teksten er like lesbar som i hvile.

Regelen gjelder alle fem nivåene, fra én blokk på `[data-dnd-dragging]`. Den er
Huskis' politikk, ikke Smetts: Smett sier hvor et slipp lander, ikke hvordan det
som dras ser ut.

**Og den gjelder HELE den malte flaten, ikke bare det ytterste laget.** Et kort er
flere flater oppå hverandre: kortfargen, korthodets eget hakk og platene
innholdet står på. Slipper bare den ytterste lys gjennom, leser objektet fortsatt
som ugjennomsiktig — tydeligst på notatkortet, der hodet og utdragsplaten dekker
nesten hele kortet. De indre lagene får derfor det samme sløret, og hvor mye som
slipper gjennom står ett sted for hele appen (`--dnd-veil`).

**Tilstander må derfor uttrykkes i FARGE, ikke i mer gjennomsikt.** Sikter man på
søppelkassen, skal objektet lese umiskjennelig RØDT; over arkivet umiskjennelig
GULT — uansett hvilken palettfarge kortet har. Uttrykt som enda et lag
gjennomsikt ville de to tilstandene lest likt.

**Målfargen ERSTATTER palettfargen; den vaskes ikke over den.** Et kort er flere
flater oppå hverandre — kortflaten, korthodets eget hakk, platene innholdet står
på — og hver males av sitt eget palett-token. En vask på det ytterste laget lot
derfor de indre lagene stå i kortets egen farge, og på et KOMPAKT løft er det
nettopp hodet som ER hele den synlige flaten: et grønt kort leste grønt over
søppelkassen (MÅLT: `#7b997d`). `.to-trash`/`.to-archive` bytter derfor ut selve
TOKENENE (`--card-bg`, `--card-head`, `--surface`, `--plate`, `--ink` …) på det
løftede objektet, så alle lagene arver den semantiske fargen med én gang.
`--dnd-veil` og `backdrop-filter` står urørt over dem: dragets egen gjennomsikt
og slør er de samme som ellers, og kassen synes fortsatt gjennom objektet — det
er bare hvilken farge som slipper gjennom, som skifter.

`!important` er nødvendig, ikke pynt: `paintCardColor` setter `--card-bg` og
`--card-head` som INLINE-stil på kortet, og en inline-stil slår enhver vanlig
regel på det samme elementet.

**Navnet bæres av KONTUREN, ikke av flaten under det.** Målfargen er den samme
i begge drakter, så teksten oppå skal også stå stille — og da er svaret det
appen allerede bruker for hvit skrift på en vilkårlig kortfarge: hvitt blekk
med skygge og full svart kontur, nøyaktig `.card-title`s oppskrift. Hvit rett
på arkivets gule er 2,5:1, og det er nettopp det konturen kompenserer for —
samme regnestykke som lys drakt gjør for hele palettens korttitler
([`tilgjengelighet.md`](tilgjengelighet.md)). Listepunktets tekst har konturen
bare i mørk drakt til vanlig (`--item-text-stroke`); her får den den i begge,
av den samme grunnen.

**Og HELE ikontrioen, ikke bare streken — pinnet til den LYSE verdien i BEGGE
drakter**, som `.btn-solid` og `.icon-pin-light` gjør. Ikonene er fargelagte:
papiret i et notat-, liste- eller kalenderikon males av `--icon-paper`, og den
snur ellers med drakten (hvit i lys, nesten svart i mørk —
[`mork-drakt.md`](mork-drakt.md)). Sto den igjen mens flaten skiftet til
målfargen, ble et notat som ble dratt over arkivet et SORT HULL på det lyse
tanet (MÅLT: `#262c36` på `#e6c896`). Men målfargen er den SAMME i begge
drakter, akkurat som gradienten på en massiv knapp — så ikonet oppå den skal
også stå stille: svart strek på hvitt papir, lyst som mørkt. Motivet er da det
samme her som overalt ellers i appen, bare på en rød eller gul flate.

Målt i `dnd-drop-colour` (den FAKTISK malte fargen, lest av et skjermbilde
piksel for piksel — `getComputedStyle` ville bare gjentatt tokenet vi selv
skrev, og ikke sett at et indre lag maler over det), `dnd-drop-animation`
(sjekk 6, alle fem nivåene) og `dnd-trash` (sjekk 2).

## Auto-scroll

dnd-kits `AutoScroller` finner scroll-containeren selv: vinduet for et drag på
hovedsiden, modalens `.menu-body` for et nav-drag (den er en forfar til det
løftede objektet). Ingen Huskis-kode er involvert, og to spørsmål som en gang var
våre er dermed upstreams:

- **Den ØVRE sonen rekker under den faste toppmenyen.** `AutoScroller.threshold`
  er en brøkdel av containeren, der Huskis' egen sone ble målt fra toppmenyens
  bunn — man skulle ikke måtte dra lista opp BAK headeren for å få siden til å
  rulle. MÅLT: et sikte rett under toppmenyen (`topbarBottom + 12 px`) scroller
  oppover. `dnd-mobile-autoscroll` sjekk (d) er vakten.
- **Farten er per frame, ikke per millisekund**, så en 120 Hz-skjerm scroller
  fortere enn en 60 Hz-skjerm på samme fysiske tid. En falsk rAF-klokke måler da
  biblioteket, ikke oss — `dnd-recovery-scroll` vokter i stedet at auto-scrollen
  i det hele tatt slår inn for et listepunkt.
- **En nedover-frame reduserer aldri `scrollY`.** Board-vakten holder
  board-bunnen stabil gjennom draget, men påstanden vokter uansett at et
  fortegnsbytte ikke kan skje. `dnd-mobile-autoscroll` sjekk (b).

## Områder og mapper (nav-modalen)

Egen kode for disse to nivåene finnes ikke: områder dras som lister, mapper som
listepunkter, mappekategorier som kategorier — samme komponenter, samme politikk,
bare et annet state-tre (`navScope`). Det som er verdt å merke seg:

- **Alltid én kolonne**: `navScope.singleColumn` gjør at `relayoutBoard` lager
  nøyaktig én `.board-col` (samme kolonnemaskineri som hovedsiden, se
  [`board-layout.md`](board-layout.md)), så kort-draget aldri møter
  flerkolonne-logikken. Draget er dermed alltid låst til den loddrette aksen, og
  (se «Én akse» over).
- **Scrollen etter slippet ruller MODALKROPPEN**, ikke vinduet
  (`navScrollAfterDrop`). Se «Etterarbeidet ved slippet».
- **En mappe som bytter område går gjennom `move_group`-RPC-en**
  (`commitGroupMove`) — databasen avviser en direkte skriving av
  `groups.universe_id`. Flyttingen vises optimistisk lokalt og holdes i
  `pendingGroupMoves` til RPC-en har landet (doc-et beholder den GAMLE
  plasseringen så lenge). Krysser flyttingen et **eierskapsdomene** (ulikt sett
  områdeeiere), vises en eksplisitt bekreftelse først, og serveren svarer med en
  id-mapping som `applyIdMapping` bruker til å bytte det lokale treet uten
  flimmer. Avbrutt bekreftelse ruller tilbake (`revertGroupMove`).
- **Fri mappe** («Mapper delt med meg») omrokkert i sin egen seksjon skriver kun
  PERSONLIG rekkefølge (`cloudPersonalPos` → `memberships.pos`) — det andre ser
  endres aldri. Det samme gjelder områdene på toppnivå. Se
  [`rettigheter-og-deling.md`](rettigheter-og-deling.md) del 11 og 12.
- **Den aktive mappen følger med** når den bytter område (dratt dit, ekstrahert
  til et nytt, eller båret med av en mappekategori): `followActiveGroup()` kalles
  først i `renderBoard()` og flytter `state.activeUniverse` etter mappa.
  `activeGroupObj()` leter bare i det aktive området, så uten dette falt
  hovedsiden til «Ingen mapper ennå.» med mappa fortsatt i behold. Den bor i
  render-veien nettopp for å dekke ALLE veiene inn med ett sted.

## Flytting av lister til en annen mappe (innen samme område)

Mappene ligger ikke på hovedsiden. Dra i stedet lista opp på **nav-knappen** i
toppmenyen: knappen er en SONE for kortdraget (`data-dnd-zone="crumb"`), den
markeres (`.drop-target`, kun når det finnes andre mapper), og det løftede kortet
tones ut (`.to-group` — den eneste dra-tilstanden som fortsatt bruker `opacity`
i stedet for en farge). Smett ruller lista tilbake dit den kom fra
FØR handlingen — som for søppelkassen — og så åpnes en velger («Flytt … til:», i
plasserings-modal-skallet via `openPicker`); valget gjør en kirurgisk flytting
(`moveCardToGroup`: `card.group` + `pos` bakerst, kun posisjonsregisteret
stemples) + toast. Avbrytes velgeren, er INGENTING endret — heller ikke
rekkefølgen på board-et, som draget kan ha rukket å endre på veien opp.
`moveCardToGroup` slår opp det LEVENDE kortet på id — en synk-rebuild kan ha
byttet ut objektet mens velgeren sto åpen.

**Skjules toppmenyen automatisk** ([`menus.md`](menus.md)), foldes den ut når lista
holdes øverst på skjermen (ned til underkanten av ≡) i 180 ms, og inn igjen når
pekeren trekkes 48 px under panelet eller lista slippes. Pausen skiller den som sikter
på menyen fra den som ruller oppover. Mens menyen er skjult er sonen avskrudd
(`disabled` på droppable-en), så et slipp øverst er et vanlig slipp. Har området
ingen annen mappe, åpnes den ikke. Posisjonen leses av `event.to`:
`position.current` skrives først ETTER `dragmove`, og en finger i ro sender ingen
ny hendelse. `tests/autohide-menu.test.js` (8).

Velgeren viser mappene i det AKTIVE området der man faktisk kan opprette lister
(`cap(g, 'createList')`; mappekategorier er overskrifter og listes ikke). Vil man
flytte lista lenger — til en mappe i et annet område — flytter man i stedet MAPPEN
i nav-modalen. Se [`data-model.md`](data-model.md).

## Tastaturet er Huskis' eget

Alle board-ene bygges med `keyboard: false`. dnd-kits `KeyboardSensor` ville
kjempet om Enter/Mellomrom, som på et korthode og en mapperad allerede betyr
«kollaps» og «naviger». WCAG-alternativet til draget er `attachKeyHandle` — F2,
Alt+piler og «Flytt til …» — se «Rekkefølge og flytting fra tastatur» i `app.js`
og [`tilgjengelighet.md`](tilgjengelighet.md). Pluginen `Accessibility` er meldt av
(`dndTuneManager`): den forklarer dnd-kits eget tastaturdrag på engelsk og gjør
hver rad til en knapp. En ny rad får rollen, navnet og fokuset sitt av Huskis.

## CSP-en har en hash for dnd-kits stilark

dnd-kit injiserer et `<style>`-element mens et drag pågår — det som løfter
objektet inn i top layer og posisjonerer det. `style-src 'self'` blokkerte det, og
feilen var STILLE: draget «virket», men det løftede objektet ble liggende
sentrert i viewporten i stedet for å følge fingeren. Ett element, én hash, og to
av dnd-kits plugins (`Cursor`, `PreventSelection`) er meldt av fordi Huskis maler
det de maler fra `body.is-dragging`. `tests/csp-enforced.test.js` regner hashen ut
på nytt fra et EKTE drag. Se [`sikkerhetsheadere.md`](sikkerhetsheadere.md).
