#!/usr/bin/env node
/* ============================================================
   Supabase Auth-oppsettet for Huskis — som kode.

   Innloggingen er passordfri (docs/innlogging.md), og det hviler på noen
   innstillinger i Supabase Auth som ellers bare finnes i et dashboard:

     • e-postmalene må inneholde KODEN ({{ .Token }}), ikke bare en lenke;
     • koden er seks sifre og gjelder i ti minutter;
     • passkeys er slått på, bundet til huskis.no — fra nettsiden og fra
       Android-appene som er signert med en godkjent nøkkel
       (`androidPasskeyOrigins` i config.js).

   Denne fila er fasiten. Releasen (`.github/workflows/release.yml`, jobben
   «Innlogging») sender den til Supabase sitt Management API med
   `node supabase/auth/config.mjs apply` og leser innstillingene tilbake for å
   bekrefte dem. Uten argument skrives bare det som ville blitt sendt
   (malene forkortet), så en endring kan leses i en PR uten nøkler.

   RELYING PARTY-ID-EN ER BINDENDE. En passkey er kryptografisk bundet til
   `webauthn_rp_id`. Endres den, slutter hver eneste registrerte passkey å
   virke. Den hentes derfor fra den kanoniske adressen i config.js — samme
   kilde som resten av appen (docs/domains-and-urls.md) — og skal ikke byttes
   uten at det er meningen.

   Miljø (bare for `apply`): SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF.
   ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HER = path.dirname(fileURLToPath(import.meta.url));
const ROT = path.join(HER, '..', '..');
const MALER = path.join(HER, '..', 'email-templates');

/* Den kanoniske adressen leses fra config.js, ikke skrives opp igjen. */
export function kanoniskAdresse(kilde = fs.readFileSync(path.join(ROT, 'config.js'), 'utf8')) {
  const m = /canonicalAppUrl:\s*'([^']+)'/.exec(kilde);
  if (!m) throw new Error('fant ikke canonicalAppUrl i config.js');
  return new URL(m[1]);
}

/* Android-appens passkey-origin-er (docs/innlogging.md, «Passkeys i
   Android-appen»): `androidPasskeyOrigins` i config.js, lest ved å kjøre fila
   slik nettleseren gjør, ikke med et mønster. Formen kreves her, før noe sendes
   — et origin med en skrivefeil ville gått stille ut i produksjon og aldri
   matchet noen app. */
export const APP_ORIGIN = /^android:apk-key-hash:[A-Za-z0-9_-]{43}$/;
export function appOriginer(kilde = fs.readFileSync(path.join(ROT, 'config.js'), 'utf8')) {
  const window = {};
  vm.runInNewContext(kilde, { window });
  const liste = (window.HUSKIS_CONFIG && window.HUSKIS_CONFIG.androidPasskeyOrigins) || [];
  if (!Array.isArray(liste)) throw new Error('androidPasskeyOrigins i config.js er ikke en liste');
  const feil = liste.filter((o) => typeof o !== 'string' || !APP_ORIGIN.test(o));
  if (feil.length) throw new Error('ugyldig androidPasskeyOrigins i config.js: ' + feil.map(String).join(', '));
  return [...new Set(liste)];
}

function mal(fil) {
  return fs.readFileSync(path.join(MALER, fil), 'utf8');
}

/* Lengden og levetiden appen er laget for. Appen godtar 6–10 sifre, men
   skriver «seks sifre» — de to skal stemme. */
export const KODE_LENGDE = 6;
export const KODE_LEVETID_S = 600;

export function ønsket(originer = appOriginer()) {
  const app = kanoniskAdresse();
  return {
    mailer_otp_length: KODE_LENGDE,
    mailer_otp_exp: KODE_LEVETID_S,
    mailer_subjects_magic_link: '{{ .Token }} er koden din til Huskis · your Huskis code',
    mailer_templates_magic_link_content: mal('magic-link.html'),
    mailer_subjects_confirmation: '{{ .Token }} – bekreft e-posten din i Huskis · confirm your email',
    mailer_templates_confirmation_content: mal('confirm-signup.html'),
    passkey_enabled: true,
    webauthn_rp_display_name: 'Huskis',
    webauthn_rp_id: app.hostname,
    // Nettsiden først, så de godkjente app-nøklene. Supabase tar en
    // kommaseparert liste.
    webauthn_rp_origins: [app.origin, ...originer].join(','),
  };
}

/* Hvilke felter avviker i det Supabase svarer? Tekst sammenlignes uten
   forskjell i linjeskift på slutten; Management API-et kan legge til eller
   fjerne ett. */
export function avvik(ønsket, faktisk) {
  const norm = (v) => (typeof v === 'string' ? v.replace(/\s+$/, '') : v);
  return Object.keys(ønsket).filter((k) => (LISTEFELT.has(k)
    ? !sammeListe(ønsket[k], faktisk && faktisk[k])
    : norm(ønsket[k]) !== norm(faktisk && faktisk[k])));
}

/* Kommaseparerte lister sammenlignes som MENGDER: API-et kan svare med en
   annen rekkefølge eller mellomrom etter kommaene uten at noe er forskjellig. */
const LISTEFELT = new Set(['webauthn_rp_origins']);
function sammeListe(a, b) {
  const sett = (v) => new Set(String(v == null ? '' : v).split(',').map((x) => x.trim()).filter(Boolean));
  const x = sett(a), y = sett(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
}

async function api(metode, body) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  const ref = process.env.SUPABASE_PROJECT_REF;
  if (!token || !ref) throw new Error('SUPABASE_ACCESS_TOKEN og SUPABASE_PROJECT_REF må være satt');
  const res = await fetch('https://api.supabase.com/v1/projects/' + encodeURIComponent(ref) + '/config/auth', {
    method: metode,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const tekst = await res.text();
  if (!res.ok) throw new Error(metode + ' config/auth svarte ' + res.status + ': ' + tekst.slice(0, 300));
  return tekst ? JSON.parse(tekst) : {};
}

/* Supabase kan svare med de GAMLE verdiene en stund etter at endringen er
   lagret. Les derfor på nytt noen ganger før det regnes som en feil — en rød
   jobb her stopper hele utrullingen. Returnerer det som fortsatt avviker. */
export async function bekreft(mål, les, { forsøk = 8, pauseMs = 5000 } = {}) {
  let igjen = [];
  for (let i = 1; i <= forsøk; i++) {
    igjen = avvik(mål, await les());
    if (!igjen.length || i === forsøk) break;
    console.log('Venter på at Supabase viser: ' + igjen.join(', '));
    await new Promise((r) => setTimeout(r, pauseMs));
  }
  return igjen;
}

/* Bare feltene vi eier skrives ut — svaret fra API-et inneholder også
   SMTP-oppsettet, og det skal aldri havne i en logg. */
function vis(o) {
  const ut = {};
  for (const [k, v] of Object.entries(o)) {
    ut[k] = typeof v === 'string' && v.length > 120 ? v.slice(0, 60) + '… (' + v.length + ' tegn)' : v;
  }
  return ut;
}

async function hoved(modus) {
  const mål = ønsket();
  if (modus !== 'apply') {
    console.log(JSON.stringify(vis(mål), null, 2));
    return;
  }
  const før = await api('GET');
  const endres = avvik(mål, før);
  if (!endres.length) { console.log('Auth-oppsettet er allerede som i repoet.'); return; }
  console.log('Oppdaterer: ' + endres.join(', '));
  const patch = Object.fromEntries(endres.map((k) => [k, mål[k]]));
  await api('PATCH', patch);
  const igjen = await bekreft(mål, () => api('GET'));
  if (igjen.length) throw new Error('Supabase bekreftet ikke: ' + igjen.join(', '));
  console.log('Auth-oppsettet er oppdatert og bekreftet.');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  hoved(process.argv[2]).catch((e) => { console.error(e.message); process.exit(1); });
}
