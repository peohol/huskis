# CI og testomfang

Autoritativ for HVOR MYE som testes og kontrolleres — av arbeidstrådene, av
kontrollørene og av CI — og for hvordan CI og releasen velger omfang.
Rekkefølgen fra merge til produksjon står i
[`release-og-deploy.md`](release-og-deploy.md); hvordan testene skrives og
kjøres i [`tests/CLAUDE.md`](../tests/CLAUDE.md).

Grunnregelen, fra [`peohol/app-prinsipper`](https://github.com/peohol/app-prinsipper/blob/main/PRINSIPPER.md)
§ 3 og § 8: **testomfang og kontrollfrekvens står i forhold til sannsynligheten
for og konsekvensen av feil.** Målet er mindre unødvendig arbeid, ikke mindre
trygghet. Endringer som kan gi datatap, sikkerhetsbrudd eller alvorlige
regresjoner kontrolleres fortsatt fullt.

## Hvem kjører hva

| Hvem | Kjører | Kjører IKKE |
|---|---|---|
| Arbeidstråden, under utvikling | de målrettede testene for det endringen berører, og de tilgrensende brukerflytene (tabellen under). UI-endringer prøves i ekte nettleser | hele suiten rutinemessig. En ny commit krever ikke at alle lokale kontroller gjentas når testgrunnlaget deres er uendret |
| Kontrolløren | en uavhengig vurdering av diffen mot mål, akseptansekriterier og prosjektreglene; egne tester der vurderingen avdekker et selvstendig behov | de samme testene som allerede er dokumentert kjørt, uten en grunn |
| CI på PR-en | omfanget planen under velger ut fra PR-ens SAMLEDE endringer | — |
| CI etter merge | tester bare det som ikke allerede er testet for nøyaktig den samme koden | — |
| CI hver uke | full regresjon på `main`, hvis noe annet enn dokumentasjon er endret siden forrige fulle runde | — |

Den fulle suiten kjøres altså ikke rutinemessig av både arbeidstråd,
kontrollør og CI. Den kjøres av CI når endringen krever det, hver uke, og for
hånd når noen ber om det (Actions → «Tester» → «Run workflow» er alltid full).

### Arbeidstrådens minste troverdige verifikasjon

| Endringen gjelder | Verifisering |
|---|---|
| Dokumentasjon/kommentarer | ingen nettlesertest |
| SQL i `supabase/` | SQL-testsuiten — `supabase/CLAUDE.md` |
| Avgrenset klientlogikk | de(n) relevante testen(e) i `tests/` |
| Brukerrettet UI | ekte nettleser (Playwright), + skjermbilde ved visuell endring |
| Responsiv eller pekeravhengig oppførsel | både desktop- og mobil-viewport |
| Auth, synk eller deling | mock-backend (`?mock=1`) + den relevante flerbrukerflyten |
| Varsler, planen framover eller de eksterne kanalene | `node tests/push-crypto.test.js` + `tests/notif-plan.test.js`, `tests/notif-channels.test.js`, `tests/notif-modal.test.js`, `tests/notif-native-devices.test.js`, `tests/android-alarm-queue.test.js` og SQL-suiten (`test-push.sql`, `test-native-notif.sql`) |
| Påminnelser (tidsregning, tidseditoren, serverplanleggingen, Android-bakgrunnshentingen) | `tests/reminders.test.js` + `tests/notif-plan.test.js`, SQL-suiten (`test-reminders.sql` og `test-native-fetch.sql`, samme fasit i `tests/reminder-times.json`) og, for `android/`, `HuskisReminderSyncTest.java` i debug-APK-workflowen |
| Deploy, caching, build-output | `node build.js` og `node tests/build-version.test.js` |
| Capacitor, `android/`, npm-tooling | `node tests/capacitor-android.test.js` + `node tests/build-version.test.js`, og Android debug-APK-workflowen |
| De native varslene på en ekte enhet | `node tests/android-alarm-queue.test.js` + enhetsrunden `node tests/android-device.js` (krever en tilkoblet enhet; CI kjører den på en emulator) |
| Sikkerhetsheadere, CSP, tredjepartsressurser | `node tests/security-headers.test.js` + `node tests/csp-enforced.test.js` |
| MCP-serveren (`supabase/functions/mcp/`) eller en regel den deler (`recipe-core.js`, `note-core.js`, `schedule-core.js`) | `supabase/functions/mcp/test/kjor.sh` (Deno mot lokal PostgreSQL) + `supabase/tests/test-mcp.sql`; UI-et `tests/ai-assistants.test.js` — [`mcp.md`](mcp.md) |
| Releaseprosessen og CI (workflows, `.github/scripts/`, `vercel.json`, smoke-test) | `node tests/release-pipeline.test.js` + `node tests/ci-omfang.test.js` + `node tests/db-contract.test.js`, og SQL-suiten hvis `smoke-test.sql` eller `drift-stempel.sql` er endret |

Regnestykker og faglige regler (porsjonsskalering og mengder, datoer, tidssoner
og sommertid, fristinvarianten, rettighetene) testes mot en fasit regnet
UAVHENGIG av koden — kjente eksempler eller egne regnestykker skrevet inn i
testen, ikke koden kjørt på nytt — og med tilfellene der forutsetningen for et
gyldig svar mangler (ingen porsjoner, ingen frist, ingen rolle).

## Planen: hvilke kontroller en endring trenger

`.github/scripts/ci-omfang.js` leser listen over endrede filer — for en PR
alle filene PR-en endrer mot `main`, aldri bare siste commit, og aldri trådens
egen vurdering — og gir hver fil et behov. Planen er unionen av dem, så flere
filer kan aldri gi færre kontroller.

| Endringen | Kontroller |
|---|---|
| Dokumentasjon (`*.md`, `docs/`) | hurtigsjekkene, og en nettlesertest som leser akkurat det dokumentet. Ingen bygg, ingen utrulling |
| Den felles app-koden (alt `index.html` laster: `app.js`, `styles.css`, `i18n.js`, `vendor/` …) og andre publiserte filer | hurtigsjekkene, hele nettleserrunden, bygget |
| En fil bare den offentlige oppskriftssiden laster (`recipe-public.js`, `oppskrift.html`) | hurtigsjekkene, testene som åpner den siden, bygget |
| Én testfil, eller en testhjelper | testen selv / testene som bruker hjelperen |
| SQL-testene eller `smoke-test.sql` | hurtigsjekkene, SQL-suiten |
| Pushfunksjonen (`supabase/functions/push-send/`) | hurtigsjekkene (som kjører kryptografien og autentiseringen) |
| MCP-serveren (`supabase/functions/mcp/`) | hurtigsjekkene, SQL-jobben (som også kjører serverens Deno-tester). Delte regler (`recipe-core.js`, `note-core.js`, `schedule-core.js`, Yjs) gir i tillegg SQL-jobben |
| Mobilskallet, `build.js`, `vercel.json` | hurtigsjekkene, bygget og de nettlesertestene som nevner fila — ikke hele nettlesersuiten: den kjører mot en lokal server uten Vercels headere og byggsteg, så den kan ikke se disse filene. Headerne dekkes av `security-headers`, bygget av `build-version` (begge hurtigsjekker). Android-workflowene har egne stifiltre |
| **Databaseskjema og tilgangskontroll** (`setup.sql`, `users-and-sharing.sql`) | **alt** |
| **Test- og utrullingsløpet selv** (`ci.yml`, `release.yml`, `.github/scripts/`, `run-all.sh`, `shard.js`, `drift-stempel.sql`) | **alt** |
| **En fil ingen regel kjenner** | **alt** |

«Hurtigsjekkene» er de rene node-testene — tekst, kontrakter, konfigurasjon,
kryptografi — i én jobb på sekunder. En test er en nettlesertest hvis den
starter en nettleser; det leses av kilden, så en ny test havner riktig av seg
selv.

Avhengighetene er bevisst grove. Huskis har én stor `app.js` som nesten all
funksjonalitet bor i, og den er felleskode: en endring der gir hele
nettleserrunden. Finere kartlegging ville blitt skjør og ville sviktet nettopp
der det er farligst. Den ene lette avhengighetsregelen er at en nettlesertest
som NEVNER en fil i koden sin (ikke i en kommentar) — et dokument den leser, en
side den åpner, en hjelper den bruker — tas med når fila endres.

Er noe uklart, velger planen mer: en ukjent fil gir alt, et grunnlag som ikke
kan sammenlignes (en commit som mangler i historikken) gir alt.

Android-emulatorrunden og debug-APK-en styres ikke av planen, men av
stifiltrene i `.github/workflows/android-*.yml`. De kjører når mobilskallet
eller `app.js` (varseladapteren) endres.

## Synlighet

Jobben «Testomfang» skriver en tabell i sammendraget for runden: hver kontroll,
om den kjøres, og hvilken fil som krevde den. Kontroller som ikke trengs, står
som hoppet over i sjekklisten på PR-en.

«Tester – samlet» kjører alltid og er grønn bare når hver PLANLAGTE kontroll
er grønn — og rød hvis planen feilet, hvis en planlagt jobb ble hoppet over
eller avbrutt, eller hvis en jobb kjørte uten å være planlagt. Den er den ene
kontrollen som kan kreves i en grenbeskyttelse; de andre hoppes bevisst over
når de ikke trengs. (`main` har i dag ingen grenbeskyttelse.)

## Etter merge

Releasen kjører bare testene som trengs for det som faktisk skal ut, og ingen
nye tester når NØYAKTIG den samme koden alt er testet. Det siste krever alt
dette, ellers testes det på nytt:

- PR-en som ble merget, hadde en grønn «Tester»-runde for sin siste commit,
- den commiten har nøyaktig det samme innholdet som merge-commiten på `main`,
- og den inneholdt forrige `main` — så PR-runden testet den samme endringen,
- og PR-rundens omfang dekker alt som skal ut siden det som kjører i
  produksjon nå (henger produksjonen etter med en utestet endring, testes den).

En migrering av databasen krever alltid fullt omfang. Detaljene om hva som
migreres og deployes: [`release-og-deploy.md`](release-og-deploy.md).

## Parallellisering

Nettlesertestene deles på shards etter målt kjøretid (`tests/shard.js`,
`tests/durations.json`). Planen velger antallet: nok til at hver shard får om
lag fem minutter målt testtid, aldri flere enn åtte — et lite utvalg får én
shard i stedet for åtte oppstarter. Utdaterte runder på samme PR avbrytes når
en ny push kommer, og Chromium hentes fra cache.

## Når reglene endres

Endrer du en regel i `ci-omfang.js`, oppdater tabellen over i samme endring.
`tests/ci-omfang.test.js` kjører planen med representative endringer og
feilsituasjoner; `tests/release-pipeline.test.js` evaluerer betingelsene i
`release.yml` for hver kombinasjon av planens svar og jobbenes utfall. En ny
regel som gjør omfanget SMALERE, trenger en sjekk der som viser at den ikke
slipper noe farlig gjennom.
