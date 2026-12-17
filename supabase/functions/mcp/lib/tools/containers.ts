// Beholdere og orden: opprette områder/mapper/bokhyller/notatbøker/kokebøker/
// kapitler, gi nytt navn, flytte, kopiere, sortere, arkivere, oppløse
// kategorier, søppelkasse og koblinger mellom notater og lister.
import type { Ctx, ToolDef } from '../mcp.ts';
import type { ExtType, Obj, Row, Table } from '../model.ts';
import { fail } from '../util.ts';
import { loadNote } from '../notes.ts';
import {
  checkPlacement, cleanName, CONFIRM, confirmRisks, deletionRisk, needOps, exposure, ID, MAX_BATCH, mutating, need, POSITION, posIn,
  REQUEST_ID, resolvePref, siblings, TYPE_LABEL,
} from './common.ts';
import { dissolveCategory } from './lists.ts';

const NAME_COL: Record<Table, string> = {
  universe: 'name', group: 'name', card: 'title', item: 'text', idea: 'text',
  note_project: 'name', note_folder: 'name', note: 'title',
};

const CONTAINER_TYPES = ['area', 'folder_category', 'folder', 'shelf', 'notebook', 'cookbook', 'chapter'] as const;

// ---------------------------------------------------------------- create_container

const createContainer: ToolDef = {
  name: 'create_container',
  title: 'Lag område, mappe, bokhylle, notatbok, kokebok eller kapittel',
  description: "Lager en beholder: area (område, øverste nivå for lister), folder (mappe i et område; category_id = mappekategori), folder_category (mappekategori i et område), shelf (bokhylle for notater), notebook (notatbok i en bokhylle), cookbook (kokebok), chapter (kapittel i en kokebok). parent_id er området/bokhyllen/kokeboken; for notebook og chapter brukes standardbokhyllen/-kokeboken hvis parent_id mangler. Lister lages med create_list, kategorier i lister med manage_list_items, idékategorier med manage_ideas.",
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...CONTAINER_TYPES] },
      name: { type: 'string' },
      parent_id: ID,
      category_id: { ...ID, description: 'Mappekategorien en ny mappe skal ligge i.' },
      position: POSITION,
      request_id: REQUEST_ID,
    },
    required: ['type', 'name'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: false }, perm: 'create', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const name = cleanName(a.name);
    let row: Row;
    switch (a.type as ExtType) {
      case 'area':
        row = await ctx.w.insert('universe', { name, pos: posIn(siblings(m, 'universe', null, null), a.position ?? 'end') });
        break;
      case 'folder': case 'folder_category': {
        const area = need(m, a.parent_id, ['area']);
        let cat: string | null = null;
        if (a.category_id && a.type === 'folder') {
          const c = need(m, a.category_id, ['folder_category']);
          if (c.parent !== area.id) fail('invalid', 'Mappekategorien ligger i et annet område.');
          cat = c.id;
        }
        row = await ctx.w.insert('group', {
          name, universe_id: area.id, is_cat: a.type === 'folder_category', cat_id: cat,
          pos: posIn(siblings(m, 'group', area.id, cat), a.position ?? 'end'),
        });
        break;
      }
      case 'shelf': case 'cookbook':
        row = await ctx.w.insert('note_project', {
          name, kind: a.type === 'cookbook' ? 'recipe' : 'note',
          pos: posIn(siblings(m, 'note_project', null, null), a.position ?? 'end'),
        });
        break;
      case 'notebook': case 'chapter': {
        const parentType: ExtType = a.type === 'chapter' ? 'cookbook' : 'shelf';
        const p = a.parent_id ? need(m, a.parent_id, [parentType])
          : (await resolvePref(ctx, a.type === 'chapter' ? 'recipe_book' : 'note_project'))!;
        row = await ctx.w.insert('note_folder', {
          name, project_id: p.id, kind: p.row.kind,
          pos: posIn(siblings(m, 'note_folder', p.id, null), a.position ?? 'end'),
        });
        break;
      }
      default:
        return fail('invalid', `Ukjent type: ${a.type}`);
    }
    ctx.summary = { verb: 'create_container', n: 1, kind: a.type };
    const mm = await ctx.model();
    return { created: mm.ref(mm.get(row.id)!) };
  },
};

// ---------------------------------------------------------------- kopiering

async function copyList(ctx: Ctx, src: Obj, folder: Obj, name?: string): Promise<string> {
  const m = await ctx.model();
  const r = src.row;
  const card = await ctx.w.insert('card', {
    title: name ?? r.title, group_id: folder.id, due_at: r.due ?? null, start_at: r.start ?? null,
    lock_times: !!r.lockTimes, k: r.k !== false, p: r.p !== false,
    pos: posIn(siblings(m, 'card', folder.id, null), 'end'),
  }, 'created');
  const rows = (m.doc.items || []).filter((i: Row) => i.home === src.id && !i.trashed);
  const map = new Map<string, string>();
  for (const i of rows.filter((x: Row) => x.isCat)) {
    const n = await ctx.w.insert('item', { text: i.text, card_id: card.id, is_cat: true, due_at: i.due ?? null, start_at: i.start ?? null, lock_times: !!i.lockTimes, pos: i.pos });
    map.set(i.id, n.id);
  }
  for (const i of rows.filter((x: Row) => !x.isCat)) {
    await ctx.w.insert('item', {
      text: i.text, card_id: card.id, cat_id: i.cat ? map.get(i.cat) ?? null : null, done: !!i.done,
      due_at: i.due ?? null, start_at: i.start ?? null, pos: i.pos,
    });
  }
  return card.id;
}

async function copyNote(ctx: Ctx, src: Obj, project: string, folder: string | null, name?: string): Promise<string> {
  const m = await ctx.model();
  let body = src.row.body;
  if (src.type === 'note') body = (await loadNote(ctx.w, src.id, src.row.body)).doc;   // CRDT-en er fasit
  const row = await ctx.w.insert('note', {
    title: name ?? src.row.title, project_id: project, folder_id: folder, kind: src.row.kind,
    body, recipe: src.row.recipe ?? null,
    pos: posIn(siblings(m, 'note', project, folder), 'end'),
  });
  return row.id;
}

async function copyObj(ctx: Ctx, o: Obj, target: Obj | null, name?: string): Promise<string> {
  const m = await ctx.model();
  switch (o.type) {
    case 'list': {
      const folder = target ?? m.get(o.parent!)!;
      if (folder.type !== 'folder') fail('invalid', 'En liste kopieres til en mappe.');
      return await copyList(ctx, o, folder, name ?? (target ? undefined : `${o.name} (kopi)`));
    }
    case 'folder': {
      const area = target ?? m.get(o.parent!)!;
      if (area.type !== 'area') fail('invalid', 'En mappe kopieres til et område.');
      const g = await ctx.w.insert('group', {
        name: name ?? (target ? o.name : `${o.name} (kopi)`), universe_id: area.id,
        pos: posIn(siblings(m, 'group', area.id, null), 'end'),
      });
      const folder = (await ctx.model()).get(g.id)!;
      for (const l of m.children(o.id).filter((c) => c.type === 'list' && !c.trashed)) await copyList(ctx, l, folder);
      return g.id;
    }
    case 'note': case 'recipe': {
      const t = target ?? m.get(o.row.folder || o.row.project)!;
      const want = o.type === 'note' ? ['shelf', 'notebook'] : ['cookbook', 'chapter'];
      if (!want.includes(t.type)) fail('invalid', `${TYPE_LABEL[o.type]} kopieres til ${o.type === 'note' ? 'en bokhylle eller notatbok' : 'en kokebok eller et kapittel'}.`);
      const project = t.table === 'note_project' ? t.id : t.row.project;
      const folder = t.table === 'note_folder' ? t.id : null;
      return await copyNote(ctx, o, project, folder, name ?? (target ? undefined : `${o.name} (kopi)`));
    }
    case 'notebook': case 'chapter': {
      const p = target ?? m.get(o.row.project)!;
      if (p.type !== (o.type === 'chapter' ? 'cookbook' : 'shelf')) fail('invalid', `${TYPE_LABEL[o.type]} kopieres til ${o.type === 'chapter' ? 'en kokebok' : 'en bokhylle'}.`);
      const f = await ctx.w.insert('note_folder', {
        name: name ?? (target ? o.name : `${o.name} (kopi)`), project_id: p.id, kind: p.row.kind,
        pos: posIn(siblings(m, 'note_folder', p.id, null), 'end'),
      });
      for (const n of m.children(o.id).filter((c) => !c.trashed)) await copyNote(ctx, n, p.id, f.id);
      return f.id;
    }
    default:
      return fail('invalid', `${TYPE_LABEL[o.type]} kan ikke kopieres med dette verktøyet.`);
  }
}

// ---------------------------------------------------------------- flytting

/** Hvor et objekt kan flyttes, og hvilke kolonner flyttingen skriver. */
async function moveObj(ctx: Ctx, o: Obj, target: Obj, position: unknown): Promise<Row> {
  const m = await ctx.model();
  const at = (table: Table, parent: string | null, cat: string | null) => posIn(siblings(m, table, parent, cat), position ?? 'end', o.id);
  switch (o.type) {
    case 'item': case 'item_category': {
      const list = target.type === 'item_category' ? m.get(target.row.home)! : target;
      if (list.type !== 'list') fail('invalid', 'Listepunkter flyttes til en liste eller en kategori i en liste.');
      if (o.type === 'item_category' && target.type === 'item_category') fail('invalid', 'Kategorier kan ikke ligge i kategorier.');
      const cat = target.type === 'item_category' ? target.id : null;
      checkPlacement(m, o, list.id, cat);
      await ctx.w.update('item', o.id, { card_id: list.id, cat_id: cat, pos: at('item', list.id, cat) });
      if (o.type === 'item_category') {
        for (const k of m.children(o.id, { includeDead: true })) await ctx.w.update('item', k.id, { card_id: list.id });
      }
      return { moved: o.id };
    }
    case 'list':
      if (target.type !== 'folder') fail('invalid', 'Lister flyttes til en mappe.');
      await ctx.w.update('card', o.id, { group_id: target.id, pos: at('card', target.id, null) });
      return { moved: o.id };
    case 'folder': {
      const area = target.type === 'folder_category' ? m.get(target.parent!)! : target;
      if (area.type !== 'area') fail('invalid', 'Mapper flyttes til et område eller en mappekategori.');
      const cat = target.type === 'folder_category' ? target.id : null;
      if (area.id === o.parent) {
        await ctx.w.update('group', o.id, { cat_id: cat, pos: at('group', area.id, cat) });
        return { moved: o.id };
      }
      // Mellom områder: databasens move_group avgjør om id-ene består
      // (samme eiere) eller om mappen kopieres og den gamle slettes for godt.
      const res = await ctx.w.rpc('move_group', [o.id, area.id, cat, at('group', area.id, cat)], ['uuid', 'uuid', 'uuid', 'float8']);
      ctx.w.undo.push({ op: 'irreversible', reason: 'move_group' });
      ctx.w.touch('group', o.id, o.name, 'moved');
      ctx.refresh();
      return { moved: res.group, mode: res.mode, new_id: res.group !== o.id ? res.group : undefined };
    }
    case 'notebook': case 'chapter':
      if (target.type !== (o.type === 'chapter' ? 'cookbook' : 'shelf')) fail('invalid', `${TYPE_LABEL[o.type]} flyttes til ${o.type === 'chapter' ? 'en kokebok' : 'en bokhylle'}.`);
      await ctx.w.update('note_folder', o.id, { project_id: target.id, pos: at('note_folder', target.id, null) });
      return { moved: o.id };
    case 'note': case 'recipe': {
      const want = o.type === 'note' ? ['shelf', 'notebook'] : ['cookbook', 'chapter'];
      if (!want.includes(target.type)) fail('invalid', `${TYPE_LABEL[o.type]} flyttes til ${o.type === 'note' ? 'en bokhylle eller notatbok' : 'en kokebok eller et kapittel'}.`);
      const project = target.table === 'note_project' ? target.id : target.row.project;
      const folder = target.table === 'note_folder' ? target.id : null;
      await ctx.w.update('note', o.id, { project_id: project, folder_id: folder, pos: at('note', project, folder) });
      return { moved: o.id };
    }
    case 'idea': {
      if (target.type !== 'idea_category') fail('invalid', "Idéer flyttes til en idékategori (eller med to_id 'ideas' ut av kategorien).");
      await ctx.w.update('idea', o.id, { cat_id: target.id, pos: at('idea', null, target.id) });
      return { moved: o.id };
    }
    default:
      return fail('invalid', `${TYPE_LABEL[o.type]} kan ikke flyttes til et annet sted, bare sorteres (position).`);
  }
}

async function reorder(ctx: Ctx, o: Obj, position: unknown) {
  const m = await ctx.model();
  const table = o.table;
  if (table === 'universe' || table === 'note_project') {
    fail('invalid', 'Rekkefølgen på områder, bokhyller og kokebøker er personlig og endres i appen.');
  }
  const parent = table === 'idea' ? null : table === 'note' ? o.row.project : o.parent;
  const cat = table === 'note' ? (o.row.folder || null) : o.cat;
  await ctx.w.update(table, o.id, { pos: posIn(siblings(m, table, parent, cat), position, o.id) });
}

// ---------------------------------------------------------------- sortering

const SORTABLE: Record<string, Table> = {
  list: 'item', item_category: 'item', folder: 'card', area: 'group', folder_category: 'group',
  notebook: 'note', chapter: 'note', shelf: 'note_folder', cookbook: 'note_folder', idea_category: 'idea',
};

async function sortContainer(ctx: Ctx, o: Obj, by: string, desc: boolean): Promise<number> {
  const m = await ctx.model();
  const table = SORTABLE[o.type];
  if (!table) fail('invalid', `Innholdet i ${TYPE_LABEL[o.type]} kan ikke sorteres.`);
  const kids = m.children(o.id).filter((c) => !c.trashed && c.table === table);
  const coll = new Intl.Collator('no', { sensitivity: 'base', numeric: true });
  const key = (c: Obj) => by === 'due' ? (c.row.due || '9999') : by === 'start' ? (c.row.start || '9999') : '';
  kids.sort((x, y) => {
    let r = 0;
    if (by === 'done') r = Number(!!x.row.done) - Number(!!y.row.done);
    else if (by === 'due' || by === 'start') r = key(x).localeCompare(key(y));
    if (!r) r = coll.compare(x.name, y.name);
    return desc ? -r : r;
  });
  let i = 0;
  for (const c of kids) await ctx.w.update(table, c.id, { pos: i++ });
  return kids.length;
}

// ---------------------------------------------------------------- organize_content

const organize: ToolDef = {
  name: 'organize_content',
  title: 'Gi nytt navn, flytt, kopier, sorter og arkiver',
  description: [
    'Omorganiserer innhold i én operasjon (alt eller ingenting). operations:',
    "{ op: 'rename', id, name } — alle typer.",
    "{ op: 'move', id, to_id, position? } — punkt/kategori → liste eller kategori; liste → mappe; mappe → område eller mappekategori; notatbok → bokhylle; kapittel → kokebok; notat → bokhylle/notatbok; oppskrift → kokebok/kapittel; idé → idékategori (to_id 'ideas' = ut av kategorien). Uten to_id: bare ny plass blant søsknene (position).",
    "{ op: 'copy', id, to_id?, name? } — liste, mappe, notat, oppskrift, notatbok, kapittel. Uten to_id: kopi ved siden av.",
    "{ op: 'sort', id, by: 'name'|'due'|'start'|'done', descending? } — sorterer innholdet i en beholder.",
    "{ op: 'archive' | 'unarchive', id } — bokhyller, notatbøker, notater, kokebøker, kapitler, oppskrifter.",
    "{ op: 'dissolve_category', id } — mappekategori, kategori i en liste, idékategori eller kapittel: innholdet blir liggende ett nivå opp, kategorien forsvinner.",
    'Flytting eller kopiering som gjør innhold synlig for andre (inn i noe som er delt), og flytting av en mappe til et område med andre eiere (da får mappen nye id-er og den gamle slettes), krever bekreftelse.',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      operations: {
        type: 'array', minItems: 1, maxItems: MAX_BATCH,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['rename', 'move', 'copy', 'sort', 'archive', 'unarchive', 'dissolve_category'] },
            id: ID, to_id: { type: 'string' }, name: { type: 'string' }, position: POSITION,
            by: { type: 'string', enum: ['name', 'due', 'start', 'done'] }, descending: { type: 'boolean' },
          },
          required: ['op', 'id'],
        },
      },
      confirm_token: CONFIRM,
      request_id: REQUEST_ID,
    },
    required: ['operations'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: null, mutating: true,
  async run(ctx, a) {
    // Først: trenger noe av dette en bekreftelse? (alt sjekkes før noe skrives)
    const m0 = await ctx.model();
    const risky: (Row | null)[] = [];
    for (const op of a.operations) {
      if ((op.op === 'move' || op.op === 'copy') && op.to_id && op.to_id !== 'ideas') {
        const o = need(m0, op.id);
        const t = need(m0, op.to_id);
        risky.push(exposure(m0, op.op, o, t));
        if (op.op === 'move' && o.type === 'folder') {
          const area = t.type === 'folder_category' ? m0.objs.get(t.parent!) : t;
          const from = m0.objs.get(o.parent!);
          if (area && from && area.id !== from.id && area.row.ownerKey !== from.row.ownerKey) {
            risky.push({ op: 'move', object: m0.ref(o), to: m0.ref(t), reason: 'Området har andre eiere: mappen kopieres dit med nye id-er, og originalen slettes for godt (kan ikke angres herfra).' });
          }
        }
      }
    }
    const dissolved = a.operations.filter((op: Row) => op.op === 'dissolve_category')
      .map((op: Row) => m0.get(op.id)).filter(Boolean) as Obj[];
    // Et kapittel oppløses i databasen (recipe_chapter_dissolve): kapittelet
    // slettes for godt, og det kan ikke angres herfra. Derfor alltid et ja.
    for (const o of dissolved) {
      if (o.type === 'chapter') {
        risky.push({ op: 'dissolve_category', object: m0.ref(o), reason: 'Kapittelet slettes for godt (oppskriftene blir liggende i kokeboken uten kapittel). Dette kan ikke angres.' });
      }
    }
    // Fullmaktene først: et ja skal aldri bes om for noe tilkoblingen ikke får gjøre.
    needOps(ctx, a.operations, { rename: 'edit', move: 'edit', sort: 'edit', archive: 'edit', unarchive: 'edit', dissolve_category: 'edit', copy: 'create' });
    const c = await confirmRisks(ctx, a.operations, risky, deletionRisk(m0, [], dissolved));
    if (c) return c;
    const results: Row[] = [];
    for (const op of a.operations) {
      const m = await ctx.model();
      switch (op.op) {
        case 'rename': {
          ctx.need('edit');
          const o = need(m, op.id);
          await ctx.w.update(o.table, o.id, { [NAME_COL[o.table]]: cleanName(op.name, 'Navnet', o.table === 'item' ? 2000 : 500) });
          results.push({ op: 'rename', id: o.id, name: op.name });
          break;
        }
        case 'move': {
          ctx.need('edit');
          const o = need(m, op.id);
          if (!op.to_id) { await reorder(ctx, o, op.position ?? 'end'); results.push({ op: 'move', id: o.id }); break; }
          if (op.to_id === 'ideas') {
            if (o.type !== 'idea') fail('invalid', "to_id 'ideas' gjelder idéer.");
            await ctx.w.update('idea', o.id, { cat_id: null, pos: posIn(siblings(m, 'idea', null, null), op.position ?? 'end', o.id) });
            results.push({ op: 'move', id: o.id, to: 'ideas' });
            break;
          }
          const t = need(m, op.to_id);
          if (t.id === o.id || t.chain.includes(o.id)) fail('invalid', 'Kan ikke flytte noe inn i seg selv.');
          const r = await moveObj(ctx, o, t, op.position);
          results.push({ op: 'move', id: o.id, to: { id: t.id, name: t.name }, ...r });
          break;
        }
        case 'copy': {
          ctx.need('create');
          const o = need(m, op.id);
          const t = op.to_id ? need(m, op.to_id) : null;
          const id = await copyObj(ctx, o, t, op.name);
          const mm = await ctx.model();
          results.push({ op: 'copy', id: o.id, copy: mm.ref(mm.get(id)!) });
          break;
        }
        case 'sort': {
          ctx.need('edit');
          const o = need(m, op.id);
          const n = await sortContainer(ctx, o, op.by || 'name', !!op.descending);
          results.push({ op: 'sort', id: o.id, sorted: n });
          break;
        }
        case 'archive': case 'unarchive': {
          ctx.need('edit');
          const o = need(m, op.id, ['shelf', 'notebook', 'note', 'cookbook', 'chapter', 'recipe']);
          await ctx.w.update(o.table, o.id, { archived: op.op === 'archive' });
          results.push({ op: op.op, id: o.id });
          break;
        }
        case 'dissolve_category': {
          ctx.need('edit');
          const o = need(m, op.id, ['folder_category', 'item_category', 'idea_category', 'chapter']);
          if (o.type === 'chapter') {
            const s = ctx.w.stamp();
            await ctx.w.rpc('recipe_chapter_dissolve', [o.id, s, ctx.w.org], ['uuid', 'bigint', 'text']);
            ctx.w.undo.push({ op: 'irreversible', reason: 'recipe_chapter_dissolve' });
            ctx.w.touch('note_folder', o.id, o.name, 'deleted');
            ctx.refresh();
          } else {
            await dissolveCategory(ctx, o, o.table as 'item' | 'group' | 'idea');
          }
          results.push({ op: 'dissolve_category', id: o.id, name: o.name });
          break;
        }
        default:
          fail('invalid', `Ukjent operasjon: ${op.op}`);
      }
    }
    ctx.summary = { verb: 'organize_content', n: results.length };
    return { results };
  },
};

// ---------------------------------------------------------------- søppelkassen

const trashContent: ToolDef = {
  name: 'trash_content',
  title: 'Legg i søppelkassen',
  description: 'Legger objekter i søppelkassen (ingenting slettes for godt her; brukeren kan gjenopprette, og du kan bruke restore_content eller undo_agent_action). Hele beholdere med innhold, mange objekter på en gang, eller sletting når brukeren har valgt umiddelbar tømming av søppelkassen, krever bekreftelse: svaret viser da hva som berøres. Å tømme søppelkassen for godt kan bare gjøres i appen.',
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', minItems: 1, maxItems: MAX_BATCH, items: { type: 'string' } },
      confirm_token: CONFIRM, request_id: REQUEST_ID,
    },
    required: ['ids'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: true }, perm: 'delete', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const objs = [...new Set<string>(a.ids)].map((id) => need(m, id));
    const inner = objs.reduce((n, o) => n + m.descendants(o.id).filter((d) => !d.dead).length, 0);
    const retention = Number(m.doc.user?.trash_retention ?? 2592000);
    const c = await confirmRisks(ctx, { ids: objs.map((o) => o.id).sort() }, [], deletionRisk(m, objs));
    if (c) return c;
    for (const o of objs) await ctx.w.update(o.table, o.id, { trashed: true }, 'deleted');
    ctx.summary = { verb: 'trash', n: objs.length };
    return {
      trashed: objs.map((o) => ({ id: o.id, type: o.type, name: o.name })),
      also_hidden_inside: inner || undefined,
      purge_after_seconds: retention,
    };
  },
};

const restoreContent: ToolDef = {
  name: 'restore_content',
  title: 'Gjenopprett fra søppelkassen',
  description: 'Henter objekter tilbake fra søppelkassen (bruk id-er fra get_trash). Ligger noe inni noe annet som også er slettet, må det ytterste gjenopprettes først (eller samtidig).',
  inputSchema: {
    type: 'object',
    properties: { ids: { type: 'array', minItems: 1, maxItems: MAX_BATCH, items: { type: 'string' } }, request_id: REQUEST_ID },
    required: ['ids'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: true }, perm: 'delete', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const ids = new Set<string>(a.ids);
    const objs = [...ids].map((id) => need(m, id, undefined, { allowDead: true }));
    for (const o of objs) {
      if (!o.trashed) fail('not_in_trash', `«${o.name}» ligger ikke i søppelkassen.`);
      const blocker = o.chain.map((id) => m.objs.get(id)!).find((x) => x?.trashed && !ids.has(x.id));
      if (blocker) {
        // Navn og id bare når tilkoblingen selv ser forelderen.
        const seen = m.get(blocker.id);
        fail('parent_in_trash', seen
          ? `«${o.name}» ligger i ${TYPE_LABEL[seen.type]} «${seen.name}», som også er i søppelkassen. Gjenopprett den (id ${seen.id}) først eller samtidig.`
          : `«${o.name}» ligger i noe som også er i søppelkassen, og som denne tilkoblingen ikke har tilgang til. Brukeren kan gjenopprette det i Huskis.`);
      }
    }
    // Ytterst først, så de innerste aldri står under en slettet forelder.
    objs.sort((x, y) => x.chain.length - y.chain.length);
    for (const o of objs) {
      await ctx.w.update(o.table, o.id, { trashed: false }, 'restored');
      // Hva som lå inni (også det tilkoblingen ikke ser): en angring legger
      // det bare tilbake i søppelkassen hvis ingenting nytt er kommet til.
      const e = ctx.w.undo.find((x) => x.op === 'update' && x.table === o.table && x.id === o.id && x.reg === 'content');
      if (e && e.op === 'update') e.kids = m.allDescendants(o.id).filter((d) => !d.trashed).map((d) => d.id);
    }
    ctx.summary = { verb: 'restore', n: objs.length };
    const mm = await ctx.model();
    return { restored: objs.map((o) => mm.ref(mm.get(o.id)!)) };
  },
};

// ---------------------------------------------------------------- manage_links

const NOTE_COL: Record<string, string> = { shelf: 'note_project_id', notebook: 'note_folder_id', note: 'note_id', cookbook: 'note_project_id', chapter: 'note_folder_id', recipe: 'note_id' };
const LIST_COL: Record<string, string> = { area: 'universe_id', folder: 'group_id', list: 'card_id' };

const manageLinks: ToolDef = {
  name: 'manage_links',
  title: 'Koble notater og lister',
  description: "Kobler (link) eller fjerner koblingen (unlink) mellom et notat/en notatbok/en bokhylle og et område/en mappe/en liste, slik at de vises som relatert i appen. Koblingene er personlige.",
  inputSchema: {
    type: 'object',
    properties: { op: { type: 'string', enum: ['link', 'unlink'] }, note_id: ID, list_id: ID, request_id: REQUEST_ID },
    required: ['op', 'note_id', 'list_id'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: true }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const n = need(m, a.note_id, ['shelf', 'notebook', 'note']);
    const l = need(m, a.list_id, ['area', 'folder', 'list']);
    const existing = m.links.find((x) => x.noteId === n.id && x.listId === l.id);
    if (a.op === 'link') {
      if (existing) return { linked: true, already: true };
      const id = crypto.randomUUID();
      const ts = ctx.w.stamp();
      try {
        await ctx.t.unsafe(`insert into public.object_links (id, owner_id, ${NOTE_COL[n.type]}, ${LIST_COL[l.type]}, ts, org) values ($1, $2, $3, $4, $5, $6)`,
          [id, ctx.uid, n.id, l.id, ts, ctx.w.org]);
      } catch (e) {
        fail('forbidden', 'Kunne ikke koble dem: ' + String((e as Error).message).slice(0, 120));
      }
      ctx.w.undo.push({ op: 'link', action: 'insert', row: { id } });
      ctx.w.touch('note', n.id, n.name, 'linked');
      ctx.refresh();
      return { linked: true, note: m.ref(n), list: m.ref(l) };
    }
    if (!existing) return { linked: false, already: true };
    await ctx.t`delete from public.object_links where id = ${existing.id}`;
    ctx.w.undo.push({ op: 'link', action: 'delete', row: { note_col: NOTE_COL[n.type], note: n.id, list_col: LIST_COL[l.type], list: l.id } });
    ctx.w.touch('note', n.id, n.name, 'unlinked');
    ctx.refresh();
    return { linked: false };
  },
};

export const containerTools: ToolDef[] = [createContainer, organize, trashContent, restoreContent, manageLinks];
