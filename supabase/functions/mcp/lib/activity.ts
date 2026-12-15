// Angring av en hel agenthandling (én rad i `mcp_activity`).
//
// Regelen er den samme som for alt annet i Huskis: ingen stille overskriving.
// Et register angres bare hvis det FORTSATT står slik agenten etterlot det
// (samme stempel). Har noen endret det siden, er det en konflikt, og den
// meldes i stedet for å overskrive det nyere arbeidet. Standard er alt eller
// ingenting; `partial` angrer det som kan angres og lister resten.
//
// Angringen kjører SOM brukeren, så rettighetene sjekkes på nytt: har brukeren
// mistet tilgangen siden, går det ikke.
import { asUser, type Sql } from './db.ts';
import { TABLE_NAME, type Row } from './model.ts';
import { type UndoEntry, Writer } from './write.ts';
import { loadNote, writeNote } from './notes.ts';
import { ToolError } from './util.ts';

const STAMP: Row = { content: ['ts', 'org'], pos: ['pos_ts', 'pos_org'], lab: ['lab_ts', 'lab_org'] };

export async function undoActivity(t: Sql, uid: string, activityId: string, opts: { partial?: boolean; grantId?: string | null; label?: string } = {}): Promise<Row> {
  const rows = await t`select * from public.mcp_activity
                        where id = ${activityId} and user_id = ${uid}
                          and created_at > now() - interval '30 days' for update`;
  const a = rows[0];
  if (!a) throw new ToolError('not_found', 'Fant ikke handlingen i aktivitetsloggen.');
  if (a.undone_at) throw new ToolError('already_undone', 'Handlingen er allerede angret.');
  if (a.undo_of) throw new ToolError('not_undoable', 'En angring kan ikke angres herfra. Gjør endringen på nytt i stedet.');
  if (!a.undo?.entries?.length) throw new ToolError('not_undoable', 'Denne handlingen kan ikke angres automatisk (for eksempel en flytting som laget nye kopier).');

  const w = new Writer(t, uid, 'mcp-undo');
  const conflicts: Row[] = [];
  let done = 0;
  const entries: UndoEntry[] = [...a.undo.entries].reverse();
  const handled = new Set<number>();

  await t.savepoint(() => asUser(t, uid, async () => {
    for (let i = 0; i < entries.length; i++) {
      if (handled.has(i)) continue;
      const e = entries[i] as Row;
      try {
        if (e.op === 'note_version') {
          // Notatinnholdet: tilbake til bildet tatt før agentens endring —
          // gjennom CRDT-en, som alle andre skrivinger.
          const j = entries.findIndex((x: Row, k) => k > i && x.op === 'update' && x.table === 'note' && x.id === e.id && x.reg === 'content');
          const cur = await lockOrNull(t, 'note', e.id);
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          const upd = j >= 0 ? entries[j] as Row : null;
          if (upd && !(Number(cur.ts) === Number(upd.ts) && cur.org === upd.org)) {
            conflicts.push({ id: e.id, name: cur.title, reason: 'changed_since' }); if (j >= 0) handled.add(j); continue;
          }
          const v = e.version ? await w.rpc('note_version_get', [e.id, e.version]) : null;
          if (!v?.doc) { conflicts.push({ id: e.id, name: cur.title, reason: 'no_version' }); continue; }
          const loaded = await loadNote(w, e.id, cur.body);
          await writeNote(w, cur, loaded, v.doc, { title: upd ? upd.before.title : undefined });
          if (j >= 0) handled.add(j);
          done++;
          continue;
        }
        if (e.op === 'insert') {
          const cur = await lockOrNull(t, e.table, e.id);
          if (!cur || cur.trashed) continue;          // allerede borte
          if (!(Number(cur.ts) === Number(e.ts) && cur.org === e.org)) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'changed_since' }); continue;
          }
          await w.update(e.table, e.id, { trashed: true }, 'deleted', cur);
          done++;
          continue;
        }
        if (e.op === 'update') {
          const cur = await lockOrNull(t, e.table, e.id);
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
        if (err instanceof ToolError) { conflicts.push({ id: e.id, reason: err.code, message: err.message }); continue; }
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
                  ${{ verb: 'undo', n: done, of_tool: a.tool }}, ${objects}, ${objects.map((o) => o.id)}::uuid[],
                  null, ${a.id})`;
  return { undone: done, conflicts, activity_id: a.id };
}

async function lockOrNull(t: Sql, table: keyof typeof TABLE_NAME, id: string): Promise<Row | null> {
  const r = await t.unsafe(`select * from public.${TABLE_NAME[table]} where id = $1 for update`, [id]);
  return r[0] || null;
}
