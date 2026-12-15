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
import { deleteReminder, lockedReminder, snoozeReminder, upsertReminder } from './tools/reminders.ts';

const STAMP: Row = { content: ['ts', 'org'], pos: ['pos_ts', 'pos_org'], lab: ['lab_ts', 'lab_org'] };

export type UndoGuard = {
  /** Kaster om tilkoblingen mangler fullmakten nå. */
  need(perm: 'edit' | 'delete' | 'reminders'): void;
  /** Ser tilkoblingen dette objektet nå (innenfor avgrensningen, delt innhold bare med «shared»)? */
  sees(id: string): boolean;
};

export async function undoActivity(t: Sql, uid: string, activityId: string,
  opts: { partial?: boolean; grantId?: string | null; label?: string; guard?: UndoGuard; allowPurge?: boolean } = {}): Promise<Row> {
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

  // Slettevernet gjelder også angring: legger den noe i en søppelkasse som
  // tømmes (nesten) med en gang, er det en sletting for godt, og den gjøres
  // bare etter et uttrykkelig ja.
  const trashes = entries.some((e) => e.op === 'insert' || (e.op === 'update' && (e as Row).before?.trashed === true));
  if (trashes && !opts.allowPurge) {
    const r = await t`select extract(epoch from public.trash_retention(${uid}))::int as s`;
    const s = Number(r[0]?.s ?? 2592000);
    if (s < 3600) {
      throw new ToolError('purge_confirm', s === 0
        ? 'Angringen legger noe i søppelkassen, og brukeren har valgt at den tømmes umiddelbart: det slettes da for godt. Det krever brukerens ja.'
        : 'Angringen legger noe i søppelkassen, som tømmes etter under en time. Det krever brukerens ja.', { retention_seconds: s });
    }
  }

  // Det handlingen selv skrev, og det av det som er i konflikt i denne angringen.
  const mine = new Set(entries.map((e) => (e as Row).id).filter(Boolean).map(String));
  const blocked = new Set<string>();
  const actMs = new Date(a.created_at).getTime();

  // Alt arbeid skjer på savepoint-håndtaket: en feil der ruller bare det
  // tilbake, og bokføringen nedenfor gjøres på den ytre transaksjonen.

  await t.savepoint((sp: Sql) => asUser(sp, uid, async () => {
    w = new Writer(sp, uid, 'mcp-undo');
    // Notater FØR noe skrives: angringen legger selv nye rader i loggen.
    const noteState = await noteLogsUntouched(w, entries);
    for (let i = 0; i < entries.length; i++) {
      if (handled.has(i)) continue;
      const e = entries[i] as Row;
      const clashes = conflicts.length;
      try {
        if (g) {
          // Hvert objekt oppføringen rører — og hver forelder den skulle flyttes tilbake til.
          const ids = e.op === 'link' ? [e.row.note, e.row.list]
            : e.op === 'reminder' ? [e.obj]
            : [e.id, ...Object.entries(e.before || {}).filter(([c, v]) => c.endsWith('_id') && v).map(([, v]) => v)];
          if (ids.some((id) => !g.sees(String(id)))) { conflicts.push({ id: null, reason: 'outside_access' }); continue; }
          if (e.op === 'reminder') g.need('reminders');
          else g.need(e.op === 'insert' || (e.op === 'update' && e.reg === 'content' && 'trashed' in (e.before || {}) &&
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
        if (e.op === 'reminder') {
          if (await undoReminder(w, e as Row)) done++;
          else conflicts.push({ id: e.obj, reason: 'changed_since' });
          continue;
        }
        if (e.op === 'insert') {
          const cur = await lockOrNull(sp, e.table, e.id);
          if (!cur || cur.trashed) continue;          // allerede borte
          // Innhold OG plassering: en rad brukeren har flyttet siden, er også senere arbeid.
          if (!(Number(cur.ts) === Number(e.ts) && cur.org === e.org &&
                Number(cur.pos_ts) === Number(e.pos_ts ?? e.ts) && cur.pos_org === e.org)) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'changed_since' }); continue;
          }
          // Har noen lagt noe nytt inn i det agenten laget, ville angringen tatt det med i søppelkassen.
          if (await laterWorkInside(sp, e.table, e.id, { mine, blocked, snapshot: new Set(), actMs })) {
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
          // Tilbake til søppelkassen (angring av en gjenoppretting): det som
          // står inni nå, må være det som stod der da — uendret siden.
          if (patch.trashed === true && !cur.trashed &&
              await laterWorkInside(sp, e.table, e.id, { mine, blocked, snapshot: e.kids ? new Set(e.kids) : null, actMs })) {
            conflicts.push({ id: e.id, name: cur.name ?? cur.title ?? cur.text, reason: 'has_new_content' }); continue;
          }
          await w.update(e.table, e.id, patch, 'restored', cur);
          done++;
        }
      } catch (err) {
        if (err instanceof ToolError && err.code !== 'permission_missing') { conflicts.push({ id: e.id, reason: err.code, message: err.message }); continue; }
        throw err;
      } finally {
        // Står noe igjen i konflikt, skal ingen forelder av det i søppelkassen.
        if (conflicts.length > clashes && e.id) blocked.add(String(e.id));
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

/**
 * Ville det å legge `id` i søppelkassen ta med seg senere arbeid? Alle levende
 * etterkommere, på alle nivåer, sjekkes: noe som er i konflikt i denne
 * angringen, eller noe handlingen ikke skrev, og som enten ikke stod der da
 * (`snapshot`) eller er endret etter handlingen. Uten bilde av hva som stod
 * der (eldre data) avgjør stempelet alene. Svaret er bare ja/nei.
 */
async function laterWorkInside(t: Sql, table: keyof typeof TABLE_NAME, id: string,
  c: { mine: Set<string>; blocked: Set<string>; snapshot: Set<string> | null; actMs: number }): Promise<boolean> {
  const seen = new Set<string>([id]);
  let level: [keyof typeof TABLE_NAME, string[]][] = [[table, [id]]];
  while (level.length) {
    const next = new Map<keyof typeof TABLE_NAME, string[]>();
    for (const [tb, ids] of level) {
      for (const [child, col] of CHILDREN[tb] || []) {
        const rows = await t.unsafe(`select id, ts, pos_ts from public.${TABLE_NAME[child]} where ${col} = any($1::uuid[]) and trashed = false`, [ids]);
        for (const r of rows) {
          const rid = String(r.id);
          if (seen.has(rid)) continue;
          seen.add(rid);
          if (seen.size > 20000 || c.blocked.has(rid)) return true;
          if (!c.mine.has(rid)) {
            const newer = Math.max(Number(r.ts) || 0, Number(r.pos_ts) || 0) > c.actMs;
            if (newer || (c.snapshot && !c.snapshot.has(rid))) return true;
          }
          next.set(child, [...(next.get(child) || []), rid]);
        }
      }
    }
    level = [...next.entries()];
  }
  return false;
}

async function lockOrNull(t: Sql, table: keyof typeof TABLE_NAME, id: string): Promise<Row | null> {
  const r = await t.unsafe(`select * from public.${TABLE_NAME[table]} where id = $1 for update`, [id]);
  return r[0] || null;
}

/**
 * Én påminnelse tilbake til det den var før agentens endring. Den samme
 * regelen som for alt annet: bare hvis den fortsatt står slik agenten
 * etterlot den (samme stempel). En påminnelse agenten slettet, er en
 * gravstein og kan ikke vekkes; den lages på nytt med de samme innstillingene.
 * Svarer false ved konflikt.
 */
async function undoReminder(w: Writer, e: Row): Promise<boolean> {
  const b = e.before as Row | null;
  const future = (ms: unknown) => ms != null && Number(ms) > Date.now() ? Number(ms) : null;
  let cur: Row | undefined;
  if (e.ts === null) {
    const id = crypto.randomUUID();
    cur = (await upsertReminder(w, id, e.objType, e.obj, b as never)).reminder;
    if (future(b!.snoozeMs)) cur = (await snoozeReminder(w, id, future(b!.snoozeMs))).reminder;
  } else {
    // Låst før stempelet sjekkes: en samtidig endring fra brukeren kan ikke smette imellom.
    cur = await lockedReminder(w, e.id, e.objType, e.obj);
    if (!cur || Number(cur.ts) !== Number(e.ts)) return false;
    if (!b) {
      await deleteReminder(w, e.id);
    } else {
      const same = ['anchor', 'at', 'offsetMin', 'clock'].every((k) => (cur![k] ?? null) === (b[k] ?? null));
      if (!same) cur = (await upsertReminder(w, e.id, e.objType, e.obj, b as never)).reminder;
      if (future(b.snoozeMs) !== (cur!.snoozeMs == null ? null : Number(cur!.snoozeMs))) {
        cur = (await snoozeReminder(w, e.id, future(b.snoozeMs))).reminder;
      }
    }
  }
  const table = e.objType === 'card' ? 'card' : 'item';
  w.touch(table, e.obj, cur?.name ?? '', 'reminder_restored');
  return true;
}
