// Favoritter (docs/favoritter.md): brukerens personlige snarveier, i brukerens
// egen rekkefølge. Verktøyet skriver de samme radene og registrene som appen
// (`active` med ts/org, `pos` med pos_ts/pos_org); vakten i databasen avgjør
// hva som kan være favoritt. Her ligger det en tilkobling trenger i tillegg:
// avgrensningen (en favoritt på noe den ikke ser, finnes ikke — heller ikke
// som et hull i en nummerering), angring og aktivitetsloggen.
import type { Sql } from '../db.ts';
import type { Ctx, ToolDef } from '../mcp.ts';
import type { ExtType, Model, Obj, Row, Table } from '../model.ts';
import { dbError, type Writer } from '../write.ts';
import { TABLE_NAME } from '../model.ts';
import { fail } from '../util.ts';
import { between, ID, mutating, need, POSITION, REQUEST_ID } from './common.ts';

const TARGETS: ExtType[] = ['area', 'folder', 'list', 'shelf', 'notebook', 'note', 'cookbook', 'chapter', 'recipe'];
const MAX_OPS = 50;

/** Typen i favorittens id og kolonnen målet står i, per tabell. */
const FAV: Partial<Record<Table, [string, string]>> = {
  universe: ['universe', 'universe_id'], group: ['group', 'group_id'], card: ['card', 'card_id'],
  note_project: ['noteProject', 'note_project_id'], note_folder: ['noteFolder', 'note_folder_id'], note: ['note', 'note_id'],
};
const favId = (o: Obj) => `${FAV[o.table]![0]}:${o.id}`;
const tableOf = (id: string) => (Object.keys(FAV) as Table[]).find((t) => id.startsWith(FAV[t]![0] + ':'))!;
const targetId = (id: string) => id.slice(id.indexOf(':') + 1);

const BUSY = 'Favorittene ble endret et annet sted akkurat nå. Prøv igjen.';

type Fav = { id: string; active: boolean; pos: number; ts: number; org: string; pos_ts: number; pos_org: string };
const favOf = (r: Row): Fav => ({ id: r.id, active: !!r.active, pos: Number(r.pos), ts: Number(r.ts), org: r.org, pos_ts: Number(r.pos_ts), pos_org: r.pos_org });
const byPos = (a: Fav, b: Fav) => (a.pos - b.pos) || (a.id < b.id ? -1 : 1);

/** Målet slik tilkoblingen ser det, eller null (utenfor avgrensningen, delt uten «shared», ukjent). */
function targetOf(m: Model, id: string): Obj | null {
  const o = m.get(targetId(id));
  return o && TARGETS.includes(o.type) && favId(o) === id ? o : null;
}
/** Skjult i favorittvinduet nå — plassen beholdes, og favoritten kommer tilbake med objektet. */
function hiddenWhy(m: Model, o: Obj): string | null {
  if (o.dead) return 'in_trash';
  return o.row.archived || o.chain.some((id) => m.objs.get(id)?.row.archived) ? 'archived' : null;
}
/** Favorittene tilkoblingen ser i favorittvinduet, i rekkefølge. */
const shown = (m: Model, rows: Fav[]) => rows.filter((f) => f.active).sort(byPos)
  .map((f) => ({ f, o: targetOf(m, f.id) })).filter((x): x is { f: Fav; o: Obj } => !!x.o && !hiddenWhy(m, x.o));

function status(m: Model, rows: Fav[], o: Obj): Row {
  const f = rows.find((x) => x.id === favId(o));
  const at = shown(m, rows).findIndex((x) => x.o.id === o.id);
  const hidden = f?.active ? hiddenWhy(m, o) : null;
  return { target: m.ref(o), favorite: !!f?.active, ...(at >= 0 ? { position: at } : {}), ...(hidden ? { hidden } : {}) };
}

// ---------------------------------------------------------------- skriving

/**
 * Målene og favorittlåsen, som må tas FØR en favorittrad låses: det er
 * rekkefølgen databasens egen opprydding (`favorites_sweep`) bruker, så de to
 * aldri venter på hverandre. Kjøres utenom brukerrollen; ingenting leses ut.
 */
export async function lockTargets(t: Sql, targets: { table: Table; id: string }[]) {
  for (const table of Object.keys(FAV) as Table[]) {
    const ids = targets.filter((o) => o.table === table).map((o) => o.id);
    if (ids.length) {
      await t.unsafe(`select 1 from public.${TABLE_NAME[table]} where id = any($1::uuid[]) order by id for key share`, [ids]);
    }
  }
  await t`select public.favorites_access_lock(false)`;
}

/**
 * Brukerens favoritter, låst og ferske. Alle radene låses (rekken kan bli telt
 * opp på nytt), så målene til ALLE tas først: ellers kunne vi holdt
 * favorittlåsen og ventet på en rad som slettes sammen med objektet sitt. Av
 * samme grunn låses BARE radene vi har målet til (`locked`). En favoritt en
 * annen enhet la til mens vi ventet, er med i rekken, men kan ikke skrives her.
 */
async function lockFavorites(ctx: Ctx, targets: Obj[]): Promise<{ before: Fav[]; locked: Set<string> }> {
  const known: Row[] = await ctx.t`select id from public.favorites where user_id = ${ctx.uid}`;
  const ids = [...new Set([...targets.map(favId), ...known.map((r) => r.id)])];
  await ctx.system(() => lockTargets(ctx.t, ids.map((id) => ({ table: tableOf(id), id: targetId(id) }))));
  await ctx.t`select 1 from public.favorites where user_id = ${ctx.uid} and id = any(${ids}::text[]) order by id for update`;
  const rows: Row[] = await ctx.t`select * from public.favorites where user_id = ${ctx.uid}`;
  return { before: rows.map(favOf), locked: new Set(ids) };
}

/** Skriver én favoritt; bare registrene som endres stemples. Returnerer raden slik databasen har den. */
export async function writeFavorite(w: Writer, id: string, cur: Fav | null, next: { active: boolean; pos: number }): Promise<Fav> {
  const setActive = !cur || cur.active !== next.active;
  const setPos = !cur || cur.pos !== next.pos;
  const ts = setActive ? w.stamp(cur?.ts) : cur!.ts;
  const posTs = setPos ? w.stamp(cur?.pos_ts) : cur!.pos_ts;
  const col = FAV[tableOf(id)]![1];
  const reg = [next.active, ts, setActive ? w.org : cur!.org, next.pos, posTs, setPos ? w.org : cur!.pos_org];
  let out: Row;
  try {
    // En rad som finnes, OPPDATERES: en upsert ville kjørt vakten for nye rader
    // også når favoritten bare flyttes. Konfliktgrenen er for en rad en annen
    // enhet rakk å lage etter at vi leste.
    out = (await w.safe((s) => cur ? s.unsafe(
      `update public.favorites set active = $3, ts = $4, org = $5, pos = $6, pos_ts = $7, pos_org = $8
        where user_id = $1 and id = $2 returning *`, [w.uid, id, ...reg]) : s.unsafe(
      `insert into public.favorites as f (user_id, id, ${col}, active, ts, org, pos, pos_ts, pos_org)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (user_id, id) do update set active = excluded.active, ts = excluded.ts, org = excluded.org,
         pos = excluded.pos, pos_ts = excluded.pos_ts, pos_org = excluded.pos_org
       returning *`,
      [w.uid, id, targetId(id), ...reg])))[0];
  } catch (e) {
    throw dbError(e, 'edit');
  }
  if (!out) fail('busy', BUSY);
  const f = favOf(out);
  if (f.active !== next.active || f.pos !== next.pos) fail('busy', BUSY);
  return f;
}

/**
 * Setter `f` på plass i rekken. Bare den flyttede får ny posisjon; står
 * naboene likt (eller er det ikke flere tall mellom dem), telles hele rekken
 * opp på nytt i den samme rekkefølgen. Den innbyrdes rekkefølgen mellom de
 * andre — også dem tilkoblingen ikke ser — er derfor alltid uendret.
 */
export function place(rows: Fav[], f: Fav, index: number) {
  const list = rows.filter((x) => x.active && x !== f).sort(byPos);
  const i = Math.max(0, Math.min(list.length, index));
  const before = list[i - 1], after = list[i];
  const pos = between(before ? before.pos : null, after ? after.pos : null);
  if ((!before || pos > before.pos) && (!after || pos < after.pos)) { f.pos = pos; return; }
  list.splice(i, 0, f);
  list.forEach((x, n) => { x.pos = n + 1; });
}

/** Plassen agenten ba om, som en indeks i HELE rekken (uten favoritten selv). */
function indexFor(m: Model, rows: Fav[], f: Fav, position: unknown): number {
  const list = rows.filter((x) => x.active && x !== f).sort(byPos);
  if (position === undefined || position === 'end') return list.length;
  if (position === 'start') return 0;
  if (typeof position === 'number') {
    const vis = shown(m, rows).map((x) => x.f).filter((x) => x !== f);
    if (!vis.length) return list.length;
    return position < vis.length ? list.indexOf(vis[Math.max(0, Math.floor(position))]) : list.indexOf(vis.at(-1)!) + 1;
  }
  const p = position as Row;
  if ((p?.before === undefined) === (p?.after === undefined)) fail('invalid', 'Oppgi enten before eller after.');
  const o = need(m, p.before ?? p.after, TARGETS, { allowDead: true });
  const i = list.findIndex((x) => x.id === favId(o));
  if (i < 0) fail('not_found', `«${o.name}» er ikke en annen favoritt, så ingenting kan plasseres ved den.`);
  return p.before !== undefined ? i : i + 1;
}

// ---------------------------------------------------------------- angring

/**
 * Én favoritt tilbake til det den var før agentens endring, register for
 * register. Et register noen har skrevet siden, er nyere arbeid. At målet
 * fortsatt er lesbart når en favoritt slås på igjen, avgjør databasen.
 * Kalleren har tatt `lockTargets` først.
 */
export async function undoFavorite(w: Writer, e: Row): Promise<string> {
  const rows = await w.safe((s) => s`select * from public.favorites where user_id = ${w.uid} and id = ${e.id} for update`);
  if (!rows[0]) return 'gone';
  const cur = favOf(rows[0]);
  if ((e.ts !== null && (cur.ts !== Number(e.ts) || cur.org !== e.org)) ||
      (e.pos_ts !== null && (cur.pos_ts !== Number(e.pos_ts) || cur.pos_org !== e.org))) return 'changed_since';
  await writeFavorite(w, e.id, cur, {
    active: e.ts === null ? cur.active : !!e.before.active,
    pos: e.pos_ts === null ? cur.pos : Number(e.before.pos),
  });
  if (!e.aux) w.touch(e.table, e.obj, e.name ?? '', e.ts === null ? 'favorite_moved' : e.before.active ? 'favorite_added' : 'favorite_removed');
  return 'ok';
}

// ---------------------------------------------------------------- verktøyene

const getFavorites: ToolDef = {
  name: 'get_favorites',
  title: 'Favoritter',
  description: 'Brukerens favoritter (personlige snarveier) i brukerens egen rekkefølge, eller med target_ids: om akkurat disse objektene er favoritter. Bare favoritter denne tilkoblingen har tilgang til er med. Favoritter på noe som ligger i søppelkassen eller arkivet vises ikke i lista (hidden når du spør om objektet), men beholder plassen sin.',
  inputSchema: {
    type: 'object',
    properties: { target_ids: { type: 'array', minItems: 1, maxItems: MAX_OPS, items: ID } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  perm: 'favorites', mutating: false,
  async run(ctx, a) {
    const m = await ctx.model();
    const rows = (await ctx.t`select * from public.favorites where user_id = ${ctx.uid} and active`).map(favOf);
    if (a.target_ids) {
      return { results: (a.target_ids as unknown[]).map((id) => status(m, rows, need(m, id, TARGETS, { allowDead: true }))) };
    }
    return { favorites: shown(m, rows).map(({ o }, position) => ({ position, ...m.ref(o) })) };
  },
};

const manageFavorites: ToolDef = {
  name: 'manage_favorites',
  title: 'Endre favoritter',
  description: "Legger til, fjerner og sorterer brukerens favoritter. Kan være favoritt: område, mappe, liste, bokhylle, notatbok, notat, kokebok, kapittel og oppskrift — ikke kategorier, listepunkter eller idéer. operations: { op: 'add', target_id, position? } gjør objektet til favoritt (nye havner sist) · { op: 'remove', target_id } fjerner favoritten, aldri selve objektet · { op: 'move', target_id, position } flytter en favoritt. add og remove er ønsket tilstand: er den alt slik, endres ingenting (changed: false). Favorittene er bare brukerens egne; andre ser dem aldri, og objektet endres ikke.",
  inputSchema: {
    type: 'object',
    properties: {
      operations: {
        type: 'array', minItems: 1, maxItems: MAX_OPS,
        items: {
          type: 'object',
          properties: { op: { type: 'string', enum: ['add', 'remove', 'move'] }, target_id: ID, position: POSITION },
          required: ['op', 'target_id'], additionalProperties: false,
        },
      },
      request_id: REQUEST_ID,
    },
    required: ['operations'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: true }, perm: 'favorites', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const ops = (a.operations as Row[]).map((op) => {
      if (!['add', 'remove', 'move'].includes(op.op)) fail('invalid', `Ukjent op «${op.op}».`);
      if (op.op === 'move' && op.position === undefined) fail('invalid', "op 'move' trenger position.");
      if (op.op === 'remove' && op.position !== undefined) fail('invalid', "op 'remove' har ingen position.");
      return { op, o: need(m, op.target_id, TARGETS, { allowDead: op.op !== 'add' }) };
    });
    const { before, locked } = await lockFavorites(ctx, ops.map((x) => x.o));
    const was = new Map(before.map((f) => [f.id, f]));

    // Operasjonene regnes ut i minnet først; så skrives hver rad ÉN gang.
    const rows = before.map((f) => ({ ...f }));
    const results: Row[] = [];
    for (const { op, o } of ops) {
      const id = favId(o);
      let f = rows.find((x) => x.id === id);
      const old = { active: !!f?.active, pos: f?.pos };
      if (op.op === 'move' && !f?.active) fail('not_favorite', `«${o.name}» er ikke en favoritt. Bruk op 'add' først.`);
      if (op.op === 'remove') {
        if (f) f.active = false;
      } else {
        if (!f) rows.push(f = { id, active: false, pos: 0, ts: 0, org: '', pos_ts: 0, pos_org: '' });
        if (!f.active || op.position !== undefined) place(rows, f, indexFor(m, rows, f, op.position));
        f.active = true;
      }
      results.push({ op: op.op, o, changed: old.active !== !!f?.active || (old.active && old.pos !== f?.pos) });
    }

    // Aktiveringene FØR andre rader røres (låserekkefølgen i favorites_before_write),
    // og fjerningene sist: angringen går baklengs, og da er det de som slås på.
    const asked = new Map(ops.map(({ o }) => [favId(o), o]));
    const dirty = rows.filter((f) => {
      const b = was.get(f.id);
      return b ? b.active !== f.active || b.pos !== f.pos : f.active;
    });
    // Rekken må telles opp, og det gjelder en rad vi ikke har låst.
    if (dirty.some((f) => !locked.has(f.id))) fail('busy', BUSY);
    const turn = (f: Fav) => !f.active ? 2 : was.get(f.id)?.active ? 1 : 0;
    for (const f of dirty.sort((x, y) => turn(x) - turn(y))) {
      const b = was.get(f.id) ?? null;
      const saved = await writeFavorite(ctx.w, f.id, b, f);
      const o = asked.get(f.id);
      ctx.w.undo.push({
        op: 'favorite', id: f.id, obj: targetId(f.id), table: tableOf(f.id), name: o?.name ?? '',
        before: { active: !!b?.active, pos: b?.pos ?? f.pos },
        ts: !b || b.active !== f.active ? saved.ts : null, pos_ts: !b || b.pos !== f.pos ? saved.pos_ts : null,
        org: ctx.w.org, ...(o ? {} : { aux: true }),
      });
      if (o) {
        ctx.w.touch(o.table, o.id, o.name, !b || b.active !== f.active ? (f.active ? 'favorite_added' : 'favorite_removed') : 'favorite_moved');
      }
    }
    const n = results.filter((r) => r.changed).length;
    ctx.summary = { verb: 'favorites', n };
    return { results: results.map((r) => ({ op: r.op, changed: r.changed, ...status(m, rows, r.o) })) };
  },
};

export const favoriteTools: ToolDef[] = [getFavorites, manageFavorites];
