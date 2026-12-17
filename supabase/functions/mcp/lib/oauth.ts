// OAuth 2.1-autorisasjonsserveren for KI-assistenter (docs/mcp.md, «Innlogging»).
//
//  * Metadata: RFC 9728 (beskyttet ressurs) og RFC 8414 (autorisasjonsserver).
//  * Klienter: Client ID Metadata Documents (CIMD — client_id er en https-URL
//    vi henter) og dynamisk registrering (RFC 7591). Alle er OFFENTLIGE
//    klienter (`none`) og må bruke PKCE S256.
//  * Autorisasjon: forespørselen lagres, og nettleseren sendes til appen, der
//    brukeren logger inn som vanlig og godkjenner (samtykkesiden). Appen får
//    tilbake klientens redirect med `code`, `state` og `iss` (RFC 9207).
//  * Token: ugjennomsiktige tokener, lagret som SHA-256. Tilgang i én time;
//    fornyelse i 90 døgn med rotasjon og gjenbruksdeteksjon.
//  * `resource` (RFC 8707) må være MCP-adressen; tokenet er bundet til den.
import { tx, type Sql } from './db.ts';
import {
  b64url, ipKeys, json, randomToken, redirect, sha256, sha256Hex,
} from './util.ts';
import { bodyText, pinnedGet, TooLarge } from './net.ts';

export const ACCESS_TTL_S = 3600;
export const REFRESH_TTL_S = 90 * 24 * 3600;
const REFRESH_GRACE_S = 60;      // en fornyelse som mistet svaret kan prøves på nytt
const CIMD_FRESH_MS = 24 * 3600 * 1000;
const CIMD_STALE_MS = 7 * 24 * 3600 * 1000;
export const SCOPE = 'huskis';

let issuerCache: { v: string; at: number } | null = null;

/** Utstederen er appens kanoniske origin (`app_config.app_url`) — én kilde, også for `iss` i SQL. */
export async function issuer(): Promise<string> {
  if (issuerCache && Date.now() - issuerCache.at < 300_000) return issuerCache.v;
  const v = await tx(async (t) => (await t`select public.mcp_issuer() as v`)[0].v as string);
  issuerCache = { v, at: Date.now() };
  return v;
}

export const resourceUrl = (iss: string) => `${iss}/mcp`;
export const prmUrl = (iss: string) => `${iss}/.well-known/oauth-protected-resource/mcp`;

export function protectedResourceMetadata(iss: string) {
  return {
    resource: resourceUrl(iss),
    authorization_servers: [iss],
    bearer_methods_supported: ['header'],
    scopes_supported: [SCOPE],
    resource_name: 'Huskis',
    resource_documentation: `${iss}/?open=mcp-help`,
  };
}

export function authServerMetadata(iss: string) {
  return {
    issuer: iss,
    authorization_endpoint: `${iss}/oauth/authorize`,
    token_endpoint: `${iss}/oauth/token`,
    registration_endpoint: `${iss}/oauth/register`,
    revocation_endpoint: `${iss}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    // Fornyelsestoken utstedes alltid; offline_access godtas fordi noen klienter ber om det.
    scopes_supported: [SCOPE, 'offline_access'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${iss}/?open=mcp-help`,
    ui_locales_supported: ['nb', 'en'],
  };
}

// ---------------------------------------------------------------- takt

/** Teller et treff for nøkkelen i et fast vindu. false = over grensen. */
export async function rateHit(t: Sql, key: string, limit: number, windowS: number): Promise<boolean> {
  const k = await sha256Hex('mcp-rate:' + key);
  const rows = await t`
    insert into public.mcp_rate as r (key, window_start, count) values (${k}, now(), 1)
    on conflict (key) do update set
      window_start = case when r.window_start < now() - make_interval(secs => ${windowS})
                          then now() else r.window_start end,
      count = case when r.window_start < now() - make_interval(secs => ${windowS})
                   then 1 else r.count + 1 end
    returning count`;
  return Number(rows[0].count) <= limit;
}

/** Grenser per adresse (påstått og faktisk, se ipKeys) og eventuelt for alle samlet. */
type Limit = { claimed: number; peer: number; all?: number; windowS: number };
export const LIMITS: Record<'reg' | 'auth' | 'tok', Limit> = {
  reg: { claimed: 30, peer: 100, all: 500, windowS: 3600 },
  auth: { claimed: 60, peer: 600, all: 3000, windowS: 600 },
  tok: { claimed: 120, peer: 1200, windowS: 600 },
};

async function withinLimits(t: Sql, req: Request, kind: keyof typeof LIMITS): Promise<boolean> {
  const l = LIMITS[kind];
  const ip = ipKeys(req);
  // Tre adskilte navnerom, så ingen avsenderverdi kan treffe en annen bøtte.
  if (!await rateHit(t, `${kind}-ip:${ip.claimed}`, l.claimed, l.windowS)) return false;
  if (!await rateHit(t, `${kind}-peer:${ip.peer}`, l.peer, l.windowS)) {
    console.warn('takt: forbindelsesgrensen nådd', kind);
    return false;
  }
  if (l.all && !await rateHit(t, `${kind}-all`, l.all, l.windowS)) {
    console.warn('takt: samlet grense nådd', kind);
    return false;
  }
  return true;
}

const tooMany = () => json({ error: 'slow_down', error_description: 'For mange forespørsler. Prøv igjen om litt.' },
  429, { 'Retry-After': '60' });

// ---------------------------------------------------------------- klienter

type Client = { id: string; kind: 'dcr' | 'cimd'; name: string; client_uri: string | null; redirect_uris: string[] };

// intent: og content: åpner vilkårlige Android-aktiviteter og -filer; jar:/view-source: pakker inn andre adresser.
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'filesystem:', 'ws:', 'wss:', 'ftp:',
  'intent:', 'content:', 'jar:', 'view-source:', 'chrome:', 'resource:']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Er dette en akseptabel redirect? https, http til egen maskin, eller en app-adresse. */
export function redirectAllowed(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false;
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return !!u.hostname;
  if (u.protocol === 'http:') return LOOPBACK.has(u.hostname);
  if (FORBIDDEN_SCHEMES.has(u.protocol)) return false;
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
}

/** Registrert redirect mot forespurt: eksakt, unntatt porten for http til egen maskin (RFC 8252 § 7.3). */
export function redirectMatches(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let a: URL;
  try { a = new URL(asked); } catch { return false; }
  if (a.protocol !== 'http:' || !LOOPBACK.has(a.hostname)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return u.protocol === 'http:' && u.hostname === a.hostname
        && u.pathname === a.pathname && u.search === a.search;
    } catch { return false; }
  });
}

function cimdUrlOk(id: string): boolean {
  let u: URL;
  try { u = new URL(id); } catch { return false; }
  if (u.protocol !== 'https:' || u.hash || u.username || u.password || u.port) return false;
  if (u.pathname === '/' || u.pathname === '') return false;
  const h = u.hostname;
  if (LOOPBACK.has(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith('[') || !h.includes('.')) return false;
  if (/\.(local|internal|localhost)$/i.test(h)) return false;
  return true;
}

/** Hentingen av CIMD-dokumenter (testene bytter den ut; nettet nås ikke derfra). */
export const cimdSource = { get: (url: string, max: number): Promise<Uint8Array> => pinnedGet(url, max) };

async function fetchCimd(id: string): Promise<Omit<Client, 'kind'>> {
  const buf = await cimdSource.get(id, CIMD_MAX_BYTES);
  const doc = JSON.parse(new TextDecoder().decode(buf));
  if (!doc || doc.client_id !== id) throw new Error('client_id i dokumentet stemmer ikke');
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((x: unknown) => typeof x === 'string') : [];
  if (!uris.length || uris.length > 20 || !uris.every(redirectAllowed)) throw new Error('ugyldige redirect_uris');
  // Huskis har bare offentlige klienter (PKCE, ingen klienthemmelighet). Et
  // dokument som foretrekker en annen metode, men oppgir at det også kan
  // bruke «none» (ChatGPT: private_key_jwt + none), godtas som offentlig —
  // metadataen vår annonserer bare «none», og token-endepunktet avviser
  // klientpåstander i stedet for å overse dem.
  const method = doc.token_endpoint_auth_method ?? 'none';
  const supported = Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported : [];
  if (method !== 'none' && !supported.includes('none')) throw new Error('bare offentlige klienter (none) støttes');
  return {
    id,
    name: String(doc.client_name || new URL(id).hostname).slice(0, 80),
    client_uri: typeof doc.client_uri === 'string' && doc.client_uri.startsWith('https://') ? doc.client_uri.slice(0, 300) : null,
    redirect_uris: uris,
  };
}

const CIMD_MAX_BYTES = 20_000;

type Lookup = { client: Client | null; fetch: boolean; stale: Client | null };

/** Slår opp klienten i databasen. `fetch`: CIMD-dokumentet må hentes (på nytt). */
async function lookupClient(t: Sql, clientId: string): Promise<Lookup> {
  const none = { client: null, fetch: false, stale: null };
  if (typeof clientId !== 'string' || !clientId || clientId.length > 500) return none;
  const rows = await t`select id, kind, name, client_uri, redirect_uris, fetched_at
                         from public.mcp_clients where id = ${clientId}`;
  const row = rows[0];
  if (!clientId.startsWith('https://')) return { ...none, client: row && row.kind === 'dcr' ? row : null };
  if (!cimdUrlOk(clientId)) return none;
  const age = row?.fetched_at ? Date.now() - new Date(row.fetched_at).getTime() : Infinity;
  if (row && age < CIMD_FRESH_MS) return { ...none, client: row };
  return { client: null, fetch: true, stale: row && age < CIMD_STALE_MS ? row : null };
}

/**
 * Henter et CIMD-dokument UTENFOR enhver databasetransaksjon (nettverket kan
 * bruke sekunder). null = kunne ikke hentes eller er ugyldig.
 */
async function fetchClient(clientId: string): Promise<Omit<Client, 'kind'> | null> {
  try { return await fetchCimd(clientId); } catch (e) {
    console.warn('CIMD-henting feilet', clientId, e instanceof TooLarge ? 'for stor' : String((e as Error)?.message || e).slice(0, 120));
    return null;
  }
}

async function storeCimd(t: Sql, c: Omit<Client, 'kind'>): Promise<Client> {
  await t`insert into public.mcp_clients (id, kind, name, client_uri, redirect_uris, fetched_at)
          values (${c.id}, 'cimd', ${c.name}, ${c.client_uri}, ${c.redirect_uris}, now())
          on conflict (id) do update set name = excluded.name, client_uri = excluded.client_uri,
            redirect_uris = excluded.redirect_uris, fetched_at = now()`;
  return { ...c, kind: 'cimd' };
}

// ---------------------------------------------------------------- registrering (RFC 7591)

export async function register(req: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try { body = JSON.parse(await bodyText(req, 20_000)); } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'invalid_client_metadata', error_description: 'for stor' }, 413);
    return json({ error: 'invalid_client_metadata', error_description: 'JSON forventet' }, 400);
  }
  if (!body || typeof body !== 'object') return json({ error: 'invalid_client_metadata', error_description: 'JSON forventet' }, 400);
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (!uris.length || uris.length > 20 || !uris.every((u) => typeof u === 'string' && redirectAllowed(u))) {
    return json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris må være https, http til egen maskin eller en app-adresse' }, 400);
  }
  const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code', 'refresh_token'];
  if (!grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')) {
    return json({ error: 'invalid_client_metadata', error_description: 'støttede grant_types: authorization_code, refresh_token' }, 400);
  }
  // deno-lint-ignore no-control-regex
  const name = String(body.client_name || 'KI-assistent').replace(/[\u0000-\u001f]/g, '').slice(0, 80);
  const clientUri = typeof body.client_uri === 'string' && body.client_uri.startsWith('https://') ? body.client_uri.slice(0, 300) : null;
  const id = randomToken('hkc_');
  const out = await tx(async (t) => {
    if (!await withinLimits(t, req, 'reg')) return null;
    await t`insert into public.mcp_clients (id, kind, name, client_uri, redirect_uris)
            values (${id}, 'dcr', ${name}, ${clientUri}, ${uris as string[]})`;
    return true;
  });
  if (!out) return tooMany();
  return json({
    client_id: id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: SCOPE,
  }, 201);
}

// ---------------------------------------------------------------- autorisasjon

/** Feil før tilbakeadressen er kjent: nettleseren kan ikke sendes tilbake til
 *  assistenten, så den sendes til appen, som forklarer (Supabase serverer ikke
 *  HTML fra funksjoner — en side herfra ville blitt vist som rå tekst). */
const appError = (iss: string, code: 'client' | 'redirect') => redirect(`${iss}/?mcp_auth_error=${code}`);

function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

export async function authorize(req: Request): Promise<Response> {
  const iss = await issuer();
  const q = new URL(req.url).searchParams;
  const clientId = q.get('client_id') || '';
  // 1) Takt og oppslag. 2) En eventuell henting av klientmetadata — utenfor
  // transaksjonen. 3) Lagring av klienten og forespørselen.
  const first = await tx(async (t) => {
    if (!await withinLimits(t, req, 'auth')) return 'limited' as const;
    return await lookupClient(t, clientId);
  });
  if (first === 'limited') return tooMany();
  let fetched: Omit<Client, 'kind'> | null = null;
  if (first.fetch) fetched = await fetchClient(clientId);
  return await tx(async (t) => {
    const client = fetched ? await storeCimd(t, fetched) : first.client || first.stale;
    if (!client) return appError(iss, 'client');
    let redirectUri = q.get('redirect_uri') || '';
    if (!redirectUri && client.redirect_uris.length === 1) redirectUri = client.redirect_uris[0];
    if (!redirectUri || !redirectMatches(client.redirect_uris, redirectUri)) {
      return appError(iss, 'redirect');
    }
    const state = q.get('state');
    const back = (error: string, desc: string) =>
      redirect(withParams(redirectUri, { error, error_description: desc, state, iss }));
    if (q.get('response_type') !== 'code') return back('unsupported_response_type', 'response_type=code kreves');
    const challenge = q.get('code_challenge') || '';
    if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
      return back('invalid_request', 'PKCE med S256 kreves');
    }
    const resource = q.get('resource') || resourceUrl(iss);
    if (!resourceOk(resource, iss)) return back('invalid_target', 'resource må være ' + resourceUrl(iss));
    if (state && state.length > 2000) return back('invalid_request', 'state er for lang');
    const rows = await t`insert into public.mcp_auth_requests
        (client_id, redirect_uri, state, code_challenge, scope, resource)
      values (${client.id}, ${redirectUri}, ${state}, ${challenge}, ${(q.get('scope') || SCOPE).slice(0, 200)}, ${resourceUrl(iss)})
      returning id`;
    return redirect(`${iss}/?mcp_auth=${rows[0].id}`);
  });
}

function resourceOk(r: string, iss: string): boolean {
  const want = resourceUrl(iss);
  return r === want || r === want + '/';
}

// ---------------------------------------------------------------- token

const tokenError = (error: string, desc: string, status = 400) =>
  json({ error, error_description: desc }, status);

/** Skjemaet i token- og tilbakekallingskallene, høyst 20 kB (kaster TooLarge). */
async function readForm(req: Request): Promise<Record<string, string>> {
  const ct = req.headers.get('content-type') || '';
  const out: Record<string, string> = {};
  const text = await bodyText(req, 20_000);
  if (ct.includes('application/json')) {
    let b: unknown = {};
    try { b = JSON.parse(text); } catch { /* tomt skjema */ }
    for (const [k, v] of Object.entries((b && typeof b === 'object') ? b : {})) if (typeof v === 'string') out[k] = v;
  } else {
    new URLSearchParams(text).forEach((v, k) => { out[k] = v; });
  }
  // client_secret_basic: client_id kan komme i Authorization-hodet.
  const auth = req.headers.get('authorization') || '';
  if (!out.client_id && auth.toLowerCase().startsWith('basic ')) {
    try { out.client_id = decodeURIComponent(atob(auth.slice(6).trim()).split(':')[0]); } catch { /* ignore */ }
  }
  return out;
}

async function issuePair(t: Sql, grantId: string, family: string, resource: string) {
  const access = randomToken('hka_');
  const refresh = randomToken('hkr_');
  await t`insert into public.mcp_tokens (hash, grant_id, kind, family, resource, expires_at) values
    (${await sha256Hex(access)}, ${grantId}, 'access', ${family}, ${resource}, now() + make_interval(secs => ${ACCESS_TTL_S})),
    (${await sha256Hex(refresh)}, ${grantId}, 'refresh', ${family}, ${resource}, now() + make_interval(secs => ${REFRESH_TTL_S}))`;
  return {
    access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S,
    refresh_token: refresh, scope: SCOPE,
  };
}

const formTooLarge = () => tokenError('invalid_request', 'forespørselen er for stor', 413);

export async function token(req: Request): Promise<Response> {
  const iss = await issuer();
  let f: Record<string, string>;
  try { f = await readForm(req); } catch (e) { if (e instanceof TooLarge) return formTooLarge(); throw e; }
  return await tx(async (t) => {
    if (!await withinLimits(t, req, 'tok')) return tooMany();
    if (f.resource && !resourceOk(f.resource, iss)) return tokenError('invalid_target', 'resource må være ' + resourceUrl(iss));
    // Bare «none» annonseres; en klientpåstand vi ikke verifiserer, avvises.
    if (f.client_assertion || f.client_assertion_type) {
      return tokenError('invalid_client', 'bare offentlige klienter (none) støttes; send ingen client_assertion', 401);
    }
    if (f.grant_type === 'authorization_code') {
      const code = f.code || '';
      const rows = await t`select r.*, g.revoked_at, g.client_id as g_client
                             from public.mcp_auth_requests r
                             left join public.mcp_grants g on g.id = r.grant_id
                            where r.code_hash = ${await sha256Hex(code)} for update of r`;
      const r = rows[0];
      if (!r) return tokenError('invalid_grant', 'ukjent eller utløpt kode');
      if (r.status === 'used') {
        // En kode brukt to ganger kan bety at den er stjålet: alt den ga, trekkes.
        await t`delete from public.mcp_tokens where family = ${r.id}`;
        return tokenError('invalid_grant', 'koden er allerede brukt');
      }
      if (r.status !== 'approved' || new Date(r.expires_at).getTime() < Date.now() || r.revoked_at) {
        return tokenError('invalid_grant', 'ukjent eller utløpt kode');
      }
      // Offentlige klienter autentiserer seg ikke: client_id er da påkrevd (RFC 6749 4.1.3).
      if (f.client_id !== r.client_id) return tokenError('invalid_grant', f.client_id ? 'koden tilhører en annen klient' : 'client_id mangler');
      if (f.redirect_uri && f.redirect_uri !== r.redirect_uri) return tokenError('invalid_grant', 'redirect_uri stemmer ikke');
      const verifier = f.code_verifier || '';
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || b64url(await sha256(verifier)) !== r.code_challenge) {
        return tokenError('invalid_grant', 'PKCE-kontrollen feilet');
      }
      await t`update public.mcp_auth_requests set status = 'used' where id = ${r.id}`;
      await t`update public.mcp_clients set last_used_at = now() where id = ${r.client_id}`;
      return json(await issuePair(t, r.grant_id, r.id, r.resource));
    }
    if (f.grant_type === 'refresh_token') {
      const rows = await t`select k.*, g.client_id, g.revoked_at
                             from public.mcp_tokens k join public.mcp_grants g on g.id = k.grant_id
                            where k.hash = ${await sha256Hex(f.refresh_token || '')} and k.kind = 'refresh'
                            for update of k`;
      const k = rows[0];
      if (!k || k.revoked_at || new Date(k.expires_at).getTime() < Date.now()) {
        return tokenError('invalid_grant', 'fornyelsestokenet er ugyldig eller utløpt');
      }
      if (f.client_id && f.client_id !== k.client_id) return tokenError('invalid_grant', 'tokenet tilhører en annen klient');
      if (k.used_at) {
        const since = (Date.now() - new Date(k.used_at).getTime()) / 1000;
        if (since > REFRESH_GRACE_S) {
          // Gjenbruk av et rotert token: familien trekkes (mulig tyveri).
          await t`delete from public.mcp_tokens where family = ${k.family}`;
          return tokenError('invalid_grant', 'fornyelsestokenet er allerede brukt');
        }
        // Klienten mistet svaret på forrige fornyelse og prøver igjen: det
        // paret ble aldri mottatt, så det trekkes, og et nytt utstedes. Er
        // noe fra det nye paret alt brukt, har noen fått svaret — da gis
        // ingenting nytt.
        const newer = await t`select bool_or(used_at is not null) as used from public.mcp_tokens
                               where family = ${k.family} and hash <> ${k.hash} and created_at >= ${k.used_at}`;
        if (newer[0]?.used) {
          // Innenfor nådetiden kan det være klientens egen samtidige fornyelse:
          // ingen nye tokener, men familien trekkes ikke (det gjør gjenbruk
          // etter nådetiden, over).
          return tokenError('invalid_grant', 'fornyelsestokenet er allerede brukt');
        }
        await t`delete from public.mcp_tokens where family = ${k.family} and hash <> ${k.hash}
                  and created_at >= ${k.used_at}`;
      } else {
        await t`update public.mcp_tokens set used_at = now() where hash = ${k.hash}`;
      }
      return json(await issuePair(t, k.grant_id, k.family, k.resource));
    }
    return tokenError('unsupported_grant_type', 'støttet: authorization_code, refresh_token');
  });
}

// ---------------------------------------------------------------- tilbakekalling (RFC 7009)

export async function revoke(req: Request): Promise<Response> {
  let f: Record<string, string>;
  try { f = await readForm(req); } catch (e) { if (e instanceof TooLarge) return formTooLarge(); throw e; }
  if (f.token) {
    await tx(async (t) => {
      const rows = await t`select kind, family from public.mcp_tokens where hash = ${await sha256Hex(f.token)}`;
      if (!rows[0]) return;
      if (rows[0].kind === 'refresh') await t`delete from public.mcp_tokens where family = ${rows[0].family}`;
      else await t`delete from public.mcp_tokens where hash = ${await sha256Hex(f.token)}`;
    });
  }
  return json({});
}
