# Visning: størrelsen på appen, og enhetens egne visningsvalg

Les denne når oppgaven berører **Innstillinger → Utseende**, `display.js`, eller kode som
regner med vindusmål, rektangler, pekerkoordinater eller mediespørringer.

Disse valgene bor her:

| Valg | `localStorage` | Standard |
|---|---|---|
| **Visningsstørrelse**, 70–130 % i steg på 10 | `huskis-scale` | 100 |
| **Skjul toppmenyen automatisk** | `huskis-autohide-menu` (`1`/`0`) | av |
| **Vis søkeknapp** (ved ≡) | `huskis-quick-search` (`1`/`0`) | av |
| **Vis favorittknapp** (ved ≡) | `huskis-quick-favorites` (`1`/`0`) | av |

De to siste virker bare når toppmenyen skjules automatisk; ellers er bryterne
avskrudd, men valget huskes.

Alle er **enhetens, ikke kontoens** — som temaet ([`mork-drakt.md`](mork-drakt.md)):
ingen `user_metadata`, ingen synk, og de overlever utlogging. En verdi som ikke er
et av de sju trinnene, betyr 100 %. Hvordan den skjulte menyen oppfører seg, står i
[`menus.md`](menus.md) («Automatisk skjult toppmeny»); resten av fila er størrelsen.

Den offentlige oppskriftssiden (`oppskrift.html`) laster ikke `display.js` og
følger bare nettleserens egen zoom.

## `display.js` lastes i `<head>`

Rett etter `theme.js`, og av samme grunn: valgene avgjør layouten og må stå før
første bilde. Den må også stå ETTER stilarket, for den skalerer mediespørringene i
det. Fila eier lagringen og virkningen (`window.HUSKIS_DISPLAY`); `app.js` maler
bare kontrollene.

## Mekanismen: CSS `zoom` + ETT koordinatlag

Målet er det samme som nettleserens egen sidezoom: alt skaleres likt, og i 80 % har
appen et vindu som er 1/0,8 så stort — også til kolonner og brekkpunkter.

`zoom` på `<html>` skalerer alt som er skrevet i px, uten at noen komponent vet om
det. Men da finnes det to koordinatsystemer: nettleserens API-er svarer i
**skjermens** piksler, mens stilene appen skriver er i **appens**. `display.js`
oversetter derfor ett sted — rektangler, `innerWidth`/`scrollY`, pekerhendelser,
`elementFromPoint`, `visualViewport`, `matchMedia`, `IntersectionObserver` — så all
kode over, også dnd-kit i `vendor/`, ser ett system.

- **Kode i `app.js` regner aldri om selv.** Trenger du skalaen for å få et tall til
  å stemme, mangler det et API i laget; legg det til der.
- **På 100 % er ingenting lagt på.** Laget installeres første gang skalaen er en
  annen, så standardbrukeren kjører på nettleserens egne funksjoner.
- **Et bytte sender `resize`**, som nettleserens zoom gjør. Det som må måles på nytt
  når vinduet endrer seg, måles dermed på nytt her også.
- **Uten støtte for `zoom` i nettleseren** er appen alltid 100 %, og valget vises ikke
  (`canScale`).
- Eldre motorer deler selv `getBoundingClientRect` på zoomen. Det MÅLES med et
  prøveelement, ikke gjettes av nettlesernavnet.

Forkastet: skalering av rot-skriften (det meste er px), `transform: scale` (faste lag
og rulling slutter å virke) og `initial-scale` i viewport-metaen (bare mobil, og ville
kommet i veien for brukerens egen knipezoom, som skal virke som før).

## I stilarket

`vw`/`vh`/`dvh` og `env()` måles i skjermens piksler også under zoom. Bruk
tokenene, som er «1 % av vinduet slik appen ser det»:

```css
max-height: calc(70 * var(--vh));     /* ikke 70vh */
```

`--safe-*` er delt på skalaen på samme måte ([`design-system.md`](design-system.md)).
De er registrert med `@property`, for `safeInsets()` leser dem som tall.

Mediespørringer skrives som før — `display.js` regner om px-grensene.
Den største forstørrelsen på den minste telefonen gir **246 app-piksler** (320 px i
130 %). Der gjelder `@media (max-width: 310px)`, som strammer toppmenyen, modalene
og tidsfeltene; fanenavnene har sin egen grense på 316 px. Ny UI skal prøves der.

## Berøringsflater

En nedskalert knapp er fortsatt noe en finger skal treffe. `--touch-row` lar feltet
på knapper som står alene i enden av en rad vokse, men aldri forbi radhøyden, så to
felt ikke overlapper. ≡ og trinnvelgeren i Utseende er minst 44 px på SKJERMEN i alle
størrelser: de er veien tilbake. Øvrige knapper følger skalaen brukeren har valgt.

## Tester

- `tests/display-size.test.js` — trinn og lagring, første bilde, ugyldige verdier,
  brekkpunkter og kolonner, menyplassering, dra-og-slipp, alle sju størrelser på
  smale skjermer, og antall hele listepunkter.
- `tests/autohide-menu.test.js` — den skjulte toppmenyen, også i 80 %.

Begge måler i skjermens piksler gjennom Playwright (`tests/display-fixture.js`), aldri
gjennom laget de skal kontrollere.
