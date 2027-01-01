// Små, rene hjelpere uten avhengigheter: koding, hashing, svar og feil.

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256(input: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(input)));
}

export async function sha256Hex(input: string): Promise<string> {
  return Array.from(await sha256(input), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Et ugjennomsiktig hemmelig token: prefiks + 32 tilfeldige byte. */
export function randomToken(prefix: string): string {
  return prefix + b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Stabil JSON (sorterte nøkler) — grunnlaget for hasher av argumenter. */
export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined)
    .map((k) => JSON.stringify(k) + ':' + stableJson(o[k])).join(',') + '}';
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** Svar som aldri skal mellomlagres (Vercel kan cache eksterne rewrites). */
export const NO_STORE = {
  'Cache-Control': 'no-store',
  'Pragma': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, apikey, x-client-info, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Protocol-Version',
  'Access-Control-Max-Age': '600',
};

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE, ...CORS, ...extra },
  });
}

export function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location, ...NO_STORE } });
}

/** En feil som skal nå agenten som en forståelig melding (verktøyfeil). */
export class ToolError extends Error {
  constructor(public code: string, message: string, public details?: Record<string, unknown>) {
    super(message);
  }
}

export const fail = (code: string, message: string, details?: Record<string, unknown>): never => {
  throw new ToolError(code, message, details);
};

/** Klippe tekst til et tak, med ellipse. */
export function clip(s: string, n: number): string {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s;
}

/** /64-nettet til en IPv6-adresse, i én skrivemåte uansett hvordan adressen er forkortet. */
function net64(v: string): string {
  const [head, tail] = v.toLowerCase().split('::').map((p) => p.split(':').filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/**
 * Adressene vi kan telle på, bare til takt (de hashes).
 * - `peer`: forbindelsen slik Supabases kant ser den (`cf-connecting-ip`,
 *   speilet i `x-real-ip`). Den kan ikke forfalskes, men for vanlig trafikk via
 *   huskis.no er den Vercels utgående adresse, som deles av mange.
 * - `claimed`: brukerens adresse slik Vercel videresender den. Den er riktig
 *   via huskis.no, men kan settes fritt av den som kaller funksjonen direkte.
 * Grensene settes derfor på BEGGE: en stram på `claimed` og en romsligere på
 * `peer`, så forfalskede hoder ikke gir fri takt. En IPv6-adresse telles som
 * /64-nettet sitt: én abonnent har hele nettet og kan bytte adresse fritt.
 */
export function ipKeys(req: Request): { claimed: string; peer: string } {
  const h = req.headers;
  const first = (v: string | null) => (v || '').split(',')[0].trim();
  // Bare noe som ser ut som en adresse telles; alt annet («*», tekst) er peer.
  const ip = (v: string) => /^[0-9.]{7,15}$/.test(v) ? v : /^(?=.*:)[0-9a-f:]{2,39}$/i.test(v) ? net64(v) : '';
  const peer = ip(first(h.get('cf-connecting-ip'))) || ip(first(h.get('x-real-ip'))) || 'ukjent';
  const claimed = ip(first(h.get('x-vercel-forwarded-for'))) || ip(first(h.get('x-forwarded-for'))) || peer;
  return { claimed, peer };
}

/**
 * Logger en uventet feil uten innhold: databasefeil kan bære brukerens tekst
 * i melding og detaljer (for eksempel en verdi som brøt en regel), så bare
 * koden og hvor den oppsto, logges.
 */
export function logError(where: string, e: unknown): void {
  const x = (e ?? {}) as Record<string, unknown>;
  if (typeof x.code === 'string' && /^[0-9A-Z]{5}$/.test(x.code)) {
    const pick = ['code', 'severity', 'routine', 'schema_name', 'table_name', 'column_name', 'constraint_name']
      .filter((k) => x[k] != null).map((k) => `${k}=${x[k]}`);
    console.error(where, 'databasefeil', pick.join(' '));
    return;
  }
  const name = e instanceof Error ? e.name : typeof e;
  // Bare rammelinjene: en flerlinjet melding (med mulig brukertekst) står før dem.
  const stack = e instanceof Error && e.stack
    ? e.stack.split('\n').filter((l) => l.startsWith('    at ')).slice(0, 5).join(' | ') : '';
  console.error(where, name, stack);
}
