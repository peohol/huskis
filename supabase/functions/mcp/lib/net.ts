// Grensene mot nettet: lesing av forespørsler med en fast øvre grense, og
// henting av klientmetadata (CIMD) fra en adresse en fremmed har valgt.
//
// CIMD-hentingen er en SSRF-flate: adressen kommer fra hvem som helst. Vi
// slår derfor opp navnet selv, avviser alt som ikke er en offentlig adresse,
// og kobler til NØYAKTIG den adressen vi sjekket (TLS mot vertsnavnet, så
// sertifikatet fortsatt må stemme). En egen DNS-sjekk før en vanlig fetch er
// ikke nok: fetch slår opp på nytt og kan få et annet svar (DNS-rebinding).
// Ingen omdirigeringer følges.

/**
 * Leser en strøm, men aldri mer enn `max` byte — uansett hva Content-Length
 * sier. `complete` kan avslutte lesingen før strømmen lukkes (et HTTP-svar
 * som er mottatt i sin helhet, fra en server som holder forbindelsen åpen).
 */
export async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number,
  complete?: (sofar: Uint8Array) => boolean): Promise<Uint8Array> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); throw new TooLarge(); }
    parts.push(value);
    if (complete) {
      const sofar = concat(parts, size);
      if (complete(sofar)) { await reader.cancel().catch(() => {}); return sofar; }
    }
  }
  return concat(parts, size);
}

export class TooLarge extends Error { constructor() { super('for stor'); } }

/** Forespørselens kropp som tekst, høyst `max` byte. */
export async function bodyText(req: Request, max: number): Promise<string> {
  return new TextDecoder().decode(await readCapped(req.body, max));
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---------------------------------------------------------------- adresser

const V4_BLOCKED: [number, number][] = [
  // [nettverk som 32-bits tall, prefikslengde]
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16],
  [0xac100000, 12], [0xc0000000, 24], [0xc0000200, 24], [0xc0586300, 24], [0xc0a80000, 16],
  [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24], [0xe0000000, 4], [0xf0000000, 4],
];

export function v4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  if (b.some((x) => x > 255)) return null;
  return ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
}

export function v6ToBytes(ip: string): number[] | null {
  let s = ip.replace(/^\[|\]$/g, '').toLowerCase();
  if (s.includes('%')) return null;
  // Innebygd IPv4 i slutten (::ffff:1.2.3.4).
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const n = v4ToInt(tail[1]);
    if (n === null) return null;
    s = s.slice(0, -tail[1].length) + ((n >>> 16).toString(16)) + ':' + ((n & 0xffff).toString(16));
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}

const zeros = (b: number[], from: number, to: number) => b.slice(from, to).every((x) => x === 0);
/** IPv4 skrevet som IPv6 (::ffff:a.b.c.d). */
export const isMappedV4 = (b: number[]) => zeros(b, 0, 10) && b[10] === 255 && b[11] === 255;

/** Er dette en offentlig adresse vi trygt kan koble til? Alt privat, lokalt, reservert eller ukjent avvises. */
export function isPublicIp(ip: string): boolean {
  const n4 = v4ToInt(ip);
  if (n4 !== null) {
    return !V4_BLOCKED.some(([net, len]) => ((n4 >>> (32 - len)) << (32 - len)) >>> 0 === net >>> 0);
  }
  const b = v6ToBytes(ip);
  if (!b) return false;
  // IPv4 innebygd (::ffff:a.b.c.d, ::a.b.c.d, 64:ff9b::a.b.c.d): vurderes som IPv4.
  if (isMappedV4(b) || zeros(b, 0, 12)
    || (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(b, 4, 12))) {
    return isPublicIp(b.slice(12).join('.'));
  }
  // Bare global unicast (2000::/3), og ikke dokumentasjon (2001:db8::/32), 6to4 (2002::/16) eller Teredo (2001::/32).
  if ((b[0] & 0xe0) !== 0x20) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;
  if (b[0] === 0x20 && b[1] === 0x02) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return false;
  return true;
}

export type Resolver = (host: string) => Promise<string[]>;

/** Navneoppslag med Denos egen resolver (A og AAAA). Andre feil enn «finnes ikke» logges med klassen. */
export const denoResolve: Resolver = async (host) => {
  const all: string[] = [];
  for (const type of ['A', 'AAAA'] as const) {
    try { all.push(...await Deno.resolveDns(host, type)); } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) console.warn('navneoppslag feilet', type, (e as Error)?.name || typeof e);
    }
  }
  return all;
};

/** Den første offentlige adressen — men bare når ALLE svarene er offentlige. */
export async function publicAddress(host: string, resolve: Resolver = denoResolve): Promise<string> {
  const ips = await resolve(host);
  if (!ips.length) throw new Error('navnet finnes ikke');
  if (!ips.every(isPublicIp)) throw new Error('adressen er ikke offentlig');
  return ips.find((ip) => v4ToInt(ip) !== null) || ips[0];
}

// ---------------------------------------------------------------- henting

function headerEnd(raw: Uint8Array): number {
  for (let i = 0; i + 3 < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) return i;
  }
  return -1;
}

/** Er HTTP-svaret mottatt i sin helhet (Content-Length nådd, eller den avsluttende 0-biten)? */
export function httpComplete(raw: Uint8Array): boolean {
  const end = headerEnd(raw);
  if (end < 0) return false;
  const head = new TextDecoder().decode(raw.subarray(0, end)).toLowerCase();
  const body = raw.length - (end + 4);
  if (/\r\ntransfer-encoding:[^\r]*chunked/.test(head)) {
    const tail = new TextDecoder().decode(raw.subarray(Math.max(end + 4, raw.length - 7)));
    return tail.endsWith('\r\n0\r\n\r\n') || (body === 5 && tail.endsWith('0\r\n\r\n'));
  }
  const cl = /\r\ncontent-length:\s*(\d+)/.exec(head);
  return cl ? body >= Number(cl[1]) : false;
}

/** Tolker et HTTP/1.1-svar (hele bytestrømmen). Følger ingen omdirigeringer. */
export function parseHttp(raw: Uint8Array, max: number): { status: number; body: Uint8Array } {
  const end = headerEnd(raw);
  if (end < 0) throw new Error('ufullstendig svar');
  const head = new TextDecoder().decode(raw.subarray(0, end)).split('\r\n');
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(head[0] || '');
  if (!m) throw new Error('ugyldig svar');
  const h = new Map<string, string>();
  for (const line of head.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) h.set(line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim());
  }
  let body = raw.subarray(end + 4);
  if ((h.get('content-encoding') || 'identity').toLowerCase() !== 'identity') throw new Error('komprimert svar');
  if ((h.get('transfer-encoding') || '').toLowerCase().includes('chunked')) {
    const parts: Uint8Array[] = []; let size = 0; let p = 0;
    for (;;) {
      let nl = -1;
      for (let i = p; i + 1 < body.length; i++) if (body[i] === 13 && body[i + 1] === 10) { nl = i; break; }
      if (nl < 0) throw new Error('ufullstendig svar');
      const len = parseInt(new TextDecoder().decode(body.subarray(p, nl)).split(';')[0].trim(), 16);
      if (!Number.isFinite(len) || len < 0) throw new Error('ugyldig svar');
      if (len === 0) break;
      if (nl + 2 + len > body.length) throw new Error('ufullstendig svar');
      size += len;
      if (size > max) throw new TooLarge();
      parts.push(body.subarray(nl + 2, nl + 2 + len));
      p = nl + 2 + len + 2;
    }
    body = concat(parts, size);
  } else if (h.has('content-length')) {
    const len = Number(h.get('content-length'));
    if (!Number.isInteger(len) || len < 0 || len > max) throw new TooLarge();
    if (body.length < len) throw new Error('ufullstendig svar');
    body = body.subarray(0, len);
  }
  if (body.length > max) throw new TooLarge();
  return { status: Number(m[1]), body };
}

/**
 * GET over HTTPS til en offentlig adresse vi selv har sjekket, med fast
 * tidsgrense og byte-grense. Kaster ved alt annet enn 200.
 */
export async function pinnedGet(url: string, max: number, timeoutMs = 5000, resolve: Resolver = denoResolve): Promise<Uint8Array> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port) throw new Error('bare https på standardporten');
  // Én frist for HELE hentingen: navneoppslag, tilkobling, TLS og lesing.
  // En tilkobling som først blir ferdig etter fristen, lukkes med en gang.
  let expired = false;
  const open = new Set<Deno.Conn | Deno.TlsConn>();
  const keep = <T extends Deno.Conn | Deno.TlsConn>(c: T): T => {
    if (expired) { try { c.close(); } catch { /* lukket */ } throw new Error('tidsavbrudd'); }
    open.add(c);
    return c;
  };
  const closeAll = () => { for (const c of open) { try { c.close(); } catch { /* lukket */ } } open.clear(); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { expired = true; closeAll(); reject(new Error('tidsavbrudd')); }, timeoutMs);
  });
  const work = (async () => {
    const ip = await publicAddress(u.hostname, resolve);
    if (expired) throw new Error('tidsavbrudd');
    const tcp = keep(await Deno.connect({ hostname: ip, port: 443 }));
    const conn = keep(await Deno.startTls(tcp, { hostname: u.hostname, alpnProtocols: ['http/1.1'] }));
    const req = `GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.hostname}\r\nAccept: application/json\r\n`
      + `Accept-Encoding: identity\r\nUser-Agent: Huskis-MCP\r\nConnection: close\r\n\r\n`;
    await conn.write(new TextEncoder().encode(req));
    // Hodene får litt plass i tillegg til selve dokumentet.
    const raw = await readCapped(conn.readable, max + 16_384, httpComplete).catch((e) => {
      if (e instanceof TooLarge) throw e;
      throw new Error('tilkoblingen ble brutt');
    });
    const res = parseHttp(raw, max);
    if (res.status !== 200) throw new Error(`metadata svarte ${res.status}`);
    return res.body;
  })();
  work.catch(() => {});   // en feil etter fristen skal ikke bli en uhåndtert avvisning
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
    closeAll();
  }
}
