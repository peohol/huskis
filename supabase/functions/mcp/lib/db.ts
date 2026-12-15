// Databaseforbindelsen og de to rollene ett verktøykall kjører i.
//
// Bokføringen (token, takt, idempotens, aktivitet) gjøres med plattformens
// egen forbindelse. Selve verktøyet kjøres i SAMME transaksjon, men som
// `authenticated` med brukerens claims: da er RLS, capability-funksjonene og
// LWW-vaktene den autoritative kontrollen — nøyaktig som for appen. Ingen
// brukeroperasjon gjøres med en rolle som går rundt RLS.
import postgres from 'npm:postgres@3.4.7';

// deno-lint-ignore no-explicit-any
export type Sql = any;

let pool: Sql = null;

export function db(): Sql {
  if (pool) return pool;
  const url = Deno.env.get('MCP_DB_URL') || Deno.env.get('SUPABASE_DB_URL');
  if (!url) throw new Error('SUPABASE_DB_URL mangler');
  pool = postgres(url, {
    prepare: false,            // transaksjonspooleren tåler ikke navngitte spørringer
    max: Number(Deno.env.get('MCP_DB_POOL') || 4),
    idle_timeout: 20,
    connect_timeout: 10,
    connection: { application_name: 'huskis-mcp' },
    onnotice: () => {},
    types: { bigint: postgres.BigInt },
  });
  return pool;
}

export async function closeDb() {
  if (pool) { await pool.end({ timeout: 2 }); pool = null; }
}

/** Én transaksjon med en øvre tidsgrense, så et hengende kall ikke holder låser. */
export function tx<T>(fn: (t: Sql) => Promise<T>, timeoutMs = 25000): Promise<T> {
  return db().begin(async (t: Sql) => {
    await t.unsafe(`set local statement_timeout = ${Math.floor(timeoutMs)}`);
    await t.unsafe(`set local lock_timeout = '8s'`);
    return await fn(t);
  });
}

/**
 * Kjører `fn` som brukeren: rollen `authenticated` og claims slik PostgREST
 * setter dem, slik at `auth.uid()` er brukeren. Rollen og claims nullstilles
 * etterpå — også ved feil — så bokføringen etter kallet ikke kjører som
 * brukeren, og brukerens kontekst aldri lekker over i neste spørring.
 */
export async function asUser<T>(t: Sql, uid: string, fn: () => Promise<T>): Promise<T> {
  const claims = JSON.stringify({ sub: uid, role: 'authenticated', aud: 'authenticated' });
  await t`select set_config('request.jwt.claims', ${claims}, true),
                 set_config('request.jwt.claim.sub', ${uid}, true),
                 set_config('request.jwt.claim.role', 'authenticated', true)`;
  await t.unsafe('set local role authenticated');
  try {
    return await fn();
  } finally {
    await clearUser(t).catch(() => {});
  }
}

async function clearUser(t: Sql) {
  await t.unsafe('reset role');
  await t`select set_config('request.jwt.claims', '', true),
                 set_config('request.jwt.claim.sub', '', true),
                 set_config('request.jwt.claim.role', '', true)`;
}

/** Postgres-feilkoder vi oversetter til forståelige verktøyfeil. */
export function pgCode(e: unknown): string {
  return String((e as { code?: string })?.code || '');
}
