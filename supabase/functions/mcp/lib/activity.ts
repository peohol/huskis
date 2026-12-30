// Angring av en hel agenthandling (én rad i `mcp_activity`).
//
// Regelen er den samme som for alt annet i Huskis: ingen stille overskriving.
// Et register angres bare hvis det FORTSATT står slik agenten etterlot det
// (samme stempel). Har noen endret det siden, er det en konflikt, og den
// meldes i stedet for å overskrive det nyere arbeidet. Standard er alt eller
// ingenting; `partial` angrer det som kan angres og lister resten.
//
// TRE UTFALL, og bare de to første blir stående i loggen:
//   * helt angret: `undone_at` settes;
//   * delvis angret: det som ble angret, er borte fra handlingens angredata,
//     resten står igjen og kan angres senere (når konflikten er løst, eller
//     fra appen med brukerens egne rettigheter). `undone_at` settes ikke;
//   * ingenting angret: ingenting skrives — handlingen kan fortsatt angres.
// En angrerad (`undo_of`) legges til for hver angring som faktisk endret noe.
//
// Angringen kjører SOM brukeren, så rettighetene sjekkes på nytt: har brukeren
// mistet tilgangen siden, går det ikke. Fra en assistent (`guard`) gjelder i
// tillegg tilkoblingens GJELDENDE fullmakter og avgrensning: bare egne
// handlinger, bare objekter tilkoblingen ser nå (også det en flytting skulle
// tilbake til), og angring av en oppretting eller sletting krever «slette».
import { asUser, type Sql } from './db.ts';
import { TABLE_NAME, type Row } from './model.ts';
import { type UndoEntry, Writer } from './write.ts';
import { loadNote, noteContentKey, writeNote } from './notes.ts';
import { stableJson, ToolError } from './util.ts';
import { lockTargets, undoFavorite } from './tools/favorites.ts';
import { deleteReminder, listReminders, lockedReminder, snoozeReminder, upsertReminder } from './tools/reminders.ts';

const STAMP: Row = { content: ['ts', 'org'], pos: ['pos_ts', 'pos_org'], lab: ['lab_ts', 'lab_org'] };

export type UndoGuard = {
  /** Kaster om tilkoblingen mangler fullmakten nå. */
  need(perm: 'edit' | 'delete' | 'reminders' | 'favorites'): void;
  /** Ser tilkoblingen dette objektet nå (innenfor avgrensningen, delt innhold bare med «shared»)? */
  sees(id: string): boolean;
  /** Ville det å legge disse i søppelkassen få noe delt til å forsvinne for andre? */
  sharedLoss(ids: string[]): boolean;
};

export type UndoResult = {
  undone: number;
  conflicts: Row[];
  /** Endringer som står igjen og fortsatt kan angres senere (0 = helt angret). */
  remaining: number;
  state: 'undone' | 'partly_undone';
  activity_id: string;
};

/** Lås for én handling: to angringer av den samme (fra appen og en assistent) går etter tur. */
const undoLock = (t: Sql, id: string) =>
  t`select pg_advisory_xact_lock(hashtextextended(${'mcp_undo:' + id}, 0))`;

export async function undoActivity(t: Sql, uid: string, activityId: string,
  opts: { partial?: boolean; grantId?: string | null; label?: string; guard?: UndoGuard; allowPurge?: boolean } = {}): Promise<UndoResult> {
  const g = opts.guard;
  // En transaksjonslås på handlingen, ikke en radlås: tømmingen av
  // søppelkassen låser innholdsrader FØR den skriver i aktivitetsloggen
  // (`mcp_forget_object`). Holdt angringen raden mens den ventet på
  // innholdet, ville de to kunnet låse hverandre. Raden låses først til slutt,
  // og leses da på nytt.
  await undoLock(t, activityId);
  const rows = await t`select * from public.mcp_activity
                        where id = ${activityId} and user_id = ${uid}
                          and (${!g}::boolean or grant_id = ${opts.grantId ?? null})
                          and created_at > now() - interval '30 days'`;
  const a = rows[0];
  if (!a) throw new ToolError('not_found', 'Fant ikke handlingen i aktivitetsloggen.');
  if (a.undone_at) throw new ToolError('already_undone', 'Handlingen er allerede angret.');
  if (a.undo_of) throw new ToolError('not_undoable', 'En angring kan ikke angres herfra. Gjør endringen på nytt i stedet.');
  if (!a.undo?.entries?.length) throw new ToolError('not_undoable', 'Denne handlingen kan ikke angres automatisk (for eksempel noe som er slettet for godt, eller en flytting som laget nye kopier).');

  // Nøkkelen tas før oppføringene kan endres underveis (gjenskapte påminnelser).
  const undoKey = stableJson(a.undo);
  const orig: UndoEntry[] = a.undo.entries;
  // Nyeste først; `k` er plassen i handlingens egne angredata.
  const entries = orig.map((e, k) => ({ e: e as Row, k })).reverse();
  const favs = orig.filter((e) => e.op === 'favorite') as Row[];
  if (favs.length) await lockTargets(t, favs.map((e) => ({ table: e.table, id: e.obj })));
  const settled = new Set<number>();     // angret, eller allerede slik angringen ville gjort det
  const handled = new Set<number>();     // tatt med i en gruppe (et notat)
  const conflicts: Row[] = [];
  const trashing: string[] = [];         // det angringen legger i søppelkassen
  let done = 0;
  let w!: Writer;

  // Slettevernet gjelder også angring. Frist for søppelkassen leses bare når
  // angringen kan legge noe der; spørsmålet stilles først når det er klart at
  // angringen faktisk lykkes — og etter at fullmaktene er sjekket.
  const mayTrash = orig.some((e) => e.op === 'insert' || (e.op === 'update' && (e as Row).before?.trashed === true));
  const retention = mayTrash
    ? Number((await t`select extract(epoch from public.trash_retention(${uid}))::int as s`)[0]?.s ?? 2592000)
    : 2592000;

  // Det handlingen selv skrev, og det av det som er i konflikt i denne angringen.
  const mine = new Set(orig.map((e) => (e as Row).id).filter(Boolean).map(String));
  const blocked = new Set<string>();
  const actMs = new Date(a.created_at).getTime();

  // Alt arbeid skjer på savepoint-håndtaket: en feil der ruller bare det
  // tilbake, og bokføringen nedenfor gjøres på den ytre transaksjonen.
  await t.savepoint((sp: Sql) => asUser(sp, uid, async () => {
    w = new Writer(sp, uid, 'mcp-undo');
    for (const { e, k } of entries) {
      if (handled.has(k)) continue;
      const clashes = conflicts.length;
      // En favoritt som bare ble tellet opp på nytt for å gi plass: tilbake om
      // den står urørt, ellers blir den stående. Den er ikke noe agenten gjorde
      // med objektet, og kan ligge utenfor avgrensningen: aldri i et svar.
      if (e.op === 'favorite' && e.aux) { await undoFavorite(w, e); settled.add(k); continue; }
      const name = (r: Row) => r.name ?? r.title ?? r.text;
      try {
        if (g) {
          // Hvert objekt oppføringen rører — og hver forelder den skulle flyttes tilbake til.
          const ids = e.op === 'link' ? [e.row.note, e.row.list]
            : e.op === 'reminder' || e.op === 'favorite' ? [e.obj]
            : [e.id, ...Object.entries(e.before || {}).filter(([c, v]) => c.endsWith('_id') && v).map(([, v]) => v)];
          if (ids.some((id) => !g.sees(String(id)))) { conflicts.push({ id: null, reason: 'outside_access' }); continue; }
          if (e.op === 'reminder') g.need('reminders');
          else if (e.op === 'favorite') g.need('favorites');
          else g.need(e.op === 'insert' || (e.op === 'update' && e.reg === 'content' && 'trashed' in (e.before || {}) &&
            !!(await lockOrNull(sp, e.table, e.id))?.trashed !== !!e.before.trashed) ? 'delete' : 'edit');
        }
        if (e.op === 'note_version') {
          // Notatinnholdet: tilbake til bildet tatt før agentens endring —
          // gjennom CRDT-en, som alle andre skrivinger. Alle oppføringene for
          // notatet i dette kallet er én gruppe: angres sammen eller står sammen.
          const group = entries.filter((x) => x.e.id === e.id && (x.e.op === 'note_version' ||
            (x.e.op === 'update' && x.e.table === 'note' && x.e.reg === 'content')));
          for (const x of group) handled.add(x.k);
          const upd = group.find((x) => x.e.op === 'update')?.e ?? null;
          // Den ELDSTE skrivingen har bildet fra før kallet.
          const first = group.filter((x) => x.e.op === 'note_version').at(-1)!.e;
          const cur = await lockOrNull(sp, 'note', e.id);
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          if (upd && !(Number(cur.ts) === Number(upd.ts) && cur.org === upd.org)) {
            conflicts.push({ id: e.id, name: cur.title, reason: 'changed_since' }); continue;
          }
          // Loggen lastes ÉN gang, etter at notatraden er låst.
          const loaded = await loadNote(w, e.id, cur.body);
          const state = noteUntouched(loaded, cur, upd, group.flatMap((x) => x.e.upds || []));
          if (state !== 'ok') { conflicts.push({ id: e.id, name: cur.title, reason: state }); continue; }
          const v = first.version ? await w.rpc('note_version_get', [e.id, first.version]) : null;
          if (!v?.doc) { conflicts.push({ id: e.id, name: cur.title, reason: 'no_version' }); continue; }
          await writeNote(w, cur, loaded, v.doc, { title: upd && 'title' in upd.before ? upd.before.title : undefined });
          for (const x of group) settled.add(x.k);
          done++;
          continue;
        }
        if (e.op === 'link') {
          const cols = ['note_project_id', 'note_folder_id', 'note_id', 'universe_id', 'group_id', 'card_id'];
          if (e.action === 'insert') {
            await w.safe((s) => s`delete from public.object_links where id = ${e.row.id}`);
          } else if (cols.includes(e.row.note_col) && cols.includes(e.row.list_col)) {
            // Har brukeren koblet de to sammen igjen selv, står koblingen allerede.
            const there = await w.safe((s) => s.unsafe(`select 1 from public.object_links where owner_id = $1
                             and ${e.row.note_col} = $2 and ${e.row.list_col} = $3 limit 1`, [uid, e.row.note, e.row.list]));
            if (!there.length) {
              await w.safe((s) => s.unsafe(`insert into public.object_links (id, owner_id, ${e.row.note_col}, ${e.row.list_col}, ts, org)
                              values ($1, $2, $3, $4, $5, 'mcp-undo')`, [crypto.randomUUID(), uid, e.row.note, e.row.list, w.stamp()]));
            }
          }
          settled.add(k);
          done++;
          continue;
        }
        if (e.op === 'reminder') {
          // En påminnelse som lages på nytt, får ny id. De andre oppføringene
          // som kjente den gamle, skal kjenne den nye, så angringens egne
          // gjenskapinger ikke ser ut som brukerens erstatninger — heller ikke
          // i resten som står igjen etter en delvis angring.
          const r = await undoReminder(w, e, (newId) => {
            for (const x of orig) if (x.op === 'reminder' && Array.isArray(x.others) && x.others.includes(e.id)) x.others.push(newId);
          });
          if (r === 'ok') { settled.add(k); done++; } else conflicts.push({ id: e.obj, reason: r });
          continue;
        }
        if (e.op === 'favorite') {
          const r = await undoFavorite(w, e);
          if (r === 'ok') { settled.add(k); done++; } else conflicts.push({ id: e.obj, name: e.name, reason: r });
          continue;
        }
        if (e.op === 'insert') {
          const cur = await lockOrNull(sp, e.table, e.id);
          // Borte for brukeren (mistet tilgang): ikke det samme som «allerede angret».
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          if (cur.trashed) { settled.add(k); continue; }          // allerede i søppelkassen
          // Innhold OG plassering: en rad brukeren har flyttet siden, er også senere arbeid.
          if (!(Number(cur.ts) === Number(e.ts) && cur.org === e.org &&
                Number(cur.pos_ts) === Number(e.pos_ts ?? e.ts) && cur.pos_org === e.org)) {
            conflicts.push({ id: e.id, name: name(cur), reason: 'changed_since' }); continue;
          }
          // Et nytt notat brukeren har skrevet i: teksten ligger i CRDT-loggen
          // før projeksjonen (notatraden) er oppdatert. Er loggens innhold et
          // annet enn det agenten laget, er det senere arbeid.
          if (e.table === 'note' && cur.kind !== 'recipe') {
            const loaded = await loadNote(w, e.id, cur.body);
            if (loaded.ids.length && noteContentKey(loaded.doc) !== noteContentKey(cur.body)) {
              conflicts.push({ id: e.id, name: name(cur), reason: 'changed_since' }); continue;
            }
          }
          // Har noen lagt noe nytt inn i det agenten laget, ville angringen tatt det med i søppelkassen.
          if (await laterWorkInside(sp, e.table, e.id, { mine, blocked, snapshot: new Set(), actMs })) {
            conflicts.push({ id: e.id, name: name(cur), reason: 'has_new_content' }); continue;
          }
          await w.update(e.table, e.id, { trashed: true }, 'deleted', cur);
          trashing.push(e.id);
          settled.add(k);
          done++;
          continue;
        }
        if (e.op === 'update') {
          const cur = await lockOrNull(sp, e.table, e.id);
          if (!cur) { conflicts.push({ id: e.id, reason: 'gone' }); continue; }
          const [tc, oc] = STAMP[e.reg];
          if (!(Number(cur[tc]) === Number(e.ts) && cur[oc] === e.org)) {
            conflicts.push({ id: e.id, name: name(cur), reason: 'changed_since' }); continue;
          }
          const patch = { ...e.before };
          delete patch[tc]; delete patch[oc];
          // Tilbake til søppelkassen (angring av en gjenoppretting): det som
          // står inni nå, må være det som stod der da — uendret siden.
          const toTrash = patch.trashed === true && !cur.trashed;
          if (toTrash && await laterWorkInside(sp, e.table, e.id, { mine, blocked, snapshot: e.kids ? new Set(e.kids) : null, actMs })) {
            conflicts.push({ id: e.id, name: name(cur), reason: 'has_new_content' }); continue;
          }
          await w.update(e.table, e.id, patch, 'restored', cur);
          if (toTrash) trashing.push(e.id);
          settled.add(k);
          done++;
        }
      } catch (err) {
        if (err instanceof ToolError && err.code !== 'permission_missing') { conflicts.push({ id: e.obj ?? e.id ?? null, reason: err.code, message: err.message }); continue; }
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
    if (!done) {
      // Ingenting ble angret: ingenting registreres, og handlingen kan angres senere.
      throw conflicts.length
        ? new ToolError('undo_conflict', 'Ingenting kunne angres: alt handlingen endret, er endret igjen siden eller utenfor rekkevidde.',
          { conflicts: conflicts.slice(0, 50), nothing_undone: true })
        : new ToolError('already_reverted', 'Det handlingen gjorde, er allerede tilbakestilt (for eksempel lagt i søppelkassen). Ingenting ble endret.');
    }
    // Først nå, når det er klart hva angringen faktisk gjør: legger den noe i
    // en søppelkasse som tømmes (nesten) med en gang, eller får noe delt til
    // å forsvinne for andre (fra en assistent), kreves et uttrykkelig ja.
    if (trashing.length && !opts.allowPurge) {
      const reasons: string[] = [];
      if (retention < 3600) {
        reasons.push(retention === 0
          ? 'Angringen legger noe i søppelkassen, og brukeren har valgt at den tømmes umiddelbart: det slettes da for godt.'
          : 'Angringen legger noe i søppelkassen, som tømmes etter under en time.');
      }
      if (g?.sharedLoss(trashing)) reasons.push('Angringen legger noe som er delt med andre i søppelkassen, og det forsvinner også for dem.');
      if (reasons.length) {
        throw new ToolError('purge_confirm', reasons.join(' ') + ' Det krever brukerens ja.', { retention_seconds: retention, reasons });
      }
    }
  }));

  // Bokføringen, med den ferske raden låst. Ble handlingen endret mens vi
  // arbeidet (noe slettet for godt, eller en angring som kom før), gjelder
  // ikke denne angringen — alt rulles tilbake.
  const fresh = (await t`select undo, undone_at from public.mcp_activity where id = ${a.id} for update`)[0];
  if (!fresh || fresh.undone_at || stableJson(fresh.undo) !== undoKey) {
    throw new ToolError('busy', 'Handlingen ble endret mens den ble angret. Ingenting ble angret; prøv igjen.');
  }
  const remaining = orig.filter((_, k) => !settled.has(k));
  if (remaining.length) {
    await t`update public.mcp_activity set undo = ${t.json({ ...a.undo, entries: remaining })} where id = ${a.id}`;
  } else {
    await t`update public.mcp_activity set undone_at = now() where id = ${a.id}`;
  }
  const objects = [...w.touched.values()].map((o) => ({ id: o.id, type: o.table, name: o.name, role: o.role }));
  await t`insert into public.mcp_activity (user_id, grant_id, client_label, tool, summary, objects, obj_ids, undo, undo_of)
          values (${uid}, ${opts.grantId ?? null}, ${opts.label ?? ''}, 'undo',
                  ${t.json({ verb: 'undo', n: done, of_tool: a.tool, ...(remaining.length ? { partial: true, remaining: remaining.length } : {}) })},
                  ${t.json(objects)}, ${objects.map((o) => o.id)}::uuid[], null, ${a.id})`;
  return { undone: done, conflicts, remaining: remaining.length, state: remaining.length ? 'partly_undone' : 'undone', activity_id: a.id };
}

/**
 * Står notatet slik agenten etterlot det? `ok`, eller grunnen til at ikke.
 *
 * Med agentens stempel på projeksjonen (`upd`) avgjør INNHOLDET: er CRDT-
 * loggens innhold det samme som projeksjonen agenten skrev, har ingen skrevet
 * noe etterpå — heller ikke det som ennå bare ligger i loggen. Det holder også
 * etter at loggen er komprimert, og avhenger ikke av radenes rekkefølge.
 * Uten et slikt stempel (skrivingen endret ikke projeksjonen) må agentens egne
 * rader stå sist i loggen; er de borte, er loggen komprimert, og det kan ikke
 * avgjøres.
 */
function noteUntouched(loaded: { doc: Row; ids: string[] }, cur: Row, upd: Row | null, upds: string[]): string {
  if (upd) return noteContentKey(loaded.doc) === noteContentKey(cur.body) ? 'ok' : 'changed_since';
  const set = new Set(upds);
  const at = loaded.ids.findIndex((u) => set.has(u));
  if (at < 0) return 'history_compacted';
  return loaded.ids.slice(at).every((u) => set.has(u)) ? 'ok' : 'changed_since';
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
 * (`snapshot`) eller er endret etter handlingen. «Etter» avgjøres både av
 * registrenes stempler (innhold og plassering) og av serverens egne
 * tidspunkter (`created_at`/`updated_at`), så en enhet med feil klokke ikke
 * kan skjule en endring. Uten bilde av hva som stod der (eldre data) avgjør
 * tidspunktene alene. Svaret er bare ja/nei.
 */
async function laterWorkInside(t: Sql, table: keyof typeof TABLE_NAME, id: string,
  c: { mine: Set<string>; blocked: Set<string>; snapshot: Set<string> | null; actMs: number }): Promise<boolean> {
  const seen = new Set<string>([id]);
  let level: [keyof typeof TABLE_NAME, string[]][] = [[table, [id]]];
  while (level.length) {
    const next = new Map<keyof typeof TABLE_NAME, string[]>();
    for (const [tb, ids] of level) {
      for (const [child, col] of CHILDREN[tb] || []) {
        const rows = await t.unsafe(`select id, ts, pos_ts,
                                            (extract(epoch from greatest(created_at, updated_at)) * 1000)::float8 as server_ms
                                       from public.${TABLE_NAME[child]} where ${col} = any($1::uuid[]) and trashed = false`, [ids]);
        for (const r of rows) {
          const rid = String(r.id);
          if (seen.has(rid)) continue;
          seen.add(rid);
          if (seen.size > 20000 || c.blocked.has(rid)) return true;
          if (!c.mine.has(rid)) {
            const newer = Math.max(Number(r.ts) || 0, Number(r.pos_ts) || 0) > c.actMs || Number(r.server_ms) > c.actMs;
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

/** En utsettelse som har passert, er brukt opp: påminnelsen har ringt og ringer ikke igjen. */
const usedUp = (s: Row | null | undefined) => s?.snoozeMs != null && Number(s.snoozeMs) <= Date.now();

/**
 * Én påminnelse tilbake til det den var før agentens endring. Den samme
 * regelen som for alt annet: bare hvis den fortsatt står slik agenten
 * etterlot den (samme stempel). En påminnelse agenten slettet, er en
 * gravstein og kan ikke vekkes; den lages på nytt med de samme innstillingene
 * — men ikke når brukeren har laget en ny påminnelse på det samme objektet
 * etterpå (`others` er de som fantes da). Og angringen får aldri en påminnelse
 * som allerede har ringt, til å ringe én gang til. Svarer `ok` eller grunnen
 * til konflikten; ved konflikt er ingenting endret.
 */
async function undoReminder(w: Writer, e: Row, recreated: (newId: string) => void): Promise<string> {
  const b = e.before as Row | null;
  const future = (ms: unknown) => ms != null && Number(ms) > Date.now() ? Number(ms) : null;
  // Prøven gjøres i et eget savepoint, så en konflikt som først viser seg
  // etter skrivingen (den ville ringt igjen), ikke etterlater noe.
  const res = await w.t.savepoint(async (sp: Sql) => {
    const ws = new Writer(sp, w.uid, w.org);
    let cur: Row | undefined;
    let newId: string | null = null;
    if (e.ts === null) {
      if (Array.isArray(e.others)) {
        const known = new Set(e.others.map(String));
        const now = await listReminders(ws, e.objType, e.obj);
        if (now.some((r) => r.id !== e.id && !known.has(String(r.id)))) return 'replaced';
      }
      const id = crypto.randomUUID();
      cur = (await upsertReminder(ws, id, e.objType, e.obj, b as never)).reminder;
      if (future(b!.snoozeMs)) cur = (await snoozeReminder(ws, id, future(b!.snoozeMs))).reminder;
      newId = id;
    } else {
      // Låst før stempelet sjekkes: en samtidig endring fra brukeren kan ikke smette imellom.
      const was = await lockedReminder(ws, e.id, e.objType, e.obj);
      if (!was || Number(was.ts) !== Number(e.ts)) return 'changed_since';
      cur = was;
      if (!b) {
        await deleteReminder(ws, e.id);
        return { name: was.name, newId: null };
      }
      const same = ['anchor', 'at', 'offsetMin', 'clock'].every((k) => (cur![k] ?? null) === (b[k] ?? null));
      if (!same) cur = (await upsertReminder(ws, e.id, e.objType, e.obj, b as never)).reminder;
      if (future(b.snoozeMs) !== (cur!.snoozeMs == null ? null : Number(cur!.snoozeMs))) {
        cur = (await snoozeReminder(ws, e.id, future(b.snoozeMs))).reminder;
      }
      // Den hadde allerede ringt (før agentens endring, eller etter en
      // utsettelse agenten satte): å ringe igjen ville vært et nytt varsel.
      if ((usedUp(b) || usedUp(was)) && cur!.willFire) throw new Refire();
    }
    if (e.ts === null && usedUp(b) && cur!.willFire) throw new Refire();
    return { name: cur?.name ?? '', newId };
  }).catch((err: unknown) => {
    if (err instanceof Refire) return 'already_fired';
    throw err;
  });
  if (typeof res === 'string') return res;
  if (res.newId) recreated(res.newId);
  const table = e.objType === 'card' ? 'card' : 'item';
  w.touch(table, e.obj, res.name, 'reminder_restored');
  return 'ok';
}

class Refire extends Error {}
