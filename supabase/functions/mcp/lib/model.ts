// Lesemodellen: brukerens dokument (`get_my_doc()`, kjørt SOM brukeren) gjort
// om til et oppslagsverk over objekter med sti, delingsgrad, søppelstatus og
// synlighet for denne tilkoblingen.
//
// SYNLIGHET er tre ting på en gang, og et objekt som ikke er synlig finnes
// ikke for agenten — ikke i søk, ikke i stier, ikke i feilmeldinger:
//   1. databasen lar brukeren lese det (dokumentet inneholder bare det);
//   2. det ligger innenfor tilkoblingens avgrensning (`scope`), om den har en;
//   3. det er ikke delt med andre, eller tilkoblingen har fullmakten `shared`.
import type { Sql } from './db.ts';

export type Table = 'universe' | 'group' | 'card' | 'item' | 'idea' | 'note_project' | 'note_folder' | 'note';

/** Typene agenten ser. Flere av dem deler tabell og skilles på et flagg. */
export type ExtType =
  | 'area' | 'folder_category' | 'folder' | 'list' | 'item_category' | 'item'
  | 'idea_category' | 'idea' | 'shelf' | 'notebook' | 'note' | 'cookbook' | 'chapter' | 'recipe';

export const EXT_TYPES: ExtType[] = ['area', 'folder_category', 'folder', 'list', 'item_category', 'item',
  'idea_category', 'idea', 'shelf', 'notebook', 'note', 'cookbook', 'chapter', 'recipe'];

export const TABLE_NAME: Record<Table, string> = {
  universe: 'universes', group: 'groups', card: 'cards', item: 'items', idea: 'ideas',
  note_project: 'note_projects', note_folder: 'note_folders', note: 'notes',
};

/** Appens navigasjonstyper (`?open=<type>:<id>`, samme som varslene bruker). */
const NAV_TYPE: Record<ExtType, string> = {
  area: 'universe', folder_category: 'group', folder: 'group', list: 'card',
  item_category: 'category', item: 'item', idea_category: 'idea', idea: 'idea',
  shelf: 'noteProject', notebook: 'noteFolder', note: 'note',
  cookbook: 'recipeBook', chapter: 'recipeChapter', recipe: 'recipe',
};

// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;

export type Obj = {
  id: string;
  table: Table;
  type: ExtType;
  row: Row;
  name: string;
  parent: string | null;     // strukturell forelder (område/mappe/liste/bokhylle/notatbok)
  cat: string | null;        // kategorien objektet ligger i (mappe, listepunkt, idé)
  chain: string[];           // alle forfedre, nærmeste først (kategori før forelder)
  trashed: boolean;          // selv i søppelkassen
  dead: boolean;             // selv ELLER en forfar i søppelkassen
  shared: boolean;           // delt med andre (selv eller arvet)
  inScope: boolean;
  visible: boolean;
  kind?: 'note' | 'recipe';
};

export type Grant = {
  id: string; user_id: string; client_id: string; label: string;
  perms: string[]; scope: { type: string; id?: string }[];
};

export class Model {
  doc: Row;
  objs = new Map<string, Obj>();
  kids = new Map<string, string[]>();
  roots: Record<'areas' | 'shelves' | 'cookbooks' | 'ideas', string[]> = { areas: [], shelves: [], cookbooks: [], ideas: [] };
  links: Row[] = [];
  members = new Map<string, Row>();

  constructor(doc: Row, public grant: Grant, public iss: string) {
    this.doc = doc;
    this.build();
  }

  /**
   * Tar inn en rad slik databasen returnerte den etter en skriving, og bygger
   * oppslaget på nytt — så resten av SAMME kall ser endringen uten å hente
   * hele dokumentet igjen. Felt bare dokumentet har (caps, roller) beholdes.
   */
  apply(table: Table, dbRow: Row) {
    const key = DOC_KEY[table];
    const list: Row[] = this.doc[key] = this.doc[key] || [];
    const i = list.findIndex((r) => r.id === dbRow.id);
    const next = Object.assign({}, i >= 0 ? list[i] : { createdByMe: dbRow.owner_id === this.uid, creator: dbRow.owner_id }, docShape(table, dbRow));
    if (i >= 0) list[i] = next; else list.push(next);
    this.objs.clear(); this.kids.clear();
    this.roots = { areas: [], shelves: [], cookbooks: [], ideas: [] };
    this.build();
  }

  get uid(): string { return this.grant.user_id; }
  get hasShared(): boolean { return this.grant.perms.includes('shared'); }

  private add(table: Table, type: ExtType, row: Row, name: string, parent: string | null, cat: string | null) {
    this.objs.set(row.id, {
      id: row.id, table, type, row, name: String(name ?? ''), parent, cat,
      chain: [], trashed: !!row.trashed, dead: false, shared: false, inScope: true, visible: true,
      kind: row.kind,
    });
  }

  private build() {
    const d = this.doc;
    for (const u of d.universes || []) this.add('universe', 'area', u, u.name, null, null);
    for (const g of d.groups || []) this.add('group', g.isCat ? 'folder_category' : 'folder', g, g.name, g.uni, g.cat || null);
    for (const c of d.cards || []) this.add('card', 'list', c, c.title, c.group, null);
    for (const i of d.items || []) this.add('item', i.isCat ? 'item_category' : 'item', i, i.text, i.home, i.cat || null);
    for (const i of d.ideas || []) this.add('idea', i.isCat ? 'idea_category' : 'idea', i, i.text, null, i.cat || null);
    for (const p of d.noteProjects || []) {
      this.add('note_project', p.kind === 'recipe' ? 'cookbook' : 'shelf', p, p.name, null, null);
    }
    for (const f of d.noteFolders || []) {
      this.add('note_folder', f.kind === 'recipe' ? 'chapter' : 'notebook', f, f.name, f.project, null);
    }
    for (const n of d.notes || []) {
      this.add('note', n.kind === 'recipe' ? 'recipe' : 'note', n, n.title, n.folder || n.project, null);
    }
    // Forelder som ikke finnes i dokumentet (fritt delt objekt) → rot for meg.
    for (const o of this.objs.values()) {
      if (o.parent && !this.objs.has(o.parent)) o.parent = null;
      if (o.cat && !this.objs.has(o.cat)) o.cat = null;
    }
    for (const o of this.objs.values()) {
      const chain: string[] = [];
      let cur: Obj | undefined = o;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.cat) chain.push(cur.cat);
        if (cur.parent) chain.push(cur.parent);
        cur = cur.parent ? this.objs.get(cur.parent) : undefined;
      }
      o.chain = chain;
      const pid = o.cat || o.parent;
      if (pid) {
        const arr = this.kids.get(pid) || [];
        arr.push(o.id);
        this.kids.set(pid, arr);
      }
      // En idé i en kategori er barn av kategorien; ellers en rot i idélista.
    }
    for (const o of this.objs.values()) {
      o.dead = o.trashed || o.chain.some((id) => this.objs.get(id)?.trashed);
      o.shared = this.sharedOf(o);
    }
    const scope = this.grant.scope || [];
    const roots = new Set(scope.filter((s) => s.id).map((s) => s.id!));
    const ideas = scope.some((s) => s.type === 'ideas');
    for (const o of this.objs.values()) {
      o.inScope = !scope.length
        || (o.table === 'idea' ? ideas : roots.has(o.id) || o.chain.some((id) => roots.has(id)));
      o.visible = o.inScope && (this.hasShared || !o.shared);
    }
    const sortPos = (ids: string[]) => ids.sort((a, b) => this.cmp(a, b));
    for (const arr of this.kids.values()) sortPos(arr);
    for (const o of this.objs.values()) {
      if (o.parent || o.cat) continue;
      if (o.table === 'universe') this.roots.areas.push(o.id);
      else if (o.table === 'idea') this.roots.ideas.push(o.id);
      else if (o.type === 'shelf') this.roots.shelves.push(o.id);
      else if (o.type === 'cookbook') this.roots.cookbooks.push(o.id);
    }
    // Personlig rekkefølge for områder og bokhyller (medlemskapets pos).
    const pp = (id: string) => this.objs.get(id)!.row.personalPos ?? this.objs.get(id)!.row.pos ?? 0;
    this.roots.areas.sort((a, b) => pp(a) - pp(b));
    this.roots.shelves.sort((a, b) => pp(a) - pp(b));
    this.roots.cookbooks.sort((a, b) => pp(a) - pp(b));
    sortPos(this.roots.ideas);
    this.links = (d.links || []).filter((l: Row) => this.objs.has(l.noteId) && this.objs.has(l.listId));
  }

  cmp(a: string, b: string): number {
    const x = this.objs.get(a)!.row, y = this.objs.get(b)!.row;
    return ((x.pos || 0) - (y.pos || 0)) || (a < b ? -1 : a > b ? 1 : 0);
  }

  private sharedOf(o: Obj): boolean {
    const r = o.row;
    if (r.shared || r.free) return true;
    if (o.table === 'idea') return false;
    return o.chain.some((id) => {
      const a = this.objs.get(id)!.row;
      return !!(a.shared || a.free);
    });
  }

  // ---------------------------------------------------------------- oppslag

  /** Et synlig objekt, eller null. Usynlige objekter oppfører seg som ukjente. */
  get(id: unknown): Obj | null {
    if (typeof id !== 'string') return null;
    const o = this.objs.get(id);
    return o && o.visible ? o : null;
  }

  children(id: string, opts: { includeDead?: boolean } = {}): Obj[] {
    return (this.kids.get(id) || []).map((k) => this.objs.get(k)!)
      .filter((o) => o.visible && (opts.includeDead || !o.trashed));
  }

  /**
   * ALLE etterkommere, også dem tilkoblingen ikke ser (delt innhold uten
   * «delt», noe utenfor avgrensningen). Bare til vern — aldri til svar.
   */
  allDescendants(id: string): Obj[] {
    const out: Obj[] = [];
    const walk = (pid: string) => {
      for (const k of this.kids.get(pid) || []) { out.push(this.objs.get(k)!); walk(k); }
    };
    walk(id);
    return out;
  }

  /** Alle etterkommere (strukturelle og kategorimedlemmer), synlige. */
  descendants(id: string): Obj[] {
    const out: Obj[] = [];
    const walk = (pid: string) => {
      for (const k of this.kids.get(pid) || []) {
        const o = this.objs.get(k)!;
        if (o.visible) out.push(o);
        walk(k);
      }
    };
    walk(id);
    return out;
  }

  /** Stien som navn: «Område › Mappe › Liste». Usynlige forfedre utelates. */
  path(o: Obj): string[] {
    const names: string[] = [];
    for (const id of [...o.chain].reverse()) {
      const a = this.objs.get(id);
      if (a && a.visible) names.push(a.name || '(uten navn)');
    }
    return names;
  }

  link(o: Obj): string {
    // Appen åpner `?open=<type>:<id>` med den samme navigeringen som søket
    // bruker. En mappekategori er en overskrift, ikke et sted: lenken går til området.
    if (o.type === 'folder_category' && o.parent) return `${this.iss}/?open=universe:${o.parent}`;
    return `${this.iss}/?open=${NAV_TYPE[o.type]}:${o.id}`;
  }

  /** Kompakt referanse — formen alle verktøysvar bruker for et objekt. */
  ref(o: Obj, extra: Row = {}): Row {
    const r: Row = { id: o.id, type: o.type, name: o.name };
    const p = this.path(o);
    if (p.length) r.path = p.join(' › ');
    if (o.dead) r.in_trash = true;
    if (o.shared) r.shared = true;
    if (o.row.public) r.public = true;
    if (o.row.archived) r.archived = true;
    if (o.type === 'item' && o.row.done) r.done = true;
    r.link = this.link(o);
    return Object.assign(r, extra);
  }

  /** Listen (kortet) et listepunkt eller en kategori hører til, i appens form. */
  cardDoc(cardId: string): Row | null {
    const c = this.objs.get(cardId);
    if (!c || c.table !== 'card') return null;
    const items = (this.doc.items || []).filter((i: Row) => i.home === cardId);
    return Object.assign({}, c.row, { items });
  }
}

const DOC_KEY: Record<Table, string> = {
  universe: 'universes', group: 'groups', card: 'cards', item: 'items', idea: 'ideas',
  note_project: 'noteProjects', note_folder: 'noteFolders', note: 'notes',
};

/** En databaserad i dokumentets form — det omvendte av appens insertPayload. */
export function docShape(table: Table, r: Row): Row {
  const base: Row = { id: r.id, trashed: !!r.trashed, ts: Number(r.ts), org: r.org, pos: Number(r.pos || 0),
    posTs: Number(r.pos_ts), posOrg: r.pos_org };
  const pick: Record<Table, Row> = {
    universe: { name: r.name, collapsed: r.collapsed },
    group: { name: r.name, uni: r.universe_id, cat: r.cat_id, isCat: r.is_cat, collapsed: r.collapsed },
    card: { title: r.title, group: r.group_id, k: r.k, p: r.p, labTs: Number(r.lab_ts), labOrg: r.lab_org,
      responsible: r.responsible, start: r.start_at, due: r.due_at, lockTimes: r.lock_times, collapsed: r.collapsed },
    item: { text: r.text, home: r.card_id, cat: r.cat_id, isCat: r.is_cat, lockTimes: r.lock_times, done: r.done,
      collapsed: r.collapsed, responsible: r.responsible, start: r.start_at, due: r.due_at },
    idea: { text: r.text, cat: r.cat_id, isCat: r.is_cat, collapsed: r.collapsed },
    note_project: { name: r.name, kind: r.kind, collapsed: r.collapsed, archived: r.archived },
    note_folder: { name: r.name, kind: r.kind, project: r.project_id, archived: r.archived },
    note: { title: r.title, project: r.project_id, folder: r.folder_id, kind: r.kind, recipe: r.recipe,
      body: r.body, archived: r.archived },
  };
  return Object.assign(base, pick[table]);
}

export async function loadModel(t: Sql, grant: Grant, iss: string): Promise<Model> {
  const rows = await t`select public.get_my_doc() as d`;
  return new Model(rows[0].d, grant, iss);
}
