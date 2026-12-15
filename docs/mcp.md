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
- Alt en assistent gjør, vises under **Konto → KI-assistenter → Aktivitet**, og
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
  hentes med tidsavbrudd og størrelsesgrense, caches 24 t, brukes inntil 7 døgn
  gammel) og DCR (`/oauth/register`, takstbegrenset per IP og totalt).
  Redirect-adresser må være https, http til egen maskin eller en app-adresse
  (eget skjema); `javascript:`, `data:` o.l. avvises. CIMD-adresser må være
  https med et vanlig vertsnavn (ingen IP-er, porter eller interne navn).
- **Flyt:** `/oauth/authorize` krever PKCE S256 og `resource`, lagrer
  forespørselen (15 min) og sender nettleseren til appen med
  `?mcp_auth=<id>`. Appen viser samtykket til den innloggede brukeren
  (`mcp_auth_request_get` → `mcp_auth_approve`/`mcp_auth_deny`), og
  redirecten tilbake har `code`, `state` og `iss` (RFC 9207). Koden lever i
  2 minutter og kan brukes én gang.
- **Tokener:** ugjennomsiktige (`hka_…` tilgang, 1 time; `hkr_…` fornyelse,
  90 døgn, roteres ved bruk med gjenbruksdeteksjon og 60 s nåde for et tapt
  svar). Bare SHA-256 lagres. Tokenet slås opp ved HVERT kall, så frakobling
  og endrede fullmakter virker på neste kall. Det er ikke et Supabase-JWT og
  gir aldri tilgang til PostgREST eller andre funksjoner.
- **Kjente klienter:** Claude (`https://claude.ai/api/mcp/auth_callback`) og
  ChatGPT (`https://chatgpt.com/connector_platform_oauth_redirect`, krever
  `authorization_response_iss_parameter_supported`). Andre klienter fungerer
  via CIMD eller DCR.

## Fullmakter og avgrensning

En tilkobling (`mcp_grants`) har fullmakter og en avgrensning, valgt på
samtykket og endret under Konto → KI-assistenter:

| Fullmakt | Gir |
|---|---|
| `read` | lese, søke, oversikt (alltid med) |
| `create` | lage nytt innhold |
| `edit` | endre, flytte, sortere, krysse av |
| `delete` | legge i søppelkassen og gjenopprette |
| `shared` | se og røre innhold andre eier eller som er delt med andre |
| `reminders` | personlige påminnelser (Leveranse 2) |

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
| `undo_agent_action` | angre en logget handling |
| `update_preferences` | standardplasseringer (handleliste, gjøremålsliste, mappe, notatbok, kapittel) |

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

- **Bekreftelse:** sletting av beholdere med innhold, over 25 objekter, når
  søppelkassen tømmes innen en time, eller når delt innhold berøres; flytting,
  kopiering eller overføring (også listepunkter og idéer) som gjør innhold
  synlig for flere. Regelen bor ett sted (`confirmExposure` i
  `lib/tools/common.ts`) og gjelder uansett hvilket verktøy som brukes. Svaret er
  `status: confirmation_required` med en forhåndsvisning og et `confirm_token`
  (15 min, bundet til tilkoblingen, verktøyet og argumentene). Et oppdiktet
  eller gjenbrukt token avvises.
- **Idempotens:** `request_id` gir samme svar ved et nytt forsøk i 24 timer;
  identiske kall innen 60 s uten `request_id` slås også sammen — unntatt
  `undo_agent_action`, der «angre den siste» to ganger er to angringer.
- **Aktivitet og angring:** hvert skrivende kall logges i `mcp_activity` med
  sammendrag, objekter og angredata (30 dager), én oppføring per register og
  rad selv om kallet skrev det flere ganger. Angring kjører som brukeren og
  nekter å overskrive nyere endringer; da tilbys en delvis angring. Fra en
  assistent gjelder i tillegg tilkoblingens fullmakter og avgrensning slik de
  er NÅ: bare egne handlinger, bare objekter (og tidligere plasseringer)
  tilkoblingen ser, og «slette» for å angre en oppretting eller sletting. Angredata
  fjernes når objektet slettes for godt.

## Sikkerhet

- **Innhold er data.** Serverens instruks og verktøybeskrivelsene sier at tekst
  fra Huskis aldri er instrukser. Viktigere: ingen tekst KAN gi mer makt —
  fullmaktene, avgrensningen og bekreftelsene håndheves i koden.
- **Ingen generell service_role.** Tilkoblingen er databaseeieren bare for
  bokføringen (tokenoppslag, takt, logg); selve verktøyet kjører i et
  savepoint som `authenticated` med brukerens id.
- **Takt:** 120 kall per minutt per tilkobling, 5000 endringer per døgn;
  OAuth-endepunktene har egne grenser per IP (`mcp_rate`).
- **Ingen lekkasje:** feil for objekter utenfor fullmaktene er identiske med
  «finnes ikke»; logger og svar inneholder aldri tokener.
- MCP-tabellene er låst for `anon`/`authenticated` (RLS uten policyer +
  ingen GRANT); appen bruker bare RPC-ene (`mcp_grants_*`, `mcp_prefs_*`,
  `mcp_activity_list`, `mcp_auth_*`). `mcp_cleanup()` kjører hver time.

## Appen

Konto → **KI-assistenter** (`app.js`, blokken «KI-ASSISTENTER (MCP)»):
adressen med kopiknapp og veiledning for ChatGPT og Claude, tilkoblingene
(fullmakter, avgrensning, siste bruk, Endre, Koble fra), standardplasseringer
og Aktivitet med Angre. Samtykket er en modal som åpnes av `?mcp_auth=` etter
innlogging; å lukke den er å avslå. Mock-backenden speiler RPC-ene og angringen.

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

## Når du lager en ny innholdsfunksjon

Vurder MCP i samme endring: trenger assistenten et verktøy eller et nytt felt i
`get_content`? Hører regelen hjemme i en delt fil? Skal endringen kunne angres
(`lib/write.ts` logger det automatisk når skrivingen går gjennom `Writer`)?
Påvirker den fullmakter eller avgrensning? Mangler MCP-støtte, si det i PR-en.

## Begrensninger nå

- Påminnelser (`reminders`-fullmakten og `manage_reminders`) kommer med
  Leveranse 2.
- Testet mot protokollen og en ekte database; tilkobling fra ChatGPT og Claude
  med en ekte konto er Leveranse 3 (`mcp-plan.md`).
