// Skrivelaget: rad for rad, SOM brukeren, med de samme LWW-registrene appen
// bruker (docs/data-model.md). Hver endring
//   1. låser raden (`for update`) og leser den ferske verdien,
//   2. stempler bare registrene den faktisk rører, strengt nyere enn det som
//      står der (`reg_newer`), med `org = 'mcp-<tilkobling>'`,
//   3. og LESER STEMPELET TILBAKE: databasens vakter ruller et register stille
//      tilbake når brukeren mangler rettigheten. Et register som ikke ble vårt
//      er en avvisning — aldri en stille «suksess».
// Før-verdiene samles til angring (`undo`), og de berørte objektene til
// aktivitetsloggen.
import { pgCode, type Sql } from './db.ts';
import { type Row, type Table, TABLE_NAME } from './model.ts';
import { fail, ToolError } from './util.ts';

/** Kolonnene i hvert register — samme inndeling som vaktene i databasen. */
export const REGISTERS: Record<Table, Record<'content' | 'pos' | 'lab', string[]>> = {
  universe: { content: ['name', 'trashed', 'collapsed'], pos: ['pos'], lab: [] },
  group: { content: ['name', 'trashed', 'is_cat', 'collapsed'], pos: ['cat_id', 'pos'], lab: [] },
  card: {
    content: ['title', 'trashed', 'responsible', 'start_at', 'due_at', 'lock_times', 'collapsed'],
    pos: ['group_id', 'pos'], lab: ['k', 'p'],
  },
  item: {
    content: ['text', 'trashed', 'done', 'responsible', 'start_at', 'due_at', 'is_cat', 'lock_times', 'collapsed'],
    pos: ['card_id', 'cat_id', 'pos'], lab: [],
  },
  idea: { content: ['text', 'trashed', 'is_cat', 'collapsed'], pos: ['cat_id', 'pos'], lab: [] },
  note_project: { content: ['name', 'trashed', 'collapsed', 'archived'], pos: ['pos'], lab: [] },
  note_folder: { content: ['name', 'trashed', 'archived'], pos: ['project_id', 'pos'], lab: [] },
  note: { content: ['title', 'body', 'recipe', 'trashed', 'archived'], pos: ['project_id', 'folder_id', 'pos'], lab: [] },
};

const STAMP: Record<'content' | 'pos' | 'lab', [string, string]> = {
  content: ['ts', 'org'], pos: ['pos_ts', 'pos_org'], lab: ['lab_ts', 'lab_org'],
};

/** Standardverdiene en ny rad får — speiler appens `insertPayload`. */
const DEFAULTS: Record<Table, Row> = {
  universe: { name: '', collapsed: false },
  group: { name: '', cat_id: null, is_cat: false, collapsed: false },
  card: { title: '', k: true, p: true, responsible: null, start_at: null, due_at: null, lock_times: false, collapsed: false },
  item: { text: '', cat_id: null, is_cat: false, lock_times: false, done: false, collapsed: false, responsible: null, start_at: null, due_at: null },
  idea: { text: '', cat_id: null, is_cat: false, collapsed: false },
  note_project: { name: '', kind: 'note', collapsed: false, archived: false },
  note_folder: { name: '', kind: 'note', archived: false },
  note: { title: '', kind: 'note', recipe: null, folder_id: null, archived: false },
};

const JSON_COLS = new Set(['body', 'recipe']);

export type UndoEntry =
  | { op: 'insert'; table: Table; id: string; ts: number; org: string; pos_ts?: number }
  | { op: 'update'; table: Table; id: string; reg: 'content' | 'pos' | 'lab'; before: Row; ts: number; org: string; kids?: string[] }
  | { op: 'note_version'; id: string; version: string | null; upds: string[]; ts: number; org: string }
  | { op: 'link'; action: 'insert' | 'delete'; row: Row }
  /** En påminnelse (tools/reminders.ts): `before` er innstillingene før (null = agenten laget den), `ts` stempelet agenten etterlot (null = agenten slettet den), `others` de andre påminnelsene på objektet da den ble slettet. */
  | { op: 'reminder'; id: string; obj: string; objType: string; before: Row | null; ts: number | null; others?: string[] }
  /** En favoritt (tools/favorites.ts): stemplene agenten etterlot per register (null = ikke rørt). `aux` = bare tellet opp på nytt for å gi plass til en annen; nevnes aldri i et svar. */
  | { op: 'favorite'; id: string; obj: string; table: Table; name: string; before: { active: boolean; pos: number }; ts: number | null; pos_ts: number | null; org: string; aux?: true }
  | { op: 'irreversible'; reason: string };

export type Touched = { id: string; table: Table; name: string; role: string };

export class Writer {
  private clock: number;
  undo: UndoEntry[] = [];
  touched = new Map<string, Touched>();
  /** Kalles med hver rad databasen returnerer, så lesemodellen holdes à jour i kallet. */
  onRow: ((table: Table, row: Row) => void) | null = null;

  constructor(public t: Sql, public uid: string, public org: string, hlc = 0) {
    this.clock = Math.max(Date.now(), Number(hlc || 0) + 1);
  }

  /** Strengt voksende tidsstempel, også nyere enn `min`. */
  stamp(min = 0): number {
    this.clock = Math.max(this.clock + 1, Date.now(), Number(min || 0) + 1);
    return this.clock;
  }

  touch(table: Table, id: string, name: string, role: string) {
    const prev = this.touched.get(id);
    // «created» og «deleted» er mer informativt enn «updated» — behold dem.
    if (prev && prev.role !== 'updated' && role === 'updated') return;
    this.touched.set(id, { id, table, name: String(name ?? '').slice(0, 120), role });
  }

  async lock(table: Table, id: string): Promise<Row> {
    let rows: Row[];
    try {
      rows = await this.t.savepoint((sp: Sql) => sp.unsafe(`select * from public.${TABLE_NAME[table]} where id = $1 for update`, [id]));
    } catch (e) {
      throw dbError(e, 'edit');
    }
    if (!rows[0]) fail('not_found', 'Fant ikke objektet, eller du har ikke tilgang til det.');
    return rows[0];
  }

  /** Ny rad. `fields` er kolonnenavn; resten fylles med standardverdier. */
  async insert(table: Table, fields: Row, role = 'created'): Promise<Row> {
    const id = fields.id || crypto.randomUUID();
    const ts = this.stamp();
    const row: Row = Object.assign({}, DEFAULTS[table], fields, {
      id, owner_id: this.uid, trashed: false,
      ts, org: this.org, pos: fields.pos ?? 0, pos_ts: ts, pos_org: this.org,
    });
    if (table === 'card') Object.assign(row, { lab_ts: ts, lab_org: this.org });
    if (table === 'note' && !row.body) row.body = { v: 1, blocks: [{ t: 'p', c: [] }] };
    const cols = Object.keys(row);
    const vals = cols.map((c) => row[c]);   // jsonb-kolonner: postgres.js serialiserer selv (typen er kjent)
    const ph = cols.map((c, i) => JSON_COLS.has(c) ? `$${i + 1}::jsonb` : `$${i + 1}`);
    // Uten RETURNING: lesepolicyen gjelder ved RETURNING, og eierens rolle på
    // et nytt område/en ny bokhylle legges først inn av en AFTER-trigger.
    // Raden leses i stedet etterpå (da finnes rollen).
    try {
      await this.t.savepoint((s: Sql) => s.unsafe(
        `insert into public.${TABLE_NAME[table]} (${cols.map((c) => `"${c}"`).join(', ')})
         values (${ph.join(', ')})`, vals));
    } catch (e) {
      throw dbError(e, 'create');
    }
    const out: Row = (await this.t.unsafe(`select * from public.${TABLE_NAME[table]} where id = $1`, [id]))[0] || row;
    this.undo.push({ op: 'insert', table, id, ts, org: this.org });
    this.touch(table, id, row.name ?? row.title ?? row.text ?? '', role);
    this.onRow?.(table, out);
    return out;
  }

  /**
   * Endrer kolonner på en rad. Registrene som berøres stemples; kolonner i et
   * register som IKKE er med i `patch`, skrives med sin nåværende verdi (raden
   * er låst, så verdien er fersk). Kaster `forbidden` om databasen avviste.
   */
  /**
   * Én angreoppføring per register og rad i et kall: skrives det samme
   * registeret flere ganger, beholdes førverdien fra FØR kallet og stempelet
   * fra den SISTE skrivingen — ellers ville angringen sett sitt eget
   * mellomstempel som en konflikt. En rad kallet selv laget, angres ved å
   * legges i søppelkassen; da følger bare innholdsstempelet med.
   *
   * Førverdien holder bare kolonnene kallet faktisk endret (resten står
   * uendret, og angringen skriver dem ikke), og aldri notattekst: notatet
   * angres gjennom historikkbildet (`note_version`), så angredataene blir
   * ikke en ekstra kopi av innholdet.
   */
  private recordUpdate(table: Table, id: string, reg: 'content' | 'pos' | 'lab', cur: Row, ts: number, patch: Row) {
    const ins = this.undo.find((e) => e.op === 'insert' && e.table === table && e.id === id) as Row | undefined;
    if (ins) { if (reg === 'content') ins.ts = ts; if (reg === 'pos') ins.pos_ts = ts; return; }
    const cols = REGISTERS[table][reg].filter((c) => c in patch && !(table === 'note' && c === 'body'));
    const prev = this.undo.find((e) => e.op === 'update' && e.table === table && e.id === id && e.reg === reg) as Row | undefined;
    if (prev) {
      for (const c of cols) if (!(c in prev.before)) prev.before[c] = cur[c];
      prev.ts = ts; prev.org = this.org;
      return;
    }
    const [tc, oc] = STAMP[reg];
    const before: Row = {};
    for (const c of cols) before[c] = cur[c];
    before[tc] = cur[tc]; before[oc] = cur[oc];
    this.undo.push({ op: 'update', table, id, reg, before, ts, org: this.org });
  }

  async update(table: Table, id: string, patch: Row, role = 'updated', cur?: Row): Promise<Row> {
    cur = cur || await this.lock(table, id);
    const regs = (Object.keys(REGISTERS[table]) as ('content' | 'pos' | 'lab')[])
      .filter((r) => REGISTERS[table][r].some((c) => c in patch));
    const extra = Object.keys(patch).filter((c) => !regs.some((r) => REGISTERS[table][r].includes(c)));
    if (extra.length) throw new Error(`ukjente kolonner for ${table}: ${extra.join(', ')}`);
    const changed = regs.filter((r) => REGISTERS[table][r].some((c) => c in patch && !same(patch[c], cur![c])));
    if (!changed.length) return cur;
    const set: Row = {};
    const stamps: Row = {};
    for (const r of changed) {
      const [tc, oc] = STAMP[r];
      const ts = this.stamp(cur[tc]);
      stamps[r] = ts;
      for (const c of REGISTERS[table][r]) if (c in patch) set[c] = patch[c];
      set[tc] = ts; set[oc] = this.org;
      this.recordUpdate(table, id, r, cur, ts, patch);
    }
    const cols = Object.keys(set);
    const vals = cols.map((c) => set[c]);
    let out: Row;
    try {
      out = (await this.t.savepoint((sp: Sql) => sp.unsafe(
        `update public.${TABLE_NAME[table]} set ${cols.map((c, i) => `"${c}" = $${i + 1}${JSON_COLS.has(c) ? '::jsonb' : ''}`).join(', ')}
          where id = $${cols.length + 1} returning *`, [...vals, id])))[0];
    } catch (e) {
      throw dbError(e, 'edit');
    }
    if (!out) fail('forbidden', 'Du har ikke lov til å endre dette.');
    for (const r of changed) {
      const [tc, oc] = STAMP[r];
      if (Number(out[tc]) !== stamps[r] || out[oc] !== this.org) {
        fail('forbidden', r === 'pos'
          ? 'Du har ikke lov til å flytte eller sortere dette her.'
          : 'Du har ikke lov til å endre dette (det kan være låst, eller du har bare lesetilgang).');
      }
    }
    this.touch(table, id, out.name ?? out.title ?? out.text ?? '', role);
    this.onRow?.(table, out);
    return out;
  }

  /** En spørring som kan feile uten å ta resten av kallet med seg (eget savepoint). */
  async safe(fn: (s: Sql) => Promise<Row[]>): Promise<Row[]> {
    return await this.t.savepoint(fn);
  }

  /** Kall en RPC som brukeren og oversett feilene. */
  async rpc(name: string, args: unknown[], cast: string[] = []): Promise<Row> {
    const ph = args.map((_, i) => `$${i + 1}${cast[i] ? '::' + cast[i] : ''}`).join(', ');
    try {
      const rows = await this.t.savepoint((sp: Sql) => sp.unsafe(`select public.${name}(${ph}) as r`,
        args));
      return rows[0].r;
    } catch (e) {
      throw dbError(e, 'edit');
    }
  }
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null && b == null) return true;
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

/** Databasefeil → en forståelig verktøyfeil, uten interne detaljer. */
export function dbError(e: unknown, what: 'create' | 'edit'): Error {
  const code = pgCode(e);
  const msg = String((e as Error)?.message || '');
  if (code === '42501' || /row-level security|mangler|permission denied/i.test(msg)) {
    return mk('forbidden', what === 'create'
      ? 'Du har ikke lov til å opprette noe her.'
      : 'Du har ikke lov til å gjøre dette.' + (/mangler (myndighet|tilgang)[^.]*/.exec(msg) ? ` (${/mangler (myndighet|tilgang)[^.]*/.exec(msg)![0]})` : ''));
  }
  if (code === 'PT409' || /gravlagt/.test(msg)) return mk('gone', 'Objektet er slettet for godt.');
  if (code === '23503') return mk('not_found', 'Det du pekte på, finnes ikke lenger.');
  if (code === '23514' || code === 'check_violation') return mk('invalid', 'Ugyldig plassering: ' + msg.slice(0, 160));
  if (code === 'P0002') return mk('not_found', msg.slice(0, 200));
  if (code === '22023') return mk('invalid', msg.slice(0, 200));
  if (code === '57014') return mk('timeout', 'Operasjonen tok for lang tid.');
  if (code === '55P03' || code === '40P01' || code === '40001') return mk('busy', 'Noen andre endrer det samme akkurat nå. Prøv igjen.');
  if (code === 'P0001') return mk('rejected', msg.slice(0, 200));
  return e as Error;
}

const mk = (code: string, message: string) => new ToolError(code, message);
