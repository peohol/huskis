# MCP-integrasjonen — levende plan og fremdrift

Levende arbeidsplan for oppdraget «KI-assistenter i Huskis via MCP» (bestilt av
eieren 2026-12-15, prosjekttråden «Gi KI-assistenter tilgang til Huskis via
MCP»). Som `notater-plan.md` og `mobilapp-plan.md` viser dette dokumentet også
fremdrift og neste steg, slik at arbeidet kan fortsette på tvers av tråder og
kontekstvinduer. Nåtilstanden for det som ER levert står i
[`mcp.md`](mcp.md); denne fila sier hva som gjenstår og hvorfor valgene ble
som de ble.

**Les først:** bestillingen i prosjekttråden (punkt 1–16), `AGENTS.md`, og
avsnittene under. Neste agent skal kunne fortsette uten å spørre eieren om noe
som står her.

## Mål i én setning

Én felles, ekstern MCP-server på `https://huskis.no/mcp` som lar ChatGPT,
Claude og andre MCP-klienter lese, opprette, redigere, organisere, flytte og
slette alt brukerens innhold i Huskis — med brukerens egen konto (OAuth),
avgrensede fullmakter, aktivitetshistorikk og angre — uten at Huskis trenger
en egen språkmodell eller API-nøkler hos OpenAI/Anthropic.

## Arkitekturvalg (avgjort)

| Spørsmål | Valg | Hvorfor |
|---|---|---|
| Hvor kjører serveren? | **Supabase Edge Function `mcp`** (Deno), samme plattform som `push-send` | Eksisterende infrastruktur, ingen ny tjeneste eller kostnad. Funksjonen får `SUPABASE_DB_URL` av plattformen og kan kjøre hvert verktøykall i ÉN ekte databasetransaksjon *som brukeren* (`set local role authenticated` + JWT-claims, nøyaktig slik PostgREST gjør det). Da er RLS, capabilities, LWW-vaktene, gravsteinene og alle triggerne den autoritative kontrollen — ingen parallell rettighetsmodell, og ingen databasenøkkel forlater Supabase. Vercel Functions ville krevd en databasehemmelighet i Vercel og en ny runtime ved siden av den statiske appen. |
| Adresse | `https://huskis.no/mcp` via en ekstern **rewrite i `vercel.json`** til funksjonen; det samme for `/.well-known/oauth-*` og `/oauth/*`. Appens egen angring (`/api/undo`) kalles rett på funksjonsadressen med brukerens Supabase-økt | Kanonisk domene (`domains-and-urls.md`), ett origin for MCP-endepunkt og autorisasjonsserver (Claude bruker bare første `authorization_servers`, ChatGPT krever eksakt issuer). Den statiske appen får null nye byte JavaScript fra serverdelen. |
| Protokoll | MCP Streamable HTTP, **tilstandsløs**, svar som `application/json` (ingen SSE, ingen økt-id) | Passer serverløs kjøring og en proxy foran. Protokollversjon forhandles (`2025-06-18`/`2025-11-25`/`2025-03-26`). |
| MCP-bibliotek | Eget lite JSON-RPC-lag (initialize, ping, tools/list, tools/call) | Ingen npm-avhengighet i funksjonen (rask kaldstart, ingen forsyningskjede), full kontroll over 401/`WWW-Authenticate`. Protokolltestes med MCP Inspector. |
| Innlogging | **Egen OAuth 2.1-autorisasjonsserver** i funksjonen, med brukerens eksisterende Huskis-økt på samtykkesiden | Supabase sin OAuth-server ville gitt klientene et ekte Supabase-JWT som virker direkte mot PostgREST med brukerens FULLE rettigheter — fullmaktene kunne omgås. Her får klienten et **ugjennomsiktig token** som bare MCP-serveren forstår; tokenet lagres hashet, slås opp ved hvert kall (tilbakekalling virker straks) og gir aldri direkte databasetilgang. |
| Klientregistrering | **CIMD** (Client ID Metadata Documents, ChatGPTs og Claudes foretrukne) + **DCR** (RFC 7591) som reserve | Begge klientene støtter begge; Claude velger CIMD bare når metadata sier `client_id_metadata_document_supported: true` OG `none` i `token_endpoint_auth_methods_supported`. ChatGPT får den stabile redirect-adressen bare med `authorization_response_iss_parameter_supported: true` og `iss` i hvert svar (RFC 9207). |
| Delt forretningslogikk | `recipe-core.js` (finnes), nye **`note-core.js`** (dokumentmodell, Markdown inn/ut, Yjs-broen) og **`schedule-core.js`** (tidsverdier og fristinvarianten), trukket ut av `app.js` | «Samme regel overalt»: appen og serveren kjører den samme koden. Serveren laster dem som moduler bygget av de samme filene (`supabase/functions/mcp/bygg-delt.mjs`) — ingen kopier i repoet. |
| Lesemodell | `get_my_doc()` kjørt som brukeren | Den samme kilden appen synker fra: roller, `caps`, `shared`, lås, søppel. Ingen egen tilgangsberegning. Datamengden er liten (produksjon 2026-12: < 100 kB per konto); kan erstattes av målrettede spørringer senere uten at verktøyene endres. |
| Skriving | Radvise SQL-skrivinger i transaksjonen, LWW-stemplet med `org = 'mcp-<grant>'` og `ts = max(nå, gammel+1)`; notater via `note_crdt_push` (Yjs), historikk via `note_version_save`, mappeflytting via `move_group` | Klientene ser endringene ved neste synk (5 s / realtime) og fletter dem som fra en hvilken som helst annen enhet. Eldre offline-klienter taper mot de nyere stemplene etter dagens regler. |

## Leveranser

### Leveranse 1 — komplett innholdsadministrasjon (PR 1, deretter PR 1b)

PR 1 — MCP-grunnmuren og alle innholdstyper:

- [x] Databasen: `mcp_clients`, `mcp_auth_requests`, `mcp_grants`, `mcp_tokens`,
      `mcp_prefs` (standardplasseringer + tidssone), `mcp_activity`
      (historikk/angre, 30 dager), `mcp_confirmations` (serverbundne
      bekreftelser), `mcp_request_log` (idempotens + takt). RPC-er for UI-et.
      Opprydding med `pg_cron`. Angredata slettes når objektet slettes for godt
      (gravsteinstriggeren).
- [x] Edge-funksjonen `mcp`: ruting, CORS, metadata (RFC 9728/8414), CIMD +
      DCR, `/oauth/authorize` → samtykke i appen, `/oauth/token`
      (authorization_code + PKCE S256 + `resource`, refresh med rotasjon og
      gjenbruksdeteksjon), `/oauth/revoke`, 401 med `WWW-Authenticate`.
- [x] Fullmakter: lese, opprette, redigere, slette, delt innhold, påminnelser;
      avgrensning til områder/mapper/bokhyller/notatbøker/kokebøker/kapitler
      (+ idéer). Kontrolleres på serveren ved hvert kall mot den aktuelle
      tilstanden i samme transaksjon som skrivingen.
- [x] Verktøyene (katalogen i `mcp.md`): oversikt, søk, hent, kommende
      hendelser, lister/listepunkter/kategorier/tider/ansvarlig, idéer, notater
      (Markdown inn/ut via Yjs, historikk, gjenoppretting), oppskrifter
      (strukturert, skalering, sammenstilling), organisering (flytt/kopier/
      sorter/omdøp/oppløs), koblinger, søppel/gjenoppretting, aktivitet og angre,
      standardplasseringer.
- [x] Bekreftelse for vesentlige handlinger (store slettinger, umiddelbar
      tømming, flytting mellom ulike delingsforhold, masseendringer).
- [x] UI: Innstillinger → «KI-assistenter»: tilkoblinger (navn, tid, siste aktivitet,
      fullmakter, avgrensning, endre, koble fra), standardplasseringer,
      tilkoblingsveiledning med kopierbar adresse, Aktivitet med angre.
      Samtykkesiden for OAuth. Begge drakter, mobil, språk.
- [x] Direktelenker `https://huskis.no/?open=<type>:<id>` (bruker
      `navigateToObject`, krever innlogging, ingen offentlig tilgang).
- [x] Tester: SQL-suite (grants, tokens, RLS, angre-opprydding), node-tester
      for OAuth/protokoll/verktøy mot en lokal PostgreSQL med hele skjemaet,
      nettlesertester for UI og samtykke, MCP Inspector.
- [x] Dokumentasjon: `docs/mcp.md` (autoritativ), oppdatert kart og
      berørte autoritative dokumenter, `AGENTS.md` (nye innholdsfunksjoner skal
      vurderes for MCP).
- [x] Utrulling: release deployer funksjonen `mcp`, rewrites i `vercel.json`,
      røyktest av metadata etter deploy.

PR 1b — samtidige oppskriftsendringer (issue #211), levert i PR #219 fra en egen tråd:

- [x] Linjevis tre-veis fletting i `recipe-core.js` (`mergeRecipe(base, a, b)`)
      brukt av både appens synk og MCP-serveren.
- [x] Serveren tar vare på en tapende versjon (oppskriftshistorikk) så ingen
      endring forsvinner uten at den kan hentes igjen.
- [x] Flerbrukertest: to samtidige endringer i ulike linjer overlever begge.

### Leveranse 2 — individuelle påminnelser og serverbasert varsling (PR 2)

Bygges i en egen tråd (PR #220). Når den er sammenslått, legger den som lander
sist til det tynne verktøyet `manage_reminders` over RPC-ene `reminder_upsert`,
`reminder_delete`, `reminder_snooze`, `reminder_list` og
`reminder_delivery_status`. Påminnelsesvarslene ligger under
`remind_notifications` i `get_my_doc()`, ikke i `notifications`.

- [ ] Datamodell for påminnelser (absolutt tidspunkt eller relativt til
      start/frist, flere per objekt, personlige også på delt innhold), lagret
      med tidssone og veggtid, omplanlagt ved fristendring, kansellert ved
      fullføring/sletting/tap av tilgang.
- [ ] Serverplanlegging (`pg_cron`) som materialiserer forfalte påminnelser
      til varselhistorikken og web push-køen, uten dobbeltvarsling mot
      klientgeneratoren og de lokale Android-alarmene.
- [ ] Android: løsning for oppgaver opprettet eksternt mens appen er lukket
      (vurder periodisk bakgrunnshenting som planlegger lokale alarmer før en
      ny tjeneste som FCM; FCM krever en Firebase-konto = eierens valg).
- [ ] UI i tidseditoren: legg til / endre / slett / utsett påminnelser.
- [x] MCP-verktøy: `get_reminders` og `manage_reminders` + leveringsstatus
      («er det en aktiv kanal?»), slik at agenten aldri lover et varsel som
      ikke kan komme.
- [ ] Tester for tidssoner, sommertid, dato uten klokkeslett, flere enheter,
      dobbeltvarsling.

### Leveranse 3 — integrasjonstesting og ferdigstilling (PR 3)

- [x] Reell tilkobling fra ChatGPT (plugin via chatgpt.com/plugins) —
      bekreftet av eieren 2026-12-16 etter #230.
- [x] Reell tilkobling fra Claude (egendefinert connector) — bekreftet med
      eierens konto 2026-12-16 (lesing av lister).
- [ ] Justere verktøybeskrivelser/skjemaer etter faktiske kall, kutte antall
      kall og datamengde.
- [ ] Ende-til-ende-scenarioene fra bestillingen punkt 2 som skriptede
      verktøysekvenser.
- [ ] Sluttrapport til eieren (bestillingen punkt 16).

## Manuelle steg som kan bli nødvendige

- Teste i ChatGPT og Claude med eierens egne kontoer (agenten har ingen).
- FCM/Firebase dersom Leveranse 2 konkluderer med at det trengs (ny ekstern
  konto → eierens valg etter `pr-kontroll.md` § 5).

## Fremdriftslogg

- 2026-12-15: Oppdraget mottatt. Instrukser, datamodell, synk, notater (Yjs),
  oppskrifter, søppel og rettigheter lest; Claudes og ChatGPTs OAuth-krav
  sjekket. Arkitekturen over valgt. Arbeidet startet på grenen
  `claude/project-thread-8claiu`.
- 2026-12-15: Leveranse 1 ferdig på grenen: skjema og RPC-er, OAuth-serveren,
  alle verktøyene, Innstillinger → KI-assistenter og samtykket, utrulling i
  `release.yml` (jobben `mcpfunksjon`) og rewrites i `vercel.json`. Tester:
  serveren 29/29 (Deno mot ekte PostgreSQL), SQL-suiten med `test-mcp.sql`,
  nettlesertesten `ai-assistants` 38/38. Lærdom: `jsonb`-parametere må sendes
  som objekter til postgres.js — `JSON.stringify` lagret JSON-strenger.
  Ute i drift 2026-12-15 (#221, #226, #227); `huskis.no/mcp` svarer.
  Påminnelsesverktøyene kom i en egen PR etter #220/#222 (#229).
- 2026-12-16: Første ekte ChatGPT-test stoppet: ChatGPT legger nå til
  servere som plugin og bruker CIMD-dokumentet
  `https://chatgpt.com/oauth/client.json` (foretrekker `private_key_jwt`,
  støtter `none`), og feilsiden fra funksjonen ble vist som ren tekst
  (Supabase serverer ikke HTML). Rettet i #230; eieren bekreftet deretter at
  tilkoblingen virker. Samme dag virket også Claude med eierens konto.
