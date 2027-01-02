// OAuth 2.1: metadata, registrering, PKCE, ressursbinding, rotasjon,
// gjenbruksdeteksjon og tilbakekalling (docs/mcp.md, «Innlogging»).
import { asUser, assert, call, connect, eq, form, ISS, sql, tool, user } from './hjelp.ts';
import { handler } from '../lib/router.ts';
import { cimdSource, LIMITS } from '../lib/oauth.ts';
import { httpComplete, isPublicIp, parseHttp, pinnedGet, readCapped, TooLarge } from '../lib/net.ts';
import { ipKeys, logError } from '../lib/util.ts';
import { b64url, sha256, sha256Hex } from '../lib/util.ts';
import { closeDb } from '../lib/db.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };
/** Kallet ble faktisk utført: verken verktøyfeil, HTTP-feil (401 o.l.) eller JSON-RPC-feil. */
const virker = (o: any) => !o.isError && !o.http && !o.rpcError;

Deno.test('metadata: beskyttet ressurs og autorisasjonsserver', opts, async () => {
  const prm = await call('GET', '/mcp/.well-known/oauth-protected-resource/mcp');
  eq(prm.body.resource, ISS + '/mcp', 'resource = MCP-adressen');
  eq(prm.body.authorization_servers, [ISS], 'issuer');
  const as = await call('GET', '/mcp/.well-known/oauth-authorization-server');
  eq(as.body.issuer, ISS, 'issuer');
  eq(as.body.code_challenge_methods_supported, ['S256'], 'bare S256');
  eq(as.body.client_id_metadata_document_supported, true, 'CIMD');
  eq(as.body.authorization_response_iss_parameter_supported, true, 'RFC 9207');
  assert(as.body.token_endpoint_auth_methods_supported.includes('none'), 'offentlige klienter');
});

Deno.test('uten token: 401 med WWW-Authenticate som peker på metadata', opts, async () => {
  const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  eq(r.status, 401, 'status');
  assert((r.headers.get('www-authenticate') || '').includes(`resource_metadata="${ISS}/.well-known/oauth-protected-resource/mcp"`), 'header');
  const bad = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer hka_falsk' });
  eq(bad.status, 401, 'ugyldig token');
});

Deno.test('hele flyten: kode, token, initialize, tools/list, iss i redirect', opts, async () => {
  const u = await user('a');
  const c = await connect(u);
  eq(c.back.searchParams.get('iss'), ISS, 'iss i autorisasjonssvaret');
  eq(c.back.searchParams.get('state'), 'st', 'state følger med');
  const init = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { authorization: 'Bearer ' + c.access });
  eq(init.body.result.protocolVersion, '2025-06-18', 'forhandlet versjon');
  assert(init.body.result.instructions.includes('DATA'), 'instruksen sier at innhold er data');
  const list = await call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { authorization: 'Bearer ' + c.access });
  assert(list.body.result.tools.length >= 5, 'verktøy finnes');
  for (const t of list.body.result.tools) {
    assert(t.inputSchema?.type === 'object', 'schema for ' + t.name);
    assert(typeof t.annotations?.readOnlyHint === 'boolean', 'readOnlyHint for ' + t.name);
  }
  const ov = await tool(c.access, 'get_overview');
  assert(virker(ov), 'overview ok: ' + JSON.stringify(ov));
});

Deno.test('PKCE: feil verifier og gjenbrukt kode avvises', opts, async () => {
  const u = await user('b');
  const redirect = 'https://klient.test/cb';
  const reg = await call('POST', '/mcp/oauth/register', { redirect_uris: [redirect] });
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: redirect, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
  const loc = (await handler(new Request(`http://x/mcp/oauth/authorize?${q}`))).headers.get('location')!;
  const id = new URL(loc).searchParams.get('mcp_auth');
  const ok = await asUser(u, (t) => t`select public.mcp_auth_approve(${id}::uuid, ${['read']}::text[], '[]'::jsonb) as r`);
  const code = new URL(ok[0].r.redirect).searchParams.get('code')!;
  const bad = await form('/mcp/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: reg.body.client_id, code_verifier: 'y'.repeat(43) });
  eq(bad.body.error, 'invalid_grant', 'feil verifier');
  // Plain og manglende metode avvises før samtykke.
  const plain = await handler(new Request(`http://x/mcp/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: redirect, code_challenge: 'x'.repeat(43), code_challenge_method: 'plain' })}`));
  assert((plain.headers.get('location') || '').includes('error=invalid_request'), 'plain avvist');
  // Ukjent redirect: aldri dit — nettleseren sendes til appens feilmelding.
  const evil = await handler(new Request(`http://x/mcp/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: 'https://ond.test/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`));
  eq(evil.headers.get('location'), ISS + '/?mcp_auth_error=redirect', 'ukjent redirect gir appens feilmelding, ikke redirect dit');
  // Feil ressurs.
  const res = await handler(new Request(`http://x/mcp/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: redirect, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: 'https://annen.test/mcp' })}`));
  assert((res.headers.get('location') || '').includes('error=invalid_target'), 'feil resource avvist');
});

Deno.test('refresh: rotasjon, gjenbruk trekker familien', opts, async () => {
  const u = await user('c');
  const c = await connect(u);
  const r1 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r1.status, 200, 'første fornyelse');
  assert(r1.body.refresh_token !== c.refresh, 'nytt fornyelsestoken');
  // Gjenbruk etter nådetiden: simuler at den gamle ble brukt for lenge siden.
  await sql`update public.mcp_tokens set used_at = now() - interval '5 minutes' where used_at is not null`;
  const r2 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r2.body.error, 'invalid_grant', 'gjenbruk avvist');
  const r3 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: r1.body.refresh_token, client_id: c.clientId });
  eq(r3.body.error, 'invalid_grant', 'hele familien er trukket');
  const dead = await tool(r1.body.access_token, 'get_overview');
  eq(dead.http, 401, 'tilgangstokenet fra familien er også dødt');
});

Deno.test('frakobling virker på neste kall, selv med gyldig token', opts, async () => {
  const u = await user('d');
  const c = await connect(u);
  const ok = await tool(c.access, 'get_overview');
  assert(virker(ok), 'virker før');
  await asUser(u, (t) => t`select public.mcp_grant_revoke(${c.grantId}::uuid)`);
  const r = await tool(c.access, 'get_overview');
  eq(r.http, 401, 'avvist etter frakobling');
  const f = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(f.body.error, 'invalid_grant', 'fornyelse avvist');
});

Deno.test('et token fra én bruker ser aldri en annen brukers data', opts, async () => {
  const a = await user('e'); const b = await user('f');
  await asUser(b, (t) => t`insert into public.ideas (id, owner_id, text, ts, org) values (gen_random_uuid(), ${b}, 'Bs hemmelighet', 1, 'd-b')`);
  const c = await connect(a);
  const s = await tool(c.access, 'search', { query: 'hemmelighet' });
  eq(s.total, 0, 'ingen treff hos A');
});

/** Autorisasjonskode godkjent av brukeren, ennå ikke vekslet inn. */
async function codeFor(uid: string) {
  const redirect = 'https://klient.test/cb2';
  const reg = await call('POST', '/mcp/oauth/register', { redirect_uris: [redirect] }, { 'x-real-ip': '10.9.0.' + Math.floor(Math.random() * 250) });
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: redirect, code_challenge: b64url(await sha256(verifier)), code_challenge_method: 'S256', resource: ISS + '/mcp' });
  const loc = (await handler(new Request(`http://x/mcp/oauth/authorize?${q}`))).headers.get('location')!;
  const ok = await asUser(uid, (t) => t`select public.mcp_auth_approve(${new URL(loc).searchParams.get('mcp_auth')}::uuid, ${['read']}::text[], '[]'::jsonb) as r`);
  const code = new URL(ok[0].r.redirect).searchParams.get('code')!;
  return { code, verifier, redirect, clientId: reg.body.client_id as string };
}
const exchange = (c: Awaited<ReturnType<typeof codeFor>>, extra: Record<string, string> = {}) => form('/mcp/oauth/token',
  { grant_type: 'authorization_code', code: c.code, redirect_uri: c.redirect, client_id: c.clientId, code_verifier: c.verifier, ...extra });

Deno.test('kode: brukt to ganger trekker tokenene den ga; client_id er påkrevd; feil resource avvises', opts, async () => {
  const u = await user('k');
  const c = await codeFor(u);
  const noClient = await form('/mcp/oauth/token', { grant_type: 'authorization_code', code: c.code, redirect_uri: c.redirect, code_verifier: c.verifier });
  eq(noClient.body?.error, 'invalid_grant', 'uten client_id');
  const wrongRes = await exchange(c, { resource: 'https://annen.test/mcp' });
  eq(wrongRes.body?.error, 'invalid_target', 'feil resource ved veksling');
  const first = await exchange(c);
  eq(first.status, 200, 'første veksling');
  assert(virker(await tool(first.body.access_token, 'get_overview')), 'tokenet virker');
  const again = await exchange(c);
  eq(again.body?.error, 'invalid_grant', 'andre veksling avvist');
  eq((await tool(first.body.access_token, 'get_overview')).http, 401, 'tilgangstokenet fra koden er trukket');
  const ref = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: c.clientId });
  eq(ref.body?.error, 'invalid_grant', 'fornyelsestokenet fra koden er trukket');
});

Deno.test('token: feil publikum gir 401; fornyelsestoken er ikke et tilgangstoken og omvendt', opts, async () => {
  const u = await user('l');
  const c = await connect(u);
  eq((await tool(c.refresh, 'get_overview')).http, 401, 'fornyelsestoken som bearer');
  const swap = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.access, client_id: c.clientId });
  eq(swap.body?.error, 'invalid_grant', 'tilgangstoken som fornyelsestoken');
  assert(virker(await tool(c.access, 'get_overview')), 'tokenet virker før publikum endres');
  await sql`update public.mcp_tokens set resource = 'https://annen.test/mcp' where hash = ${await sha256Hex(c.access)}`;
  eq((await tool(c.access, 'get_overview')).http, 401, 'token for en annen ressurs');
});

/** CIMD-dokumentet slik ChatGPT publiserer det (https://chatgpt.com/oauth/client.json):
 *  foretrekker private_key_jwt, men oppgir at det også kan bruke none. */
const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const CHATGPT_CB = 'https://chatgpt.com/connector_platform_oauth_redirect';
const chatgptDoc = (over: Record<string, unknown> = {}) => ({
  client_id: CHATGPT, client_name: 'ChatGPT', redirect_uris: [CHATGPT_CB],
  grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  token_endpoint_auth_signing_alg: 'RS256', jwks_uri: 'https://chatgpt.com/oauth/jwks.json', ...over,
});
async function medDokument<T>(docs: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const ekte = cimdSource.get;
  cimdSource.get = (u: string) => {
    const doc = docs[u];
    return doc ? Promise.resolve(new TextEncoder().encode(JSON.stringify(doc))) : Promise.reject(new Error('metadata svarte 404'));
  };
  try { return await fn(); } finally { cimdSource.get = ekte; }
}

Deno.test('CIMD: ChatGPT (private_key_jwt, men også none) kobler til som offentlig klient', opts, async () => {
  const u = await user('chatgpt');
  await sql`delete from public.mcp_clients where id = ${CHATGPT}`;
  const ip = { 'x-real-ip': '10.9.0.1' };
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const q = new URLSearchParams({ response_type: 'code', client_id: CHATGPT, redirect_uri: CHATGPT_CB, scope: 'huskis', state: 's1',
    code_challenge: b64url(await sha256(verifier)), code_challenge_method: 'S256', resource: ISS + '/mcp', ui_locales: 'nb-NO' });
  const auth = await medDokument({ [CHATGPT]: chatgptDoc() }, () => handler(new Request(`http://x/mcp/oauth/authorize?${q}`, { headers: ip })));
  const loc = new URL(auth.headers.get('location') || 'http://tom');
  eq(loc.origin + loc.pathname, ISS + '/', 'til samtykket i appen');
  const reqId = loc.searchParams.get('mcp_auth');
  assert(reqId, 'forespørsel lagret: ' + loc);
  const ok = await asUser(u, (t) => t`select public.mcp_auth_approve(${reqId}::uuid, ${['read']}::text[], '[]'::jsonb) as r`);
  const back = new URL(ok[0].r.redirect);
  eq(back.origin + back.pathname, CHATGPT_CB, 'tilbake til ChatGPT');
  const felt = { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: CHATGPT_CB, client_id: CHATGPT, code_verifier: verifier, resource: ISS + '/mcp' };
  // En klientpåstand vi ikke verifiserer, avvises — ikke stille oversett.
  const påstand = await form('/mcp/oauth/token', { ...felt, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'a.b.c' }, ip);
  eq([påstand.status, påstand.body.error], [401, 'invalid_client'], 'client_assertion avvist');
  const tok = await form('/mcp/oauth/token', felt, ip);
  eq(tok.status, 200, 'token som offentlig klient: ' + JSON.stringify(tok.body));
  const init = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { authorization: 'Bearer ' + tok.body.access_token });
  eq(init.status, 200, 'MCP svarer');
});

Deno.test('CIMD: et dokument uten none, og en ukjent klient, gir appens feilmelding', opts, async () => {
  const id = 'https://bare-jwt.example/client.json';
  await sql`delete from public.mcp_clients where id = ${id}`;
  const q = (cid: string) => new URLSearchParams({ response_type: 'code', client_id: cid, redirect_uri: CHATGPT_CB,
    code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: ISS + '/mcp' });
  const ip = { 'x-real-ip': '10.9.0.2' };
  const kun = await medDokument({ [id]: chatgptDoc({ client_id: id, token_endpoint_auth_methods_supported: ['private_key_jwt'] }) },
    () => handler(new Request(`http://x/mcp/oauth/authorize?${q(id)}`, { headers: ip })));
  eq([kun.status, kun.headers.get('location')], [302, ISS + '/?mcp_auth_error=client'], 'bare private_key_jwt avvist');
  const ukjent = await handler(new Request(`http://x/mcp/oauth/authorize?${q('hkc_finnesikke')}`, { headers: ip }));
  eq(ukjent.headers.get('location'), ISS + '/?mcp_auth_error=client', 'ukjent klient');
});

Deno.test('takt: 429 per adresse — forfalskede videresendingshoder gir ikke fri takt', opts, async () => {
  const ekte = { ...LIMITS.auth };
  LIMITS.auth = { claimed: 3, peer: 5, all: 10_000, windowS: 600 };
  try {
    const peer = '10.66.' + Math.floor(Math.random() * 250) + '.1';
    const hit = (h: Record<string, string>) => handler(new Request('http://x/mcp/oauth/authorize?client_id=hkc_finnesikke', { headers: h }));
    // Samme påståtte adresse: stopp etter 3.
    const fast = { 'cf-connecting-ip': peer + '0', 'x-vercel-forwarded-for': '203.0.113.9' };
    const a: number[] = [];
    for (let i = 0; i < 4; i++) a.push((await hit(fast)).status);
    eq(a, [302, 302, 302, 429], 'påstått adresse');
    // Ny påstått adresse hver gang, samme forbindelse: stopp etter 5 på forbindelsen.
    const b: number[] = [];
    for (let i = 0; i < 6; i++) b.push((await hit({ 'cf-connecting-ip': peer, 'x-vercel-forwarded-for': `198.51.100.${i}` })).status);
    eq(b, [302, 302, 302, 302, 302, 429], 'forbindelsen');
    const r = await hit({ 'cf-connecting-ip': peer, 'x-vercel-forwarded-for': '198.51.100.200' });
    eq(r.headers.get('retry-after'), '60', 'Retry-After');
  } finally { LIMITS.auth = ekte; }
  // Token-endepunktet og registreringen har de samme grensene.
  const tok = { ...LIMITS.tok };
  LIMITS.tok = { claimed: 1, peer: 100, windowS: 600 };
  try {
    const h = { 'x-real-ip': '10.67.' + Math.floor(Math.random() * 250) + '.1' };
    await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: 'hkr_x' }, h);
    eq((await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: 'hkr_x' }, h)).status, 429, 'token');
  } finally { LIMITS.tok = tok; }
});

Deno.test('takt: IPv6 telles per /64, uansett skrivemåte', opts, () => {
  const peer = (v: string) => ipKeys(new Request('http://x', { headers: { 'cf-connecting-ip': v } })).peer;
  const nett = '2001:db8:0:12::/64';
  for (const v of ['2001:db8:0:12::1', '2001:DB8:0000:0012:ffff:1:2:3', '2001:db8::12:0:0:0:9']) eq(peer(v), nett, v);
  eq(peer('2001:db8:0:13::1') === nett, false, 'nabonettet telles for seg');
  eq([peer('::1'), peer('fe80::1%eth0'), peer('*'), peer('a:b')], ['0:0:0:0::/64', 'fe80:0:0:0::/64', 'ukjent', 'ukjent'], 'kortform, sone og tekst');
  for (const v of ['203.0.113.9', '::ffff:203.0.113.9', '::FFFF:cb00:7109']) eq(peer(v), '203.0.113.9', v);
});

Deno.test('refresh: klientpåstand gir 401 invalid_client; et annet client_id avvises', opts, async () => {
  const c = await connect(await user('påstand'));
  const p = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId,
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'a.b.c' });
  eq([p.status, p.body.error], [401, 'invalid_client'], 'påstand');
  const annen = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: 'hkc_annen' });
  eq(annen.body.error, 'invalid_grant', 'annen klient');
  const ok = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(ok.status, 200, 'tokenet er ikke brent av forsøkene');
  const uten = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: ok.body.refresh_token });
  eq(uten.status, 200, 'uten client_id godtas: tokenet er bundet til tilkoblingen');
});

Deno.test('refresh: et nytt forsøk etter tapt svar virker — men gir ingenting når det nye paret alt er tatt i bruk', opts, async () => {
  const c = await connect(await user('nåde'));
  const r1 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r1.status, 200, 'første');
  // Svaret kom aldri fram: samme token igjen innen nådetiden gir et nytt par, og det forrige trekkes.
  const r2 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r2.status, 200, 'nytt forsøk');
  eq((await tool(r1.body.access_token, 'get_overview')).http, 401, 'det tapte paret er trukket');
  // Det nye paret tas i bruk …
  assert(virker(await tool(r2.body.access_token, 'get_overview')), 'r2 virker');
  // … så et nytt forsøk med det gamle tokenet gir ingen nye tokener. Innenfor
  // nådetiden kan det være klientens egen samtidige fornyelse: familien står.
  const r3 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r3.body.error, 'invalid_grant', 'ingen nye tokener');
  assert(virker(await tool(r2.body.access_token, 'get_overview')), 'det brukte paret virker fortsatt');
  // Etter nådetiden er det gjenbruk: hele familien trekkes.
  await sql`update public.mcp_tokens set used_at = now() - interval '5 minutes' where hash = ${await sha256Hex(c.refresh)}`;
  const r4 = await form('/mcp/oauth/token', { grant_type: 'refresh_token', refresh_token: c.refresh, client_id: c.clientId });
  eq(r4.body.error, 'invalid_grant', 'gjenbruk');
  eq((await tool(r2.body.access_token, 'get_overview')).http, 401, 'familien er trukket');
});

Deno.test('CIMD: kan dokumentet ikke hentes, brukes bare en rad som er hentet siste uke', opts, async () => {
  // Releasesjekken nullstiller fetched_at og stoler på at det tvinger fram en ekte henting.
  const id = 'https://finnes-ikke.invalid/x.json';
  const spør = async (hentet: string | null) => {
    await sql`insert into public.mcp_clients (id, kind, name, redirect_uris, fetched_at)
              values (${id}, 'cimd', 'Borte', ${[CHATGPT_CB]}, now() - ${hentet}::interval)
              on conflict (id) do update set fetched_at = excluded.fetched_at`;
    const q = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: CHATGPT_CB,
      code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: ISS + '/mcp' });
    const r = await medDokument({}, () => handler(new Request(`http://x/mcp/oauth/authorize?${q}`, { headers: { 'x-real-ip': '10.9.0.4' } })));
    return new URL(r.headers.get('location')!).searchParams;
  };
  eq((await spør(null)).get('mcp_auth_error'), 'client', 'aldri hentet (nullstilt)');
  eq((await spør('8 days')).get('mcp_auth_error'), 'client', 'for gammel');
  assert((await spør('2 days')).get('mcp_auth'), 'to døgn gammel godtas');
});

Deno.test('CIMD: hentingen skjer utenfor databasetransaksjonen', opts, async () => {
  const id = 'https://utenfor.example/client.json';
  await sql`delete from public.mcp_clients where id = ${id}`;
  let åpne = -1;
  const ekte = cimdSource.get;
  cimdSource.get = async () => {
    åpne = (await sql`select count(*)::int as n from pg_stat_activity
                       where datname = current_database() and state like 'idle in transaction%'`)[0].n;
    return new TextEncoder().encode(JSON.stringify(chatgptDoc({ client_id: id })));
  };
  try {
    const q = new URLSearchParams({ response_type: 'code', client_id: id, redirect_uri: CHATGPT_CB,
      code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: ISS + '/mcp' });
    const r = await handler(new Request(`http://x/mcp/oauth/authorize?${q}`, { headers: { 'x-real-ip': '10.9.0.3' } }));
    assert((r.headers.get('location') || '').includes('mcp_auth='), 'godtatt: ' + r.headers.get('location'));
  } finally { cimdSource.get = ekte; }
  eq(åpne, 0, 'ingen åpen transaksjon under hentingen');
});

Deno.test('SSRF: bare offentlige adresser, alle svar sjekkes, og vi kobler til den sjekkede adressen', opts, async () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '169.254.169.254', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1',
    '2001:db8::1', 'ff02::1', 'ikke-en-adresse']) {
    eq(isPublicIp(ip), false, ip);
  }
  for (const ip of ['1.1.1.1', '140.82.112.3', '2606:4700::6810:84e5', '::ffff:1.1.1.1']) eq(isPublicIp(ip), true, ip);
  // Navnet peker (også bare delvis) på noe internt: ingen tilkobling i det hele tatt.
  let koblet = false;
  const ektConnect = Deno.connect;
  (Deno as any).connect = () => { koblet = true; throw new Error('skulle ikke koble til'); };
  try {
    for (const svar of [['10.0.0.5'], ['1.1.1.1', '169.254.169.254'], []]) {
      let feil = '';
      try { await pinnedGet('https://rebind.example/c.json', 1000, 2000, () => Promise.resolve(svar)); } catch (e) { feil = String(e); }
      assert(/offentlig|finnes ikke/.test(feil), 'avvist: ' + svar + ' ' + feil);
    }
    eq(koblet, false, 'ingen tilkobling til en intern adresse');
    // En offentlig adresse: tilkoblingen går til nøyaktig den.
    let til = '';
    (Deno as any).connect = (o: { hostname: string }) => { til = o.hostname; throw new Error('stopp'); };
    await pinnedGet('https://ok.example/c.json', 1000, 2000, () => Promise.resolve(['93.184.216.34'])).catch(() => {});
    eq(til, '93.184.216.34', 'den sjekkede adressen');
  } finally { (Deno as any).connect = ektConnect; }
  // Ingen omdirigering, og grensen gjelder også når hodene lyver.
  const enc = (s: string) => new TextEncoder().encode(s);
  eq(parseHttp(enc('HTTP/1.1 302 Found\r\nLocation: http://10.0.0.1/\r\n\r\n'), 100).status, 302, 'omdirigering er bare en status');
  eq(new TextDecoder().decode(parseHttp(enc('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n'), 100).body), 'abcde', 'chunked');
  let stor = false;
  try { parseHttp(enc('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n80\r\n' + 'x'.repeat(128) + '\r\n0\r\n\r\n'), 100); } catch (e) { stor = e instanceof TooLarge; }
  assert(stor, 'chunked over grensen');
  stor = false;
  try { parseHttp(enc('HTTP/1.1 200 OK\r\n\r\n' + 'x'.repeat(200)), 100); } catch (e) { stor = e instanceof TooLarge; }
  assert(stor, 'uten lengde over grensen');
  stor = false;
  try { await readCapped(new Blob(['x'.repeat(5000)]).stream(), 1000); } catch (e) { stor = e instanceof TooLarge; }
  assert(stor, 'strømmen kuttes');
});

Deno.test('kroppen: grensen gjelder det som faktisk kommer, ikke Content-Length', opts, async () => {
  const c = await connect(await user('stor'));
  const stort = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { x: 'x'.repeat(1_100_000) } });
  const strøm = () => new Blob([stort]).stream();
  const r = await handler(new Request('http://x/mcp', { method: 'POST', body: strøm(),
    headers: { authorization: 'Bearer ' + c.access, 'content-type': 'application/json', 'content-length': '10' } }));
  eq(r.status, 413, 'MCP');
  const reg = await handler(new Request('http://x/mcp/oauth/register', { method: 'POST', body: strøm(), headers: { 'content-type': 'application/json' } }));
  eq(reg.status, 413, 'registrering');
  const tok = await handler(new Request('http://x/mcp/oauth/token', { method: 'POST', body: strøm(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }));
  eq(tok.status, 413, 'token');
});

Deno.test('redirect: intent: og content: godtas ikke', opts, async () => {
  for (const uri of ['intent://x#Intent;scheme=https;end', 'content://com.example/fil', 'jar:https://x/a!/b']) {
    const r = await call('POST', '/mcp/oauth/register', { redirect_uris: [uri] }, { 'x-real-ip': '10.9.1.' + Math.floor(Math.random() * 250) });
    eq(r.status, 400, uri);
  }
  const ok = await call('POST', '/mcp/oauth/register', { redirect_uris: ['com.example.app:/cb'] }, { 'x-real-ip': '10.9.2.' + Math.floor(Math.random() * 250) });
  eq(ok.status, 201, 'en vanlig app-adresse godtas');
});

Deno.test('CIMD: én frist for hele hentingen — også tregt navneoppslag og treg tilkobling', opts, async () => {
  const sakte = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));
  let t0 = Date.now(); let feil = '';
  try { await pinnedGet('https://sakte.example/c.json', 1000, 200, () => sakte(1500, ['93.184.216.34'])); } catch (e) { feil = String(e); }
  assert(/tidsavbrudd/.test(feil) && Date.now() - t0 < 1000, 'tregt navneoppslag: ' + feil + ' ' + (Date.now() - t0));
  const ekte = Deno.connect;
  let lukket = false;
  (Deno as any).connect = () => sakte(800, { close: () => { lukket = true; } });
  try {
    t0 = Date.now(); feil = '';
    try { await pinnedGet('https://sakte.example/c.json', 1000, 200, () => Promise.resolve(['93.184.216.34'])); } catch (e) { feil = String(e); }
    assert(/tidsavbrudd/.test(feil) && Date.now() - t0 < 700, 'treg tilkobling: ' + feil + ' ' + (Date.now() - t0));
    await sakte(900, null);
    eq(lukket, true, 'en tilkobling som blir ferdig etter fristen, lukkes');
  } finally { (Deno as any).connect = ekte; }
});


Deno.test('takt: den samlede grensen virker, og ingen avsenderverdi («*», tekst) treffer den', opts, async () => {
  const ekte = { ...LIMITS.auth };
  const n = async () => (await sql`select coalesce(max(count), 0)::int as n from public.mcp_rate where key = ${await sha256Hex('mcp-rate:auth-all')}`)[0].n;
  await sql`delete from public.mcp_rate where key = ${await sha256Hex('mcp-rate:auth-all')}`;
  LIMITS.auth = { claimed: 2, peer: 3, all: 6, windowS: 600 };
  try {
    const hit = (h: Record<string, string>) => handler(new Request('http://x/mcp/oauth/authorize?client_id=hkc_finnesikke', { headers: h }));
    const r = Math.floor(Math.random() * 200);
    // Én avsender med «*» og tekst som påstått adresse: teller som forbindelsen, stoppes der, og fyller ikke den samlede.
    const ut: number[] = [];
    for (const v of ['*', '*', 'auth-all', '*', '*']) ut.push((await hit({ 'cf-connecting-ip': `10.70.${r}.1`, 'x-vercel-forwarded-for': v })).status);
    eq(ut, [302, 302, 429, 429, 429], 'stoppet på forbindelsen (som da også er den påståtte)');
    assert(await n() <= 2, 'den samlede er ikke fylt av én avsender: ' + await n());
    // Det egentlige angrepet: én forbindelse roterer gyldige påståtte adresser, en annen
    // sender rare verdier. Hver forbindelse bidrar høyst sitt eget tak til den samlede.
    await sql`delete from public.mcp_rate where key = ${await sha256Hex('mcp-rate:auth-all')}`;
    for (let i = 1; i <= 10; i++) await hit({ 'cf-connecting-ip': `10.73.${r}.1`, 'x-vercel-forwarded-for': `203.0.113.${i}` });
    const rare = ['2001:db8::1, 1.2.3.4', '::ffff:1.2.3.4', '  1.2.3.4  ', '9'.repeat(5000), '', '-all', ':', '.'.repeat(15)];
    for (const v of rare) await hit({ 'cf-connecting-ip': `10.74.${r}.1`, 'x-vercel-forwarded-for': v });
    assert(await n() <= 2 * LIMITS.auth.peer, 'to forbindelser fyller ikke den samlede: ' + await n());
    await sql`delete from public.mcp_rate where key = ${await sha256Hex('mcp-rate:auth-all')}`;
    // Mange ulike avsendere: den samlede grensen slår inn for alle.
    const alle: number[] = [];
    for (let i = 0; i <= LIMITS.auth.all!; i++) alle.push((await hit({ 'cf-connecting-ip': `10.71.${r}.${i}` })).status);
    eq(alle.filter((x) => x === 429).length >= 1, true, 'samlet grense: ' + alle);
    eq((await hit({ 'cf-connecting-ip': `10.72.${r}.1` })).status, 429, 'også en ny avsender stoppes når den samlede er full');
  } finally {
    LIMITS.auth = ekte;
    await sql`delete from public.mcp_rate where key = ${await sha256Hex('mcp-rate:auth-all')}`;
  }
});

Deno.test('henting: et komplett svar leses ferdig selv om serveren holder forbindelsen åpen', opts, async () => {
  const enc = new TextEncoder();
  const åpen = (s: string) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode(s)); } });   // lukkes aldri
  const lest = await readCapped(åpen('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}'), 1000, httpComplete);
  eq(new TextDecoder().decode(parseHttp(lest, 100).body), '{}', 'Content-Length');
  const chunk = await readCapped(åpen('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n'), 1000, httpComplete);
  eq(new TextDecoder().decode(parseHttp(chunk, 100).body), '{}', 'chunked');
  eq(httpComplete(enc.encode('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab')), false, 'ikke ferdig');
});

Deno.test('logger: en uventet feil logges uten meldingen', opts, () => {
  const linjer: string[] = [];
  const ekte = console.error;
  console.error = (...a: unknown[]) => { linjer.push(a.map(String).join(' ')); };
  try {
    logError('test', new Error('hemmelig brukertekst\nlinje to med mer tekst'));
    logError('test', Object.assign(new Error('verdi «privat» brøt regelen'), { code: '23505', table_name: 'items', detail: 'Key (text)=(privat)' }));
  } finally { console.error = ekte; }
  const alt = linjer.join('\n');
  assert(!/hemmelig|linje to|privat/.test(alt), 'ingen meldingstekst: ' + alt);
  assert(/23505/.test(alt) && /items/.test(alt), 'koden og tabellen logges: ' + alt);
});

Deno.test({ name: 'rydd', ...opts, fn: async () => { await sql.end(); await closeDb(); } });
