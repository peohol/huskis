# CLAUDE.md — tester

Testene er frittstående Node-skript, ikke et testrammeverk: ingen runner, ingen
`npm test`. Hver fil kjøres direkte, skriver `PASS`/`FAIL`-linjer med evidens,
avslutter med `==== n/m PASS ====` og setter exit-kode 0/1. Hvilke tester en
endring trenger: [`docs/ci-og-testomfang.md`](../docs/ci-og-testomfang.md).

## Kjøre testene

```bash
python3 -m http.server 8000                        # nettlesertestene: server i egen terminal
NODE_PATH=$(npm root -g) node tests/<navn>.test.js # Playwright er installert globalt
node tests/<navn>.test.js                          # de rene node-testene (ingen server)
tests/run-all.sh                                   # hele suiten (starter server selv)
SHARD_INDEX=1 SHARD_TOTAL=4 tests/run-all.sh       # slik CI deler den opp
HUSKIS_TESTER="tests/a.test.js tests/b.test.js" tests/run-all.sh   # et utvalg
```

`HUSKIS_URL` overstyrer `http://localhost:8000`. En test er en nettlesertest
hvis den starter en nettleser; ellers er den en hurtigsjekk (tekst, kontrakter,
konfigurasjon, kryptografi) — f.eks. `build-version`, `capacitor-android`,
`release-pipeline`, `ci-omfang`, `db-contract`, `security-headers`, `i18n`,
`push-crypto`, `recipe-core`.

**Enhetsrunden** `tests/android-device.js` er ikke en del av suiten: den krever
en ekte Android-enhet eller emulator (`adb devices` = nøyaktig én), og er den
maskinelle halvdelen av den fysiske varselrunden i `docs/mobilapp-plan.md`.
`--plan` viser hva den gjør, `--install <apk>` installerer først, `--no-reboot`
lar enheten stå. Runden er pinnet til bundelen som ble bygget (`huskis-build`
mot `dist/version.json`) og stopper hvis den driver.
`.github/workflows/android-device.yml` kjører den på en emulator; de rene
delene (`dumpsys`-lesingen, tapp-intenten) kjøres av
`android-alarm-queue.test.js` mot ekte dumper.

`tests/lag-varselikoner.js` er en GENERATOR, ikke en test: den lager
varselikonene av `favicon.svg` (`assets/notif/`, `res/drawable*`), og
`notif-channels.test.js` (10) sjekker at de ikke har skilt lag.

## Sharding

CI kjører nettlesertestene på shards fordelt etter målt kjøretid
(`tests/shard.js`, `tests/durations.json`); antallet velges av planen i
`ci.yml`. `shard-distribution.test.js` vakter at hver fil havner i nøyaktig én
shard. Blir fordelingen skjev, hent ferske tall — tallene er relative, og en
umålt fil får medianen:

```bash
tests/measure.sh --ci     # median fra de siste CI-rundene → tests/durations.json
tests/measure.sh          # full, ushardet runde lokalt
```

## Hermetikk: `?mock=1`

`?mock=1` får `dev-mock.js` til å laste `mock-backend.js`: en «database» i
`localStorage` (`hk-mock-db`) med sesjon per fane i `sessionStorage`
(`hk-mock-session`). To faner i samme kontekst er altså to brukere mot samme
server. Ingen nettverkskall stubbes. Filene er kun kildekode og finnes ikke i
produksjon (`docs/sikkerhetsheadere.md`); testene kjører under den ekte CSP-en.

- `&lag=800` gir treg server; `window.HK_MOCK.setOffline(true)` gir et EKTE
  nettbrudd i én fane (kallet avvises som en nettverksfeil, realtime stopper).
- Mock-skrivingene holder en lås (`navigator.locks`), ellers mister to faner
  skrivinger. Redigerer TESTEN databasen med flere faner oppe, bruk
  `await window.HK_MOCK._edit((db) => { … })`, ikke `_loadDB()` + `_saveDB()`.
- Mock-backenden speiler serverens regler (roller, capabilities, felt-LWW,
  fremmednøkler, gravsteiner), men er ikke full RLS. Endres en regel i
  `supabase/users-and-sharing.sql`, oppdateres mocken i samme endring.
- Inn i appen: kjør registreringen i UI-et (treg, dekker auth — `nav-modal`),
  eller seed `hk-mock-db` + `hk-mock-session` og last på nytt
  (`roles-and-sections`). Flerbrukerscenarier seedes ferdig.
- **Demonstrasjonen og gest-tipsene kommer i veien** (`docs/introduksjon.md`)
  og må slås av i tester som ikke handler om dem: seed brukeren med
  `user_metadata: { onboarding: { v: 3, status: 'done' }, tips: { drag: true,
  trash: true, moveList: true, dragTrash: true } }`, eller kall
  `window.__huskis.tour.skipAll()` sist i en UI-innlogging. `v` under 3 starter
  demoen; `user_metadata: {}` er en reelt ny konto.
- `window.__huskis` eksponerer state og et utvalg funksjoner til oppsett og
  inspeksjon; klikk gjennom UI-et der klikkene ER det som testes.

## Viewport

Kjør både `desktop` (1200×900) og `mobil` (390×780, `isMobile` + `hasTouch`)
når oppførselen avhenger av layout eller peker: dra-og-slipp, kolonner (grensen
går ved 560/561 px), rulling, trykk-og-hold, plassering. Ett viewport holder for
ren logikk (synk, rettighetsgating, tilstandsendringer).

## Venting

Vent på TILSTAND, ikke på klokka:

- **Innlogget og klar:** `__huskis.authUser && __huskis.lastMy` (+
  `state.universes.length > 0` når innhold trengs).
- **Synk-runde ferdig:** `#sync-status` med `dataset.state !== 'saving'`.
  `cloudCycle()` er en no-op hvis en runde alt går, så `await` på den er IKKE et
  ferdig-signal.
- **Serverside-effekt:** les mock-databasen og vent på selve raden.
- `{ polling: 200 }` med flere faner — rAF struper i bakgrunnsfaner.
- Et språkbytte laster appen på nytt: vent på `readyState === 'complete'` pluss
  appens egne signaler.

Faste ventinger er RIKTIG tre steder, med en kommentar om hvorfor:
**fraværsbevis** (noe skal IKKE skje), **gest- og animasjonsfysikk**
(trykk-og-hold, smooth-scroll, `PEEK_MS`) og **tidsvindu-observasjon**
(ro-vinduet i lagringsstatusen).

## Datoer i fiksturer

Nettleserkonteksten har sin egen tidssone (`timezoneId`, i praksis
`Europe/Oslo`); testprosessen står i UTC i CI.

- Regn fiksturens datoer i SIDEN (`p.evaluate`), ikke i Node.
- Et lokalt døgn er ikke alltid 24 timer (sommertid). Plasser tidspunkter fra
  døgnets egne grenser, og bytt døgn med `setDate` fra kl. 12 — aldri ved å
  legge til millisekunder.
- Et løp må ikke kunne krysse midnatt: pinn klokka til et lokalt kl. 12
  (`clock.install` + `clock.resume()`). Sone og pinning står ett sted per fil, i
  én fabrikk (`nySide` i `notif-modal.test.js`); `HUSKIS_TZ` overstyrer sonen.
- Grensetilfeller (rett før midnatt, en sommertidsovergang) SIMULERES med
  klokka (`nySide`s `rigg`, `notif-modal.test.js` 18–19), ikke ved å håpe på
  riktig tidspunkt.
- En hjelper fiksturen bruker, testes gjennom seg selv — ikke ved at testen
  skriver om det samme uttrykket.

## Konvensjoner

- Kommentarblokk øverst: nummerert liste over hva fila dekker, og `Kjør:` med
  den faktiske kommandoen.
- Samle `pageerror` og avslutt hvert løp med en sjekk på at ingen JS-feil
  oppsto. Assertions tar med den faktiske verdien som evidens.
- Én fil per tema, navngitt etter oppførselen (`sync-resurrection`) — aldri
  etter PR-nummer eller dato.
- En bugfiks får en sjekk som feiler uten fiksen, i den fila som alt dekker
  området hvis den finnes.
- Viktige regnestykker og regler testes mot en fasit regnet uavhengig av koden
  (`docs/ci-og-testomfang.md`).
- Der en tekstvakt kan omgås av en ny skrivemåte, er svaret et ANNET slag net
  (en kjørende test i tillegg), ikke et finere mønster. Et kjørende net må nå
  hele DOM-et — også shadow roots og SVG-lenker (`external-links.test.js`).
- Skjermbilder bare der det visuelle ER påstanden.
