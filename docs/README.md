# Dokumentasjonskart

Les det oppgaven berører, ikke mer. Hvert dokument beskriver **nåtilstanden** i
sitt fagfelt; endringshistorikken ligger i git og i PR-ene. `mobilapp-plan.md`,
`notater-plan.md` og `mcp-plan.md` er de bevisste unntakene: levende
arbeidsplaner som også viser fremdrift og neste steg.

Ved motstrid gjelder det dokumentet som er merket autoritativt for feltet — og
`rettigheter-og-deling.md` går foran alle andre i rettighetsspørsmål.

Agentenes varige instrukser står i [`AGENTS.md`](../AGENTS.md). Hvordan en
oppgave blir til en sammenslått PR — rollene, den uavhengige
kontrollen, sammenslåingen og når eieren må spørres — står i
[pr-kontroll.md](pr-kontroll.md).

| Dokument | Les når oppgaven gjelder | Autoritativ for |
|---|---|---|
| [rettigheter-og-deling.md](rettigheter-og-deling.md) | hvem som får redigere, dele, låse, flytte, slette; roller (`owner`/`member`), capabilities, arvet lås + unntak, invitasjonspolicy — på BEGGE hoveddelene (notatsiden i del 14) | **ja** — fasiten for rettighetsmodellen |
| [data-model.md](data-model.md) | state-strukturen, foreldre-pekere, kategorier, id-er, hva som lagres lokalt vs. i databasen | **ja** — klientens datamodell |
| [arkitektur-brukere-deling.md](arkitektur-brukere-deling.md) | tabellene, RLS-policyene, triggerne, RPC-ene, LWW-stemplingen, gravsteinene, e-postvarsel-triggeren | **ja** — databasearkitekturen |
| [innlogging.md](innlogging.md) | innlogging uten passord: engangskode på e-post, passkeys, «Logg inn med mobilen» (QR) og godkjenningen, triggeren som sperrer passord, Auth-oppsettet som kode (`supabase/auth/config.mjs`) | **ja** — hvordan man kommer inn |
| [accounts.md](accounts.md) | auth-UI, sesjonen og resten av det enheten lagrer, **innloggede enheter og økter** (fjern-utlogging, utloggings-scopene), synk-motoren (`get_my_doc` → fletting → rad-CRUD), operasjonskøen, delings-UI, innboks, mock-backenden | **ja** — klientsiden av kontoer og synk |
| [sprak.md](sprak.md) | språkvalget (norsk/engelsk): hvor det lagres, hvem som vinner, ordboken i `i18n.js`, hvordan en tekst kommer inn i UI-et, og hvilket språk e-postene får | **ja** — språkmodellen |
| [design-system.md](design-system.md) | `styles.css`, nye knapper/kontroller, delte klasser, toast, modaler, animasjon | **ja** — designsystemet |
| [mork-drakt.md](mork-drakt.md) | lys/mørk drakt: hvor valget lagres, `theme.js` i `<head>`, de to token-familiene, ikonfargene, og hvordan palettens L-sett speiles | **ja** — draktmodellen |
| [visning.md](visning.md) | Innstillinger → Utseende: visningsstørrelsen (70–130 %), `display.js` og koordinatlaget, `--vw`/`--vh`/`--dvh`, hva som er enhetens egne visningsvalg | **ja** — visningsstørrelsen |
| [tilgjengelighet.md](tilgjengelighet.md) | kontrastkravene og fargekontrakten, `aria-label` på ikonknapper, tastatursnarveiene (sortering/flytting/omdøping), fokus i modaler og etter sletting, berøringsflater, de manuelle kontrollpunktene | **ja** — WCAG-kravene |
| [introduksjon.md](introduksjon.md) | demonstrasjonen etter første innlogging, simuleringen den kjører i, stegene, «Vis på nytt», de kontekstuelle tipsene om avanserte gester | **ja** — førstegangsopplevelsen |
| [menus.md](menus.md) | **nestede menyer** (den felles mekanikken, og hvordan man lager en ny undermeny), toppmenyen, toppkontrollene (varsler/kalender/søk/favoritter/idéer/innstillinger), navigasjonsmodalen (områder + mapper), innstillingsmenyen og **objektmenyen** på alle seks nivåene | **ja** — navigasjon og menyer |
| [sok-og-navigering.md](sok-og-navigering.md) | globalt søk (indeks, normalisering, rangering, søkemodalen) og den generelle `navigateToObject()` som sender brukeren til et bestemt objekt | **ja** — søk og objekt-navigering |
| [kommende-hendelser.md](kommende-hendelser.md) | kalenderknappen, modalen «Kommende hendelser», hendelsesmotoren (`collectUpcomingEvents`), gruppene/grensene og den hierarkiske dedupliseringen | **ja** — hendelsesoversikten |
| [varsler.md](varsler.md) | varselknappen og ulest-badgen, varselmodalen (bunker per døgn), varsel-toasten, de fire varseltypene og tersklene, varselidentitet/idempotens, planen framover, hvor historikken lagres, lest/ulest, «Tøm varsler» med angre, «Utsett», **påminnelsene** (brukerens egne, serverplanlagte) — og de eksterne kanalene: native Android-varsler, web push, **enhetene med varsler** (begge kanaltypene i én liste, og hva en fjern-avslåing av en app kan love), service workeren og senderen | **ja** — varselmodellen |
| [favoritter.md](favoritter.md) | stjerneknappen og favorittvinduet, hva som kan være favoritt, rekkefølgen, hva som skjer ved arkivering/sletting/tapt tilgang, tabellen `favorites` og konfliktreglene | **ja** — favorittene |
| [ideer.md](ideer.md) | idémodalen, `state.ideas`, `ideas`-tabellen, idéenes egen søppelkasse, og den flerlinjede inline-redigeringen | **ja** — idéene |
| [drag-and-drop.md](drag-and-drop.md) | reorder, flytting mellom lister/mapper/områder, ekstrahering, peek, skillelinjer, kassene som slippmål, de tre dra-scopene og de fem dnd-kit-board-ene | **ja** — dra-og-slipp |
| [board-layout.md](board-layout.md) | kolonnefordelingen i listevisningen og avstander/padding/gap der | **ja** — board-layouten |
| [trash.md](trash.md) | sletting (menyen og **slipp i kassen**), gjenoppretting og tømming på alle fire nivåene + idéene, buffret sletting, angre, **automatisk tømming** etter kontoens frist | **ja** — søppelkassene |
| [scheduling.md](scheduling.md) | tids-editoren (objektmenyens tidsplan + tids-popoveren, med påminnelsene), start-/fristtider, semantikken for dato uten klokkeslett, den harde fristinvarianten, indikator-chipene | **ja** — tidsplanlegging |
| [feature-plan-search-events-notifications.md](feature-plan-search-events-notifications.md) | planlagt implementering av globalt søk, kommende hendelser, fristinvariant og varsler | **ja** — arbeidsplanen for denne funksjonsserien |
| [notater-plan.md](notater-plan.md) | den nye hovedfanen Notater, hierarki, editor, synk, sanntids samskriving, historikk, søk, koblinger, arkiv/søppel, deling og leveransesteg | **ja** — levende produkt- og implementeringsplan for Notater |
| [oppskrifter.md](oppskrifter.md) | hovedfanen Oppskrifter: Kokebok > Kapittel > Oppskrift, oppskriftsdokumentet, «Øvrige»-reglene, porsjonsskaleringen, redigeringen, dra-og-slipp der, og den offentlige lesetilgangslenken | **ja** — oppskriftene |
| [colors-and-labels.md](colors-and-labels.md) | posisjonsbasert HSL-farge på kort/rader, de gamle K/P-feltene | **ja** — fargesystemet |
| [domains-and-urls.md](domains-and-urls.md) | det kanoniske originet og 308-redirecten fra de alternative domenene, auth-redirects, lenker i utsendte e-poster, skillet produksjon/preview i klienten | **ja** — domener og URL-generering |
| [auto-update.md](auto-update.md) | build-ID, release-ID, `/version.json`, cache-headerne i `vercel.json`, automatisk reload av åpne faner | **ja** — build og auto-oppdatering |
| [mobilapp-plan.md](mobilapp-plan.md) | Capacitor, Android/iOS, native builds, OTA og hvor mobilprosjektet står | **ja** — mobilplan, fremdrift og neste steg |
| [sikkerhetsheadere.md](sikkerhetsheadere.md) | innholdssikkerhetspolicyen (CSP) og unntakene i den, de øvrige sikkerhetsheaderne, de låste bibliotekversjonene i `vendor/`, hvorfor testmodusen ikke finnes i produksjon | **ja** — responsheadere og CSP |
| [ci-og-testomfang.md](ci-og-testomfang.md) | hvor mye som testes av arbeidstråd, kontrollør og CI; hvordan CI velger kontroller ut fra endrede filer; gjenbruk etter merge; den ukentlige fulle runden | **ja** — testomfanget |
| [mcp.md](mcp.md) | KI-assistenter (ChatGPT, Claude …) via MCP: serveren på `huskis.no/mcp`, OAuth-innloggingen, fullmakter og avgrensning, verktøyene, bekreftelser, aktivitet og angring, Innstillinger → KI-assistenter | **ja** — MCP-serveren |
| [mcp-plan.md](mcp-plan.md) | hva som gjenstår av MCP-oppdraget (påminnelser, test med ekte klienter) og hvorfor arkitekturen ble som den ble | **ja** — levende plan for MCP |
| [release-og-deploy.md](release-og-deploy.md) | rekkefølgen fra merge til produksjon: releaseplanen, migrering (og når den hoppes over), smoke-test, Vercel-deploy, preview-deploys, feil/retry/rollback | **ja** — releaseprosessen |

## Kilder som ikke er dokumenter

- `supabase/users-and-sharing.sql` — den faktiske databasen (skjema, RLS,
  triggere, RPC-er). Regler beskrevet i `rettigheter-og-deling.md` håndheves
  her. Arbeidsregler: `supabase/CLAUDE.md`.
- `mock-backend.js` — speiler serverens regler for testing (`?mock=1`), lastet av
  `dev-mock.js`. Begge er kun kildekode: `build.js` holder dem utenfor deployen
  (`sikkerhetsheadere.md`).
- `sw.js` — service workeren, og KUN varsler: `push` og `notificationclick`,
  ingen `fetch`-lytter og ingen cache. Registreres først når brukeren slår på
  varsler i nettleseren. Arbeidsregler: `varsler.md`.
- `supabase/functions/push-send/` — senderen for web push (Deno Edge Function)
  og den avhengighetsfrie kryptografien den bruker. Arbeidsregler: `varsler.md`.
- `supabase/functions/mcp/` — MCP-serveren for KI-assistenter (Deno Edge
  Function). Arbeidsregler: `mcp.md`.
- `i18n.js` — ordboken (norsk/engelsk) og `t()`. Arbeidsregler: `sprak.md`.
- `tests/` — regresjonstestene; kommentarblokken i hver fil sier hva den dekker.
  Arbeidsregler: `tests/CLAUDE.md`.
- `TODO.md` — kun det som fortsatt gjenstår, mest manuelle steg i Supabase/Vercel.

## Når du oppdaterer dokumentasjonen

Endrer du en invariant, oppdater den ETT sted — det autoritative dokumentet — og
lenk dit fra de andre i stedet for å gjenta. Skriv hvordan det er nå; ikke legg
til hva som var før eller hvilken runde som endret det.
