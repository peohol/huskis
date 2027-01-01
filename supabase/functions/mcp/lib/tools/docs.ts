// Notater og oppskrifter. Notatinnhold går gjennom CRDT-en (notes.ts);
// oppskrifter er strukturerte dokumenter (recipe-core.js) som skrives under
// radlås i én transaksjon.
import type { Ctx, ToolDef } from '../mcp.ts';
import type { Obj, Row } from '../model.ts';
import { N, R } from '../shared.ts';
import { fail, isUuid } from '../util.ts';
import {
  findSection, flatOfMarkdown, fromFlat, loadNote, replaceText, toFlat, toMarkdown, writeNote, type Flat,
} from '../notes.ts';
import { cleanName, ID, MAX_BATCH, mutating, need, POSITION, posIn, REQUEST_ID, resolvePref, siblings } from './common.ts';

const REVISION = {
  type: 'string',
  description: 'Valgfri vern mot å overskrive nyere endringer: revision fra get_content. Er notatet/oppskriften endret siden, avvises kallet; hent på nytt og prøv igjen.',
};

/**
 * `cur` er raden LÅST og lest i dette kallet (`w.lock`), ikke lesemodellen:
 * en endring som kom mellom oppslaget og låsen, skal også stoppe kallet.
 */
function checkRevision(o: Obj, cur: Row, rev: unknown) {
  if (rev === undefined || rev === null || rev === '') return;
  if (String(rev) !== String(cur.ts)) {
    fail('stale', `«${o.name}» er endret siden du leste det. Hent det på nytt med get_content og gjør endringen mot den nye versjonen.`, { current_revision: String(cur.ts) });
  }
}

function textToDoc(content: string, format: string | undefined): Row {
  if (format === 'text') {
    return N.sanitizeNoteDoc({ v: 1, blocks: String(content ?? '').split(/\r?\n/).map((l) => ({ t: 'p', c: l ? [{ s: l }] : [] })) });
  }
  return fromFlat(flatOfMarkdown(content));
}

/** Plassering for et nytt notat eller en ny oppskrift: eksplisitt forelder, ellers standarden. */
async function noteParent(ctx: Ctx, a: Row, recipe: boolean): Promise<{ project: string; folder: string | null }> {
  const m = await ctx.model();
  const folderType = recipe ? 'chapter' : 'notebook';
  const projectType = recipe ? 'cookbook' : 'shelf';
  const folderId = recipe ? a.chapter_id : a.notebook_id;
  const projectId = recipe ? a.cookbook_id : a.shelf_id;
  let p: Obj;
  if (folderId) p = need(m, folderId, [folderType]);
  else if (projectId) p = need(m, projectId, [projectType]);
  else {
    p = (await resolvePref(ctx, recipe ? 'recipe_chapter' : 'note_folder', false))
      || (await resolvePref(ctx, recipe ? 'recipe_book' : 'note_project'))!;
  }
  return p.table === 'note_folder' ? { project: p.row.project, folder: p.id } : { project: p.id, folder: null };
}

// ---------------------------------------------------------------- notater

const createNote: ToolDef = {
  name: 'create_note',
  title: 'Lag et notat',
  description: 'Lager et nytt notat med innhold. content er Markdown som standard (overskrifter #/##/###, punktlister, nummererte lister, **fet**, *kursiv*, lenker, ---); tomme avsnitt tas ikke vare på. format: text tar teksten bokstavelig. Plassering: notebook_id eller shelf_id, ellers standard notatbok/bokhylle.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string' }, content: { type: 'string' },
      format: { type: 'string', enum: ['markdown', 'text'] },
      notebook_id: ID, shelf_id: ID, position: POSITION, request_id: REQUEST_ID,
    },
    required: ['title'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: false }, perm: 'create', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const { project, folder } = await noteParent(ctx, a, false);
    const body = textToDoc(a.content ?? '', a.format);
    if (JSON.stringify(body).length > 900_000) fail('too_large', 'Notatet er for stort.');
    const row = await ctx.w.insert('note', {
      title: cleanName(a.title, 'Tittelen', 300), project_id: project, folder_id: folder, kind: 'note', body,
      pos: posIn(siblings(m, 'note', project, folder), a.position ?? 'start'),
    });
    ctx.summary = { verb: 'create_note', n: 1 };
    const mm = await ctx.model();
    return { created: mm.ref(mm.get(row.id)!), chars: N.noteDocText(body).length };
  },
};

const editNote: ToolDef = {
  name: 'edit_note',
  title: 'Rediger et notat',
  description: [
    'Endrer et notat uten å røre resten av innholdet. Samtidige endringer fra brukerens app flettes inn, og tilstanden før endringen lagres i notatets historikk (kan gjenopprettes). mode:',
    "append / prepend — legg content til sist/først · replace_text — bytt nøyaktig tekst find med content (innenfor ett avsnitt; feiler hvis teksten ikke finnes eller finnes flere steder uten replace_all) · replace_section — bytt innholdet under overskriften heading (overskriften beholdes) · append_to_section — legg til sist i seksjonen · delete_section — fjern overskriften og innholdet · replace_all — erstatt hele innholdet · rename — bare ny tittel (title).",
    'content er Markdown med mindre format er text. Bruk revision fra get_content for å unngå å overskrive nyere endringer.',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      id: ID,
      mode: { type: 'string', enum: ['append', 'prepend', 'replace_text', 'replace_section', 'append_to_section', 'delete_section', 'replace_all', 'rename'] },
      content: { type: 'string' }, find: { type: 'string' }, replace_all: { type: 'boolean' },
      heading: { type: 'string' }, title: { type: 'string' },
      format: { type: 'string', enum: ['markdown', 'text'] },
      revision: REVISION, request_id: REQUEST_ID,
    },
    required: ['id', 'mode'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const o = need(m, a.id, ['note']);
    const cur = await ctx.w.lock('note', o.id);
    checkRevision(o, cur, a.revision);
    const title = a.title !== undefined ? cleanName(a.title, 'Tittelen', 300) : undefined;
    if (a.mode === 'rename') {
      if (title === undefined) fail('invalid', 'rename krever title.');
      await ctx.w.update('note', o.id, { title }, 'updated', cur);
      ctx.summary = { verb: 'edit_note', n: 1, mode: 'rename' };
      return { updated: (await ctx.model()).ref((await ctx.model()).get(o.id)!) };
    }
    const loaded = await loadNote(ctx.w, o.id, cur.body);
    const flat = toFlat(loaded.doc);
    const incoming = (): Flat => {
      if (a.content === undefined) fail('invalid', `${a.mode} krever content.`);
      return toFlat(textToDoc(a.content, a.format));
    };
    const section = () => {
      if (!a.heading) fail('invalid', `${a.mode} krever heading.`);
      const s = findSection(flat, a.heading);
      if (!s) fail('not_found', `Fant ingen overskrift «${a.heading}». Overskriftene er: ${flat.filter((b) => ['h1', 'h2', 'h3'].includes(b.t)).map((b) => N.noteRunsText(b.runs)).join(' · ') || '(ingen)'}.`);
      return s!;
    };
    let next: Flat;
    let extra: Row = {};
    switch (a.mode) {
      case 'append': next = flat.concat(incoming()); break;
      case 'prepend': next = incoming().concat(flat); break;
      case 'replace_all': next = incoming(); break;
      case 'replace_text': {
        if (typeof a.find !== 'string') fail('invalid', 'replace_text krever find.');
        const r = replaceText(flat, a.find, a.content ?? '', !!a.replace_all);
        next = r.flat; extra = { replacements: r.count };
        break;
      }
      case 'replace_section': { const s = section(); next = flat.slice(0, s.at + 1).concat(incoming(), flat.slice(s.end)); break; }
      case 'append_to_section': { const s = section(); next = flat.slice(0, s.end).concat(incoming(), flat.slice(s.end)); break; }
      case 'delete_section': { const s = section(); next = flat.slice(0, s.at).concat(flat.slice(s.end)); break; }
      default: return fail('invalid', `Ukjent mode: ${a.mode}`);
    }
    const doc = fromFlat(next);
    if (JSON.stringify(doc).length > 900_000) fail('too_large', 'Notatet ville blitt for stort.');
    const big = a.mode === 'replace_all' || a.mode === 'delete_section';
    const res = await writeNote(ctx.w, { id: o.id, title: cur.title }, loaded, doc, { title, pin: big });
    ctx.summary = { verb: 'edit_note', n: 1, mode: a.mode };
    const mm = await ctx.model();
    return {
      updated: mm.ref(mm.get(o.id)!), mode: a.mode, ...extra,
      chars: N.noteDocText(res.doc).length, revision: String(mm.get(o.id)!.row.ts),
      previous_version_id: res.versionId,
    };
  },
};

const restoreVersion: ToolDef = {
  name: 'restore_note_version',
  title: 'Gjenopprett en tidligere versjon av et notat',
  description: 'Setter notatet tilbake til en versjon fra get_note_history. Nåværende innhold lagres først i historikken, så også dette kan angres.',
  inputSchema: {
    type: 'object',
    properties: { id: ID, version_id: ID, request_id: REQUEST_ID },
    required: ['id', 'version_id'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: true }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const o = need(m, a.id, ['note']);
    if (!isUuid(a.version_id)) fail('invalid', 'Ugyldig version_id.');
    const v = await ctx.w.rpc('note_version_get', [o.id, a.version_id], ['uuid', 'uuid']);
    if (!v?.doc) fail('not_found', 'Fant ikke versjonen.');
    const cur = await ctx.w.lock('note', o.id);
    const loaded = await loadNote(ctx.w, o.id, cur.body);
    await writeNote(ctx.w, { id: o.id, title: cur.title }, loaded, v.doc, { title: v.title || cur.title, pin: true });
    ctx.summary = { verb: 'restore_note_version', n: 1 };
    const mm = await ctx.model();
    return { restored: mm.ref(mm.get(o.id)!), version_at: new Date(Number(v.at)).toISOString() };
  },
};

// ---------------------------------------------------------------- oppskrifter

type IngSpec = string | { amount?: number | string | null; amount_to?: number | null; unit?: string; name?: string; text?: string; section?: string };
type StepSpec = string | { text: string; section?: string };

function ingFields(spec: IngSpec): Row {
  if (typeof spec === 'string') return R.parseIngredientLine(spec);
  if (spec.text && spec.amount === undefined && !spec.name) return R.parseIngredientLine(spec.text);
  const f: Row = { q: null, q2: null, f: 0, qs: '', u: String(spec.unit ?? ''), t: String(spec.name ?? spec.text ?? '') };
  if (typeof spec.amount === 'number') { f.q = spec.amount; if (typeof spec.amount_to === 'number') f.q2 = spec.amount_to; }
  else if (typeof spec.amount === 'string' && spec.amount.trim()) Object.assign(f, R.parseAmount(spec.amount));
  return f;
}

function subFor(doc: Row, sec: 'ing' | 'step', name: string | undefined): string | null {
  if (!name) return null;
  const s = doc[sec].subs.find((x: Row) => x.id === name || x.name.trim().toLowerCase() === name.trim().toLowerCase());
  return s ? s.id : R.addSub(doc, sec, name).id;
}

function fillRecipe(doc: Row, ings: IngSpec[] = [], steps: StepSpec[] = []) {
  for (const i of ings) R.addLine(doc, 'ing', subFor(doc, 'ing', typeof i === 'string' ? undefined : i.section), ingFields(i));
  for (const s of steps) {
    const text = typeof s === 'string' ? s : s.text;
    R.addLine(doc, 'step', subFor(doc, 'step', typeof s === 'string' ? undefined : s.section), { t: String(text ?? '') });
  }
}

const ING_SCHEMA = {
  anyOf: [
    { type: 'string', description: "Hel linje, f.eks. '2 dl melk' eller 'salt etter smak'." },
    { type: 'object', properties: { amount: { type: ['number', 'string', 'null'] }, amount_to: { type: 'number' }, unit: { type: 'string' }, name: { type: 'string' }, section: { type: 'string' } } },
  ],
};
const STEP_SCHEMA = { anyOf: [{ type: 'string' }, { type: 'object', properties: { text: { type: 'string' }, section: { type: 'string' } }, required: ['text'] }] };

const createRecipe: ToolDef = {
  name: 'create_recipe',
  title: 'Lag en oppskrift',
  description: "Lager en oppskrift med beskrivelse, antall porsjoner, strukturerte ingredienser (mengde, enhet og navn hver for seg, så porsjonsskalering virker) og steg, i én operasjon. Ingredienser kan gis som hele linjer ('2 dl melk') eller som objekter. section grupperer linjer under en underoverskrift (f.eks. 'Deig', 'Fyll'). Plassering: chapter_id eller cookbook_id, ellers standard kapittel/kokebok.",
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string' }, description: { type: 'string' }, servings: { type: ['number', 'null'], exclusiveMinimum: 0 },
      ingredients: { type: 'array', maxItems: 300, items: ING_SCHEMA },
      steps: { type: 'array', maxItems: 200, items: STEP_SCHEMA },
      chapter_id: ID, cookbook_id: ID, position: POSITION, request_id: REQUEST_ID,
    },
    required: ['title'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: false }, perm: 'create', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const { project, folder } = await noteParent(ctx, a, true);
    const doc = R.emptyRecipe();
    doc.desc = String(a.description ?? '').slice(0, R.MAX.desc);
    doc.serv = typeof a.servings === 'number' && a.servings > 0 ? a.servings : null;
    fillRecipe(doc, a.ingredients, a.steps);
    const clean = R.sanitizeRecipe(doc);
    const row = await ctx.w.insert('note', {
      title: cleanName(a.title, 'Tittelen', 300), project_id: project, folder_id: folder, kind: 'recipe', recipe: clean,
      pos: posIn(siblings(m, 'note', project, folder), a.position ?? 'end'),
    });
    ctx.summary = { verb: 'create_recipe', n: 1 };
    const mm = await ctx.model();
    return {
      created: mm.ref(mm.get(row.id)!),
      ingredients: R.lineCount(clean, 'ing'), steps: R.lineCount(clean, 'step'),
    };
  },
};

const editRecipe: ToolDef = {
  name: 'edit_recipe',
  title: 'Rediger en oppskrift',
  description: [
    'Endrer en oppskrift i én operasjon (alt eller ingenting). Linjer og seksjoner pekes på med id-er fra get_content. operations:',
    "{ op: 'set_title', title } · { op: 'set_description', text } · { op: 'set_servings', servings } (endrer bare antallet; mengdene står — bruk calculate_ingredients for å regne om)",
    "{ op: 'add_ingredient', ingredient, section?, position? } · { op: 'update_ingredient', line_id, ingredient } · { op: 'add_step', text, section?, position? } · { op: 'update_step', line_id, text } · { op: 'remove_line', line_id } · { op: 'move_line', line_id, section? (navn/id, null = hovednivå), position? }",
    "{ op: 'add_section', part: 'ingredients'|'steps', name } · { op: 'rename_section', section_id, name } · { op: 'dissolve_section', section_id } (linjene blir stående) · { op: 'delete_section', section_id } (med linjene)",
    "{ op: 'replace_ingredients', ingredients: [...] } · { op: 'replace_steps', steps: [...] }",
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      id: ID, revision: REVISION,
      operations: {
        type: 'array', minItems: 1, maxItems: MAX_BATCH,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['set_title', 'set_description', 'set_servings', 'add_ingredient', 'update_ingredient', 'add_step', 'update_step', 'remove_line', 'move_line', 'add_section', 'rename_section', 'dissolve_section', 'delete_section', 'replace_ingredients', 'replace_steps'] },
            title: { type: 'string' }, text: { type: 'string' }, servings: { type: ['number', 'null'] },
            ingredient: ING_SCHEMA, line_id: { type: 'string' }, section: { type: ['string', 'null'] }, section_id: { type: 'string' },
            part: { type: 'string', enum: ['ingredients', 'steps'] }, name: { type: 'string' },
            position: { type: 'integer', minimum: 0 },
            ingredients: { type: 'array', maxItems: 300, items: ING_SCHEMA }, steps: { type: 'array', maxItems: 200, items: STEP_SCHEMA },
          },
          required: ['op'],
        },
      },
      request_id: REQUEST_ID,
    },
    required: ['id', 'operations'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const o = need(m, a.id, ['recipe']);
    const cur = await ctx.w.lock('note', o.id);
    checkRevision(o, cur, a.revision);
    const doc = R.sanitizeRecipe(cur.recipe);
    let title: string | undefined;
    const secOf = (id: string): 'ing' | 'step' => {
      if (R.locate(doc, 'ing', id)) return 'ing';
      if (R.locate(doc, 'step', id)) return 'step';
      return fail('not_found', `Fant ingen linje med id ${id}. Hent oppskriften på nytt.`);
    };
    const subSec = (id: string): 'ing' | 'step' => {
      if (R.findSub(doc, 'ing', id)) return 'ing';
      if (R.findSub(doc, 'step', id)) return 'step';
      return fail('not_found', `Fant ingen seksjon med id ${id}.`);
    };
    for (const op of a.operations) {
      switch (op.op) {
        case 'set_title': title = cleanName(op.title ?? op.text, 'Tittelen', 300); break;
        case 'set_description': doc.desc = String(op.text ?? '').slice(0, R.MAX.desc); break;
        case 'set_servings': doc.serv = typeof op.servings === 'number' && op.servings > 0 ? op.servings : null; break;
        case 'add_ingredient':
          R.addLine(doc, 'ing', subFor(doc, 'ing', op.section ?? undefined), ingFields(op.ingredient ?? op.text), op.position);
          break;
        case 'add_step':
          R.addLine(doc, 'step', subFor(doc, 'step', op.section ?? undefined), { t: String(op.text ?? '') }, op.position);
          break;
        case 'update_ingredient':
          if (secOf(op.line_id) !== 'ing') fail('wrong_type', 'Linjen er et steg; bruk update_step.');
          R.updateLine(doc, 'ing', op.line_id, ingFields(op.ingredient ?? op.text));
          break;
        case 'update_step':
          if (secOf(op.line_id) !== 'step') fail('wrong_type', 'Linjen er en ingrediens; bruk update_ingredient.');
          R.updateLine(doc, 'step', op.line_id, { t: String(op.text ?? '') });
          break;
        case 'remove_line': R.removeLine(doc, secOf(op.line_id), op.line_id); break;
        case 'move_line': {
          const sec = secOf(op.line_id);
          const sub = op.section === null || op.section === undefined ? null : subFor(doc, sec, op.section);
          R.moveLine(doc, sec, op.line_id, sub, op.position);
          break;
        }
        case 'add_section': R.addSub(doc, op.part === 'steps' ? 'step' : 'ing', cleanName(op.name, 'Navnet', 200), op.position); break;
        case 'rename_section': R.renameSub(doc, subSec(op.section_id), op.section_id, cleanName(op.name, 'Navnet', 200)); break;
        case 'dissolve_section': R.dissolveSub(doc, subSec(op.section_id), op.section_id); break;
        case 'delete_section': R.deleteSub(doc, subSec(op.section_id), op.section_id); break;
        case 'replace_ingredients': doc.ing = { items: [], subs: [] }; fillRecipe(doc, op.ingredients || [], []); break;
        case 'replace_steps': doc.step = { items: [], subs: [] }; fillRecipe(doc, [], op.steps || []); break;
        default: fail('invalid', `Ukjent operasjon: ${op.op}`);
      }
    }
    const clean = R.sanitizeRecipe(doc);
    const patch: Row = { recipe: clean };
    if (title !== undefined) patch.title = title;
    await ctx.w.update('note', o.id, patch, 'updated', cur);
    ctx.summary = { verb: 'edit_recipe', n: a.operations.length };
    const mm = await ctx.model();
    const now = mm.get(o.id)!;
    return { updated: mm.ref(now), revision: String(now.row.ts), ingredients: R.lineCount(clean, 'ing'), steps: R.lineCount(clean, 'step') };
  },
};

export const docTools: ToolDef[] = [createNote, editNote, restoreVersion, createRecipe, editRecipe];
export { toMarkdown };
