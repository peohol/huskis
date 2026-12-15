// Notater (gjennom CRDT-en, med samtidige endringer fra «appen»), historikk,
// og oppskrifter (store oppskrifter i ett kall, strukturerte endringer,
// skalering og summering) — mot den ekte databasen.
import { asUser, assert, connect, eq, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';
import { N, Yjs } from '../lib/shared.ts';
import { b64url, b64urlDecode } from '../lib/util.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };

async function oppsett(navn: string) {
  const u = await user(navn);
  const c = await connect(u);
  const shelf = await tool(c.access, 'create_container', { type: 'shelf', name: 'Jobb' });
  const book = await tool(c.access, 'create_container', { type: 'notebook', name: 'Møter', parent_id: shelf.created.id });
  const cookbook = await tool(c.access, 'create_container', { type: 'cookbook', name: 'Middag' });
  assert(!book.isError && !cookbook.isError, JSON.stringify([book, cookbook]));
  return { u, c, shelfId: shelf.created.id, bookId: book.created.id, cookbookId: cookbook.created.id };
}

/** «Appen» åpner notatet: laster CRDT-loggen slik en enhet gjør. */
async function appOpen(u: string, noteId: string) {
  const res = await asUser(u, (t) => t`select public.note_crdt_load(${noteId}::uuid) as r,
                                              (select body from public.notes where id = ${noteId}) as body`);
  const updates = res[0].r?.updates || [];
  // Tom logg: appen sår det samme deterministiske frøet som serveren ville sådd.
  const ydoc = updates.length ? new Yjs.Doc() : N.noteYSeed(res[0].body);
  for (const x of updates) Yjs.applyUpdate(ydoc, b64urlDecode(x.u));
  const sv = updates.length ? Yjs.encodeStateVector(ydoc) : new Uint8Array([0]);
  N.noteYRandomizeClient(ydoc);
  return { ydoc, sv };
}

/** … og sender det brukeren skrev, som en vanlig enhet (diff + projeksjon). */
async function appPush(u: string, noteId: string, app: { ydoc: any; sv: Uint8Array }) {
  const upd = Yjs.encodeStateAsUpdate(app.ydoc, app.sv);
  await asUser(u, async (t) => {
    await t`select public.note_crdt_push(${noteId}::uuid, ${t.json([{ id: crypto.randomUUID(), u: b64url(upd) }])})`;
    await t`update public.notes set body = ${t.json(N.noteYDoc(app.ydoc))}, ts = ${Date.now() + 1000}, org = 'd-app' where id = ${noteId}`;
  });
}

Deno.test('notat: Markdown inn og ut, formatering bevares, seksjonsredigering', opts, async () => {
  const { c, bookId } = await oppsett('notat1');
  const md = '# Plan\n\nMøte med **Kari** om *budsjett*.\n\n## Saker\n\n- Lønn\n- Lokaler\n\n## Neste\n\n1. Sende referat\n2. Booke rom';
  const n = await tool(c.access, 'create_note', { title: 'Styremøte', content: md, notebook_id: bookId });
  assert(!n.isError, JSON.stringify(n));
  const r1 = await tool(c.access, 'get_content', { id: n.created.id });
  assert(r1.content.includes('**Kari**') && r1.content.includes('*budsjett*'), 'fet og kursiv bevart: ' + r1.content);
  eq(r1.headings.map((h: any) => h.text ?? h), ['Plan', 'Saker', 'Neste'], 'overskrifter');
  const e = await tool(c.access, 'edit_note', { id: n.created.id, mode: 'append_to_section', heading: 'Saker', content: '- Parkering' });
  assert(!e.isError, JSON.stringify(e));
  const e2 = await tool(c.access, 'edit_note', { id: n.created.id, mode: 'replace_text', find: 'Booke rom', content: 'Booke stort rom' });
  eq(e2.replacements, 1, 'én erstatning');
  const r2 = await tool(c.access, 'get_content', { id: n.created.id });
  assert(/- Lokaler\n- Parkering\n\n## Neste/.test(r2.content), 'punktet havnet sist i seksjonen: ' + r2.content);
  assert(r2.content.includes('2. Booke stort rom') && r2.content.includes('**Kari**'), 'resten urørt: ' + r2.content);
  const missing = await tool(c.access, 'edit_note', { id: n.created.id, mode: 'replace_section', heading: 'Finnes ikke', content: 'x' });
  eq(missing.error?.code, 'not_found', 'ukjent overskrift avvises');
  const amb = await tool(c.access, 'edit_note', { id: n.created.id, mode: 'replace_text', find: 'e', content: 'x' });
  assert(amb.isError, 'tvetydig erstatning avvises: ' + JSON.stringify(amb));
});

Deno.test('notat: samtidig skriving fra appen flettes tegn for tegn — ingen vinner over den andre', opts, async () => {
  const { u, c, bookId } = await oppsett('notat2');
  const n = await tool(c.access, 'create_note', { title: 'Logg', content: 'Første avsnitt.\n\nAndre avsnitt.', notebook_id: bookId });
  const id = n.created.id;
  // Appen har notatet åpent (frøet er sådd av agentens første lesing/skriving).
  await tool(c.access, 'edit_note', { id, mode: 'append', content: 'Tredje avsnitt.' });
  const app = await appOpen(u, id);
  // Agenten skriver mens appen har ulagrede endringer.
  const e = await tool(c.access, 'edit_note', { id, mode: 'append', content: 'Fra agenten.' });
  assert(!e.isError, JSON.stringify(e));
  // Brukeren skriver i første avsnitt i appen (som ikke har sett agentens endring) og synker.
  const blocks = app.ydoc.getArray('blocks');
  blocks.get(0).get('x').insert(0, 'APP: ');
  await appPush(u, id, app);
  const r = await tool(c.access, 'get_content', { id });
  eq(r.content, 'APP: Første avsnitt.\n\nAndre avsnitt.\n\nTredje avsnitt.\n\nFra agenten.', 'begge endringene står');
  // En ny agentskriving etter dette bygger på det flettede dokumentet.
  await tool(c.access, 'edit_note', { id, mode: 'replace_text', find: 'Andre', content: 'Annet' });
  const r2 = await tool(c.access, 'get_content', { id });
  eq(r2.content, 'APP: Første avsnitt.\n\nAnnet avsnitt.\n\nTredje avsnitt.\n\nFra agenten.', 'videre redigering på flettet tilstand');
  // Og appen ser det samme når den laster loggen.
  const again = await appOpen(u, id);
  eq(N.noteDocText(N.noteYDoc(again.ydoc)), N.noteDocText((await asUser(u, (t) => t`select body from public.notes where id = ${id}`))[0].body), 'projeksjonen = CRDT-en');
});

Deno.test('notat: revisjonsvern, historikk, gjenoppretting og angring etter stor omskriving', opts, async () => {
  const { u, c, bookId } = await oppsett('notat3');
  const n = await tool(c.access, 'create_note', { title: 'Dagbok', content: 'Original tekst som er viktig.', notebook_id: bookId });
  const id = n.created.id;
  const r = await tool(c.access, 'get_content', { id });
  const app = await appOpen(u, id);
  app.ydoc.getArray('blocks').get(0).get('x').insert(0, 'Endret i appen. ');
  await appPush(u, id, app);
  const stale = await tool(c.access, 'edit_note', { id, mode: 'replace_all', content: 'Ny tekst', revision: r.revision });
  eq(stale.error?.code, 'stale', 'gammel revisjon avvises');
  const big = await tool(c.access, 'edit_note', { id, mode: 'replace_all', content: 'Helt ny tekst.' });
  assert(!big.isError && big.previous_version_id, 'forrige versjon lagret: ' + JSON.stringify(big));
  const h = await tool(c.access, 'get_note_history', { id });
  const v = h.versions.find((x: any) => x.version_id === big.previous_version_id);
  assert(v?.pinned, 'versjonen før en stor omskriving er merket');
  const one = await tool(c.access, 'get_note_history', { id, version_id: v.version_id });
  eq(one.content, 'Endret i appen. Original tekst som er viktig.', 'versjonen kan leses');
  const und = await tool(c.access, 'undo_agent_action', {});
  assert(!und.isError, 'angret: ' + JSON.stringify(und));
  eq((await tool(c.access, 'get_content', { id })).content, 'Endret i appen. Original tekst som er viktig.', 'tilbake etter angring');
  const res = await tool(c.access, 'restore_note_version', { id, version_id: big.previous_version_id });
  assert(!res.isError, JSON.stringify(res));
});

Deno.test('oppskrift: 25 ingredienser og 15 steg i ett kall, med seksjoner', opts, async () => {
  const { c, cookbookId } = await oppsett('oppskrift1');
  const ingredients = [
    ...Array.from({ length: 20 }, (_, i) => `${i + 1} dl ingrediens ${i + 1}`),
    { amount: 500, unit: 'g', name: 'hvetemel', section: 'Deig' },
    { amount: '1/2', unit: 'ts', name: 'salt', section: 'Deig' },
    { amount: 2, amount_to: 3, unit: 'fedd', name: 'hvitløk', section: 'Saus' },
    'salt og pepper etter smak',
    { name: 'olivenolje', section: 'Saus' },
  ];
  const steps = Array.from({ length: 15 }, (_, i) => (i < 3 ? { text: `Saussteg ${i + 1}`, section: 'Saus' } : `Steg ${i + 1}`));
  const r = await tool(c.access, 'create_recipe', { title: 'Lasagne', description: 'Familiens', servings: 4, ingredients, steps, cookbook_id: cookbookId });
  assert(!r.isError, JSON.stringify(r));
  eq(r.ingredients, 25, '25 ingredienser');
  eq(r.steps, 15, '15 steg');
  const g = await tool(c.access, 'get_content', { id: r.created.id });
  eq(g.servings, 4, 'porsjoner');
  const deig = g.ingredients.find((s: any) => s.section === 'Deig');
  eq(deig.lines.map((l: any) => l.text), ['500 g hvetemel', '½ ts salt'], 'strukturerte mengder');
  const saus = g.ingredients.find((s: any) => s.section === 'Saus');
  eq(saus.lines[0].text, '2–3 fedd hvitløk', 'spenn');
});

Deno.test('oppskrift: strukturerte endringer, alt-eller-ingenting, skalering og summering uten å endre originalen', opts, async () => {
  const { c, cookbookId } = await oppsett('oppskrift2');
  const a = await tool(c.access, 'create_recipe', { title: 'Pannekaker', servings: 4, ingredients: ['3 dl hvetemel', '6 dl melk', '3 egg', '½ ts salt'], steps: ['Visp', 'Stek'], cookbook_id: cookbookId });
  const b = await tool(c.access, 'create_recipe', { title: 'Vafler', servings: 2, ingredients: ['2 dl hvetemel', '1 l melk', '2 egg', '1 boks rømme'], steps: ['Rør', 'Stek'], cookbook_id: cookbookId });
  const g = await tool(c.access, 'get_content', { id: a.created.id });
  const melk = g.ingredients[0].lines.find((l: any) => l.name === 'melk');
  const bad = await tool(c.access, 'edit_recipe', {
    id: a.created.id,
    operations: [{ op: 'update_ingredient', line_id: melk.id, ingredient: '7 dl melk' }, { op: 'remove_line', line_id: 'finnes-ikke' }],
  });
  assert(bad.isError, 'feil i én operasjon avviser alt');
  const still = await tool(c.access, 'get_content', { id: a.created.id });
  eq(still.ingredients[0].lines.find((l: any) => l.id === melk.id).text, '6 dl melk', 'ingenting endret');
  const ok = await tool(c.access, 'edit_recipe', {
    id: a.created.id, revision: g.revision,
    operations: [
      { op: 'update_ingredient', line_id: melk.id, ingredient: '7 dl melk' },
      { op: 'add_step', text: 'Server med syltetøy' },
      { op: 'add_section', part: 'ingredients', name: 'Topping' },
      { op: 'add_ingredient', ingredient: '2 dl syltetøy', section: 'Topping' },
    ],
  });
  assert(!ok.isError, JSON.stringify(ok));
  eq(ok.steps, 3, 'tre steg');
  const calc = await tool(c.access, 'calculate_ingredients', { recipes: [{ id: a.created.id, servings: 8 }, { id: b.created.id }] });
  assert(!calc.isError, JSON.stringify(calc));
  const texts = calc.combined.map((x: any) => x.text);
  // Fasit regnet for hånd: mel 6 dl + 2 dl = 8 dl; melk 14 dl + 1 l = 2,4 l; egg 6 + 2 = 8;
  // rømme (boks) og syltetøy (4 dl) står for seg; salt 1 ts.
  for (const want of ['8 dl hvetemel', '2,4 l melk', '8 egg', '1 boks rømme', '4 dl syltetøy', '1 ts salt']) {
    assert(texts.includes(want), `mangler «${want}» i ${JSON.stringify(texts)}`);
  }
  const orig = await tool(c.access, 'get_content', { id: a.created.id });
  eq(orig.servings, 4, 'originalen er ikke skalert');
  eq(orig.ingredients.flatMap((x: any) => x.lines).find((l: any) => l.name === 'melk').text, '7 dl melk', 'originalens mengde står');
});

Deno.test('rydd', opts, async () => {
  const { sql } = await import('./hjelp.ts');
  await sql.end();
  await closeDb();
});
