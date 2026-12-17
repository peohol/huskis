# Auth-e-postmalene

Sendes av **Supabase Auth sin egen mailer** (via SMTP-avsenderen), ikke via
Resend. Resend-e-postene (delingsinvitasjoner) bygges i `send_invite_email()` i
`../users-and-sharing.sql` og har samme utseende.

**To av malene synkes av releasen** — innloggingskoden: `magic-link.html` og
`confirm-signup.html` skrives til prosjektet av `../auth/config.mjs` sammen med
resten av innloggingsoppsettet (kodelengde, levetid, passkeys), og det skjer
når en av dem endres (`docs/innlogging.md`). De andre er fortsatt **utkast for
manuell copy-paste** inn i Supabase Dashboard → **Authentication → Email
Templates**; en endring i dem får ingen effekt før noen limer den inn.

## Hvilken fil hører til hvilket felt

| Fil | Dashboard-felt | Type | Hvordan den kommer i drift |
|---|---|---|---|
| `magic-link.html` | **Magic link** | innloggingskoden til en konto som finnes — bare `{{ .Token }}` | releasen |
| `confirm-signup.html` | **Confirm signup** | koden til en ny konto, `{{ .Token }}` + lenke for eldre klienter | releasen |
| `change-email-address.html` | **Change email address** | handling — må ha lenke | manuelt |
| `email-changed-notification.html` | **Email address changed** | varsel — ingen lenke | manuelt |
| `reset-password.html` | **Reset password** | handling — må ha lenke | manuelt; appen ber aldri om den (ingen passord) |

Innloggingsmalene har med vilje KODEN og ikke en lenke: en lenke åpnes ofte i
en annen nettleser enn den brukeren logger inn i (og noen e-postskannere
«klikker» lenker på forhånd), mens en kode skrives inn der brukeren står.

*Change email address* og *Reset password* er *authentication emails* med
lenke: de sendes fordi noen skal gjøre noe, og **må** inneholde
`{{ .ConfirmationURL }}`. Den siste er et
*security notification email*: den sendes etter at endringen er gjennomført,
sendes kun hvis sikkerhetsvarsler er slått på for prosjektet, og har med vilje
verken knapp eller lenke.

**De to siste er lette å bytte om, og konsekvensen er alvorlig.** Havner
varselteksten («adressen din ble endret fra … til …») i *Change email address*,
mister den malen `{{ .ConfirmationURL }}` — og da kan ingen fullføre et
adressebytte i det hele tatt. Brukeren får en e-post som sier at noe skjedde,
uten noe å trykke på, og `auth.updateUser({ email })` i konto-modalen lander
aldri.

## Variablene er ikke felles

Hver mal har sitt eget sett. En variabel som ikke finnes i malen rendres som
**tom tekst** — ingen feilmelding, bare et hull i setningen.

| Variabel | Finnes i |
|---|---|
| `{{ .ConfirmationURL }}` | alle *authentication*-malene |
| `{{ .Email }}` | alle — men betyr **nåværende** adresse i `Change email address`, og **den nye** i `Email address changed` |
| `{{ .NewEmail }}` | KUN `Change email address` |
| `{{ .OldEmail }}` | KUN `Email address changed` |
| `{{ .Token }}` | alle *authentication*-malene — innloggingskoden i `magic-link` og `confirm-signup` |
| `{{ .TokenHash }}`, `{{ .SiteURL }}` | alle *authentication*-malene (ikke i bruk her) |

## Lenken skal alltid være `{{ .ConfirmationURL }}`

Aldri en manuelt sammensatt `{{ .SiteURL }}/noe`. `ConfirmationURL` bærer
allerede returadressen klienten sendte (`authRedirectUrl()` i `app.js`, satt av
`emailRedirectTo`/`redirectTo`); bygger man lenken selv, overstyres det
tiltenkte målet. Se `../../docs/domains-and-urls.md`.

## Språk: malene er TOSPRÅKLIGE

Supabase Auth har ÉN mal per felt for hele prosjektet. Den kan ikke velges per
mottaker: malen rendres av Supabase sin egen mailer, som verken kjenner
`user_metadata.lang` eller noe annet om mottakeren utover variablene i tabellen
over. Det finnes altså ingen måte å sende «samme e-post, på mottakerens språk»
herfra.

Derfor står **både norsk og engelsk i samme e-post**: norsk seksjon først, en
tynn skillelinje, så den engelske — og en bunntekst med begge språkene. På
handlings-e-postene har hver seksjon sin egen knapp, men BEGGE peker på den
samme `{{ .ConfirmationURL }}`; det er én handling, presentert to ganger.

Delingsinvitasjonene er noe annet: de bygges av `send_invite_email()` i
`../users-and-sharing.sql`, som leser mottakerens `user_metadata.lang` og
skriver HELE e-posten på ett språk. Se `../../docs/sprak.md`.

Legger du til en tekst i en av malene her, legg den til på BEGGE språk — en
seksjon som bare finnes på norsk gir en engelsk leser et hull i meldingen.

## Utseendet

Alle deler samme oppbygning, og en ny mal skal kopiere den:

- ytre flate `#667788`, hvitt kort med `border-radius: 18px`
- toppbånd med logo (`https://huskis.no/assets/email/huskis-logo-v1.png`) + ordmerket, se
  «Logo-filnavnet er versjonert» under
- grønn etikett i versaler, `<h1>`, brødtekst
- grønn knapp `#4d664d` (kun på handlings-e-poster), med fallback-lenke under
- bunntekst over en `#e3e7e3`-skillelinje

Tabell-layout og inline-stiler med vilje: e-postklienter (særlig Outlook)
støtter ikke moderne CSS. `bgcolor`-attributtet står ved siden av
`background-color` av samme grunn.

## Logo-filnavnet er versjonert

`assets/email/huskis-logo-v1.png` bærer et versjonsnummer i filnavnet, samme
begrunnelse som `vendor/` og `assets/fonts/` (se `docs/sikkerhetsheadere.md`):
e-postklienter (særlig Gmails egen bilde-proxy) cacher en bildehenting
permanent per URL, også en mislykket henting — en ny fil under samme
filnavn kan derfor forbli «ødelagt» hos mottakere lenge etter at kilden er
fikset. Endres logoen, legg inn en ny fil under et nytt versjonsnummer
(`-v2`, …) — ikke overskriv den gamle.

**Den uversjonerte `huskis-logo.png` skal bli liggende** helt til alle fire
feltene under er limt inn i Dashboard med den nye URL-en. `send_invite_email()`
(Resend) bytter URL med det samme migreringen kjører — ingen manuell
mellomstasjon. De fire Auth-malene her gjør IKKE det: draft-filen i repoet
peker allerede på den nye URL-en, men Dashboard fortsetter å sende den gamle
helt til noen limer inn på nytt (se advarselen øverst i denne fila). Fjernes
`huskis-logo.png` fra repoet før det er gjort, 404-er logoen i alle fire
live-malene — og i enhver allerede sendt e-post en mottaker åpner på nytt.
Fjern filen i en egen, senere commit når Dashboard er bekreftet oppdatert.

## Endrer du en mal

`magic-link.html` og `confirm-signup.html`: ingenting å lime inn — releasen
skriver dem og leser dem tilbake. De andre: lim den inn i Dashboard i samme
runde — ellers står repoet og produksjonen i utakt, og neste person tror
utseendet er live når det ikke er det. Send en testmelding fra flyten malen
hører til og kontroller at den lander på `https://huskis.no` med gyldig sesjon.
