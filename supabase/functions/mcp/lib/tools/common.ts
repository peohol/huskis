// Felles byggeklosser for verktøyene: oppslag med tydelige feil, plassering
// (pos), standardplasseringer, tid i brukerens tidssone, fullmakter per
// operasjon og «hvem får se dette» når noe flyttes.
import type { Ctx } from '../mcp.ts';
import type { ExtType, Model, Obj, Row, Table } from '../model.ts';
import { S } from '../shared.ts';
import { fail, isUuid } from '../util.ts';

// ---------------------------------------------------------------- skjema-fragmenter

export const ID = { type: 'string', description: 'Id fra et tidligere svar (uuid).' };
export const REQUEST_ID = {
  type: 'string',
  description: 'Valgfri. Samme request_id = samme forespørsel: et nytt forsøk etter et tidsavbrudd gjør ikke jobben to ganger. Like kall innen 60 sekunder regnes uansett som et nytt forsøk (med mindre det forrige er angret); send en ny request_id hvis du MENER å gjenta.',
};
export const CONFIRM = {
  type: 'string',
  description: 'Bare etter at et tidligere svar hadde status «confirmation_required» OG brukeren har sagt ja: send confirm_token derfra, med ellers like argumenter.',
};
export const TIME = {
  type: ['string', 'null'],
  description: "Lokal veggtid i brukerens tidssone: 'YYYY-MM-DD' (hele dagen) eller 'YYYY-MM-DDTHH:MM'. null fjerner tiden.",
};

export const mutating = { readOnlyHint: false, openWorldHint: false };

// ---------------------------------------------------------------- oppslag

export const TABLE_OF: Record<ExtType, Table> = {
  area: 'universe', folder_category: 'group', folder: 'group', list: 'card', item_category: 'item', item: 'item',
  idea_category: 'idea', idea: 'idea', shelf: 'note_project', notebook: 'note_folder', note: 'note',
  cookbook: 'note_project', chapter: 'note_folder', recipe: 'note',
};

export const TYPE_LABEL: Record<ExtType, string> = {
  area: 'område', folder_category: 'mappekategori', folder: 'mappe', list: 'liste', item_category: 'kategori',
  item: 'listepunkt', idea_category: 'idékategori', idea: 'idé', shelf: 'bokhylle', notebook: 'notatbok',
  note: 'notat', cookbook: 'kokebok', chapter: 'kapittel', recipe: 'oppskrift',
};

/** Et synlig objekt av en av de gitte typene, ellers en forståelig feil. */
export function need(m: Model, id: unknown, types?: ExtType[], opts: { allowDead?: boolean } = {}): Obj {
  if (!isUuid(id)) fail('invalid', 'Ugyldig id. Bruk en id fra et tidligere svar (search, get_overview eller get_content).');
  const o = m.get(id);
  if (!o) fail('not_found', 'Fant ikke objektet, eller denne tilkoblingen har ikke tilgang til det.');
  if (types && !types.includes(o!.type)) {
    fail('wrong_type', `Forventet ${types.map((t) => TYPE_LABEL[t]).join(' eller ')}, men dette er ${TYPE_LABEL[o!.type]} («${o!.name}»).`);
  }
  if (o!.dead && !opts.allowDead) {
    fail('in_trash', `«${o!.name}» ligger i søppelkassen. Gjenopprett det med restore_content først.`);
  }
  return o!;
}

/**
 * Fullmaktene operasjonene i ett kall trenger, sjekket FØR en eventuell
 * bekreftelse: en tilkobling som uansett ikke får gjøre det, skal få
 * `permission_missing` — ikke et spørsmål til brukeren om noe som ikke kan skje.
 */
export function needOps(ctx: Ctx, ops: Row[], perms: Record<string, string>) {
  for (const op of ops) if (perms[op?.op]) ctx.need(perms[op.op]);
}

/** Fullmakten en operasjon trenger, og delt innhold krever i tillegg `shared` (sjekket av synligheten). */
export function needPerm(ctx: Ctx, perm: 'create' | 'edit' | 'delete') { ctx.need(perm); }

// ---------------------------------------------------------------- posisjoner (fraksjonsindeksering som appen)

export function between(a: number | null, b: number | null): number {
  if (a == null && b == null) return 0;
  if (a == null) return b! - 1;
  if (b == null) return a + 1;
  return (a + b) / 2;
}

/** Søsknene et nytt/flyttet objekt skal sorteres blant (levende, uansett synlighet). */
export function siblings(m: Model, table: Table, parent: string | null, cat: string | null): Row[] {
  const d = m.doc;
  const live = (r: Row) => !r.trashed;
  switch (table) {
    case 'item': return (d.items || []).filter((r: Row) => r.home === parent && (r.cat || null) === cat && live(r));
    case 'card': return (d.cards || []).filter((r: Row) => r.group === parent && live(r));
    case 'group': return (d.groups || []).filter((r: Row) => r.uni === parent && (r.cat || null) === cat && live(r));
    case 'idea': return (d.ideas || []).filter((r: Row) => (r.cat || null) === cat && live(r));
    case 'note_folder': return (d.noteFolders || []).filter((r: Row) => r.project === parent && live(r));
    case 'note': return (d.notes || []).filter((r: Row) => (r.folder || null) === (cat) && r.project === parent && live(r));
    case 'universe': return (d.universes || []).filter(live);
    case 'note_project': return (d.noteProjects || []).filter(live);
  }
}

/**
 * Posisjon i en søskenrekke. `position`: 'end' (standard), 'start', et tall
 * (0 = først), eller { before | after: id }.
 */
export function posIn(rows: Row[], position: unknown, selfId?: string): number {
  const sorted = rows.filter((r) => r.id !== selfId).sort((a, b) => (a.pos || 0) - (b.pos || 0) || (a.id < b.id ? -1 : 1));
  const p = sorted.map((r) => Number(r.pos || 0));
  let idx = sorted.length;
  if (position === 'start' || position === 0) idx = 0;
  else if (typeof position === 'number') idx = Math.max(0, Math.min(sorted.length, Math.floor(position)));
  else if (position && typeof position === 'object') {
    const ref = (position as Row).before || (position as Row).after;
    const i = sorted.findIndex((r) => r.id === ref);
    if (i < 0) fail('not_found', 'Fant ikke naboen det skulle plasseres ved, i samme beholder.');
    idx = (position as Row).before ? i : i + 1;
  }
  return between(idx > 0 ? p[idx - 1] : null, idx < p.length ? p[idx] : null);
}

export const POSITION = {
  description: "Plassering: 'end' (standard), 'start', en indeks (0 = først), eller {\"before\": id} / {\"after\": id}.",
  anyOf: [
    { type: 'string', enum: ['start', 'end'] },
    { type: 'integer', minimum: 0 },
    { type: 'object', properties: { before: { type: 'string' }, after: { type: 'string' } } },
  ],
};

// ---------------------------------------------------------------- tid i brukerens tidssone

export async function userTz(ctx: Ctx): Promise<string> {
  const m = await ctx.model();
  const prefs = await getPrefs(ctx);
  return prefs.tz || m.doc.notify_prefs?.tz || 'Europe/Oslo';
}

/** «Nå» som veggtid i tidssonen, uttrykt i serverens (UTC) millisekunder — samme skala som S.timeMs. */
export function wallNowMs(tz: string, at = new Date()): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
}

export const wallToday = (tz: string) => new Date(wallNowMs(tz)).toISOString().slice(0, 10);

/**
 * Normaliserer en tidsverdi fra agenten til appens format. Tar også imot
 * ISO med sekunder eller tidssone (regnes om til brukerens veggtid).
 */
export function normTime(v: unknown, tz: string): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return validDate(s) ? s : fail('invalid_time', `Ugyldig dato: ${s}`);
  m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (m) {
    if (!validDate(m[1]) || +m[2] > 23 || +m[3] > 59) fail('invalid_time', `Ugyldig tid: ${s}`);
    return `${m[1]}T${m[2]}:${m[3]}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    if (isNaN(d.getTime())) fail('invalid_time', `Ugyldig tid: ${s}`);
    const w = new Date(wallNowMs(tz, d));
    return w.toISOString().slice(0, 16);
  }
  return fail('invalid_time', `Ugyldig tid «${s}». Bruk 'YYYY-MM-DD' eller 'YYYY-MM-DDTHH:MM' (lokal tid).`);
}

function validDate(s: string): boolean {
  const [y, mo, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && y >= 1900 && y <= 2200;
}

/**
 * Den harde fristinvarianten (docs/scheduling.md), med appens egen kode:
 * et barn kan ikke få senere frist enn en forelder, og en forelder kan ikke
 * flyttes foran et barns frist. `card` er listen i appens form (med items).
 */
export function checkDue(card: Row, obj: Row, due: string | null) {
  if (due == null) return;
  const c = S.dueConflict(card, obj, due);
  if (!c) return;
  const name = c.obj.title ?? c.obj.text ?? '';
  if (c.dir === 'parent') {
    fail('due_conflict', `Fristen kan ikke være senere enn fristen til ${c.kind === 'category' ? 'kategorien' : 'listen'} «${name}» (${c.obj.due}). Flytt den fristen først, eller velg en tidligere frist.`,
      { limit: c.obj.due, limited_by: c.obj.id });
  }
  fail('due_conflict', `Fristen kan ikke være tidligere enn fristen til «${name}» (${c.obj.due}), som ligger inni. Flytt den først.`,
    { blocking: c.obj.id, blocking_due: c.obj.due });
}

/**
 * Fristregelen ved FLYTTING: et punkt eller en kategori (med alle punktene i
 * den) som havner i `listId`/`cat`, må holde seg innenfor fristene der — det
 * samme `checkDue` krever når en frist settes.
 */
export function checkPlacement(m: Model, o: Obj, listId: string, cat: string | null) {
  const card = m.cardDoc(listId);
  if (!card) return;
  const moved: Row[] = [{ ...o.row, home: listId, cat: o.type === 'item_category' ? null : cat }];
  if (o.type === 'item_category') for (const k of m.children(o.id)) if (!k.dead) moved.push({ ...k.row, home: listId });
  const ids = new Set(moved.map((r) => r.id));
  const doc = { ...card, items: (card.items || []).filter((i: Row) => !ids.has(i.id)).concat(moved) };
  for (const r of moved) if (r.due) checkDue(doc, r, r.due);
}

// ---------------------------------------------------------------- standardplasseringer

export async function getPrefs(ctx: Ctx): Promise<Row> {
  const r = await ctx.t`select public.mcp_prefs_get() as p`;
  return r[0].p || {};
}

export const PREF_TYPES: Record<string, ExtType[]> = {
  shopping_list: ['list'], todo_list: ['list'], list_folder: ['folder'],
  note_project: ['shelf'], note_folder: ['notebook'], recipe_book: ['cookbook'],
  recipe_chapter: ['chapter'], idea_category: ['idea_category'],
};

export const PREF_LABEL: Record<string, string> = {
  shopping_list: 'handlelisten', todo_list: 'gjøremålslisten', list_folder: 'mappen for nye lister',
  note_project: 'bokhyllen for nye notater', note_folder: 'notatboken for nye notater',
  recipe_book: 'kokeboken for nye oppskrifter', recipe_chapter: 'kapittelet for nye oppskrifter',
  idea_category: 'idékategorien',
};

/**
 * Standardplasseringene slik tilkoblingen får se dem: navn og id bare for det
 * den ser nå. En plassering utenfor avgrensningen (eller delt uten «delt»)
 * vises som utilgjengelig, uten id — samme svar som for noe som er slettet.
 */
export async function prefRefs(ctx: Ctx, m: Model): Promise<Row> {
  const p = await getPrefs(ctx);
  const out: Row = {};
  for (const k of Object.keys(PREF_TYPES)) {
    if (!p[k]) { out[k] = null; continue; }
    const o = m.get(p[k]);
    out[k] = o && !o.dead ? { id: o.id, name: o.name, path: m.path(o).join(' › ') || undefined }
      : { unavailable: true, note: `${PREF_LABEL[k]} er slettet eller utilgjengelig` };
  }
  out.time_zone = p.tz || null;
  return out;
}

/** Løser en standardplassering til et LEVENDE, synlig objekt — eller sier tydelig hvorfor ikke. */
export async function resolvePref(ctx: Ctx, key: string, required = true): Promise<Obj | null> {
  const prefs = await getPrefs(ctx);
  const m = await ctx.model();
  const id = prefs[key];
  if (!id) {
    if (!required) return null;
    fail('no_default', `Ingen standard for ${PREF_LABEL[key]} er valgt. Spør brukeren hvor det skal, og oppgi id-en — eller sett en standard med update_preferences.`,
      { preference: key });
  }
  const o = m.get(id);
  if (!o || o.dead || !PREF_TYPES[key].includes(o.type)) {
    if (!required) return null;
    fail('default_unavailable', `Standarden for ${PREF_LABEL[key]} finnes ikke lenger, ligger i søppelkassen eller er utenfor denne tilkoblingens tilgang. Spør brukeren hvor det skal.`,
      { preference: key });
  }
  return o!;
}

// ---------------------------------------------------------------- deling

/** Hvem kan se dette? Den øverste delte forfaren (eller selve objektet), eller 'privat'. */
export function audience(m: Model, o: Obj): string {
  const ids = [...o.chain].reverse().concat(o.id);
  for (const id of ids) {
    const a = m.objs.get(id);
    if (a && (a.row.shared || a.row.free)) return id;
  }
  return 'private';
}

/** Endrer en flytting hvem som kan se innholdet? (krever bekreftelse) */
export function audienceChanges(m: Model, o: Obj, target: Obj): boolean {
  const from = audience(m, o);
  const to = audience(m, target);
  return from !== to && to !== 'private';
}

/** Én oppføring i forhåndsvisningen når en flytting/overføring gjør innhold synlig for flere — ellers null. */
export function exposure(m: Model, op: string, o: Obj, target: Obj): Row | null {
  return audienceChanges(m, o, target)
    ? { op, object: m.ref(o), to: m.ref(target), reason: 'Innholdet blir synlig for dem som har tilgang til målet.' }
    : null;
}

// ---------------------------------------------------------------- sletting

/** Beholdere der en sletting tar innholdet med seg. */
const BIG = new Set(['area', 'folder_category', 'folder', 'shelf', 'notebook', 'cookbook', 'chapter']);

/**
 * Felles slettevern for ALLE veier til søppelkassen (trash_content, sletting
 * og «fjern avkryssede» i lister, idéer som slettes eller overføres, oppløste
 * kategorier). Bekreftelse kreves når hele beholdere med innhold slettes, når
 * mange objekter berøres, når brukerens søppelkasse tømmes innen en time, og
 * når noe delt forsvinner for andre — unntatt vanlige listepunkter, der det å
 * stryke og rydde er selve bruken av en delt liste. Det delte kan ligge
 * hvor som helst inni det som slettes.
 * `dissolved`: objekter som forsvinner mens innholdet blir liggende (oppløsning).
 */
export function deletionRisk(m: Model, trashed: Obj[], dissolved: Obj[] = []): Row | null {
  const objs = [...new Map([...trashed, ...dissolved].map((o) => [o.id, o])).values()];
  if (!objs.length) return null;
  const keep = new Set(dissolved.map((o) => o.id));
  // Det som forsvinner med beholderen, vurderes HELT — også det tilkoblingen
  // ikke ser. Inneholder den noe skjult (for eksempel en mappe som er delt
  // uten at tilkoblingen har «delt»), slettes den ikke herfra i det hele tatt;
  // svaret nevner ikke hva det skjulte er.
  const live = (o: Obj) => keep.has(o.id) ? [] : m.allDescendants(o.id).filter((d) => !d.dead);
  if (objs.some((o) => live(o).some((d) => !d.visible))) {
    fail('outside_access', 'Dette inneholder noe denne tilkoblingen ikke har tilgang til (for eksempel innhold som er delt). Det kan bare slettes i Huskis.');
  }
  const inside = (o: Obj) => live(o).length;
  const inner = objs.reduce((n, o) => n + inside(o), 0);
  const retention = Number(m.doc.user?.trash_retention ?? 2592000);
  const reasons: string[] = [];
  if (objs.some((o) => BIG.has(o.type) && inside(o) > 0)) reasons.push('Hele beholdere med innhold slettes.');
  if (objs.length + inner > 25) reasons.push(`${objs.length + inner} objekter berøres.`);
  if (retention < 3600) {
    reasons.push(retention === 0
      ? 'Brukeren har valgt at søppelkassen tømmes umiddelbart: dette slettes for godt innen ett minutt og kan ikke angres.'
      : 'Søppelkassen tømmes etter under en time.');
  }
  if (sharedLoss(m, objs.filter((o) => !keep.has(o.id))) || dissolved.some((o) => sharedOut(m, o))) {
    reasons.push('Noe av dette er delt med andre og forsvinner også for dem.');
  }
  if (!reasons.length) return null;
  return {
    reasons,
    objects: objs.slice(0, 50).map((o) => m.ref(o, { contains: inside(o) || undefined })),
    retention_seconds: retention,
  };
}

/** Er objektet delt med andre? Vanlige listepunkter regnes ikke: å stryke og rydde er selve bruken av en delt liste. */
const sharedOut = (m: Model, o: Obj) => o.type !== 'item' && audience(m, o) !== 'private';

/**
 * Forsvinner noe delt for andre om disse legges i søppelkassen — selve
 * objektene eller noe levende inni dem, på et hvilket som helst nivå? Den
 * samme regelen for alle veier til søppelkassen, også angring.
 */
export function sharedLoss(m: Model, objs: Obj[]): boolean {
  return objs.some((o) => sharedOut(m, o) || m.allDescendants(o.id).some((d) => !d.dead && sharedOut(m, d)));
}

/**
 * Én bekreftelse for alt som er risikabelt i ett kall: innhold som blir
 * synlig for flere (`changes`) og slettinger (`deletion`). Kreves FØR noe
 * skrives, uansett hvilket verktøy assistenten velger; merket gjelder
 * nøyaktig `op`.
 */
export async function confirmRisks(ctx: Ctx, op: unknown, risky: (Row | null)[], deletion: Row | null = null): Promise<Row | null> {
  const changes = risky.filter(Boolean) as Row[];
  if (!changes.length && !deletion) return null;
  return await ctx.confirm(op, { ...(changes.length ? { changes } : {}), ...(deletion || {}) });
}

// ---------------------------------------------------------------- tilgjengelige handlinger

/** Rettighetene brukeren har på objektet (databasens egne capability-funksjoner) snittet med tilkoblingens fullmakter. */
export async function actions(ctx: Ctx, o: Obj): Promise<string[]> {
  const caps = o.row.caps || await capsFor(ctx, o);
  const p = new Set(ctx.grant.perms);
  const out: string[] = [];
  const edit = !!caps.editContent && p.has('edit');
  const create = !!(caps.createChild ?? caps.createList ?? caps.editContent) && p.has('create');
  if (edit) out.push('rename', 'edit');
  if (create && ['area', 'folder', 'list', 'item_category', 'shelf', 'notebook', 'cookbook', 'chapter', 'folder_category'].includes(o.type)) out.push('create_inside');
  if (edit && ['list', 'item', 'item_category'].includes(o.type)) out.push('schedule');
  if (edit && o.type === 'item') out.push('check');
  if ((caps.reorderInParent || caps.move) && p.has('edit')) out.push('move', 'sort');
  if (caps.delete && p.has('delete')) out.push('trash');
  if (p.has('create') && ['folder', 'list', 'note', 'recipe', 'notebook', 'chapter'].includes(o.type)) out.push('copy');
  return out;
}

async function capsFor(ctx: Ctx, o: Obj): Promise<Row> {
  if (o.table === 'idea') return { editContent: true, createChild: true, delete: true, reorderInParent: true };
  const r = await ctx.t.unsafe(`select public.can_edit_content($1, $2::uuid, $3::uuid) as "editContent",
      public.can_delete_object($1, $2::uuid, $3::uuid) as "delete",
      public.can_reorder_in_parent($1, $2::uuid, $3::uuid) as "reorderInParent"`, [o.table, o.id, ctx.uid]);
  return r[0];
}

// ---------------------------------------------------------------- små ting

export const normText = (s: unknown) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');

export function cleanName(v: unknown, what = 'Navnet', max = 500): string {
  // deno-lint-ignore no-control-regex
  const s = String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (!s) fail('invalid', `${what} kan ikke være tomt.`);
  if (s.length > max) fail('invalid', `${what} er for langt (maks ${max} tegn).`);
  return s;
}

export const MAX_BATCH = 200;
