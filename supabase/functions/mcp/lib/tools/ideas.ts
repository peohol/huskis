// Idéer (docs/ideer.md): kontoens private idéliste med kategorier, og
// overføring til lister og notater.
import type { Ctx, ToolDef } from '../mcp.ts';
import type { Obj, Row } from '../model.ts';
import { fail } from '../util.ts';
import { flatOfMarkdown, fromFlat, loadNote, toFlat, writeNote } from '../notes.ts';
import {
  cleanName, CONFIRM, confirmRisks, deletionRisk, needOps, exposure, ID, MAX_BATCH, mutating, need, normText, POSITION, posIn, REQUEST_ID, resolvePref, siblings,
} from './common.ts';
import { addItem, dissolveCategory } from './lists.ts';

function ideasAllowed(ctx: Ctx) {
  const s = ctx.grant.scope || [];
  if (s.length && !s.some((x) => x.type === 'ideas')) fail('out_of_scope', 'Denne tilkoblingen har ikke tilgang til idéene.');
}

async function ideaCategory(ctx: Ctx, cat: unknown): Promise<string | null> {
  if (cat === undefined || cat === null || cat === '') return null;
  const m = await ctx.model();
  const cats = m.roots.ideas.map((id) => m.get(id)).filter((o) => o && o.type === 'idea_category' && !o.trashed) as Obj[];
  const hit = cats.find((c) => c.id === cat) || cats.filter((c) => normText(c.name) === normText(cat))[0];
  if (hit) return hit.id;
  ctx.need('create');
  const row = await ctx.w.insert('idea', { text: cleanName(cat, 'Kategorinavnet'), is_cat: true, pos: posIn(siblings(m, 'idea', null, null), 'end') });
  return row.id;
}

const manageIdeas: ToolDef = {
  name: 'manage_ideas',
  title: 'Idéer: legg til, endre, sorter og overfør',
  description: [
    'Endrer brukerens idéliste i én operasjon. Idéene er private for kontoen. operations:',
    "{ op: 'add', text, category? (navn/id; opprettes om den mangler), position? } · { op: 'update', id, text } · { op: 'move', id, category (null = ut av kategori), position? } · { op: 'delete', id } · { op: 'add_category', name } · { op: 'dissolve_category', id }",
    "{ op: 'transfer_to_list', id, list_id? | list: 'shopping'|'todo', keep? } — blir et listepunkt; idéen legges i søppelkassen med mindre keep er satt.",
    "{ op: 'transfer_to_note', id, note_id? (legges til sist i notatet) | notebook_id?/shelf_id? (nytt notat), keep? }",
    'En overføring til en liste eller et notat andre ser (delt innhold), og sletting når brukerens søppelkasse tømmes raskt eller mange idéer berøres, krever bekreftelse (confirmation_required).',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      operations: {
        type: 'array', minItems: 1, maxItems: MAX_BATCH,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['add', 'update', 'move', 'delete', 'add_category', 'dissolve_category', 'transfer_to_list', 'transfer_to_note'] },
            id: ID, text: { type: 'string' }, name: { type: 'string' }, category: { type: ['string', 'null'] }, position: POSITION,
            list_id: ID, list: { type: 'string', enum: ['shopping', 'todo'] }, note_id: ID, notebook_id: ID, shelf_id: ID,
            keep: { type: 'boolean' },
          },
          required: ['op'],
        },
      },
      confirm_token: CONFIRM,
      request_id: REQUEST_ID,
    },
    required: ['operations'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: null, mutating: true,
  async run(ctx, a) {
    ideasAllowed(ctx);
    // Idéene er private: en overføring dit andre ser, krever bekreftelse — før noe skrives.
    const m0 = await ctx.model();
    const risky: (Row | null)[] = [];
    for (const op of a.operations) {
      if (op.op !== 'transfer_to_list' && op.op !== 'transfer_to_note') continue;
      const o = need(m0, op.id, ['idea']);
      const target = op.op === 'transfer_to_list'
        ? (op.list_id ? need(m0, op.list_id, ['list']) : await resolvePref(ctx, op.list === 'todo' ? 'todo_list' : 'shopping_list', false))
        : op.note_id ? need(m0, op.note_id, ['note'])
        : op.notebook_id ? need(m0, op.notebook_id, ['notebook'])
        : op.shelf_id ? need(m0, op.shelf_id, ['shelf'])
        : (await resolvePref(ctx, 'note_folder', false)) || (await resolvePref(ctx, 'note_project', false));
      if (target) risky.push(exposure(m0, op.op, o, target));
    }
    // Slettinger (også idéer som flyttes bort uten keep) går gjennom det felles slettevernet.
    const pick = (f: (op: Row) => boolean) => a.operations.filter(f).map((op: Row) => m0.get(op.id)).filter(Boolean) as Obj[];
    const deletion = deletionRisk(m0,
      pick((op) => op.op === 'delete' || ((op.op === 'transfer_to_list' || op.op === 'transfer_to_note') && !op.keep)),
      pick((op) => op.op === 'dissolve_category'));
    // Fullmaktene først: et ja skal aldri bes om for noe tilkoblingen ikke får gjøre.
    needOps(ctx, a.operations, { add: 'create', add_category: 'create', update: 'edit', move: 'edit', delete: 'delete', dissolve_category: 'edit', transfer_to_list: 'create' });
    for (const op of a.operations) {
      if (op.op === 'transfer_to_note') ctx.need(op.note_id ? 'edit' : 'create');
      if ((op.op === 'transfer_to_list' || op.op === 'transfer_to_note') && !op.keep) ctx.need('delete');
    }
    const c = await confirmRisks(ctx, a.operations, risky, deletion);
    if (c) return c;
    const out: Row[] = [];
    for (const op of a.operations) {
      const m = await ctx.model();
      switch (op.op) {
        case 'add': {
          ctx.need('create');
          const cat = await ideaCategory(ctx, op.category);
          const mm = await ctx.model();
          const row = await ctx.w.insert('idea', { text: cleanName(op.text, 'Teksten', 5000), cat_id: cat, pos: posIn(siblings(mm, 'idea', null, cat), op.position ?? 'end') });
          out.push({ op: 'add', id: row.id, text: row.text });
          break;
        }
        case 'add_category': {
          ctx.need('create');
          const id = await ideaCategory(ctx, cleanName(op.name ?? op.text, 'Kategorinavnet'));
          out.push({ op: 'add_category', id, name: op.name ?? op.text });
          break;
        }
        case 'update': {
          ctx.need('edit');
          const o = need(m, op.id, ['idea', 'idea_category']);
          await ctx.w.update('idea', o.id, { text: cleanName(op.text ?? op.name, 'Teksten', 5000) });
          out.push({ op: 'update', id: o.id });
          break;
        }
        case 'move': {
          ctx.need('edit');
          const o = need(m, op.id, ['idea', 'idea_category']);
          const cat = o.type === 'idea_category' ? null : op.category === undefined ? o.cat : await ideaCategory(ctx, op.category);
          const mm = await ctx.model();
          await ctx.w.update('idea', o.id, { cat_id: cat, pos: posIn(siblings(mm, 'idea', null, cat), op.position ?? 'end', o.id) });
          out.push({ op: 'move', id: o.id });
          break;
        }
        case 'delete': {
          ctx.need('delete');
          const o = need(m, op.id, ['idea', 'idea_category']);
          await ctx.w.update('idea', o.id, { trashed: true }, 'deleted');
          out.push({ op: 'delete', id: o.id });
          break;
        }
        case 'dissolve_category': {
          ctx.need('edit');
          const o = need(m, op.id, ['idea_category']);
          await dissolveCategory(ctx, o, 'idea');
          out.push({ op: 'dissolve_category', id: o.id });
          break;
        }
        case 'transfer_to_list': {
          ctx.need('create');
          const o = need(m, op.id, ['idea']);
          const list = op.list_id ? need(m, op.list_id, ['list'])
            : (await resolvePref(ctx, op.list === 'todo' ? 'todo_list' : 'shopping_list'))!;
          const report = { added: [] as Row[], already_on_list: [] as Row[], reactivated: [] as Row[], possible_duplicates: [] as Row[] };
          await addItem(ctx, list, { text: o.name }, 'skip', report);
          if (!op.keep) { ctx.need('delete'); await ctx.w.update('idea', o.id, { trashed: true }, 'deleted'); }
          out.push({ op: 'transfer_to_list', id: o.id, list: list.name, ...report });
          break;
        }
        case 'transfer_to_note': {
          const o = need(m, op.id, ['idea']);
          if (op.note_id) {
            ctx.need('edit');
            const n = need(m, op.note_id, ['note']);
            const loaded = await loadNote(ctx.w, n.id, n.row.body);
            const flat = toFlat(loaded.doc).concat(flatOfMarkdown(o.name));
            await writeNote(ctx.w, { id: n.id, title: n.row.title }, loaded, fromFlat(flat));
            out.push({ op: 'transfer_to_note', id: o.id, note: { id: n.id, name: n.name } });
          } else {
            ctx.need('create');
            const parent = op.notebook_id ? need(m, op.notebook_id, ['notebook'])
              : op.shelf_id ? need(m, op.shelf_id, ['shelf'])
              : (await resolvePref(ctx, 'note_folder', false)) || (await resolvePref(ctx, 'note_project'))!;
            const project = parent.table === 'note_project' ? parent.id : parent.row.project;
            const folder = parent.table === 'note_folder' ? parent.id : null;
            const title = o.name.split('\n')[0].slice(0, 120);
            const row = await ctx.w.insert('note', { title, project_id: project, folder_id: folder, body: fromFlat(flatOfMarkdown(o.name)), pos: posIn(siblings(m, 'note', project, folder), 'start') });
            out.push({ op: 'transfer_to_note', id: o.id, note: { id: row.id, name: title } });
          }
          if (!op.keep) { ctx.need('delete'); await ctx.w.update('idea', o.id, { trashed: true }, 'deleted'); }
          break;
        }
        default:
          fail('invalid', `Ukjent operasjon: ${op.op}`);
      }
    }
    ctx.summary = { verb: 'manage_ideas', n: out.length };
    return { results: out };
  },
};

export const ideaTools: ToolDef[] = [manageIdeas];
