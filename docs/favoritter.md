# Favoritter

Les denne når oppgaven berører stjerneknappen, favorittvinduet, «Legg til i
favoritter» i objektmenyen og søket, tabellen `favorites`, eller når noe endrer
hvem som kan LESE et objekt (flytting, roller, kontosletting).

En favoritt er en personlig snarvei til et objekt, i brukerens egen rekkefølge.
Den er en **referanse**: raden bærer verken navn, plassering eller innhold, gir
aldri tilgang i seg selv og endrer aldri objektet (heller ikke tidspunktet det
sist ble endret). Bare brukeren selv ser den.

Ikke med, med vilje: mapper eller kategorier for favoritter, egne lister per
fane, automatisk rangering, nylig åpnet, deling av samlingen.

## Hva som kan være favoritt

| Kan | Kan ikke |
|---|---|
| område, mappe, liste | mappekategori, listekategori, listepunkt |
| bokhylle, notatbok, notat | idé, idékategori |
| kokebok, kapittel, oppskrift | virtuelle beholdere («Delt med meg», «Frie notater») |

Regelen bor tre steder som skal være like: `FAV_TYPE` i `app.js`, `can_favorite`
i databasen (den som avgjør) og `TARGETS` i `lib/tools/favorites.ts` (MCP).
Oppskriftene ligger i notattabellene, så ni objekttyper er seks måltyper.
Lesetilgang er nok; et låst eller delt objekt kan være favoritt.

## Der den vises

- **Stjerneknappen** (`#favorites-btn`) i toppkontrollene åpner vinduet
  ([`menus.md`](menus.md)).
- **Favorittvinduet** (`#favorites-modal`): én liste med de samme radene som
  søket (`objectRowParts`). Raden åpner objektet, stjernen fjerner favoritten.
  Fjerning spør ikke, men meldingen har «Angre», som setter raden tilbake på
  plassen den hadde. «Angre» er siste stopp i vinduets fokusrunde.
- **Objektmenyen**: raden rett under «Endre navn», på første nivå.
- **Søket**: en stjerne på treff av de ni typene ([`sok-og-navigering.md`](sok-og-navigering.md)).
- **Ved navnet**: en liten stjerne (`.fav-mark`, etter `.share-badge`) bare på
  det som er favoritt. Den er pynt; tilstanden står som `aria-description` på
  elementet som tar fokus.

**Filterfeltet** kommer når flere enn ti favoritter kan vises
(`FAV_FILTER_FROM`). Det søker i navn og sti med søkets normalisering og
beholder rekkefølgen. Det får ikke fokus av seg selv (mobilens tastatur skal
ikke sprette opp), og blir stående så lenge det er i bruk selv om lista krymper
til ti. Sortering er av mens lista er filtrert.

**Åpningen** går gjennom `navigateToObject(…, { shortcut: true })`: en
sammenfoldet liste foldes ut, og en bokhylle eller kokebok pekes ut uten at den
aktive plassen flyttes.

## Rekkefølgen

Én manuell rekkefølge. Nye havner sist. Rader dras (dnd-kit,
[`drag-and-drop.md`](drag-and-drop.md)) eller flyttes med `Alt` + pil. Bare den
flyttede raden får ny posisjon (midt mellom naboene); først når det ikke finnes
et tall mellom dem, telles hele rekken opp på nytt i samme orden. Favoritter som
er skjult nå, beholder derfor plassen sin.

## Livsløpet

| Hendelse | Favoritten |
|---|---|
| Objektet får nytt navn eller flyttes | følger med (navn og sti leses når raden tegnes) |
| Objektet, eller noe over det, arkiveres eller legges i søppelkassen | skjules, og er tilbake på samme plass når det hentes fram |
| Objektet slettes for godt | borte (`on delete cascade`) |
| En mappe flyttes til et område med andre eiere (`move_group`, som gir nye id-er) | følger over til den nye id-en for alle som fortsatt kan lese den |
| Brukeren mister lesetilgangen, også fordi noe HØYERE OPP endres | slås av for godt; ny tilgang senere gir den ikke tilbake |
| Kontoen slettes | borte |

**Klienten sletter aldri en favoritt fordi den ikke finner objektet.** Et
manglende mål betyr bare «vis den ikke nå».

## Databasen (`favorites`)

- Nøkkelen er `(user_id, id)`, der `id` er avledet av målet: `card:<uuid>`,
  `noteFolder:<uuid>` osv. To enheter som merker det samme uten nett, skriver
  den samme raden; en dublett kan ikke finnes. Målet står i tillegg i én av seks
  fremmednøkler, og sjekken krever at de stemmer overens.
- **To uavhengige registre:** `active` med `ts`/`org`, og `pos` med
  `pos_ts`/`pos_org`. Siste skriving vinner per register.
- **Å fjerne er `active = false`.** Klienten har ingen `DELETE`-rett. Derfor kan
  en gammel enhet ikke gjenopplive en favoritt som er fjernet, og det trengs
  ingen gravsteiner.
- RLS slipper bare til egne rader. `favorites_before_write` krever i tillegg at
  målet er lesbart og av riktig type når favoritten slås PÅ, og svarer likt for
  «finnes ikke», «ikke din» og «feil type».
- `get_my_doc()` leverer `favorites` bare der målet er lesbart nå, også de
  avslåtte (de forteller de andre enhetene at noe er fjernet). En eldre klient
  overser nøkkelen. Mangler nøkkelen (eldre server), lar klienten sine egne
  favoritter ligge og skriver ingenting.

**Tapt tilgang** håndteres av utsatte triggere på medlemskap og på flytting
(`favorites_sweep`), som kjører helt sist i transaksjonen: en rolle som byttes,
koster ingen favoritt. De skriver `active = false` med `org = 'server'`.

**Låserekkefølgen** er målraden, så `favorites_access_lock` (delt når noe slås
på, eksklusiv når det ryddes), så favorittradene. Den som alt holder en
favorittrad, venter aldri på de to andre: å slå på en rad som finnes, prøver
låsen og svarer `40001` («prøv igjen») om den er opptatt. Klienten skriver derfor
en påslagning som en upsert, som tar låsene i rekkefølge, og MCP tar målene til
favorittene den leste før den låser de samme radene. En favoritt en annen enhet
legger til imens, låses ikke: den teller med i rekkefølgen, men må den skrives
(rekken telles opp på nytt), svarer MCP «prøv igjen». Er objektet eller brukeren
slettet, har kaskaden gjort jobben, og oppryddingen tar ingen lås (unntatt når en
slettet notatbok etterlater notater: de ryddes som ellers).
Låsen er én for alle kontoer: en flytting kan ta tilgangen fra hvem som helst, og
hvem som holder på å merke noe i det, kan ikke ses utenfra. Den holdes bare fra
det siste skrittet i en transaksjon til den er ferdig (`move_group` med kopi:
under kopieringen). En ny vei til endret
lesetilgang må ende i `favorites_sweep`; `supabase/tests/test-favorites.sql` og
`test-favorites-race.sh` vokter begge deler.

## Synk og samtidighet

Favorittene går gjennom den vanlige motoren ([`accounts.md`](accounts.md)): lokal
lagring per konto, operasjonskø, treveis fletting og lagringsstatus. Alt virker
uten nett og overlever omstart.

**`favorites` er ikke i realtime, med vilje.** Supabase kan ikke håndheve RLS på
DELETE og sender primærnøkkelen til alle som lytter på tabellen, og nøkkelen er
hvem og hva. En endring på en annen enhet kommer derfor med pollet (hvert 5.
sekund, og straks appen hentes fram). `tests/db-contract.test.js` og
`smoke-test.sql` låser valget.

| To enheter samtidig | Utfall |
|---|---|
| begge legger til hvert sitt | begge er med |
| begge legger til det samme | én favoritt |
| én sorterer, én legger til eller fjerner | begge endringene gjelder |
| én fjerner, en gammel enhet kommer på nett | den blir fjernet |
| begge flytter den samme raden | siste flytting gjelder |

Avviser serveren en ny favoritt for godt (tilgangen forsvant i mellomtiden) og
objektet heller ikke finnes her, fjernes raden lokalt (`dropDeadFavorite`) i
stedet for å prøves for alltid. En forbigående feil prøves alltid igjen.

## KI-assistenter

`get_favorites` og `manage_favorites` krever den egne fullmakten `favorites`.
Ingen tilkobling har fått den automatisk; brukeren slår den på selv. Hva
assistenten ser og ikke ser, står i [`mcp.md`](mcp.md).

## Tester

`tests/favorites.test.js` (nettleser, desktop og mobil),
`supabase/tests/test-favorites.sql` og `test-favorites-race.sh` (ekte Postgres),
`supabase/functions/mcp/test/favoritter.test.ts` (MCP).
