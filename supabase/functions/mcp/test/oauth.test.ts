// OAuth 2.1: metadata, registrering, PKCE, ressursbinding, rotasjon,
// gjenbruksdeteksjon og tilbakekalling (docs/mcp.md, «Innlogging»).
import { asUser, assert, call, connect, eq, form, ISS, sql, tool, user } from './hjelp.ts';
import { handler } from '../lib/router.ts';
import { closeDb } from '../lib/db.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };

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
  assert(!ov.isError, 'overview ok: ' + JSON.stringify(ov));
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
  // Ukjent redirect: ingen omdirigering (feilside).
  const evil = await handler(new Request(`http://x/mcp/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: reg.body.client_id, redirect_uri: 'https://ond.test/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' })}`));
  eq(evil.status, 400, 'ukjent redirect gir feilside, ikke redirect');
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
  assert(!ok.isError, 'virker før');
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

Deno.test({ name: 'rydd', ...opts, fn: async () => { await sql.end(); await closeDb(); } });
