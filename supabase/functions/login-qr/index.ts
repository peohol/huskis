/* ============================================================
   Edge-funksjonen `login-qr` — innløsningen ved innlogging med QR-kode.

   Flyten (docs/innlogging.md, «Logg inn med mobilen»):

     1. Den NYE enheten lager en tilfeldig hemmelighet, sender sha256 av den
        til `login_request_start()` og får en kode. Koden vises som QR og tekst.
     2. En enhet som ALLEREDE er innlogget skanner koden og godkjenner
        (`login_request_approve()`).
     3. Den nye enheten ser «approved» (`login_request_status()`) og kaller
        HIT med koden og hemmeligheten.
     4. Funksjonen løser inn godkjenningen (`login_request_claim()`, ÉN gang,
        bare med riktig hemmelighet) og lager en engangs innloggingsnøkkel for
        brukeren som godkjente — en magisk lenke uten e-post. Den nye enheten
        bytter den mot en økt med `auth.verifyOtp({ token_hash })`.

   Dette er den ENE delen som trenger prosjektets secret key: bare Auth sitt
   admin-API kan lage en innlogging for en annen enhet. Alt annet — hvem som
   får godkjenne, utløp, at innløsningen skjer én gang — avgjøres i
   databasen, der det er testet (supabase/tests/test-login.sql).

   AUTENTISERING. Kalleren har ingen økt (det er jo det som skal skaffes), så
   plattformens JWT-sjekk er slått av (`--no-verify-jwt`). Porten er
   hemmeligheten, som databasen sjekker mot hashen den fikk i steg 1.

   Miljø (settes av plattformen): SUPABASE_URL, og SUPABASE_SECRET_KEYS eller
   den gamle SUPABASE_SERVICE_ROLE_KEY.
   ============================================================ */
import { tjenesteHeadere } from '../push-send/auth.mjs';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Max-Age': '600',
};

function svar(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function env(navn: string): string {
  const v = Deno.env.get(navn);
  if (!v) throw new Error('mangler miljøvariabel ' + navn);
  return v;
}

/* Prosjektets secret key: den nye (`SUPABASE_SECRET_KEYS`, `default` først)
   foran den gamle JWT-nøkkelen — samme rekkefølge som push-send. */
function secretKey(): string {
  const rå = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (rå) {
    try {
      const d = JSON.parse(rå);
      if (d && typeof d === 'object') {
        if (typeof d.default === 'string' && d.default) return d.default;
        const første = Object.values(d).find((v) => typeof v === 'string' && v);
        if (typeof første === 'string') return første;
      }
    } catch { /* en ugyldig ordbok skal ikke felle den gamle veien */ }
  }
  return env('SUPABASE_SERVICE_ROLE_KEY');
}

async function kall(sti: string, init: RequestInit & { json?: unknown }): Promise<unknown> {
  const key = secretKey();
  const res = await fetch(env('SUPABASE_URL') + sti, {
    method: init.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...tjenesteHeadere(key) },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  if (!res.ok) throw new Error(sti.split('?')[0] + ' svarte ' + res.status + ': ' + (await res.text()).slice(0, 200));
  return await res.json();
}

function tekst(v: unknown, maks: number): string {
  return typeof v === 'string' ? v.slice(0, maks) : '';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return svar(405, { error: 'method_not_allowed' });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return svar(400, { error: 'bad_request' }); }
  const code = tekst(body && body.code, 32);
  const secret = tekst(body && body.secret, 200);
  if (!code || secret.length < 32) return svar(400, { error: 'bad_request' });

  try {
    // Ett kall, én gang: databasen låser raden og svarer null på alt annet
    // enn en godkjent, uløst og ikke utløpt kode med riktig hemmelighet.
    const uid = await kall('/rest/v1/rpc/login_request_claim', {
      method: 'POST', json: { p_code: code, p_secret: secret },
    });
    if (typeof uid !== 'string' || !uid) return svar(409, { error: 'not_approved' });

    const bruker = await kall('/auth/v1/admin/users/' + encodeURIComponent(uid), {}) as { email?: string };
    if (!bruker || !bruker.email) return svar(409, { error: 'not_approved' });

    // En magisk lenke UTEN e-post: admin-API-et lager nøkkelen og sender
    // ingenting. Den kan brukes én gang, og bare innen Auth sin egen frist.
    const lenke = await kall('/auth/v1/admin/generate_link', {
      method: 'POST', json: { type: 'magiclink', email: bruker.email },
    }) as { hashed_token?: string; properties?: { hashed_token?: string } };
    const hash = (lenke && (lenke.hashed_token || (lenke.properties && lenke.properties.hashed_token))) || '';
    if (!hash) throw new Error('generate_link svarte uten hashed_token');
    return svar(200, { token_hash: hash, type: 'magiclink' });
  } catch (e) {
    console.error('login-qr:', e instanceof Error ? e.message : e);
    return svar(500, { error: 'server_error' });
  }
});
