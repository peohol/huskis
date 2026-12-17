# Innlogging uten passord

Autoritativt for hvordan man kommer inn i Huskis. Appen har **ingen faste
passord**. Det finnes tre veier inn, og alle gir en vanlig Supabase-økt:

| Vei | Hvor | Hvordan |
|---|---|---|
| Engangskode på e-post | alle (web, Android-appen, forhåndsvisninger) | `signInWithOtp` → kode på e-post → `verifyOtp({ type: 'email' })` |
| Passkey | bare på `huskis.no` i en nettleser | `signInWithPasskey` / `registerPasskey` (supabase-js, eksperimentelt) |
| Logg inn med mobilen (QR) | alle | ny enhet viser kode/QR, en innlogget enhet godkjenner, `login-qr` bytter den mot en engangs innlogging |

Klientkoden står i `app.js`, seksjonen «Auth-UI: innlogging uten passord» og
kontoens «Passkeys på kontoen». Mock-backenden speiler alle tre
(`mock-backend.js`, «Innlogging uten passord»); `HK_MOCK.otp(e-post)` gir koden
en test skal skrive inn. Test: `tests/passwordless-login.test.js`.

## Engangskode på e-post

Skjemaet har tre trinn (`setAuthMode`): `login` og `register` ber om e-posten
(og fornavn + etternavn ved registrering), `code` ber om koden.

- **Logg inn** sender `shouldCreateUser: false`: en ukjent e-post får ingen kode,
  og skjemaet går over til registrering med e-posten utfylt.
- **Registrer deg** sender `shouldCreateUser: true` og
  `options.data.display_name = «Fornavn Etternavn»`, som `handle_new_user`
  leser (`docs/arkitektur-brukere-deling.md`). Kontoen blir først en konto når
  koden er bekreftet. Finnes e-posten fra før, får den en vanlig innloggingskode.
- Koden har seks sifre og gjelder i ti minutter (`supabase/auth/config.mjs`).
  Feltet tar bort mellomrom og bindestrek. «Send en ny kode» ugyldiggjør den
  forrige; Supabase begrenser hvor ofte en ny kode kan sendes.
- Begge kallene sender `emailRedirectTo: authRedirectUrl()` (se
  `docs/domains-and-urls.md`), fordi registreringsmalen også har en lenke for
  eldre klienter.

E-postene: Supabase sender malen **Magic link** til en konto som finnes og
**Confirm signup** til en ny. Begge viser `{{ .Token }}`; innloggingsmalen har
ingen lenke i det hele tatt (en lenke åpnes ofte i en annen nettleser, og
e-postskannere «klikker» lenker på forhånd). Malene ligger i
`supabase/email-templates/` og skrives av releasen.

## Passkeys

`passkeysAvailable()` feiler lukket: bare når nettleseren har WebAuthn, appen
ikke kjører i Android-skallet, og verten er den samme som `canonicalAppUrl()`
(`huskis.no`). Supabase binder passkeyen til `webauthn_rp_id = huskis.no` og
`webauthn_rp_origins = https://huskis.no` (begge avledet av `config.js` i
`supabase/auth/config.mjs`). Android-appen kjører fra `https://localhost`, og en
forhåndsvisning fra sin egen vert; en passkey laget der ville aldri virket, så
knappen og kontodelen vises ikke der. `?mock=1` slipper sjekken (mocken bruker
`localhost` som RP).

- **Legge til** (Konto › Rediger kontoopplysninger › Passkeys): krever en økt.
  Uten navn fra nettleseren får passkeyen enhetens navn («Chrome · macOS»), samme
  klassifikasjon som «Innloggede enheter».
- **Logge inn**: knappen på innloggingsskjermen. Avbryter brukeren nettleserens
  dialog, meldes ingenting.
- **Fjerne**: listen i Konto; kode på e-post virker alltid.

supabase-js 2.111 krever `auth: { experimental: { passkey: true } }` i
`createClient` (`ensureClient`).

`Permissions-Policy` i `vercel.json` må ikke nevne `publickey-credentials-get`
eller `-create`: da avviser nettleseren WebAuthn uten dialog, og knappen ser
død ut (`tests/security-headers.test.js` holder dem ute). Den lokale serveren
sender ikke headerne, så nettlesertestene fanger ikke dette.

## Logg inn med mobilen (QR)

```
ny enhet                       database (8i)                 innlogget enhet
hemmelighet s (32 byte)
login_request_start(sha256(s)) → kode ABCD-EFGH (3 min)
viser QR: <app>/?login=ABCDEFGH                              skanner QR / skriver koden i Konto
spør login_request_status        ←                           login_request_info → «Godkjenne?»
  hvert 2. sekund                                            login_request_approve (+2 min)
status = approved
login-qr {kode, s}  → login_request_claim (én gang) → generate_link (magiclink)
verifyOtp({ token_hash })  → økt for kontoen som godkjente
```

- **Hemmeligheten er det som gjør koden brukbar.** Serveren lagrer bare
  hashen; den som ser QR-koden kan godkjenne den, men ikke løse den inn.
  `login_request_status` svarer `unknown` på feil hemmelighet.
- **Godkjenningen spør alltid** (`approveLogin`): enhetsnavnet, hvor gammel
  forespørselen er (regnet på serveren) og koden, med fokus på «Avbryt».
- **En lenke er en adresse hvem som helst kan sende** — også med en kode de
  selv har laget, for å få deg til å logge DERES enhet inn på din konto.
  `?login=` tas derfor ut av adressen med en gang og holdes bare i minnet:
  - var fanen ikke innlogget da lenken ble åpnet (`settleLoginLink`, ved
    første kjente økttilstand), forkastes koden, og skjermen sier hvor koden
    kan tastes i stedet. Det kommer ingen godkjenning etter innloggingen.
    Det samme gjelder en adresse som også er en innloggingslenke fra Supabase
    (`authCallbackInUrl`: token eller feil i hash eller spørring), fordi økten
    da kommer fra adressen selv;
  - var den innlogget, åpnes bare Konto › «Logg inn på en annen enhet» med
    koden utfylt og en advarsel. Dialogen kommer først når brukeren trykker
    «Fortsett».
- **Enhetsnavnet er aldri fri tekst.** Startkallet er åpent for anon, så
  `login_device_norm` godtar bare «nettleser · plattform» fra appens eget
  vokabular (`CLIENT_BROWSERS`/`CLIENT_PLATFORMS` + «Huskis» for Android-appen;
  `tests/db-contract.test.js` holder listene like). Alt annet blir «ukjent
  enhet».
- Koden gjelder i tre minutter, en godkjent kode i to til, og den kan løses inn
  én gang. Utløpte rader ryddes når en ny forespørsel startes; høyst 1000 åpne
  forespørsler om gangen.
- `supabase/functions/login-qr/` kjører med service-nøkkelen: den kaller
  `login_request_claim` (bare service_role) og Auths admin-API
  (`generate_link`, `type: magiclink`) og gir tilbake `token_hash`, som klienten
  bytter mot en økt. Funksjonen tar ingen innlogging (`--no-verify-jwt`).
- Mens QR-panelet venter, regnes skjermen som «midt i noe»
  (`authFormDirty` → ingen automatisk reload, `docs/auto-update.md`).

## Passordene som fantes fra før

Appen har verken passordfelt eller passordkall, men passordene kontoene hadde
fra før virker fortsatt mot Supabase Auth. Det er med vilje, i en overgang:
Android-apper som ikke har fått den nye bundelen, og en web-release der de nye
veiene ikke virker i drift, har bare passord. Å slette passordene er
irreversibelt, så det skjer i et **eget, senere steg**: en trigger på
`auth.users` som tømmer ethvert passord i det det skrives, og en oppdatering som
tømmer dem som finnes. Det steget slås sammen først når kode på e-post, QR og
passkey er bekreftet i drift og den nye OTA-bundelen er ute.

## Oppsettet i Supabase er kode

`supabase/auth/config.mjs` er fasiten for innloggingsoppsettet i prosjektet:
kodelengde og levetid, emnefelt og maler for de to innloggings-e-postene, og
passkeys (på, RP-id og origin). Releasen (`.github/workflows/release.yml`, jobben
`innlogging`) deployer `login-qr`, kjører `config.mjs apply` (leser oppsettet,
endrer bare det som avviker, leser tilbake) og sjekker at funksjonen svarer og
at `passkeys_enabled` er på. Komponenten `innlogging` har eget
release-stempel (`docs/release-og-deploy.md`), så dette skjer bare når en av
filene endres. `node supabase/auth/config.mjs` uten argument viser hva som ville
blitt skrevet.
