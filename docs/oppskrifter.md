# Oppskrifter

Oppskrifter er Huskis' tredje hoveddel, ved siden av Lister og Notater. Dette
dokumentet er **autoritativt** for oppskriftenes struktur, oppskriftsdokumentet,
porsjonsskaleringen, redigeringen og den offentlige lenken. Rettighetene er de
samme som for notatene og står i [rettigheter-og-deling.md](rettigheter-og-deling.md)
del 14; dra-og-slipp-motoren i [drag-and-drop.md](drag-and-drop.md).

## Hierarkiet

**Kokebok › Kapittel › Oppskrift.** En oppskrift ligger enten i et kapittel
eller rett i kokeboken. Kapitler er ett nivå; det finnes ingen underkapitler.
Kapitlene er kokebokens KATEGORIER, som mappekategoriene i et område: de frie
oppskriftene står om hverandre med kapitlene på bokens øverste nivå, sortert på
den samme `pos`-en, og det finnes ingen egen «uten kapittel»-overskrift — verken
i kokebokmenyen, i brødsmulen, i søket eller på den offentlige siden.

Alle tre nivåene kan opprettes, gis nytt navn, slettes (til søppelkassen, med
angre), sorteres, flyttes og deles. Et kapittel kan i tillegg **løses opp**:
kapittelet forsvinner, og oppskriftene i det blir liggende rett i kokeboken PÅ
KAPITTELETS PLASS, i samme rekkefølge — som listepunktene i en oppløst
mappekategori (jevnt fordelt i `pos`-gapet til neste rad på bokens øverste
nivå). Ingen oppskrift slettes av det.

Oppløsningen er en sletting av kapittelet OG en flytting av hver oppskrift til
kokeboken, og den er **alt eller ingenting**: den går som ÉN operasjon på
serveren, `recipe_chapter_dissolve(kapittel, ts, org)`, som i én transaksjon
låser kapittelet og oppskriftene, sjekker retten til å slette kapittelet,
retten til å legge oppskrifter rett i kokeboken og flytteretten på hver
oppskrift mot databasens faktiske tilstand — og så flytter alle og sletter
kapittelet. Mangler én rettighet, også om den forsvant et øyeblikk før, endres
ingenting. Klienten endrer heller ingenting før svaret er der; svaret er de nye
posisjonene, og visningen blir nøyaktig det databasen gjorde. Et nei gir en
melding om at ingenting ble endret.

Menyraden vises bare når klienten ser at alt går (`canDissolveRecipeChapter`) —
det er UX, ikke sikkerhet. Et kapittel som er delt direkte med en eier uten
tilgang til kokeboken (det står i «Delt med meg»), kan derfor slettes, men ikke
løses opp.

Sletter man et kapittel, går oppskriftene i det med i søppelkassen som én enhet
(og kommer tilbake med det). Skal oppskriftene beholdes, er det «Løs opp
kapittelet» som gjelder.

## Datamodellen — de samme tabellene som notatene

Oppskriftene bor i notattabellene, med `kind = 'recipe'`:

| Oppskrift | Tabell | Klient (`state`) |
|---|---|---|
| Kokebok | `note_projects` | `state.noteProjects` (`kind: 'recipe'`) |
| Kapittel | `note_folders` | `p.folders` |
| Oppskrift | `notes` (+ `recipe jsonb`) | `state.notes` |

Det er hele grepet: deling, roller, låser, invitasjoner, gravsteiner, «Delt med
meg», kontosletting og rad-synken gjelder uendret, og rettighetsmodellen finnes
fortsatt ett sted. `kind` er en egenskap ved hele treet — kokebokens verdi er
fasit, kapitler og oppskrifter arver den, den kan ikke endres etterpå, og
databasen avviser en flytting mellom en bokhylle og en kokebok
(`note_child_kind`/`note_kind_consistent` i `supabase/users-and-sharing.sql`).

I klienten skiller `isRecipeObj()` de to sortene. Notatsidens oppslag
(`noteProjects()`, `allNotes()`) ser bare notater, oppskriftssidens
(`recipeBooks()`, `allRecipes()`) bare oppskrifter — de to fanene kan aldri vise
hverandres innhold.

### Oppskriftsdokumentet

`notes.recipe` er ETT strukturert dokument. Formen eies av `recipe-core.js`;
databasen lagrer den som jsonb og tolker den ikke.

```
doc  = { v: 1, desc: '', serv: number|null, ing: Sec, step: Sec }
Sec  = { items: Line[], subs: Sub[] }
Sub  = { id, name, items: Line[] }
Line = ingrediens: { id, q, q2, f, qs, u, t }
       steg:       { id, t }
```

- `serv` er antall porsjoner oppskriften er skrevet for (grunnlaget).
- En ingrediens er strukturert: mengden er et tall (`q`, og `q2` for et spenn som
  «2–3»), atskilt fra enheten (`u`) og navnet (`t`). `f` sier at mengden ble
  skrevet som brøk. En mengde som ikke er et tall («en klype») ligger i `qs` og
  skaleres aldri.
- Dokumentet rir på innholdsregisteret (`ts`/`org`) sammen med tittelen. To
  samtidige redigeringer av den SAMME oppskriften flettes linje for linje — se
  «Samtidige endringer». Oppskrifter har ingen sanntids samskriving slik
  notatene har, men de har den samme historikken.
- `sanitizeRecipe()` normaliserer alt som kommer inn (synk, offentlig svar) og
  er deterministisk: to kjøringer på samme dokument gir byte-likt svar.

### «Øvrige ingredienser» / «Øvrige steg»

«Øvrige» er **avledet, ikke lagret**. `items` er linjene som ikke står i noen
underinndeling. Overskriften er dempet (grå) bare i redigeringen; ellers står
den som de andre underinndelingenes.

1. Uten underinndelinger vises linjene rett under hovedoverskriften, og en ny
   linje havner der.
2. Den første underinndelingen gjør de eksisterende linjene til «Øvrige», som
   vises sist.
3. En ny linje på hovednivå havner i «Øvrige» så lenge det finnes
   underinndelinger.
4. «Øvrige» kan ikke slettes eller løses opp for hånd — den finnes ikke som
   objekt — og forsvinner av seg selv når den er tom.
5. Er «Øvrige» det eneste som er igjen, er siste ekte underinndeling borte, og
   linjene vises på hovednivå igjen.

Rekkefølgen bevares: å løse opp en underinndeling legger linjene først i
`items`, nøyaktig der de stod i lesestrømmen.

## Samtidige endringer

To personer (eller to enheter) som redigerer den samme oppskriften, skal ikke
kunne ta hverandres arbeid. Det sikres i tre lag:

**1. Flettingen** (`mergeRecipe(base, a, b)` i `recipe-core.js` — delt kode, så
alt som fletter oppskrifter bruker den samme regelen). Appens synk fletter oppskriften TRE-VEIS mot
serverversjonen den sist flettet mot (`mergeRecipeContent` i `reconcile`):

- Linjene og underinndelingene har egne id-er og flettes hver for seg, og hver
  ingredienslinje FELT FOR FELT: mengden med enheten (ett felt, så «3 dl» mot
  «2 l» aldri blir «3 l») og navnet. To
  endringer i ulike linjer — eller ulike felt i samme linje — overlever begge.
- Endret begge det SAMME feltet til hver sin verdi, står den nyeste versjonen
  av linjen, og den andre står som en egen linje rett under. Brukeren ser begge
  og sletter den som skal bort. Id-en er avledet av innholdet, så alle enheter
  lager den samme linjen, og en fletting lager den aldri på nytt.
- En endring vinner over en sletting: en linje som er slettet på den ene siden
  og endret på den andre, blir stående. En underinndeling som er slettet på den
  ene siden, blir stående hvis den andre har gitt den nytt navn eller lagt en
  linje i den — men bare med det som er nytt.
- Beskrivelsen begge skrev om, blir begge tekstene etter hverandre.
- Den som stokket om en liste, bestemmer rekkefølgen; nye linjer settes inn
  etter naboen de hadde.
- Tittelen, porsjonstallet og navnet på en underinndeling er én verdi: der
  vinner den nyeste, og den tapende versjonen legges i historikken. Kutter
  grensene noe av det flettede (to lange beskrivelser, for mange linjer),
  legges begge versjonene der. Versjonen legges FØR resultatet tas i bruk i
  enhetens varige kø av historikkbilder (`keepLosingRecipes`, den samme køen som
  notatenes strandede utkast), og slippes først når serveren har bekreftet den.
  Sier enhetens lagring nei, venter synk-runden.
- Er resultatet noe ingen av sidene hadde, stemples raden nyere enn begge.
- Utgangspunktet (basen) er den siste versjonen enheten VET at serveren tok imot.
  Svarer serveren på en skriving med vårt eget stempel, byttes raden inn i den
  lagrede basen med en gang (`ackRecipeWrite`). Går svaret tapt, avgjør neste
  pull: raden huskes på enheten før den sendes (`state._sent`), og serverens rad
  bærer stemplene til versjonene den bygger på (`recipe_seen`). Det en annen
  enhet slettet eller rettet i mellomtiden, kommer derfor ikke tilbake — heller
  ikke etter en omstart — og det vi skrev mens skrivingen var underveis, ser ikke
  ut som en konflikt med oss selv. Unntaket er en eldre app som har skrevet
  blindt etter oss: da begynner rekken på nytt, og en linje kan heller komme
  tilbake enn å bli borte.
- La begge inn en linje på samme sted, står begge; rekkefølgen mellom dem er lik
  på alle enheter, men vilkårlig.

**2. Ingen blind overskriving** (`recipe_base` i `notes_before_update`). Klienten
sender stempelet (`ts:org`) til serverversjonen den flettet mot. Har noen andre
rukket å lagre imellom, beholdes raden som den er — som når LWW-vakten avviser en
eldre skriving — og neste runde fletter mot den nye versjonen. Argumentet lagres
aldri (`notes_recipe_base_transient_chk`). Uten argument — en eldre app — gjelder
LWW som før.

**3. Historikken.** Skriver en ANNEN enhet eller klient (`org`) over en
oppskrift, legger databasen den forrige versjonen i historikken
(`notes_recipe_keep`). Det er sikkerhetsnettet for alt flettingen ikke dekker: en
eldre app, en KI-assistent, en sletting man angrer på.

## Historikk

Oppskriftene bruker notatenes historikk (`note_versions`, de samme RPC-ene, den
samme uttynningen og den samme modalen — [notater-plan.md](notater-plan.md),
«Historikk»). Et bilde er oppskriftsdokumentet og tittelen. Bildene tas når
redigeringen begynner og slutter, når historikken åpnes, når en annen enhet
skriver over oppskriften (serveren) og når denne enhetens versjon taper i en
fletting. «Historikk» står i oppskriftens meny for alle som kan lese den; en
åpen rad viser versjonen i lesevisningen (uten sammenligningsbryteren, som er
bygget for notatenes blokker). «Gjenopprett» krever skriverett, legger
tilstanden slik den er nå i historikken først, skriver versjonen inn som en
vanlig redigering og kan angres fra toasten.

## Porsjonsskaleringen

Faktoren er `valgt / grunnlag`. Den brukes **bare i visningen**
(`formatAmount`) — de lagrede mengdene endres aldri, og valget huskes bare i den
åpne fanen. Tall i desimalform vises som desimaltall med språkets desimaltegn;
mengder skrevet som brøk vises som brøk (½, ⅓, ¼ …) når resultatet ligger nær
en, ellers som desimaltall. Ingredienser uten tall står urørt. Porsjonsvelgeren
finnes bare når oppskriften har et grunnlag. En mengde som finnes, vises aldri
som «0»: blir den så liten, vises de første gjeldende sifrene («0,0025 g»).

## Flatene

- **Fanen:** hovedbryteren er Lister | Notater | Oppskrifter. Brødsmulen viser
  kokebok › kapittel og åpner kokebokmenyen; den grønne ＋ lager en oppskrift
  der man står. Oppskriftene vises som notatkortene: tittel og utdrag
  (beskrivelsen, ellers ingrediensene), uten porsjonene.
- **Kokebokmenyen** ER navigasjonsmodalen for oppskrifter: en kokebok er et
  områdekort (kan foldes sammen), et kapittel en mappekategori og en oppskrift
  en mappe. De frie oppskriftene står mellom kapitlene, som ukategoriserte
  mapper. Grønn ＋ nederst i kortet lager en oppskrift rett i boken, gul ＋ et
  kapittel, og ＋ i kapittelet en oppskrift der. ＋-knappene bærer ikonet for
  det de lager, som alle grønne og gule ＋-knapper i appen.
- **Søppelkassene** er utsnitt av den samme kassen. Foten på flaten viser alle
  tre nivåene. I kokebokmenyen er det én kasse per nivå, som i
  navigasjonsmodalen: bøkene i foten, kapitlene og oppskriftene i kokeboken de
  ble slettet fra (`recipeTrashIn`) — bygget alltid, skjult når den er tom.
- **Oppskriftsflaten** er notat-editorens fullskjermsbilde. Den åpner i
  **lesemodus**: beskrivelse, porsjonsvelger, ingredienser som punktliste og
  fremgangsmåten nummerert på nytt i hver underinndeling — uten
  redigeringskontroller. «Rediger» i verktøylinjen (bare med skriverett) bytter
  til redigeringsmodus; tilbake/Escape går først ut av redigeringen, så ut av
  flaten.

### Redigeringsmodusen

- Tittel, beskrivelse og antall porsjoner står øverst.
- Ingredienser har tre felt: mengde, enhet og navn. Skrives «2 dl melk» i
  navnefeltet mens de to andre er tomme, deles det opp. Enhet og navn gir ikke
  stor forbokstav på mobiltastaturet (`autocapitalize="none"`).
- Grønn ＋ under en seksjon lager en linje på hovednivå (regel 1/3 over), grønn
  ＋ i en underinndeling en linje der, og gul ＋ en ny underinndeling.
- Enter lager neste linje; Backspace i en tom linje fjerner den.
- En TOM linje forsvinner når fokus forlater den (klikk et annet sted, eller
  Enter i den), som en ny rad i en liste (`nameNewRow`): den står der for å ta
  imot neste linje (`dropEmptyRecipeLine`, `isEmptyLine`). Et trykk som pågår
  får fullføre før linjen fjernes, så knappen under fingeren ikke byttes ut.
- En underinndeling er en OVERSKRIFT på egen linje over et kort med linjene,
  som en kategori i en liste. Overskriften er håndtaket; menyknappen til høyre
  (objektmenyen) gir «Endre navn», «Flytt» (opp/ned), «Løs opp» (linjene blir)
  og «Slett» (med angre).
- Hver linje har en menyknapp i stedet for et slett-kryss: «Flytt» (opp/ned)
  og «Slett». Flyttingen er for den som ikke kan bruke dra-og-slipp
  (`stepRecipePart` → `stepLine`/`stepSub` i `recipe-core.js`): en linje i
  kanten av sin liste går over i nabolista, så hver plass i seksjonen nås.
- Søppelkassen i foten (`#recipe-edit-trash`, den vanlige `.drop-dock`-kassen)
  vises bare mens noe dras, og et slipp der sletter med én gang, uten
  bekreftelse og uten noe å hente tilbake fra en kasse — det menyens «Slett»
  gjør. Den tar først imot når pekeren har vært utenfor den
  (`recipeTrashWatch`): den folder seg ut nederst, og en linje som løftes der
  skal ikke slettes av at fingeren allerede står på den.
- Alt lagres fortløpende (debounce 400 ms, og alltid ved lukking/`pagehide`).

## Dra-og-slipp

Tre dnd-kit-board gjennom Smett, med den delte limkoden
([drag-and-drop.md](drag-and-drop.md)):

| Scope | Hva | Regel |
|---|---|---|
| `recipesScope` | oppskriftskortene på flaten | omrokkering |
| `recipesNavScope` | kokebøkene (kort) + kapitlene og oppskriftene (rader) | kapittel bare i en kokebok; oppskrift i et kapittel eller rett i en kokebok |
| `recipeEditScope` | linjene og underinndelingene i redigeringen | ingrediens bare blant ingrediensene, steg bare blant stegene, underinndeling bare innen sin seksjon; kassen i foten sletter direkte |

Hva som kan slippes hvor, er typestyrt (`itemType`/`containerAccept`), så et
ulovlig slipp aldri får et mål. En flytting til en kokebok man ikke kan legge
noe i, eller til den virtuelle «Delt med meg»-boken, avvises med en melding.
Et kapittel som flyttes til en annen kokebok tar oppskriftene sine med.

**Kokebokmenyen har ingen egen dra-kode.** Den kjøres av nav-modalens
maskineri: de samme board-ene (`buildNavBoards`), den samme løft-, kollaps- og
ankerkoden, den samme plasseringspolitikken og de samme kassene. En kokebok
dras som et område, et kapittel som en mappekategori og en oppskrift som en
mappe. Det som er eget, er hva et slipp BETYR (`recipesNavCommitBook` og
`recipesNavCommitRow`: posisjon, ekte flytting og avvisning).
Kassen for kapitler og oppskrifter følger boken raden svever over, men bare en
bok raden også kunne landet i (`recipesNavScope.refusesRow`).

**I redigeringen er draget låst til den loddrette aksen** (`strictAxis`): en
linje dras bare opp og ned, og står i ro sidelengs. Håndtaket er nesten like
høyt som feltene og midtstilt på linjen; en underinndeling dras i overskriften. Arket er en `.dnd-surface`, så det som
dras er halvgjennomsiktig i kortform og hullet det kom fra er malt, som på alle
andre dra-flater. Draget svarer bare i sin egen seksjon
(`recipeEditDragBegin`): en linje åpner den tomme hovedsonen i SIN seksjon
(`.is-drag-lines`), aldri i den andre, som uansett ikke tar imot. En løftet
underinndeling foldes sammen til overskriften sin sammen med søsknene i samme
seksjon (`.is-drag-subs`), slik kategorier gjør, og blir liggende under
fingeren; etter slippet foldes alt ut igjen.

## Deling med medlemmer

Kokebøker, kapitler og oppskrifter deles i den vanlige delingsmodalen, med de
samme rollene (eier/medlem), låsene og arven nedover som notatene. Modalen
bruker kokebokordene («Medlemmer av kokeboken», «Har tilgang via kapittelet»).
Se [rettigheter-og-deling.md](rettigheter-og-deling.md) del 14.

## Hele biblioteket

I stedet for å dele én og én kokebok kan man dele **alle kokebøkene man har
laget — også dem man lager senere** — med én person. Knappen «Del alle» står i
kokebokmenyens hode og åpner delingsmodalen med et eget innhold: innledning,
e-postfelt og et valg mellom to former.

| Form | `mutual` | Hva mottakeren får |
|---|---|---|
| **Kan redigere** | `false` | MEDLEM av alle eierens kokebøker: lese, redigere og slette oppskrifter og kapitler så lenge kokeboken er åpen. Eieren kan låse en kokebok for å gjøre den lesbar bare. |
| **Felles bibliotek** | `true` | Begge blir EIERE av alle hverandres kokebøker, i begge retninger — også nye. Hver kan da gjøre alt med alt, som med sine egne. |

**«Biblioteket mitt» er kokebøkene jeg har LAGET** (`note_projects.owner_id`,
som arves ved kontosletting). Det er ikke det samme som kokebøkene jeg er eier
av: får jeg et felles bibliotek med B, og deler mitt med C, får C mine
kokebøker — ikke Bs. Delingen går ikke i ring, og en avslutning vet nøyaktig
hva den skal ta tilbake. Bokhyllene på notatsiden følger aldri med. Og bare
kokebøker jeg FORTSATT er eier av: har jeg gått ut av en kokebok jeg laget,
eller er blitt kastet ut av en medeier, står jeg fortsatt som oppretter — men
biblioteket mitt gir den aldri videre til noen.

**Delingen er en oppskrift på roller, ikke en rolle.** En rad i
`recipe_library_shares` gir ingen tilgang selv; serveren gir en vanlig
bokrolle i `memberships` for hver kokebok, og alt etterpå er den vanlige
modellen: capabilities, låser, sletting, medlemslisten i delingsmodalen,
«Forlat» på én enkelt kokebok og «Delt med meg».

**Bibliotekets rolle og den individuelle.** En kokebokrad bærer to ting: den
INDIVIDUELLE rollen (den personen har fått på vanlig måte — laget kokeboken,
godtatt en invitasjon) og det biblioteket gir. Så lenge biblioteket er aktivt,
gjelder den HØYESTE av dem. Raden merkes med `library_share_id` bare når
biblioteket gir mer enn den individuelle rollen, og `library_base_role` er da
den individuelle rollen (tom = ingen; raden finnes bare på grunn av
biblioteket).

| Før biblioteket | Biblioteket gir | Mens det er aktivt | Etter «Avslutt» |
|---|---|---|---|
| ingen rolle | medlem / eier | medlem / eier (merket) | ingen rolle |
| medlem | medlem | medlem (umerket) | medlem |
| medlem | eier (felles) | eier (merket, individuelt medlem) | medlem |
| eier | hva som helst | eier (umerket) | eier |

- **Godtar** personen en vanlig invitasjon til den samme kokeboken mens
  biblioteket er aktivt, blir den individuelle rollen det invitasjonen gir —
  dekker den det biblioteket gir, er raden ikke lenger merket; gir biblioteket
  fortsatt mer (eier over en godtatt medlemsinvitasjon), husker raden det nye
  individuelle nivået.
- **Roller lenger ned** i kokeboken — på et kapittel eller en oppskrift — røres
  aldri av biblioteket: de står mens biblioteket er aktivt, og etter. Det
  gjelder også en slik rolle som nedgraderes fra eier til medlem: vanligvis
  ryddes en nedgradert rolle bort når personen har tilgang ovenfra, men
  tilgang fra et bibliotek er midlertidig, så bare en INDIVIDUELL kokebokrolle
  (`note_project_individual_member`) gjør den overflødig.
- **Et eierskap et felles bibliotek garanterer, kan ikke nedgraderes**
  enkeltvis i medlemslisten (`set_member_role` avviser, og `get_members`
  tilbyr det ikke) — avgjort ut fra den faktiske bibliotekretten
  (`recipe_library_owner_held`), ikke bare merket: også en individuell eier i
  et felles bibliotek (umerket rad) er beskyttet. Det tas bort ved å avslutte
  biblioteket; etterpå kan en individuell eierrolle nedgraderes som vanlig.
- **Et uttrykkelig «kast ut»** av én kokebok er noe annet enn å avslutte
  biblioteket: det fjerner all tilgang til den kokeboken (med undertreet), og
  biblioteket står. Nye kokebøker deles fortsatt.

**Avslutning** — «Avslutt» av hvem som helst av de to, eller «Trekk tilbake» på
en ventende invitasjon — setter hver merket rad tilbake til den individuelle
rollen, eller fjerner den når det ikke fantes noen, i begge retninger når
biblioteket er felles. Ingenting annet røres: ingen kokebok eller oppskrift
slettes (heller ikke en oppskrift den andre har skrevet i min kokebok), og
roller og invitasjoner personen har fått enkeltvis, står. **Unntak:** den
SISTE eieren av en kokebok fjernes aldri — har oppretteren gått ut av
kokeboken mens biblioteket var felles, blir den andres eierskap stående som
en individuell rolle.

**Kontosletting** avslutter alle bibliotekene kontoen er med i FØR noe slettes
eller arves (`recipe_library_end_account`, steg 0 i `delete_account`). Det den
slettede delte med andre, tas tilbake som ved «Avslutt» — så ingen beholder
tilgang gjennom et bibliotek som ikke finnes lenger, heller ikke til en kokebok
partneren arver. Et FELLES bibliotek gjorde den andre til eier av den slettedes
kokebøker: den andre beholder dem, som enhver medeier gjør, og eierskapet blir
individuelt. Partnerne og arvingene leses før låsene tas og leses på nytt etterpå;
en part som er blitt aktuell imens (en aksept som committet mens slettingen
ventet), låses bare hvis låsen er ledig med en gang, ellers avbrytes slettingen
med en feil som kan prøves igjen — aldri en ventende lås utenfor rekkefølgen.

- **Nye kokebøker** deles i det de lages (`note_projects_recipe_library`), og
  det samme når en kokebok får en ny oppretter ved kontosletting.
- **Vanlig deling → felles** mellom de samme to løses inn i ett bibliotek ved
  aksept. Et felles bibliotek kan ikke «nedgraderes» med en ny vanlig
  invitasjon; den avvises.
- **Merkene kan ikke viskes ut** av mottakeren: `memberships_before_update`
  avviser en endring av `library_share_id` eller `library_base_role` utenom de
  privilegerte veiene. Ellers kunne hen beholdt tilgangen etter avslutningen.
- **Invitasjonen** venter på svar, som de vanlige: i mottakerens innboks
  (innstillingsmenyen) og øverst i bibliotekmodalen, med Godta/Avslå begge steder.
  Avsenderen ser bare adressen til den har godtatt — en invitasjon røper aldri
  om en adresse har en Huskis-konto. Det sendes ingen e-post om den.
- **Samtykke til nøyaktig det mottakeren så.** «Godta» åpner først en
  forklaring av formen — for felles: begge blir eiere av alle hverandres
  kokebøker, også dem som lages senere, og kan slette oppskrifter og hele
  kokebøker. Det finnes én ventende invitasjon per adresse; sendes den på nytt
  med en ANNEN form, trekkes den gamle tilbake og den nye får ny id. Aksepten
  sender med formen mottakeren bekreftet (`p_mutual`), og serveren avviser
  hvis den ikke lenger stemmer. Klienten viser da «Invitasjonen er endret …» og
  henter listen på nytt; beskjeden om at det lyktes, kommer først etter
  serverens ja.
- **Samtidighet — én fast låserekkefølge:** (1) de rådgivende
  bibliotekslåsene (`recipe_library_lock_all`, én per berørt bruker, sortert),
  (2) radene i `recipe_library_shares`, (3) eierlåsene på kokebøkene
  (`owner_set_lock_all`, sortert), (4) radene i `share_invites` og
  `memberships`. Eierlåsen er den ene som alle rolleveier deler
  ([rettigheter-og-deling.md](rettigheter-og-deling.md)): «Forlat», «kast
  ut», nedgradering og aksept av en invitasjon tar den ved inngangen
  (`owner_gate`), og bibliotekets tildeling, avslutning og kontosletting tar
  den på alle kokebøkene de kan røre — også dem der tildelingen ikke endrer
  noen rad fordi mottakeren alt er eier. En aksept som løser inn en
  tidligere deling, tar eierlåsene også på kokebøkene med rader den gamle
  delingen merket, før den merker dem om. Alt som avgjør noe ut fra roller
  (myndighet, eiertelling, `recipe_library_owner_held`, hvilke kokebøker
  biblioteket gjelder) leses ETTER låsen. Derfor kan en nedgradering aldri
  snike seg forbi et felles bibliotek som godtas i samme øyeblikk, en
  avslutning og et «Forlat» på den samme raden aldri låse hverandre fast, og
  en kokebok aldri stå uten eier. RPC-ene leser delingen ulåst bare for å vite
  hvilke låser som skal tas, og leser den så på nytt — låst — og sjekker
  status, mottaker og form på nytt. Kontoslettingen tar eierlåsene på alle
  områder og bokhyller kontoen eier eller har opprettet før én medlemsrad
  røres, så en eierskapsaksept som kommer imens, venter — og finner
  invitasjonen borte — i stedet for å bli en ny arving etter at slettingen har
  valgt hva som overlever. Det samme fra mottakersiden: en aksept av en
  invitasjon til et område eller en bokhylle tar først mottakerens egen
  brukerlås (bibliotekslåsen), som kontoslettingen tar før den velger
  eierlåsene sine — så kontoen kan ikke få en ny eierrad etter at slettingen
  har bestemt hva den skal låse. Bevist med ekte tilkoblinger, også midt i en
  operasjon, i `supabase/tests/test-recipe-library-race.sh`.

**Databasen** (`supabase/users-and-sharing.sql`, seksjon 9h): tabellen har RLS
uten policy og uten grant. Klienten når den bare gjennom
`recipe_library_invite(e-post, felles)`, `recipe_library_accept(id, felles)`,
`recipe_library_decline/_end(id)`
og `get_my_doc().library_shares` — ventende og godtatte, begge retninger, med
`dir` (`out`/`in`), `status`, `mutual`, `email` og `name`.

## Offentlig lenke

**Offentlige lenker gir utelukkende lesetilgang.** En eier (den som kan styre
medlemmene) kan lage én lenke per kokebok, kapittel eller oppskrift fra
delingsmodalen: `https://huskis.no/oppskrift.html#<nøkkel>`.

**Databasen** (`supabase/users-and-sharing.sql`, seksjon 9f):

- `recipe_links` har RLS uten policy og uten grant — ingen klient når tabellen
  direkte.
- `recipe_link_get/_create/_revoke(p_type, p_id)` krever `can_manage_members`
  og at objektet er en oppskrift. Nøkkelen er 192 tilfeldige bit laget av
  serveren (`gen_random_bytes`), base64url.
- `recipe_public_get(p_token)` er den ENE funksjonen `anon` kan kalle. Den
  returnerer bare navn, titler og oppskriftsdokumenter for det som er delt —
  ingen id-er, ingen personer, ingen pekere oppover i treet. Ukjent, avslått og
  død lenke gir det samme svaret (`null`).

**Livssyklusen** følger objektet, ikke en kopi:

- Lenken viser alltid innholdet slik det er nå.
- Den slutter å virke når den slås av (en ny lenke får en ny nøkkel), når
  objektet ligger i søppelkassen eller arkivet, når det slettes for godt
  (kaskade), og når den som laget den ikke lenger kan styre medlemmene på
  objektet.
- Det siste er VARIG: triggerne på `memberships` (rollen endres eller fjernes)
  og på `note_folders`/`notes` (objektet flyttes) sletter med en gang hver
  lenke hvis oppretter ikke lenger er eier av objektet. Får hen eierskapet
  tilbake, eller flyttes objektet tilbake, er den gamle lenken fortsatt død; en
  ny lenke får en ny nøkkel. Sjekken i `recipe_link_get`/`recipe_public_get`
  står i tillegg.
- Det gjelder også under samtidighet. Alt som kan skape eller drepe en lenke i
  en kokebok — `recipe_link_create` og de tre triggerne — tar den samme
  rådgivende låsen per kokebok (`recipe_links_lock`) FØR det leser
  rettighetene. En opprettelse og en degradering eller flytting som skjer
  samtidig, ser derfor alltid hverandre: enten avvises opprettelsen, eller
  triggeren rydder lenken etter den. Forutsetter READ COMMITTED, som er
  Supabase/PostgREST sin standard.
- En oppskrift som flyttes ut av en delt kokebok/et delt kapittel, følger ikke
  lenken. En som flyttes inn, gjør det.

**Den offentlige siden** (`oppskrift.html` + `recipe-public.js`):

- Nøkkelen står i fragmentet, som aldri sendes til serveren.
- Klienten er laget uten økt (`persistSession: false`), så en innlogget
  Huskis-bruker tar ikke med seg sine rettigheter dit.
- Svaret valideres ved grensen (`sanitizeRecipe`) og tegnes med den samme
  lesevisningen som appen (`renderReader`), porsjonsvelgeren med: leseren
  kan skalere porsjonene lokalt, og valget lagres aldri.
- Toppmenyen er appens glass (gjennomskinnelig, blur) og står fast. Huskis-merket
  står i midten og lenker til appens forside på samme domene (`./`, altså
  huskis.no — siden ligger der, se lenken over). Relativt med vilje: webkoden
  har ingen utgående lenker (`tests/capacitor-android.test.js`, «Eksterne
  lenker»), og det samme gjelder «Meld deg inn nå»;
  Tilbake står til venstre, bare inne i en oppskrift åpnet fra innholdslisten.
- En kokebok eller et kapittel viser en innholdsliste — oppskriftene rett i
  boken først, uten overskrift, så kapitlene (overskriften uten skillelinje,
  med like mye luft over som under); en oppskrift åpnes som
  eget historikksteg, så tilbakeknappen fungerer. Innholdet hentes på nytt når
  fanen blir synlig igjen; den åpne oppskriften finnes igjen på tittelen, og er
  tittelen ikke entydig (svaret har ingen id-er), vises innholdslisten i stedet.
- Den som ikke er logget inn i Huskis i nettleseren, får en invitasjon i en
  fast stripe nederst (samme glass). Siden spør bare om appens øktnøkkel
  FINNES (`sb-<prosjekt>-auth-token`), aldri om innholdet. × lukker den for godt
  i den nettleseren (`hk-pub-invite-closed` i localStorage).
  Teksten står midtstilt i to linjer, som bare brytes når skjermen er for
  smal, og «Meld deg inn nå» står midtstilt under; × står i hjørnet.
- Byttes fragmentet mens en henting pågår, hentes den nye nøkkelen, og svaret
  for den gamle kastes.
- I testmodus (`?mock=1`) og i en preview-deploy peker lenken på adressen
  appen kjører på — mock-databasen finnes bare der, og en preview skal vise
  sin egen kode; i produksjon peker den på det kanoniske domenet
  (`recipePublicUrl`).
- Samme innholdssikkerhetspolicy som appen, ingen inline-kode, og
  `noindex` ([sikkerhetsheadere.md](sikkerhetsheadere.md)).

**Merket.** Alle med tilgang ser at en kokebok, et kapittel eller en oppskrift er
offentlig, også medlemmer som ikke styrer lenken: en klode (`.public-badge`)
foran delt-merket på kort og rader, og ved tittelen i oppskriftsvisningen.
Serveren avgjør (`public` i `get_my_doc`, samme vilkår som `recipe_public_get`):
en lenke på objektet selv eller på noe over det — også når leseren ikke har
tilgang til det som ligger over. Hvor lenken henger og nøkkelen, sies aldri.

## Søk

Kokebøker, kapitler og oppskrifter er med i det globale søket, med scopen
«Oppskrifter». Oppskriftens tekst (beskrivelse, ingredienser og steg) gir
tekst-treff etter navnetreffene, som notatenes. Se
[sok-og-navigering.md](sok-og-navigering.md).

## Filene

| Fil | Innhold |
|---|---|
| `recipe-core.js` | dokumentet, mengder, skalering, underinndelinger, flettingen (`mergeRecipe`), `renderReader` — ingen DOM-tilstand; brukes av appen, den offentlige siden og node-testene |
| `app.js`, seksjonen OPPSKRIFTER | fanen, kokebokmenyen, oppskriftsflaten, redigeringen, dra-og-slipp |
| `oppskrift.html`, `recipe-public.js` | den offentlige lesevisningen |
| `app.js`, del-modalen (`openLibraryShare`) | delingen av hele biblioteket, og bibliotekinvitasjonene i innboksen |
| `supabase/users-and-sharing.sql` | `kind`, `recipe`, `recipe_links`, `recipe_library_shares` og RPC-ene |

## Tester

- `tests/recipe-core.test.js` — dokumentet, mengdetolking, skalering, «Øvrige»
  og flettingen, mot en fasit skrevet for hånd (node).
- `tests/recipe-concurrent.test.js` — to personer redigerer samtidig, med og
  uten nett, i ulike linjer og i samme linje; en utdatert og en blind skriving;
  historikken med gjenoppretting og angre (nettleser).
- `tests/recipes.test.js` — fanen, kokebokmenyen, dra-og-slipp (også blokkerte
  slipp), oppløsning, lesevisning, redigering, søk, deling med arv og den
  offentlige lenken (nettleser, desktop + mobil).
- `supabase/tests/test-recipes.sql` — `kind`-vaktene og lenkene: hvem som kan
  lage dem, hva anon får se, og når de dør; at «Løs opp kapittelet» er alt
  eller ingenting; og `recipe_base` og historikken ved overskriving.
- `supabase/tests/test-recipe-race.sh` — det én økt ikke kan bevise, med to
  ekte tilkoblinger: en lenke som skulle vært død, overlever aldri et kappløp
  med en degradering eller flytting (i begge rekkefølger), og en oppløsning
  mot en samtidig låsing blir enten helt gjort eller ikke gjort i det hele
  tatt.
- `tests/recipe-library.test.js` — «Del alle», felles og vanlig deling, innboksen,
  forklaringen før «Godta», en invitasjon som endres mens mottakeren svarer, en
  ny kokebok hos den andre, og avslutning begge veier (nettleser, desktop +
  mobil).
- `supabase/tests/test-recipe-library.sql` — hele biblioteket: hvem som ser
  invitasjonen, rollene den gir (og ikke gir), nye kokebøker, merket som ikke
  kan viskes ut, avslutning, siste eier, innløsning til felles, kontosletting,
  samtykke til nøyaktig formen som ble vist, og samspillet mellom bibliotekets
  rolle og den individuelle (tabellen over).
- `supabase/tests/test-recipe-library-race.sh` — med to ekte tilkoblinger, i
  begge rekkefølger, og med begge utfallene sjekket (ingen feil svelges): en
  kokebok som lages mot en aksept eller en avslutning, en oppgradering til
  felles mot en avslutning av den gamle delingen, oppretteren kastet ut mot en
  aksept, en invitasjon som endres mot en aksept, avslutning mot «Forlat»,
  «kast ut» eller nedtrapping av den siste andre eieren (også to vanlige eiere
  som går samtidig), aksept mot kontosletting, en felles aksept mot
  nedgradering av en som alt er individuell medeier, «Forlat» mot avslutning
  på den samme raden, en eierskapsaksept mot kontosletting (fra begge sider),
  og en oppgradering til felles mot «kast ut» og «Forlat» på en rad den gamle
  delingen merket. I tillegg holdes
  eierlåsen av en tredje tilkobling midt i hver inngang (kast ut, nedgrader,
  godta invitasjon, forlat, avslutt, godta bibliotek, oppgrader til felles,
  slett konto) for å vise
  at operasjonen står og venter på den uten å ha låst noen rad.
