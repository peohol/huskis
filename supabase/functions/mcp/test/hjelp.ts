// Testhjelpere: en lokal PostgreSQL med hele skjemaet (supabase/tests/local-stub.sql
// + users-and-sharing.sql), testbrukere, tilkoblinger og kall rett mot ruteren.
// Kjør via test/kjor.sh, som setter opp databasen og miljøvariablene.
import postgres from 'postgres';
import { handler } from '../lib/router.ts';
import { b64url, b64urlDecode, sha256 } from '../lib/util.ts';
import { N, Yjs } from '../lib/shared.ts';

export const ISS = 'https://huskis.test';   // app_config.app_url i testdatabasen (kjor.sh)
export const sql = postgres(Deno.env.get('MCP_DB_URL')!, { prepare: false, max: 2, onnotice: () => {} });

let n = 0;
export async function user(name = 'u'): Promise<string> {
  const email = `${name}-${Date.now()}-${n++}@test.huskis`;
  const r = await sql`insert into auth.users (email) values (${email}) returning id`;
  return r[0].id;
}

/** Kjør SQL som en bestemt bruker (som appen ville gjort det). */
export async function asUser(uid: string, fn: (t: any) => Promise<any>): Promise<any> {
  return await sql.begin(async (t: any) => {
    await t`select set_config('request.jwt.claim.sub', ${uid}, true), set_config('request.jwt.claims', ${JSON.stringify({ sub: uid, role: 'authenticated' })}, true)`;
    await t.unsafe('set local role authenticated');
    return await fn(t);
  });
}

/** Full OAuth-flyt: registrering, autorisasjon, samtykke som brukeren, token. */
let klienter = 0;
export async function connect(uid: string, perms = ['read', 'create', 'edit', 'delete', 'shared'], scope: unknown[] = [], name = 'Testassistent') {
  const redirect = 'https://klient.test/callback';
  // Hver testklient fra sin egen adresse gjennom hele flyten: taktgrensene per IP testes for seg (oauth.test.ts).
  const ip = { 'x-real-ip': '10.0.' + (++klienter >> 8 & 255) + '.' + (klienter & 255) };
  const reg = await call('POST', '/mcp/oauth/register', { redirect_uris: [redirect], client_name: name }, ip);
  if (reg.status !== 201) throw new Error('register ' + reg.status + JSON.stringify(reg.body));
  const clientId = reg.body.client_id;
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await sha256(verifier));
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirect, state: 'st', code_challenge: challenge, code_challenge_method: 'S256', resource: ISS + '/mcp' });
  const auth = await handler(new Request(`http://x/mcp/oauth/authorize?${q}`, { headers: ip }));
  const loc = auth.headers.get('location') || '';
  const reqId = new URL(loc).searchParams.get('mcp_auth');
  if (!reqId) throw new Error('authorize: ' + auth.status + ' ' + loc + ' ' + await auth.text());
  const ok = await asUser(uid, (t) => t`select public.mcp_auth_approve(${reqId}::uuid, ${perms}::text[], ${t.json(scope)}, ${name}) as r`);
  const back = new URL(ok[0].r.redirect);
  const tok = await form('/mcp/oauth/token', { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, resource: ISS + '/mcp' }, ip);
  if (tok.status !== 200) throw new Error('token ' + JSON.stringify(tok.body));
  return { clientId, grantId: ok[0].r.grant_id, access: tok.body.access_token, refresh: tok.body.refresh_token, redirect, back };
}

export async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await handler(new Request('http://x' + path, {
    method, headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const text = await res.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

export async function form(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await handler(new Request('http://x' + path, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields),
  }));
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Ett verktøykall. Returnerer structuredContent (og isError). */
export async function tool(access: string, name: string, args: unknown = {}) {
  const r = await call('POST', '/mcp', { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }, { authorization: 'Bearer ' + access });
  if (r.status !== 200) return { http: r.status, ...r.body };
  if (r.body.error) return { rpcError: r.body.error };
  return { ...r.body.result.structuredContent, isError: r.body.result.isError };
}

/** «Appen» åpner notatet: laster CRDT-loggen slik en enhet gjør. */
export async function appOpen(u: string, noteId: string) {
  const res = await asUser(u, (t) => t`select public.note_crdt_load(${noteId}::uuid) as r,
                                              (select body from public.notes where id = ${noteId}) as body`);
  const updates = res[0].r?.updates || [];
  // Tom logg: appen sår det samme deterministiske frøet som serveren ville sådd.
  const ydoc = updates.length ? new Yjs.Doc() : N.noteYSeed(res[0].body);
  for (const x of updates) Yjs.applyUpdate(ydoc, b64urlDecode(x.u));
  const sv = updates.length ? Yjs.encodeStateVector(ydoc) : new Uint8Array([0]);
  N.noteYRandomizeClient(ydoc);
  return { ydoc, sv };
}

/**
 * … og sender det brukeren skrev, som en vanlig enhet (diff + projeksjon).
 * `projection: false`: bare CRDT-raden — projeksjonen kommer i et senere
 * kall, eller taper for en nyere skriving fra en annen enhet.
 */
export async function appPush(u: string, noteId: string, app: { ydoc: any; sv: Uint8Array }, projection = true) {
  const upd = Yjs.encodeStateAsUpdate(app.ydoc, app.sv);
  await asUser(u, async (t) => {
    await t`select public.note_crdt_push(${noteId}::uuid, ${t.json([{ id: crypto.randomUUID(), u: b64url(upd) }])})`;
    if (projection) await t`update public.notes set body = ${t.json(N.noteYDoc(app.ydoc))}, ts = ${Date.now() + 1000}, org = 'd-app' where id = ${noteId}`;
  });
}

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error('FEIL: ' + msg);
}
export function eq(a: unknown, b: unknown, msg: string) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`FEIL: ${msg}\n  fikk:    ${x}\n  ventet:  ${y}`);
}
