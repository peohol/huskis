# KI-assistenter via MCP

**Autoritativt** for MCP-serveren: hvordan ChatGPT, Claude og andre
MCP-klienter kobler seg til Huskis, hva de får gjøre, og hvordan det håndheves.
Arbeidsplan og fremdrift: [`mcp-plan.md`](mcp-plan.md). Rettighetene selv:
[`rettigheter-og-deling.md`](rettigheter-og-deling.md) — MCP-serveren gir
aldri mer enn den modellen, bare mindre.

## Kort

- Én felles server på **`https://huskis.no/mcp`** (MCP Streamable HTTP,
  tilstandsløs, JSON-svar). Brukeren limer adressen inn i assistenten, logger
  inn med Huskis-kontoen og godkjenner fullmaktene. Huskis trenger ingen
  språkmodell, ingen API-nøkler og intet abonnement — assistenten er brukerens.
- Serveren er Supabase Edge Function `mcp` (`supabase/functions/mcp/`).
  `vercel.json` sender `/mcp`, `/oauth/*` og `/.well-known/oauth-*` videre dit,
  så MCP-endepunkt og autorisasjonsserver har samme origin som appen.
- Hvert verktøykall er ÉN databasetransaksjon kjørt **som brukeren**
  (`set local role authenticated` + JWT-claims, som PostgREST). RLS,
  capabilities, LWW-vaktene, gravsteinene og triggerne er den autoritative
  kontrollen; serveren har ingen egen rettighetsmodell å holde i takt.
- Alt en assistent gjør, vises under **Innstillinger → KI-assistenter → Aktivitet**, og
  kan angres der eller med verktøyet `undo_agent_action`.

## Filene

| Fil | Innhold |
|---|---|
| `index.ts`, `lib/router.ts` | ruting, CORS, feilsvar |
| `lib/oauth.ts` | autorisasjonsserveren: metadata, CIMD/DCR, authorize, token, revoke |
| `lib/mcp.ts` | JSON-RPC (`initialize`, `ping`, `tools/list`, `tools/call`), tokensjekk, takt, idempotens, bekreftelser, aktivitetslogg |
| `lib/db.ts` | tilkoblingen og `asUser()` — rollebyttet for hvert kall |
| `lib/model.ts` | lesemodellen bygget av `get_my_doc()`: objekter, foreldre, publikum, fullmaktsfilter, lenker |
| `lib/write.ts` | skrivelaget: LWW-stempling, verifisering ved tilbakelesing, angredata |
| `lib/notes.ts` | notater: Markdown ↔ dokumentmodell ↔ Yjs (`note_crdt_load/push`), historikk |
| `lib/activity.ts` | angring av en logget handling |
| `lib/appapi.ts` | `/api/undo` for appens Aktivitet-liste (brukerens Supabase-økt) |
| `lib/tools/*.ts` | verktøyene, ett skjema + én `run()` hver |
| `bygg-delt.mjs` | pakker `recipe-core.js`, `note-core.js`, `schedule-core.js` og Yjs inn som moduler i `shared/` (generert, ignorert av git) |
| `test/` | Deno-testene mot en ekte PostgreSQL med hele skjemaet |

Appens delte regler kjøres byte for byte på serveren: skalering og
sammenstilling av ingredienser, notatets dokumentmodell, tidsverdier og
fristinvarianten. En ny regel skal inn i en av de delte filene, ikke i
`supabase/functions/mcp/`.

## Innlogging (OAuth 2.1)

Serveren er sin egen autorisasjonsserver. Utsteder (`iss`) er
`public.mcp_issuer()` = `app_config.app_url` uten skråstrek
(`https://huskis.no`); ressursen er `<iss>/mcp`.

- **Metadata:** `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) og
  `/.well-known/oauth-authorization-server` (RFC 8414). 401-svar har
  `WWW-Authenticate: Bearer resource_metadata=…`.
- **Klienter:** CIMD (klient-id er en https-adresse til et metadatadokument;
  caches 24 t, brukes inntil 7 døgn gammel) og DCR (`/oauth/register`,
  takstbegrenset per adresse — IPv6 per /64-nett — og totalt). CIMD hentes av `lib/net.ts`
  (`pinnedGet`): navnet slås opp med Denos resolver, ALLE svarene må være
  offentlige adresser, og forbindelsen går til nøyaktig den adressen som ble
  sjekket (TLS mot vertsnavnet), så DNS-rebinding ikke når interne tjenester.
  Ingen omdirigeringer, 5 s, høyst 20 kB uansett hva hodene sier. Hentingen
  skjer utenfor databasetransaksjonen (oppslag → henting → lagring).
  Redirect-adresser må være https, http til egen maskin eller en app-adresse
  (eget skjema); `javascript:`, `data:`, `intent:`, `content:` o.l. avvises. CIMD-adresser må være
  https med et vanlig vertsnavn (ingen IP-er, porter eller interne navn).
  Alle klienter er offentlige (`none` + PKCE): et CIMD-dokument godtas når
  metoden er `none` eller `token_endpoint_auth_methods_supported` har `none`
  (ChatGPT foretrekker `private_key_jwt`, men følger det vi annonserer), og
  token-endepunktet avviser `client_assertion` i stedet for å overse den.
- **Flyt:** `/oauth/authorize` krever PKCE S256 og `resource`, lagrer
  forespørselen (15 min) og sender nettleseren til appen med
  `?mcp_auth=<id>`. Appen viser samtykket til den innloggede brukeren
  (`mcp_auth_request_get` → `mcp_auth_approve`/`mcp_auth_deny`), og
  redirecten tilbake har `code`, `state` og `iss` (RFC 9207). Koden lever i
  2 minutter, kan brukes én gang og krever klientens `client_id`; brukes den
  igjen, trekkes tokenene den ga. Feil før tilbakeadressen er godkjent
  (ukjent klient eller tilbakeadresse) sendes til appen med
  `?mcp_auth_error=client|redirect`, som forklarer: Supabase-funksjoner kan
  ikke servere HTML (den vises som ren tekst).
- **Tokener:** ugjennomsiktige (`hka_…` tilgang, 1 time; `hkr_…` fornyelse,
  90 døgn, roteres ved bruk med gjenbruksdeteksjon og 60 s nåde for et tapt
  svar: innenfor nåden gis et nytt par bare så lenge ingenting fra det
  forrige nye paret er brukt — ellers `invalid_grant` uten at familien
  trekkes; etter nåden trekkes familien. Første bruk av et tilgangstoken
  merkes `used_at`). Et oppgitt `client_id`
  må være klientens; mangler det ved fornyelse, godtas det (klientene er
  offentlige, og tokenet er alt bundet til tilkoblingen). Bare SHA-256 lagres. Tokenet slås opp ved HVERT kall, så frakobling
  og endrede fullmakter virker på neste kall. Tokenet er bundet til ressursen
  (`…/mcp`), og et fornyelsestoken er aldri et tilgangstoken eller omvendt.
  Det er ikke et Supabase-JWT og gir aldri tilgang til PostgREST eller andre
  funksjoner.
- **Kjente klienter:** Claude (`https://claude.ai/api/mcp/auth_callback`) og
  ChatGPT (CIMD `https://chatgpt.com/oauth/client.json`, tilbake til
  `https://chatgpt.com/connector_platform_oauth_redirect`, krever
  `authorization_response_iss_parameter_supported`; legges til som plugin
  på chatgpt.com/plugins). Andre klienter fungerer
  via CIMD eller DCR.

## Fullmakter og avgrensning

En tilkobling (`mcp_grants`) har fullmakter og en avgrensning, valgt på
samtykket og endret under Innstillinger → KI-assistenter:

| Fullmakt | Gir |
|---|---|
| `read` | lese, søke, oversikt (alltid med) |
| `create` | lage nytt innhold |
| `edit` | endre, flytte, sortere, krysse av |
| `delete` | legge i søppelkassen og gjenopprette |
| `shared` | se og røre innhold andre eier eller som er delt med andre |
| `reminders` | lese og sette brukerens personlige påminnelser, og angre egne påminnelsesendringer |
| `favorites` | lese, legge til, fjerne og sortere brukerens personlige favoritter, og angre egne favorittendringer |

En ny fullmakt gis aldri til tilkoblinger som finnes fra før: `perms` er det
brukeren har godkjent, og endres bare av brukeren.

Avgrensningen er «hele Huskis» eller en liste av områder, mapper, bokhyller,
notatbøker, kokebøker, kapitler og/eller idéene. `mcp_scope_clean` avviser alt
som ikke er en liste av egne, levende beholdere. Utenfor avgrensningen er
innholdet usynlig — i oversikt, søk, oppslag, søppelkasse, aktivitet og
feilmeldinger (svaret er det samme som for en id som ikke finnes). Flytting ut
av avgrensningen avvises.

Filteret ligger i `lib/model.ts` og gjelder FØR rettighetene i databasen, som
fortsatt avgjør alt annet (låste områder, roller, tapt medlemskap).

## Verktøyene

| Verktøy | Gjør |
|---|---|
| `get_overview` | hierarkiet med antall, standardplasseringer og tidssone |
| `search` | fritekstsøk med appens normalisering, filtrert av fullmaktene |
| `get_content` | ett objekt: liste med punkter og kategorier, notat som Markdown og overskrifter, oppskrift strukturert, beholder med innhold |
| `get_upcoming_events` | frister og starttider fremover |
| `get_trash` | søppelkassen med når hvert objekt tømmes |
| `get_note_history` | notatets lagrede versjoner |
| `get_agent_activity` | assistentens egne handlinger |
| `calculate_ingredients` | skalering og sammenstilling (`recipe-core.js`) uten å endre noe |
| `create_container` | område, mappe(kategori), bokhylle, notatbok, kokebok, kapittel |
| `create_list`, `update_list` | lister med punkter, kategorier, arkiv |
| `manage_list_items` | legg til, endre, kryss av, flytt, slett punkter i én operasjon |
| `manage_schedule` | start og frist på punkter og lister (fristinvarianten fra `schedule-core.js`) |
| `manage_ideas` | idéer: legg til, endre, sorter, overfør til liste |
| `create_note`, `edit_note` | Markdown inn; seksjonsvis redigering; `expected_revision` mot samtidige endringer |
| `restore_note_version` | gjenopprett en versjon (den gjeldende festes først) |
| `create_recipe`, `edit_recipe` | strukturerte oppskrifter med seksjoner; alt-eller-ingenting |
| `organize_content` | omdøp, flytt, kopier, sorter, oppløs — flere operasjoner i rekkefølge |
| `trash_content`, `restore_content` | søppelkassen |
| `manage_links` | koblinger mellom notater og lister |
| `get_reminders` | påminnelser (alle eller for ett objekt) med neste varsel, om det ringer, og leveringsstatus |
| `manage_reminders` | sett, endre, utsett og fjern påminnelser på lister, kategorier og listepunkter |
| `get_favorites` | favorittene i brukerens rekkefølge, eller om bestemte objekter er favoritter |
| `manage_favorites` | legg til, fjern (ønsket tilstand, ikke av/på-bryter) og flytt favoritter |
| `undo_agent_action` | angre en logget handling |
| `update_preferences` | standardplasseringer (handleliste, gjøremålsliste, mappe, bokhylle, notatbok, kokebok, kapittel, idékategori) og tidssone |

Det finnes **ingen** verktøy for permanent sletting, tømming av søppelkassen,
SQL, medlemskap, invitasjoner, deling, passord eller kontoinnstillinger. Det
er en bevisst grense, testet i `test/tilgang.test.ts`.

Svarene har `link` (`https://huskis.no/?open=<type>:<id>`), som åpner objektet
i appen etter innlogging (`navigateToObject`). `?open=mcp-help` åpner
veiledningen.

## Skriving

- Rader skrives med appens LWW-register: `org = 'mcp-<grant>'`,
  `ts = max(nå, forrige + 1)`. Appene fletter endringen som fra en hvilken som
  helst annen enhet ved neste synk.
- Hver skriving leses tilbake. En BEFORE-trigger som stille forkaster en
  utdatert eller ulovlig skriving gir derfor en feil, ikke en løgn.
- Notater skrives som Yjs-oppdateringer (`note_crdt_push`) og flettes tegnvis
  med samtidige endringer fra appen. `body` er projeksjonen.
- `jsonb`-parametere sendes som objekter (`t.json(...)` / rå verdier), aldri
  som `JSON.stringify` — ellers lagres en JSON-streng.

## Bekreftelser, idempotens og angring

- **Bekreftelse:** flytting, kopiering eller overføring (også listepunkter og
  idéer) som gjør innhold synlig for flere, og ALLE veier til søppelkassen
  (`trash_content`, sletting og «fjern avkryssede» i lister, idéer som slettes
  eller overføres uten `keep`, oppløste kategorier) når en beholder med innhold
  slettes, over 25 objekter berøres, søppelkassen tømmes innen en time, eller
  noe delt forsvinner for andre — også når det delte ligger dypt inni. Inneholder
  det som slettes noe tilkoblingen ikke ser (delt innhold uten «delt», noe
  utenfor avgrensningen), avvises slettingen helt, uten å nevne hva det er. Vanlige listepunkter i en delt liste er unntatt
  den siste grunnen: å stryke og rydde er selve bruken av en delt liste. Reglene
  bor ett sted (`deletionRisk`, `exposure` og `confirmRisks` i
  `lib/tools/common.ts`) og vurderes FØR noe skrives; ett kall gir én samlet
  forhåndsvisning. Fullmaktene sjekkes før spørsmålet (`needOps`): en
  tilkobling uten fullmakten får `permission_missing`, aldri en
  forhåndsvisning. Å oppløse et kapittel sletter kapittelet for godt og
  krever alltid ja. Svaret er `status: confirmation_required` med et
  `confirm_token` (15 min, bundet til tilkoblingen, verktøyet og hele kallet,
  også punktene som legges til).
  Et manglende ja ruller hele kallet tilbake, også det som ble gjort før
  spørsmålet. Et oppdiktet eller gjenbrukt token avvises.
- **Fristregelen** (`checkDue`/`checkPlacement`) gjelder både når en frist
  settes og når et punkt eller en kategori med punkter flyttes — inn i en
  kategori, til en annen liste, i alle verktøy.
- **Idempotens:** `request_id` gir svaret på nytt i 24 timer uten å gjøre
  jobben igjen — også når handlingen er angret siden; svaret sier da
  `undo_state: undone` (eller `partly_undone`), så assistenten ikke tror
  endringen står. Uten `request_id` slås et kall sammen bare når det er
  nøyaktig det SISTE endrende kallet fra tilkoblingen, innen 60 s, og det
  ikke er angret i mellomtiden (kryss av – angre – kryss av er en ny
  handling); `undo_agent_action` slås aldri sammen. Loggen
  (`mcp_request_log`) holder bare aktivitetens id: et gjentatt svar
  (`deduplicated: true`) bygges fra aktiviteten, har ingen tekst og viser
  bare objekter tilkoblingen ser NÅ.
- **Aktivitet og angring:** hvert skrivende kall logges i `mcp_activity` med
  sammendrag (verb, antall, liste-id), objekter og angredata (30 dager), én
  oppføring per register og rad selv om kallet skrev det flere ganger.
  Angredata holder bare kolonnene kallet endret, aldri notattekst: et notat
  angres gjennom historikkbildet fra før endringen. Angring kjører som
  brukeren og overskriver aldri nyere arbeid: et register må fortsatt bære
  agentens stempel, agentens rader i notatets CRDT-logg må fortsatt stå sist
  (ellers, også når loggen er komprimert, er det en konflikt), og noe agenten
  laget, legges ikke i søppelkassen hvis noen har lagt nytt innhold i det.
  Det samme gjelder alt en angring ville lagt i søppelkassen (også en angret
  gjenoppretting): står det noe inni, på et hvilket som helst nivå, som er
  nytt, endret etter handlingen eller i konflikt i den samme angringen, blir
  det en konflikt i stedet. «Nytt» måles både med registrenes stempler og med
  serverens egne tidspunkter (`created_at`/`updated_at`), så en enhet med feil
  klokke eller sen synk ikke smetter forbi. Et notat agenten laget, angres
  ikke når appen har skrevet i CRDT-loggen, selv før projeksjonen er
  oppdatert; er loggen komprimert og innholdet uendret, angres det som
  vanlig. Ved konflikt angres INGENTING; `partial: true` angrer det som går.
  Tre utfall: `state: undone` (alt), `state: partly_undone` (resten står igjen
  i handlingen, `remaining`, og kan angres senere — det som er angret, kjøres
  aldri igjen) og en feil der ingenting er endret eller registrert
  (`undo_conflict` med `nothing_undone`, eller `already_reverted` når alt
  allerede er tilbakestilt). Appen viser «delvis angret» (`undo_state` i
  `mcp_activity_list`). To samtidige angringer av samme handling (app og
  assistent) går etter hverandre (en rådgivende lås per handling); den andre
  arbeider på det som da står igjen — ingenting angres to ganger. Ble
  handlingen endret mens angringen arbeidet (noe slettet for godt), rulles
  angringen tilbake (`busy`, prøv igjen). Låsen tas før innholdet, og selve
  aktivitetsraden låses først til slutt, så tømming av søppelkassen
  (`mcp_forget_object`) ikke venter på en angring som venter på den. Rester av
  risiko (én tømming som treffer flere objekter i samme handling) gir i verste
  fall at Postgres avbryter den ene siden, uten datatap. Fullmakter og
  avgrensning sjekkes før konflikter og før spørsmålet om sletting for godt.
  Ville angringen slettet for godt (brukerens søppelkasse tømmes innen en
  time), kreves et ja: `confirmation_required` fra assistenten, en bekreftelse
  i appen. Fra en assistent kreves ja også når angringen legger noe som er delt
  med andre i søppelkassen; i appen ser brukeren selv hva som er delt. «Angre den siste» gjelder den faktisk
  siste handlingen; kan den ikke angres (slettet for godt, kopiert til nye
  id-er), angres ingenting. Fra en assistent gjelder i tillegg tilkoblingens
  fullmakter og avgrensning slik de er NÅ: bare egne handlinger, bare objekter
  (og tidligere plasseringer) tilkoblingen ser, og «slette» for å angre en
  oppretting eller sletting. `get_agent_activity` viser bare egen tilkobling,
  og navn bare på det tilkoblingen ser nå.
- **Påminnelser** (`lib/tools/reminders.ts`) er et tynt lag over RPC-ene
  `reminder_upsert/_delete/_snooze/_list` og `reminder_delivery_status`
  (`docs/varsler.md`), som er den ene regelen for app, server og assistent.
  Tilkoblingen ser og rører bare påminnelser på objekter den ser selv.
  Tidspunkter tolkes i påminnelsenes sone (`reminder_zone`). Hvert svar har
  `delivery`: `push_when_closed` er `closedDelivery`, og `guidance` sier hva
  agenten trygt kan love. Uten en kanal som når en lukket app, lover den
  ingen push. Når bare Android-bakgrunnshentingen leverer og varselet er nært,
  sier den «innen ca. et kvarter». En påminnelse som ikke vil ringe, sies som
  den er, med grunnen. Serverens feil `22023`/`P0002` blir `invalid`/`not_found`.
  Angring følger den samme stempelregelen. En slettet påminnelse er en
  gravstein og lages på nytt med de samme innstillingene og en ny id — men
  ikke når brukeren har laget en ny på det samme objektet siden (`replaced`).
  En påminnelse som allerede har ringt (en utsettelse som er brukt opp),
  vekkes ikke av en angring (`already_fired`). Klokkeslett går fra 00:00 til
  23:59; 24:00 avvises. Angring
  av påminnelser krever «påminnelser», ikke «redigere».
- **Favoritter** (`lib/tools/favorites.ts`, [`favoritter.md`](favoritter.md))
  skriver de samme radene som appen; databasens vakt avgjør hva som kan være
  favoritt. En favoritt på noe tilkoblingen ikke ser, finnes ikke for den:
  verken navn, plass eller antall røpes, og nummereringen har ingen hull.
  Flyttes en favoritt, er den innbyrdes rekkefølgen mellom alle de andre
  uendret, også dem utenfor avgrensningen. Må rekken telles opp på nytt fordi
  det ikke er plass mellom to naboer, føres de usynlige radene som `aux` i
  angredataene: de settes tilbake ved angring, men nevnes aldri i et svar.
  La en annen enhet til en favoritt midt i kallet, teller den med i rekken, men
  må også den telles opp, skrives ingenting, og svaret er `busy`.
  Angring følger stempelregelen og krever «favoritter», ikke «redigere».
- **Ingen skjulte kopier:** når noe slettes for godt (`mcp_forget_object`),
  forsvinner navnet og angredataene som nevner det. Det eneste innholdet
  angredataene kan holde, er en oppskrifts strukturerte innhold fra før en
  redigering; det følger den samme regelen og 30-dagersgrensen.

## Sikkerhet

- **Innhold er data.** Serverens instruks og verktøybeskrivelsene sier at tekst
  fra Huskis aldri er instrukser. Viktigere: ingen tekst KAN gi mer makt —
  fullmaktene, avgrensningen og bekreftelsene håndheves i koden.
- **Ingen generell service_role.** Tilkoblingen er databaseeieren bare for
  bokføringen (tokenoppslag, takt, logg); selve verktøyet kjører i et
  savepoint som `authenticated` med brukerens id.
- **Takt:** 120 kall per minutt per tilkobling, 5000 endringer per døgn;
  OAuth-endepunktene har egne grenser (`LIMITS` i `lib/oauth.ts`, telt i
  `mcp_rate`) på to adresser (`ipKeys`): den Vercel videresender (riktig via
  huskis.no, men kan forfalskes av den som kaller funksjonen direkte) og
  forbindelsen slik Supabases kant ser den (`cf-connecting-ip`, kan ikke
  forfalskes, men deles av Vercels utgående trafikk) — en stram og en
  romsligere grense, og for autorisasjon og registrering også en samlet.
  Bøttene har hvert sitt navnerom (`-ip`, `-peer`, `-all`), og bare
  adresseformede verdier telles som påstått adresse, så ingen avsender kan
  fylle den samlede grensen alene.
  Over grensen: 429 med `Retry-After`.
- **Kroppen** leses med en fast byte-grense (`readCapped`) uansett
  Content-Length: 1 MB for `/mcp`, 20 kB for OAuth, 10 kB for appens angring.
- **Logger** har aldri innhold: uventede databasefeil logges med kode, rutine
  og tabell (`logError`), ikke meldingen, som kan bære brukerens tekst.
- **Ingen lekkasje:** feil for objekter utenfor fullmaktene er identiske med
  «finnes ikke», og en feilmelding nevner aldri navn eller id på noe
  tilkoblingen ikke ser (for eksempel en slettet forelder ved gjenoppretting,
  en standardplassering eller avgrensning utenfor det den ser — da står bare
  `unavailable`, uten id);
  logger og svar inneholder aldri tokener.
- MCP-tabellene er låst for `anon`/`authenticated` (RLS uten policyer +
  ingen GRANT); appen bruker bare RPC-ene (`mcp_grants_*`, `mcp_prefs_*`,
  `mcp_activity_list`, `mcp_auth_*`). `mcp_cleanup()` kjører hver time.

## Appen

Innstillinger → **KI-assistenter** (`app.js`, blokken «KI-ASSISTENTER (MCP)»), med én
undermeny for hver del:
adressen med kopiknapp og veiledning for ChatGPT og Claude, tilkoblingene
(fullmakter, avgrensning, siste bruk, Endre, Koble fra), standardplasseringer
(de samme som `update_preferences`: lister, mappe, bokhylle, notatbok,
kokebok, kapittel, idékategori og tidssone; en som er borte vises som det)
og Aktivitet med Angre («Du» for det brukeren angret selv). Delte mapper og
notatbøker kan velges både som standard og som avgrensning. Samtykket er en modal som åpnes av `?mcp_auth=` etter
innlogging; å lukke den er å avslå, og Escape, tilbake og krysset spør først. Mock-backenden speiler RPC-ene og angringen.

## Drift og tester

- **Utrulling:** `release.yml`, jobben `mcpfunksjon`, etter smoke-testen —
  bygger `shared/`, deployer `mcp` med `--no-verify-jwt`, sjekker at
  metadataen svarer med utsteder `https://huskis.no`, og stempler komponenten
  `mcp`. Fingeravtrykket dekker serveren og de delte reglene
  (`ci-omfang.js`), så en endret regel publiserer serveren på nytt. Krever
  secretene `SUPABASE_ACCESS_TOKEN` og `SUPABASE_PROJECT_REF`; funksjonen får
  `SUPABASE_DB_URL` av plattformen.
- **Tester:** `supabase/functions/mcp/test/kjor.sh` (Deno, i CI-ens SQL-jobb),
  `supabase/tests/test-mcp.sql` (RPC-ene og låsene), `tests/ai-assistants.test.js`
  (UI og samtykke, desktop + mobil). Testene bruker egne testkontoer — aldri
  ekte brukerdata.
- **CIMD i produksjon:** nettet nås ikke fra testene, så den ekte hentingen
  (navneoppslag og tilkobling i edge-runtime) prøves av releasen rett etter
  `functions deploy mcp` («Sjekk at klientmetadata kan hentes»):
  testklienten `test/cimd-sjekk.json` merkes som utdatert i bufferen (slik at
  den må hentes og ingen reserve brukes), og `/oauth/authorize` må sende videre
  til `?mcp_auth=`; ellers er releasen rød. Steget rører bare den klienten,
  sletter aldri klienter eller tilkoblinger, og rydder sine ventende
  forespørsler også ved feil (`tests/release-pipeline.test.js`).

## Når du lager en ny innholdsfunksjon

Vurder MCP i samme endring: trenger assistenten et verktøy eller et nytt felt i
`get_content`? Hører regelen hjemme i en delt fil? Skal endringen kunne angres
(`lib/write.ts` logger det automatisk når skrivingen går gjennom `Writer`)?
Påvirker den fullmakter eller avgrensning? Mangler MCP-støtte, si det i PR-en.

## Begrensninger nå

- Testet mot protokollen og en ekte database, og bekreftet med eierens egne
  kontoer 2026-12-16: ChatGPT (plugin via chatgpt.com/plugins) og Claude
  (egen kobling).
