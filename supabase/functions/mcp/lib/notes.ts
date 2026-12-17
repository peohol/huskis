// Notatinnhold gjennom CRDT-en (docs/notater-plan.md), aldri rundt den.
//
// `notes.body` er en PROJEKSJON; innholdet er Yjs-loggen i `note_updates`.
// En agent som skriver et notat gjør derfor nøyaktig det en enhet gjør:
//   1. laster loggen (eller sår det deterministiske frøet i en TOM logg — det
//      samme frøet en app ville sådd, så to frø flettes til ett);
//   2. tar et øyeblikksbilde av tilstanden FØR endringen i historikken;
//   3. skriver BARE forskjellen inn med en egen, tilfeldig klient-id, og
//      legger oppdateringen i loggen (`note_crdt_push`);
//   4. oppdaterer projeksjonen fra det flettede dokumentet.
// Samtidige endringer fra en app som har notatet åpent flettes da tegn for
// tegn i stedet for at én vinner.
import { N, Yjs } from './shared.ts';
import { b64url, b64urlDecode, fail, stableJson } from './util.ts';
import type { Row } from './model.ts';
import type { Writer } from './write.ts';

const EXCERPT = 200;   // samme som appens NOTE_VERSION_EXCERPT

/** `ids`: radene i CRDT-loggen, i loggens rekkefølge (tom = notatet er sådd fra projeksjonen). */
export type Loaded = { ydoc: any; seed: Uint8Array | null; doc: Row; ids: string[] };

// deno-lint-ignore no-explicit-any
type Any = any;

export async function loadNote(w: Writer, noteId: string, body: Row): Promise<Loaded> {
  const res = await w.rpc('note_crdt_load', [noteId]);
  const updates: Row[] = res?.updates || [];
  let ydoc: Any;
  let seed: Uint8Array | null = null;
  if (!updates.length) {
    ydoc = N.noteYSeed(body || N.emptyNoteDoc());
    seed = Yjs.encodeStateAsUpdate(ydoc);
  } else {
    ydoc = new Yjs.Doc();
    for (const u of updates) {
      try { Yjs.applyUpdate(ydoc, b64urlDecode(u.u), 'remote'); } catch { /* en ødelagt rad hoppes over, som i appen */ }
    }
  }
  return { ydoc, seed, doc: N.noteYDoc(ydoc), ids: updates.map((u) => String(u.id)) };
}

/**
 * Innholdet i en normalform: et dokument gjennom Yjs og tilbake, med sorterte
 * nøkler. To dokumenter med samme tekst og formatering er like her, uansett
 * om det ene kommer fra projeksjonen og det andre fra CRDT-loggen.
 */
export function noteContentKey(doc: Row): string {
  return stableJson(N.noteYDoc(N.noteYSeed(doc || N.emptyNoteDoc())));
}

/** Lagrer et bilde i historikken (idempotent mot det ferskeste). Returnerer id-en. */
export async function snapshot(w: Writer, noteId: string, title: string, doc: Row, pin = false): Promise<string | null> {
  const save = (p: boolean) => w.rpc('note_version_save',
    [noteId, crypto.randomUUID(), title, doc, N.noteDocExcerpt(doc, EXCERPT), N.noteDocText(doc).length, p],
    ['uuid', 'uuid', 'text', 'jsonb', 'text', 'integer', 'boolean']);
  try {
    return (await save(pin))?.id ?? null;
  } catch (e) {
    if (pin) return (await save(false))?.id ?? null;   // for mange merkede bilder: lagre umerket
    throw e;
  }
}

/**
 * Skriver et nytt dokument inn i notatet. `next` er hele det ønskede
 * dokumentet; bare forskjellen mot CRDT-ens innhold blir operasjoner.
 * Returnerer det flettede dokumentet og id-en til bildet av «før».
 */
export async function writeNote(w: Writer, note: Row, loaded: Loaded, next: Row, opts: { title?: string; pin?: boolean } = {}) {
  const clean = N.sanitizeNoteDoc(next);
  const before = loaded.doc;
  const versionId = await snapshot(w, note.id, note.title, before, !!opts.pin);
  const ydoc = loaded.ydoc;
  const sv = Yjs.encodeStateVector(ydoc);
  N.noteYRandomizeClient(ydoc);
  const changed = N.noteYWriteFlat(ydoc, N.noteDocToFlat(clean), 'mcp');
  const rows: Row[] = [];
  if (loaded.seed) rows.push({ id: crypto.randomUUID(), u: b64url(loaded.seed) });
  if (changed) rows.push({ id: crypto.randomUUID(), u: b64url(Yjs.encodeStateAsUpdate(ydoc, sv)) });
  if (rows.length) await w.rpc('note_crdt_push', [note.id, rows], ['uuid', 'jsonb']);
  const merged = N.noteYDoc(ydoc);
  const patch: Row = { body: merged };
  if (opts.title != null) patch.title = opts.title;
  await w.update('note', note.id, patch);
  // Angres bare det agenten faktisk la i loggen; id-ene lar angringen se om
  // noen andre har skrevet i notatet etterpå.
  if (rows.length) w.undo.push({ op: 'note_version', id: note.id, version: versionId, upds: rows.map((r) => r.id), ts: 0, org: w.org });
  return { doc: merged, versionId, changed };
}

// ---------------------------------------------------------------- formater inn/ut

export function toMarkdown(doc: Row): string { return N.noteDocToMarkdown(doc, ''); }
export function fromMarkdown(text: string): Row { return N.noteDocFromMarkdown(String(text ?? '')); }
export function toPlain(doc: Row): string { return N.noteDocText(doc); }

// ---------------------------------------------------------------- redigering i blokkrom
//
// Endringene gjøres på den FLATE blokklista (én blokk per avsnitt, overskrift
// og listepunkt — samme form som CRDT-en), slik at blokkene som ikke berøres
// beholder formatering, tomme linjer og alt annet uendret. Markdown brukes bare
// for NY tekst som kommer inn.

export type Flat = { t: string; runs: Row[] }[];
export const toFlat = (doc: Row): Flat => N.noteDocToFlat(N.sanitizeNoteDoc(doc));
export const fromFlat = (flat: Flat): Row => N.noteFlatToDoc(flat);
export const flatOfMarkdown = (text: string): Flat => toFlat(fromMarkdown(text));
const blockText = (b: { runs: Row[] }) => N.noteRunsText(b.runs);
const LEVEL: Row = { h1: 1, h2: 2, h3: 3 };
const norm = (s: string) => String(s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');

/** Overskriften og alt under den fram til neste overskrift på samme eller høyere nivå. */
export function findSection(flat: Flat, heading: string): { at: number; end: number; level: number } | null {
  const want = norm(heading.replace(/^#+\s*/, ''));
  const hits = flat.map((b, i) => ({ b, i })).filter(({ b }) => LEVEL[b.t] && norm(blockText(b)) === want);
  if (!hits.length) return null;
  if (hits.length > 1) fail('ambiguous', `Flere overskrifter heter «${heading}». Bruk en mer presis overskrift.`);
  const { b, i } = hits[0];
  let end = i + 1;
  while (end < flat.length && !(LEVEL[flat[end].t] && LEVEL[flat[end].t] <= LEVEL[b.t])) end++;
  return { at: i, end, level: LEVEL[b.t] };
}

export function headings(doc: Row): string[] {
  return toFlat(doc).filter((b) => LEVEL[b.t]).map(blockText);
}

/** Bytter tekst i kjøringene og beholder formateringen der byttet skjer. */
function spliceRuns(runs: Row[], from: number, to: number, text: string): Row[] {
  const out: Row[] = [];
  let pos = 0, inserted = false;
  const attrsAt = (i: number) => {
    let p = 0;
    for (const r of runs) { const l = (r.s || '').length; if (i < p + l) return r; p += l; }
    return runs[runs.length - 1] || {};
  };
  const base = { ...attrsAt(from) };
  delete base.s;
  for (const r of runs) {
    const s = String(r.s || ''); const a = pos, b = pos + s.length; pos = b;
    const keepL = s.slice(0, Math.max(0, Math.min(s.length, from - a)));
    const keepR = s.slice(Math.max(0, to - a));
    if (b <= from || a >= to) {
      if (a >= to && !inserted) { if (text) out.push({ ...base, s: text }); inserted = true; }
      out.push(r); continue;
    }
    if (keepL) out.push({ ...r, s: keepL });
    if (!inserted) { if (text) out.push({ ...base, s: text }); inserted = true; }
    if (keepR && b > to) out.push({ ...r, s: keepR });
  }
  if (!inserted && text) out.push({ ...base, s: text });
  return N.sanitizeNoteRuns(out);
}

/** Erstatter tekst innenfor blokker. Feiler tydelig ved null eller flere treff (uten replace_all). */
export function replaceText(flat: Flat, find: string, replace: string, all = false): { flat: Flat; count: number } {
  if (!find) fail('invalid', 'Teksten som skal erstattes, er tom.');
  const hits: { bi: number; at: number }[] = [];
  flat.forEach((b, bi) => {
    const t = blockText(b);
    for (let at = t.indexOf(find); at >= 0; at = t.indexOf(find, at + find.length)) hits.push({ bi, at });
  });
  if (!hits.length) {
    fail('not_found', 'Fant ikke teksten i notatet (søket gjelder ren tekst innenfor ett avsnitt eller punkt). Hent notatet med format «text» og kopier utdraget nøyaktig.');
  }
  if (hits.length > 1 && !all) {
    fail('ambiguous', `Teksten finnes ${hits.length} steder. Ta med mer av sammenhengen, eller sett replace_all.`);
  }
  const out = flat.map((b) => ({ t: b.t, runs: b.runs.slice() }));
  for (const h of [...hits].reverse()) out[h.bi].runs = spliceRuns(out[h.bi].runs, h.at, h.at + find.length, replace);
  return { flat: out, count: hits.length };
}

export const docStats = (doc: Row) => ({ chars: N.noteDocText(doc).length, blocks: toFlat(doc).length });
