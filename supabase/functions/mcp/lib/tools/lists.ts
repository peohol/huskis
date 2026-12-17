// Lister og listepunkter: opprette lister, legge til/endre/krysse av/flytte
// punkter i én operasjon, kategorier og tidsplan (frist/start).
import type { Ctx, ToolDef } from '../mcp.ts';
import type { ExtType, Obj, Row } from '../model.ts';
import { S } from '../shared.ts';
import { fail } from '../util.ts';
import {
  checkDue, checkPlacement, cleanName, CONFIRM, confirmRisks, needOps, deletionRisk, exposure, ID, MAX_BATCH, mutating, need, normText, normTime, POSITION, posIn,
  REQUEST_ID, resolvePref, siblings, TIME, userTz,
} from './common.ts';

// ---------------------------------------------------------------- hjelpere

export async function members(ctx: Ctx, list: Obj): Promise<Row[]> {
  try {
    const r = await ctx.w.safe((s) => s`select public.get_members('group', ${list.row.group}::uuid) as m`);
    const arr: Row[] = Array.isArray(r[0].m) ? r[0].m : (r[0].m?.members || []);
    return arr.map((x) => ({ id: x.id, name: x.display_name || '', email: x.email || '' }));
  } catch {
    return [];
  }
}

async function resolveResponsible(ctx: Ctx, list: Obj, who: unknown): Promise<string | null | undefined> {
  if (who === undefined) return undefined;
  if (who === null || who === '') return null;
  const ms = await members(ctx, list);
  const q = normText(who);
  if (q === 'me' || q === 'meg' || q === 'jeg') return ctx.uid;
  const hits = ms.filter((x) => x.id === who || normText(x.email) === q || normText(x.name) === q);
  if (hits.length === 1) return hits[0].id;
  if (hits.length > 1) fail('ambiguous', `Flere medlemmer passer «${who}». Bruk e-postadressen.`);
  return fail('not_found', `«${who}» er ikke medlem av mappen lista ligger i. Medlemmer: ${ms.map((x) => x.name || x.email).join(', ') || '(bare deg)'}.`);
}

async function resolveList(ctx: Ctx, a: Row): Promise<Obj> {
  const m = await ctx.model();
  if (a.list_id) return need(m, a.list_id, ['list']);
  if (a.list === 'shopping') return (await resolvePref(ctx, 'shopping_list'))!;
  if (a.list === 'todo') return (await resolvePref(ctx, 'todo_list'))!;
  return fail('invalid', "Oppgi list_id, eller list: 'shopping' / 'todo' for standardlistene.");
}

/** Kategorien i en liste, gitt som id eller navn. Opprettes ved navn hvis den ikke finnes (krever 'create'). */
async function categoryIn(ctx: Ctx, list: Obj, cat: unknown, create: boolean): Promise<string | null> {
  if (cat === undefined || cat === null || cat === '') return null;
  const m = await ctx.model();
  const cats = m.children(list.id).filter((c) => c.type === 'item_category' && !c.trashed);
  const byId = cats.find((c) => c.id === cat);
  if (byId) return byId.id;
  const q = normText(cat);
  const hits = cats.filter((c) => normText(c.name) === q);
  if (hits.length === 1) return hits[0].id;
  if (hits.length > 1) fail('ambiguous', `Flere kategorier heter «${cat}» i lista. Bruk id-en.`);
  if (!create) fail('not_found', `Fant ingen kategori «${cat}» i lista.`);
  ctx.need('create');
  const row = await ctx.w.insert('item', {
    text: cleanName(cat, 'Kategorinavnet'), card_id: list.id, is_cat: true,
    pos: posIn(siblings(m, 'item', list.id, null), 'end'),
  });
  return row.id;
}

/** Nær-dubletter: samme ord i flertall/entall eller den ene inni den andre. Meldes, slås aldri sammen. */
function nearDuplicate(a: string, b: string): boolean {
  if (!a || !b || a === b) return false;
  const stem = (s: string) => s.replace(/(ene|ane|er|ar|en|et|a|e|r|s)$/u, '');
  if (stem(a) === stem(b) && stem(a).length >= 3) return true;
  const wa = a.split(' '), wb = b.split(' ');
  return (wa.length > 1 || wb.length > 1) && (wa.includes(b) || wb.includes(a));
}

type AddSpec = { text: string; category?: string; due?: unknown; start?: unknown; responsible?: unknown; position?: unknown; note?: string };

async function addItem(ctx: Ctx, list: Obj, spec: AddSpec, onDup: string, report: Row) {
  const m = await ctx.model();
  const text = cleanName(spec.text, 'Teksten', 2000);
  const key = normText(text);
  const rows = m.children(list.id).flatMap((c) => c.type === 'item_category' ? m.children(c.id) : [c])
    .filter((c) => c.type === 'item' && !c.trashed);
  if (onDup !== 'add') {
    const same = rows.filter((c) => normText(c.name) === key);
    const open = same.find((c) => !c.row.done);
    if (open) { report.already_on_list.push({ id: open.id, text: open.name }); return; }
    const done = same.find((c) => c.row.done);
    if (done) {
      ctx.need('edit');
      await ctx.w.update('item', done.id, { done: false });
      report.reactivated.push({ id: done.id, text: done.name });
      return;
    }
  }
  const near = rows.filter((c) => !c.row.done && nearDuplicate(normText(c.name), key));
  const tz = await userTz(ctx);
  const cat = await categoryIn(ctx, list, spec.category, true);
  const due = normTime(spec.due, tz);
  const start = normTime(spec.start, tz);
  const fresh = { id: crypto.randomUUID(), text, isCat: false, cat, home: list.id, due: due ?? null };
  if (due) checkDue(m.cardDoc(list.id)!, fresh, due);
  const responsible = await resolveResponsible(ctx, list, spec.responsible);
  const row = await ctx.w.insert('item', {
    id: fresh.id, text, card_id: list.id, cat_id: cat,
    due_at: due ?? null, start_at: start ?? null, responsible: responsible ?? null,
    pos: posIn(siblings(m, 'item', list.id, cat), spec.position ?? 'end'),
  });
  report.added.push({ id: row.id, text });
  if (near.length) report.possible_duplicates.push({ added: text, similar: near.map((c) => ({ id: c.id, text: c.name })) });
}

/** Tid på en liste, kategori eller et listepunkt — med fristinvarianten og låste tider. */
async function setTimes(ctx: Ctx, o: Obj, a: { due?: unknown; start?: unknown; lock_times?: unknown }) {
  const m = await ctx.model();
  const tz = await userTz(ctx);
  const due = normTime(a.due, tz);
  const start = normTime(a.start, tz);
  const cardId = o.type === 'list' ? o.id : o.row.home;
  const card = m.cardDoc(cardId)!;
  const self = o.type === 'list' ? card : card.items.find((i: Row) => i.id === o.id);
  if (o.type === 'item' && (due !== undefined || start !== undefined) && S.timeController(self, card)) {
    fail('times_locked', `Tidene til «${o.name}» følger ${card.lockTimes ? 'lista' : 'kategorien'} (låste tider). Endre tiden der, eller slå av låsingen.`);
  }
  if (due !== undefined) checkDue(card, self, due);
  const patch: Row = {};
  if (due !== undefined) patch.due_at = due;
  if (start !== undefined) patch.start_at = start;
  if (a.lock_times !== undefined) {
    if (o.type === 'item') fail('invalid', 'lock_times gjelder lister og kategorier.');
    patch.lock_times = !!a.lock_times;
  }
  if (Object.keys(patch).length) await ctx.w.update(o.table, o.id, patch);
}

// ---------------------------------------------------------------- create_list

const ITEM_SPEC = {
  anyOf: [
    { type: 'string' },
    {
      type: 'object',
      properties: {
        text: { type: 'string' },
        category: { type: 'string', description: 'Kategoriens navn eller id i lista; opprettes om den ikke finnes.' },
        due: TIME, start: TIME,
        responsible: { type: ['string', 'null'], description: "Medlemmets e-post/navn, eller 'me'." },
        position: POSITION,
      },
      required: ['text'],
    },
  ],
};

const createList: ToolDef = {
  name: 'create_list',
  title: 'Lag en ny liste',
  description: 'Lager en ny liste i en mappe, eventuelt med punkter med en gang (én operasjon, alt eller ingenting). Uten folder_id brukes standardmappen for nye lister; finnes den ikke, får du en feil og bør spørre brukeren hvor lista skal.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      folder_id: { ...ID, description: 'Mappen lista skal ligge i.' },
      items: { type: 'array', maxItems: MAX_BATCH, items: ITEM_SPEC },
      due: TIME, start: TIME,
      position: POSITION,
      request_id: REQUEST_ID,
    },
    required: ['name'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: false }, perm: 'create', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const folder = a.folder_id ? need(m, a.folder_id, ['folder']) : (await resolvePref(ctx, 'list_folder'))!;
    const tz = await userTz(ctx);
    const row = await ctx.w.insert('card', {
      title: cleanName(a.name), group_id: folder.id,
      due_at: normTime(a.due, tz) ?? null, start_at: normTime(a.start, tz) ?? null,
      pos: posIn(siblings(m, 'card', folder.id, null), a.position ?? 'end'),
    });
    const list = (await ctx.model()).get(row.id)!;
    const report = { added: [] as Row[], already_on_list: [] as Row[], reactivated: [] as Row[], possible_duplicates: [] as Row[] };
    for (const it of a.items || []) await addItem(ctx, list, typeof it === 'string' ? { text: it } : it, 'add', report);
    ctx.summary = { verb: 'create_list', n: 1 + report.added.length };
    return { created: (await ctx.model()).ref(list), items_added: report.added.length };
  },
};

// ---------------------------------------------------------------- manage_list_items

/** Fullmakten hver operasjon i manage_list_items krever. */
const ITEM_OP_PERM: Record<string, string> = {
  check: 'edit', uncheck: 'edit', update: 'edit', rename_category: 'edit', move: 'edit', dissolve_category: 'edit',
  delete: 'delete', add_category: 'create',
};

const manageItems: ToolDef = {
  name: 'manage_list_items',
  title: 'Legg til, endre, kryss av og flytt listepunkter',
  description: [
    "Gjør mange endringer i én liste i én operasjon (alt eller ingenting). Velg lista med list_id, eller list: 'shopping'/'todo' for brukerens standardlister.",
    "add: legg til punkter (tekst eller objekt med category, due, start, responsible). Dubletter: et punkt som allerede står åpent på lista legges ikke til på nytt (meldes i already_on_list); et avkrysset punkt med samme tekst tas fram igjen (reactivated). Lignende punkter (flertall/entall o.l.) legges til, men meldes i possible_duplicates — spør brukeren, ikke slå sammen selv. on_duplicate: 'add' legger til uansett.",
    "operations: { op: 'update', id, text?, done?, due?, start?, responsible?, category? } · { op: 'check' | 'uncheck', id } · { op: 'move', id, to_list_id?, category? (navn/id, null = ut av kategori), position? } · { op: 'delete', id } (til søppelkassen) · { op: 'add_category', name, position? } · { op: 'rename_category', id, name } · { op: 'dissolve_category', id } (punktene blir stående i lista, kategorien forsvinner).",
    'Flytting til en liste som gjør punktene synlige for flere (delt innhold), og sletting når søppelkassen tømmes raskt, mange punkter berøres eller en delt kategori forsvinner, krever bekreftelse (confirmation_required).',
  ].join('\n'),
  inputSchema: {
    type: 'object',
    properties: {
      list_id: ID,
      list: { type: 'string', enum: ['shopping', 'todo'], description: 'Brukerens standard handleliste eller gjøremålsliste.' },
      add: { type: 'array', maxItems: MAX_BATCH, items: ITEM_SPEC },
      on_duplicate: { type: 'string', enum: ['skip', 'add'], description: "Standard 'skip'." },
      operations: {
        type: 'array', maxItems: MAX_BATCH,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['update', 'check', 'uncheck', 'move', 'delete', 'add_category', 'rename_category', 'dissolve_category'] },
            id: ID, text: { type: 'string' }, name: { type: 'string' }, done: { type: 'boolean' },
            due: TIME, start: TIME, responsible: { type: ['string', 'null'] },
            category: { type: ['string', 'null'] }, to_list_id: ID, position: POSITION,
          },
          required: ['op'],
        },
      },
      confirm_token: CONFIRM,
      request_id: REQUEST_ID,
    },
    additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: null, mutating: true,
  async run(ctx, a) {
    const list = await resolveList(ctx, a);
    // Flytting til en liste flere ser, krever bekreftelse — før noe skrives.
    const m0 = await ctx.model();
    const ops: Row[] = a.operations || [];
    const pick = (kind: string) => ops.filter((op) => op.op === kind).map((op) => m0.get(op.id)).filter(Boolean) as Obj[];
    if ((a.add || []).length) ctx.need('create');
    needOps(ctx, ops, ITEM_OP_PERM);
    // Merket gjelder HELE kallet: det som legges til, og hvordan dubletter behandles, også.
    const c = await confirmRisks(ctx, { list: list.id, add: a.add || [], on_duplicate: a.on_duplicate ?? null, operations: ops },
      ops.filter((op) => op.op === 'move' && op.to_list_id && op.to_list_id !== list.id)
        .map((op) => exposure(m0, 'move', need(m0, op.id, ['item', 'item_category']), need(m0, op.to_list_id, ['list']))),
      deletionRisk(m0, pick('delete'), pick('dissolve_category')));
    if (c) return c;
    const report = { added: [] as Row[], already_on_list: [] as Row[], reactivated: [] as Row[], possible_duplicates: [] as Row[], changed: [] as Row[] };
    for (const it of a.add || []) {
      await addItem(ctx, list, typeof it === 'string' ? { text: it } : it, a.on_duplicate === 'add' ? 'add' : 'skip', report);
    }
    for (const op of a.operations || []) {
      const m = await ctx.model();
      const inList = (id: unknown, types: ExtType[] = ['item', 'item_category']) => {
        const o = need(m, id, types);
        if (o.row.home !== list.id) fail('wrong_list', `«${o.name}» ligger ikke i lista «${list.name}».`);
        return o;
      };
      switch (op.op) {
        case 'check': case 'uncheck': {
          ctx.need('edit');
          const o = inList(op.id, ['item']);
          await ctx.w.update('item', o.id, { done: op.op === 'check' });
          report.changed.push({ id: o.id, text: o.name, done: op.op === 'check' });
          break;
        }
        case 'update': case 'rename_category': {
          ctx.need('edit');
          const o = inList(op.id);
          const patch: Row = {};
          const t = op.text ?? op.name;
          if (t !== undefined) patch.text = cleanName(t, 'Teksten', 2000);
          if (op.done !== undefined) {
            if (o.type !== 'item') fail('invalid', 'En kategori kan ikke krysses av.');
            patch.done = !!op.done;
          }
          if (op.responsible !== undefined) patch.responsible = await resolveResponsible(ctx, list, op.responsible);
          if (Object.keys(patch).length) await ctx.w.update('item', o.id, patch);
          if (op.due !== undefined || op.start !== undefined) await setTimes(ctx, (await ctx.model()).get(o.id)!, op);
          if (op.category !== undefined && o.type === 'item') {
            const cat = await categoryIn(ctx, list, op.category, true);
            const mm = await ctx.model();
            checkPlacement(mm, mm.get(o.id)!, list.id, cat);
            await ctx.w.update('item', o.id, { cat_id: cat, pos: posIn(siblings(mm, 'item', list.id, cat), 'end', o.id) });
          }
          report.changed.push({ id: o.id, text: (await ctx.model()).get(o.id)?.name });
          break;
        }
        case 'move': {
          ctx.need('edit');
          const o = inList(op.id);
          const target = op.to_list_id ? need(m, op.to_list_id, ['list']) : list;
          if (o.type === 'item_category' && target.id !== list.id) {
            await moveCategory(ctx, o, target, op.position);
          } else {
            const cat = o.type === 'item_category' ? null
              : op.category === undefined ? (target.id === list.id ? o.row.cat : null) : await categoryIn(ctx, target, op.category, true);
            const mm = await ctx.model();
            checkPlacement(mm, mm.get(o.id)!, target.id, cat);
            await ctx.w.update('item', o.id, {
              card_id: target.id, cat_id: cat, pos: posIn(siblings(mm, 'item', target.id, cat), op.position ?? 'end', o.id),
            });
          }
          report.changed.push({ id: o.id, text: o.name, moved_to: target.name });
          break;
        }
        case 'delete': {
          ctx.need('delete');
          const o = inList(op.id);
          await ctx.w.update('item', o.id, { trashed: true }, 'deleted');
          report.changed.push({ id: o.id, text: o.name, deleted: true });
          break;
        }
        case 'add_category': {
          ctx.need('create');
          const id = await categoryIn(ctx, list, cleanName(op.name ?? op.text, 'Kategorinavnet'), true);
          report.changed.push({ id, category: op.name ?? op.text, created: true });
          break;
        }
        case 'dissolve_category': {
          ctx.need('edit');
          const o = inList(op.id, ['item_category']);
          await dissolveCategory(ctx, o, 'item');
          report.changed.push({ id: o.id, category: o.name, dissolved: true });
          break;
        }
        default:
          fail('invalid', `Ukjent operasjon: ${op.op}`);
      }
    }
    const n = report.added.length + report.reactivated.length + report.changed.length;
    ctx.summary = { verb: 'manage_list_items', n, list_id: list.id };
    const out: Row = { list: (await ctx.model()).ref((await ctx.model()).get(list.id)!) };
    for (const [k, v] of Object.entries(report)) if ((v as Row[]).length) out[k] = v;
    if (!n && !report.already_on_list.length) out.message = 'Ingen endringer.';
    return out;
  },
};

/** En kategori med punktene sine til en annen liste (nye rader i mål, de gamle til søppelkassen er IKKE nødvendig — punktene flyttes). */
async function moveCategory(ctx: Ctx, cat: Obj, target: Obj, position: unknown) {
  const m = await ctx.model();
  checkPlacement(m, cat, target.id, null);
  const memberIds = m.children(cat.id, { includeDead: true }).map((x) => x.id);
  await ctx.w.update('item', cat.id, { card_id: target.id, cat_id: null, pos: posIn(siblings(m, 'item', target.id, null), position ?? 'end', cat.id) });
  for (const id of memberIds) await ctx.w.update('item', id, { card_id: target.id, cat_id: cat.id });
}

/**
 * Oppløs en kategori: medlemmene står igjen på nivå 1 der kategorien stod,
 * i samme rekkefølge, og kategorien går i søppelkassen. Felles for
 * listepunkter, mapper og idéer (samme to-nivå-form).
 */
export async function dissolveCategory(ctx: Ctx, cat: Obj, table: 'item' | 'group' | 'idea') {
  const m = await ctx.model();
  const parent = table === 'idea' ? null : cat.parent;
  const level1 = siblings(m, table, parent, null).sort((x, y) => x.pos - y.pos);
  const i = level1.findIndex((r) => r.id === cat.id);
  const lo = Number(cat.row.pos || 0);
  const hi = i >= 0 && i + 1 < level1.length ? Number(level1[i + 1].pos) : lo + 1;
  const kids = m.children(cat.id, { includeDead: true });
  const step = (hi - lo) / (kids.length + 1);
  let k = 1;
  for (const c of kids) await ctx.w.update(table, c.id, { cat_id: null, pos: lo + step * k++ });
  await ctx.w.update(table, cat.id, { trashed: true }, 'deleted');
}

// ---------------------------------------------------------------- update_list

const updateList: ToolDef = {
  name: 'update_list',
  title: 'Endre en liste',
  description: "Endrer en hel liste: navn, frist/start, låste tider for punktene (lock_times), ansvarlig, og massehandlinger: complete_all (kryss av alle åpne punkter), uncheck_all (ta fram alle avkryssede) og clear_done (legg alle avkryssede punkter i søppelkassen; kan kreve bekreftelse som annen sletting). Flytting av lista gjøres med organize_content.",
  inputSchema: {
    type: 'object',
    properties: {
      id: ID, name: { type: 'string' }, due: TIME, start: TIME,
      lock_times: { type: 'boolean', description: 'Punktene følger listas tider.' },
      responsible: { type: ['string', 'null'] },
      complete_all: { type: 'boolean' }, uncheck_all: { type: 'boolean' }, clear_done: { type: 'boolean' },
      confirm_token: CONFIRM, request_id: REQUEST_ID,
    },
    required: ['id'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: true }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const list = need(m, a.id, ['list']);
    if (a.clear_done) {
      // Slettevernet avgjøres før noe skrives: hvilke punkter blir avkrysset og ryddet?
      ctx.need('delete');
      const willClear = m.descendants(list.id).filter((o) => o.type === 'item' && !o.dead &&
        !a.uncheck_all && (a.complete_all || o.row.done));
      const c = await confirmRisks(ctx, { list: list.id, clear_done: willClear.map((o) => o.id).sort() }, [], deletionRisk(m, willClear));
      if (c) return c;
    }
    const patch: Row = {};
    if (a.name !== undefined) patch.title = cleanName(a.name);
    if (a.responsible !== undefined) patch.responsible = await resolveResponsible(ctx, list, a.responsible);
    if (Object.keys(patch).length) await ctx.w.update('card', list.id, patch);
    if (a.due !== undefined || a.start !== undefined || a.lock_times !== undefined) await setTimes(ctx, (await ctx.model()).get(list.id)!, a);
    const items = async () => (await ctx.model()).descendants(list.id).filter((o) => o.type === 'item' && !o.dead);
    let n = 0;
    if (a.complete_all) for (const o of (await items()).filter((o) => !o.row.done)) { await ctx.w.update('item', o.id, { done: true }); n++; }
    if (a.uncheck_all) for (const o of (await items()).filter((o) => o.row.done)) { await ctx.w.update('item', o.id, { done: false }); n++; }
    if (a.clear_done) {
      for (const o of (await ctx.model()).descendants(list.id).filter((o) => o.type === 'item' && !o.dead && o.row.done)) {
        await ctx.w.update('item', o.id, { trashed: true }, 'deleted'); n++;
      }
    }
    ctx.summary = { verb: 'update_list', n: n + 1, list_id: list.id };
    const mm = await ctx.model();
    return { list: mm.ref(mm.get(list.id)!), items_changed: n };
  },
};

// ---------------------------------------------------------------- manage_schedule

const manageSchedule: ToolDef = {
  name: 'manage_schedule',
  title: 'Sett frist og starttid',
  description: "Setter eller fjerner frist (due) og starttid (start) på en liste, en kategori eller et listepunkt, og låste tider (lock_times: punktene følger lista/kategorien). Regel: et punkt kan aldri ha senere frist enn kategorien eller lista det ligger i, og en liste/kategori kan ikke få tidligere frist enn et punkt inni — du får en forklarende feil. Tider er lokal veggtid ('YYYY-MM-DD' = hele dagen, 'YYYY-MM-DDTHH:MM'). En frist alene garanterer ikke push-varsel.",
  inputSchema: {
    type: 'object',
    properties: { id: ID, due: TIME, start: TIME, lock_times: { type: 'boolean' }, request_id: REQUEST_ID },
    required: ['id'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: true }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const o = need(m, a.id, ['list', 'item_category', 'item']);
    await setTimes(ctx, o, a);
    ctx.summary = { verb: 'manage_schedule', n: 1 };
    const mm = await ctx.model();
    const r = mm.get(o.id)!;
    return { updated: mm.ref(r, { due: r.row.due || null, start: r.row.start || null }) };
  },
};

export const listTools: ToolDef[] = [createList, manageItems, updateList, manageSchedule];
export { addItem, setTimes, categoryIn };
export type { AddSpec };
