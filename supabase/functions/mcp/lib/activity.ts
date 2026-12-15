// Angring av en hel agenthandling (én rad i `mcp_activity`).
//
// Regelen er den samme som for alt annet i Huskis: ingen stille overskriving.
// Et register angres bare hvis det FORTSATT står slik agenten etterlot det
// (samme stempel). Har noen endret det siden, er det en konflikt, og den
// meldes i stedet for å overskrive det nyere arbeidet. Standard er alt eller
// ingenting; `partial` angrer det som kan angres og lister resten.
//
// Angringen kjører SOM brukeren, så rettighetene sjekkes på nytt: har brukeren
// mistet tilgangen siden, går det ikke. Fra en assistent (`guard`) gjelder i
// tillegg tilkoblingens GJELDENDE fullmakter og avgrensning: bare egne
// handlinger, bare objekter tilkoblingen ser nå (også det en flytting skulle
// tilbake til), og angring av en oppretting eller sletting krever «slette».
import { asUser, type Sql } from './db.ts';
import { TABLE_NAME, type Row } from './model.ts';
import { type UndoEntry, Writer } from './write.ts';
import { loadNote, writeNote } from './notes.ts';
import { ToolError } from './util.ts';

const STAMP: Row = { content: ['ts', 'org'], pos: ['pos_ts', 'pos_org'], lab: ['lab_ts', 'lab_org'] };

export type UndoGuard = {
  /** Kaster om tilkoblingen mangler fullmakten nå. */
  need(perm: 'edit' | 'delete'): void;
  /** Ser tilkoblingen dette objektet nå (innenfor avgrensningen, delt innhold bare med «shared»)? */
  sees(id: string): boolean;
};

export async function undoActivity(t: Sql, uid: string, activityId: string,
  opts: { partial?: boolean; grantId?: string | null; label?: string; guard?: UndoGuard } = {}): Promise<Row> {
  const g = opts.guard;
  const rows = await t`select * from public.mcp_activity
                        where id = ${activityId} and user_id = ${uid}
                          and (${!g}::boolean or grant_id = ${opts.grantId ?? null})
                          and created_at > now() - interval '30 days' for update`;
  const a = rows[0];
  if (!a) throw new ToolError('not_found', 'Fant ikke handlingen i aktivitetsloggen.');
  if (a.undone_at) throw new ToolError('already_undone', 'Handlingen er allerede angret.');
  if (a.undo_of) throw new ToolError('not_undoable', 'En angring kan ikke angres herfra. Gjør endringen på nytt i stedet.');
  if (!a.undo?.entries?.length) throw new ToolError('not_undoable', 'Denne handlingen kan ikke angres automatisk (for eksempel noe som er slettet for godt, eller en flytting som laget nye kopier).');

  let w!: Writer;
  const conflicts: Row[] = [];
  let done = 0;
  const entries: UndoEntry[] = [...a.undo.entries].reverse();
  const handled = new Set<number>();

  // Alt arbeid skjer på savepoint-håndtaket: en feil der ruller bare det
  // tilbake, og bokføringen nedenfor gjøres på den ytre transaksjonen.
  // Rader handlingen selv la inn — barn av dem er ikke «senere arbeid».
  const own = new Set(entries.filter((e) => e.op === 'insert').map((e) => (e as Row).id));

  await t.savepoint((sp: Sql) => asUser(sp, uid, async () => {
    w = new Writer(sp, uid, 'mcp-undo');
    // Notater FØR noe skrives: angringen legger selv nye rader i loggen.
    const noteState = await noteLogsUntouched(w, entries);
    for (let i = 0; i < entries.length; i++) {
      if (handled.has(i)) continue;
      const e = entries[i] as Row;
      try {
        if (g) {
          // Hvert objekt oppføringen rører — og hver forelder den skulle flyttes tilbake til.
          const ids = e.op === 'link' ? [e.row.note, e.row.list]
            : [e.id, ...Object.entries(e.before || {}).filter(([c, v]) => c.endsWith('_id') && v).map(([, v]) => v)];
          if (ids.some((id) => !g.sees(String(id)))) { conflicts.push({ id: null, reason: 'outside_access' }); continue; }
          g.need(e.op === 'insert' || (e.op === 'update' && e.reg === 'content' && 'trashed' in (e.before || {}) &&
            !!(await lockOrNull(sp, e.table, e.id))?.trashed !== !!e.before.trashed) ? 'delete' : 'edit');
        }
        if (e.op === 'note_version') {
          // Notatinnholdet: tilbake til bildet tatt før agentens endring —
          // gjennom CRDT-en, som alle andre skrivinger.
          const j = entries.findIndex((x: Row, k) => k > i && x.op === 'update' && x.table === 'note' && x.id === e.id && x.reg === 'content');
          const cur = await lockOrNull(sp, 'note', e.id);
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          const upd = j >= 0 ? entries[j] as Row : null;
          if (j >= 0) handled.add(j);
          // Flere skrivinger i samme notat i ett kall: den ELDSTE har bildet fra før kallet.
          entries.forEach((x: Row, k) => { if (k > i && x.op === 'note_version' && x.id === e.id) handled.add(k); });
          const first = entries.findLast((x: Row) => x.op === 'note_version' && x.id === e.id) as Row;
          if (!noteState.get(e.id) || (upd && !(Number(cur.ts) === Number(upd.ts) && cur.org === upd.org))) {
            conflicts.push({ id: e.id, name: cur.title, reason: 'changed_since' }); continue;
          }
          const v = first.version ? await w.rpc('note_version_get', [e.id, first.version]) : null;
          if (!v?.doc) { conflicts.push({ id: e.id, name: cur.title, reason: 'no_version' }); continue; }
          const loaded = await loadNote(w, e.id, cur.body);
          await writeNote(w, cur, loaded, v.doc, { title: upd && 'title' in upd.before ? upd.before.title : undefined });
          done++;
          continue;
        }
        if (e.op === 'link') {
          const cols = ['note_project_id', 'note_folder_id', 'note_id', 'universe_id', 'group_id', 'card_id'];
          if (e.action === 'insert') {
            await w.safe((s) => s`delete from public.object_links where id = ${e.row.id}`);
          } else if (cols.includes(e.row.note_col) && cols.includes(e.row.list_col)) {
            await w.safe((s) => s.unsafe(`insert into public.object_links (id, owner_id, ${e.row.note_col}, ${e.row.list_col}, ts, org)
                            values ($1, $2, $3, $4, $5, 'mcp-undo')`, [crypto.randomUUID(), uid, e.row.note, e.row.list, w.stamp()]));
          }
          done++;
          continue;
        }
        if (e.op === 'insert') {
          const cur = await lockOrNull(sp, e.table, e.id);
          if (!cur || cur.trashed) continue;          // allerede borte
          if (!(Number(cur.ts) === Number(e.ts) && cur.org === e.org)) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'changed_since' }); continue;
          }
          // Har noen lagt noe NYTT inn i det agenten laget, ville angringen tatt det med i søppelkassen.
          if (await hasForeignChildren(sp, e.table, e.id, own)) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'has_new_content' }); continue;
          }
          await w.update(e.table, e.id, { trashed: true }, 'deleted', cur);
          done++;
          continue;
        }
        if (e.op === 'update') {
          const cur = await lockOrNull(sp, e.table, e.id);
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          const [tc, oc] = STAMP[e.reg];
          if (!(Number(cur[tc]) === Number(e.ts) && cur[oc] === e.org)) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'changed_since' }); continue;
          }
          const patch = { ...e.before };
          delete patch[tc]; delete patch[oc];
          await w.update(e.table, e.id, patch, 'restored', cur);
          done++;
        }
      } catch (err) {
        if (err instanceof ToolError && err.code !== 'permission_missing') { conflicts.push({ id: e.id, reason: err.code, message: err.message }); continue; }
        throw err;
      }
    }
    if (conflicts.length && !opts.partial) {
      throw new ToolError('undo_conflict', 'Noe av det agenten endret, er endret igjen siden. Ingenting ble angret.',
        { conflicts: conflicts.slice(0, 50) });
    }
  }));

  await t`update public.mcp_activity set undone_at = now() where id = ${a.id}`;
  const objects = [...w.touched.values()].map((o) => ({ id: o.id, type: o.table, name: o.name, role: o.role }));
  await t`insert into public.mcp_activity (user_id, grant_id, client_label, tool, summary, objects, obj_ids, undo, undo_of)
          values (${uid}, ${opts.grantId ?? null}, ${opts.label ?? ''}, 'undo',
                  ${t.json({ verb: 'undo', n: done, of_tool: a.tool })}, ${t.json(objects)}, ${objects.map((o) => o.id)}::uuid[],
                  null, ${a.id})`;
  return { undone: done, conflicts, activity_id: a.id };
}

/**
 * For hvert notat handlingen skrev i: står agentens rader i CRDT-loggen
 * fortsatt sist? Et bilde fra før handlingen kan bare skrives tilbake når
 * ingen andre har lagt noe i loggen etter agentens første rad — ellers ville
 * forskjellen mot bildet slettet det senere arbeidet. Er radene borte
 * (loggen er komprimert), kan det ikke avgjøres, og svaret er nei.
 */
async function noteLogsUntouched(w: Writer, entries: UndoEntry[]): Promise<Map<string, boolean>> {
  const mine = new Map<string, Set<string>>();
  for (const e of entries) {
    if (e.op !== 'note_version') continue;
    const set = mine.get(e.id) || new Set<string>();
    for (const u of e.upds || []) set.add(u);
    mine.set(e.id, set);
  }
  const out = new Map<string, boolean>();
  for (const [id, set] of mine) {
    let log: string[] = [];
    try {
      log = ((await w.rpc('note_crdt_load', [id]))?.updates || []).map((u: Row) => String(u.id));
    } catch { /* ingen tilgang lenger: avgjøres som konflikt nedenfor */ }
    const at = log.findIndex((u) => set.has(u));
    out.set(id, set.size > 0 && at >= 0 && log.slice(at).every((u) => set.has(u)));
  }
  return out;
}

/** Barn i databasen — de samme foreldrekoblingene som søppelkassen følger. */
const CHILDREN: Partial<Record<keyof typeof TABLE_NAME, [keyof typeof TABLE_NAME, string][]>> = {
  universe: [['group', 'universe_id']],
  group: [['card', 'group_id'], ['group', 'cat_id']],
  card: [['item', 'card_id']],
  item: [['item', 'cat_id']],
  idea: [['idea', 'cat_id']],
  note_project: [['note_folder', 'project_id'], ['note', 'project_id']],
  note_folder: [['note', 'folder_id']],
};

/** Finnes det levende barn som IKKE kom fra denne handlingen? (Svaret er bare ja/nei.) */
async function hasForeignChildren(t: Sql, table: keyof typeof TABLE_NAME, id: string, own: Set<string>): Promise<boolean> {
  for (const [child, col] of CHILDREN[table] || []) {
    const r = await t.unsafe(`select id from public.${TABLE_NAME[child]} where ${col} = $1 and trashed = false and id <> $1 and not (id = any($2::uuid[])) limit 1`,
      [id, [...own]]);
    if (r.length) return true;
  }
  return false;
}

async function lockOrNull(t: Sql, table: keyof typeof TABLE_NAME, id: string): Promise<Row | null> {
  const r = await t.unsafe(`select * from public.${TABLE_NAME[table]} where id = $1 for update`, [id]);
  return r[0] || null;
}
