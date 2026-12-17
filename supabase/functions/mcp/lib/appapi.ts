// Appens egne innganger til funksjonen, autentisert med brukerens vanlige
// Supabase-innlogging (ikke et MCP-token). I dag bare angring fra
// Aktivitet-visningen: angringen må skrive notater gjennom CRDT-en, og den
// logikken bor her.
import { tx } from './db.ts';
import { undoActivity } from './activity.ts';
import { isUuid, json, ToolError } from './util.ts';
import { bodyText, TooLarge } from './net.ts';

async function userFromJwt(req: Request): Promise<string | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '');
  if (!m) return null;
  const base = Deno.env.get('SUPABASE_URL');
  let key = Deno.env.get('SUPABASE_ANON_KEY') || '';
  if (!key) {
    try { key = Object.values(JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}'))[0] as string || ''; } catch { /* ignore */ }
  }
  if (!base || !key) return null;
  const res = await fetch(`${base}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${m[1]}`, apikey: key },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) return null;
  const u = await res.json().catch(() => null);
  return isUuid(u?.id) ? u.id : null;
}

export async function handleAppApi(req: Request, path: string): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const uid = await userFromJwt(req);
  if (!uid) return json({ error: 'unauthorized' }, 401);
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(await bodyText(req, 10_000)) || {}; } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'too_large' }, 413);
  }
  if (path === 'undo') {
    if (!isUuid(body.activity_id)) return json({ error: 'invalid', message: 'activity_id mangler' }, 400);
    try {
      const out = await tx((t) => undoActivity(t, uid, body.activity_id as string, { partial: !!body.partial, allowPurge: body.confirm_purge === true }));
      return json(out);
    } catch (e) {
      if (e instanceof ToolError) return json({ error: e.code, message: e.message, details: e.details ?? null }, 409);
      throw e;
    }
  }
  return json({ error: 'not_found' }, 404);
}
