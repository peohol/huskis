# Innlogging uten passord

Autoritativt for hvordan man kommer inn i Huskis. Huskis har **ingen faste
passord**. Det finnes tre veier inn, og alle gir en vanlig Supabase-økt:

| Vei | Hvor | Hvordan |
|---|---|---|
| Engangskode på e-post | alle (web, Android-appen, forhåndsvisninger) | `signInWithOtp` → kode på e-post → `verifyOtp({ type: 'email' })` |
| Passkey | `huskis.no` i en nettleser, og Android-appen når den er signert med en godkjent nøkkel | nettleseren: `signInWithPasskey` / `registerPasskey` (supabase-js, eksperimentelt); appen: de samme serverkallene i to steg, med Androids Credential Manager i midten |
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

`passkeysAvailable()` feiler lukket. I en nettleser: bare med WebAuthn og når
verten er den samme som `canonicalAppUrl()` (`huskis.no`) — en forhåndsvisning
har sin egen vert, og en passkey laget der ville aldri virket. I Android-appen:
bare når broen finnes og appens eget origin er godkjent (under). Ellers vises
verken knappen eller kontodelen. Supabase binder passkeyen til
`webauthn_rp_id = huskis.no`; `webauthn_rp_origins` er `https://huskis.no` pluss
de godkjente app-originene (alt avledet av `config.js` i
`supabase/auth/config.mjs`). `?mock=1` slipper vertssjekken (mocken bruker
`localhost` som RP).

- **Legge til** (Innstillinger › Innlogging og sikkerhet › Passkeys): krever en økt.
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

### Passkeys i Android-appen

WebView-en kjører fra `https://localhost` og kan aldri lage eller bruke en
passkey for `huskis.no` selv. Appen går derfor gjennom **Androids Credential
Manager** (broen `HuskisPasskey`, `HuskisPasskeyPlugin.java`), som signerer med
APPENS identitet: `clientDataJSON.origin` blir
`android:apk-key-hash:<base64url av SHA-256 over signeringssertifikatet>`
(`HuskisPasskeyOrigin.java`). `passkeyCeremony()` i `app.js` gjør det samme som
supabase-js i nettleseren, men med broen i midten:

```
appen                       Supabase Auth                  Credential Manager
passkey.startAuthentication  → options (rpId huskis.no)
                                                            get(options) → signert svar
passkey.verifyAuthentication → sjekker origin mot webauthn_rp_origins → økt
```

(Legge til: `startRegistration` → `create` → `verifyRegistration`.) Det virker
bare når FIRE steder er enige om nøkkelen, og **`androidPasskeyOrigins` i
`config.js` er den ene kilden**:

| Sted | Hva | Hvorfor |
|---|---|---|
| `config.js` | `androidPasskeyOrigins` | lista over godkjente app-nøkler |
| Auth-oppsettet | `webauthn_rp_origins` | Supabase godtar signaturen |
| `.well-known/assetlinks.json` på huskis.no | `get_login_creds` OG `handle_all_urls` for `no.huskis.app` med sertifikatets SHA-256 | Android utleverer passkeyen for `huskis.no` til appen. Play-tjenestene validerer RP ID mot `handle_all_urls`; uten den: «RP ID cannot be validated». Relasjonen åpner ingen lenker i appen så lenge manifestet ikke har et App Link-filter |
| appen | `info().origin` står i lista | ellers ingen knapp |

`tests/android-passkey.test.js` holder de fire like, og regner originet mot en
fasit regnet uavhengig av koden (det samme gjør `HuskisPasskeyOriginTest.java`).
`build.js` publiserer `.well-known/` som det ene skjulte navnet.

- **Bare en stabil signeringsnøkkel kan godkjennes.** Debug-APK-ene signeres
  med en tilfeldig nøkkel per bygg, og står aldri i lista. Appen som skal ha
  passkeys, er release-APK-en fra «Android release-AAB» (artifactet
  `huskis-release-apk`), signert med upload-nøkkelen; oppsummeringen der
  skriver ut originet som skal i `config.js`. Kommer appen i Google Play, er det
  Plays app-signeringsnøkkel som signerer — den legges til ved siden av.
- **Nøkkelen er en hemmelighet.** Den som har den, kan signere en app som får
  brukerens passkeys for Huskis. Den ligger bare i GitHub-secrets
  (`ANDROID_UPLOAD_*`, `docs/mobilapp-plan.md`, fase 6). Lekker den: ta originet
  ut av `config.js` og avtrykket ut av `assetlinks.json` — passkeyene selv er
  bundet til `huskis.no` og virker videre i nettleseren og i en app med ny nøkkel.
- **Lista er tom = av.** Ingen knapp i appen, og Auth-oppsettet er det samme
  som før.
- **Godkjent i dag:** upload-nøkkelen `huskis-upload` (SHA-256
  `85:F1:82:D0:…:D9:DB:9E:E7`), det vil si release-APK-en fra «Android release-AAB».
- Feilkoder fra broen: `cancelled` (brukeren lukket dialogen — ingen melding),
  `no_credential` (ingen passkey for Huskis på enheten — «Fant ingen
  passkey …»), `unsupported` (eldre enn Android 9) og `failed` (meldingen viser Androids
  egen begrunnelse, så en feil som bare skjer på telefonen kan forklares).
- Testet i nettleser med et falskt skall der den virtuelle autentikatoren
  spiller Credential Manager (`tests/passwordless-login.test.js`, F). At
  Android faktisk utleverer passkeyen, avgjøres bare på en telefon.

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
  - var den innlogget, åpnes bare Innstillinger › Innlogging og sikkerhet med
    koden utfylt og en advarsel. Dialogen kommer først når brukeren trykker
    «Fortsett».
- **Enhetsnavnet er aldri fri tekst.** Startkallet er åpent for anon, så
  `login_device_norm` godtar bare «nettleser · plattform» fra appens eget
  vokabular (`CLIENT_BROWSERS`/`CLIENT_PLATFORMS` + «Huskis» for Android-appen;
  `tests/db-contract.test.js` holder listene like). Alt annet blir «ukjent
  enhet».
- Koden gjelder i tre minutter, en godkjent kode i to til, og den kan løses inn
  én gang. Utløpte rader ryddes hvert minutt (`login_request_cleanup`).
- **Høyst 20 åpne forespørsler fra samme avsender** (adressen slik kanten ser
  den, IPv6 per /64) og 200 fra samme IPv6 /48. Avsendere uten kjent adresse
  deler et tak på 1000, og en konto kan ha høyst 20 godkjente om gangen. Hele tabellen har et vern på 20 000, så ett nett ikke kan
  stenge ute andre. Adressen lagres bare som hash, men en hash av en IPv4-adresse
  kan prøves fram: derfor fjernes den når koden godkjennes eller er utløpt, og
  står aldri sammen med en konto.
- **Den nye enheten sier hvilken konto det ble** (`flushQrWelcome`): den som så
  koden, kan ha godkjent den med sin egen konto.
- Går brukeren tilbake før innløsningen er ferdig, logges enheten ikke inn. Uten
  kontakt med serveren gir skjermen opp etter fem minutter.
- `supabase/functions/login-qr/` kjører med service-nøkkelen: den kaller
  `login_request_claim` (bare service_role) og Auths admin-API
  (`generate_link`, `type: magiclink`) og gir tilbake `token_hash`, som klienten
  bytter mot en økt. Funksjonen tar ingen innlogging (`--no-verify-jwt`).
- Mens QR-panelet venter, regnes skjermen som «midt i noe»
  (`authFormDirty` → ingen automatisk reload, `docs/auto-update.md`).

## Ingen passord — håndhevet i databasen

Triggeren `users_no_password` på `auth.users` tømmer ethvert passord i det det
skrives, og migreringen tømte dem som fantes. Supabase Auth har ingen egen
bryter for passordinnlogging ved siden av e-postkodene, og API-et tar fortsatt
imot `signUp({ password })`; uten triggeren kunne en eldre klient eller et
direkte API-kall laget et passord som kunne gjettes. Smoke-testen sjekker at
triggeren finnes og at ingen konto har et passord. Tømmingen rører bare
hashen: e-post, metadata, økter og refresh-tokener står (låst av
`supabase/tests/test-password-migration.sql`).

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
