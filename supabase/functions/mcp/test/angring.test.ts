// Angring overskriver aldri senere arbeid, og «angre den siste» betyr den
// faktisk siste handlingen. Gjentatte kall uten request_id slås bare sammen
// når de er nøyaktig det forrige kallet (docs/mcp.md, «Angring»).
import { appOpen, appPush, assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };
const json = (x: unknown) => JSON.stringify(x);

async function oppsett(navn: string) {
  const u = await user(navn);
  const c = await connect(u);
  const area = await tool(c.access, 'create_container', { type: 'area', name: 'Hjem' });
  const folder = await tool(c.access, 'create_container', { type: 'folder', name: 'Mat', parent_id: area.created.id });
  const shelf = await tool(c.access, 'create_container', { type: 'shelf', name: 'Jobb' });
  assert(!folder.isError && !shelf.isError, json([folder, shelf]));
  return { u, c, folderId: folder.created.id, shelfId: shelf.created.id };
}

Deno.test('notat: angring stopper når appen har skrevet i CRDT-loggen etter agenten — også før projeksjonen er oppdatert', opts, async () => {
  const { u, c, shelfId } = await oppsett('crdt');
  const n = await tool(c.access, 'create_note', { title: 'Plan', content: 'Første versjon.', shelf_id: shelfId });
  assert(!n.isError, json(n));
  const id = n.created.id;
  const ed = await tool(c.access, 'edit_note', { id, mode: 'replace_all', content: 'Agentens versjon.' });
  assert(!ed.isError, json(ed));
  // Brukeren skriver videre i appen; projeksjonen (notes-raden) er ikke oppdatert ennå.
  const app = await appOpen(u, id);
  app.ydoc.getArray('blocks').get(0).get('x').insert(0, 'Brukerens tillegg. ');
  await appPush(u, id, app, false);
  const und = await tool(c.access, 'undo_agent_action', {});
  eq(und.error?.code, 'undo_conflict', 'angringen stopper: ' + json(und));
  eq(und.error?.details?.conflicts?.[0]?.reason, 'changed_since', 'konflikten er senere arbeid');
  const after = await appOpen(u, id);
  const text = after.ydoc.getArray('blocks').get(0).get('x').toString();
  eq(text, 'Brukerens tillegg. Agentens versjon.', 'brukerens tekst står');
});

Deno.test('notat: uten senere skriving angres agentens endring helt', opts, async () => {
  const { c, shelfId } = await oppsett('crdt2');
  const n = await tool(c.access, 'create_note', { title: 'Plan', content: 'Første versjon.', shelf_id: shelfId });
  const id = n.created.id;
  await tool(c.access, 'edit_note', { id, mode: 'append', content: 'Ett tillegg.' });
  const und = await tool(c.access, 'undo_agent_action', {});
  assert(!und.isError, json(und));
  eq((await tool(c.access, 'get_content', { id })).content, 'Første versjon.', 'tilbake');
});

Deno.test('oppretting: angring stopper når noen har lagt nytt innhold i det agenten laget', opts, async () => {
  const { u, c, folderId } = await oppsett('barn');
  const l = await tool(c.access, 'create_list', { name: 'Ukeshandel', folder_id: folderId, items: ['melk'] });
  assert(!l.isError, json(l));
  // Brukeren (her via en annen tilkobling) legger til et punkt etterpå.
  const annen = await connect(u, undefined, undefined, 'Annen');
  const add = await tool(annen.access, 'manage_list_items', { list_id: l.created.id, add: ['brød'] });
  assert(!add.isError, json(add));
  const und = await tool(c.access, 'undo_agent_action', {});
  eq(und.error?.code, 'undo_conflict', 'stopper: ' + json(und));
  eq(und.error?.details?.conflicts?.[0]?.reason, 'has_new_content', 'grunnen er nytt innhold');
  const g = await tool(c.access, 'get_content', { id: l.created.id });
  assert(!g.isError && !g.trashed, 'lista står: ' + json(g));
  eq(g.items.map((i: any) => i.text).sort(), ['brød', 'melk'], 'begge punktene står');
});

Deno.test('«angre den siste» er den faktisk siste: noe som er slettet for godt, angres ikke ved å angre noe eldre', opts, async () => {
  const { c, folderId } = await oppsett('siste');
  const l = await tool(c.access, 'create_list', { name: 'Behold meg', folder_id: folderId, items: ['a', 'b'] });
  const itemId = (await tool(c.access, 'get_content', { id: l.created.id })).items.find((i: any) => i.text === 'a').id;
  const tr = await tool(c.access, 'trash_content', { ids: [itemId] });
  assert(!tr.isError, json(tr));
  // Søppelkassen tømmes (slik den automatiske tømmingen gjør): punktet er borte for godt.
  await sql`delete from public.items where id = ${itemId}`;
  const und = await tool(c.access, 'undo_agent_action', {});
  eq(und.error?.code, 'not_undoable', 'den siste kan ikke angres: ' + json(und));
  const g = await tool(c.access, 'get_content', { id: l.created.id });
  assert(!g.isError && !g.trashed, 'den eldre handlingen er IKKE angret: ' + json(g));
});

Deno.test('automatisk sammenslåing: kryss av – ta av – kryss av er tre handlinger', opts, async () => {
  const { c, folderId } = await oppsett('dedupe');
  const l = await tool(c.access, 'create_list', { name: 'L', folder_id: folderId, items: ['ost'] });
  const id = (await tool(c.access, 'get_content', { id: l.created.id })).items[0].id;
  const op = (o: string) => tool(c.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: o, id }] });
  const a = await op('check');
  const b = await op('uncheck');
  const d = await op('check');
  assert(!a.deduplicated && !b.deduplicated && !d.deduplicated, 'ingen slått sammen: ' + json([a, b, d]));
  eq((await tool(c.access, 'get_content', { id: l.created.id, include_done: true })).items[0].done, true, 'avkrysset til slutt');
  // Nøyaktig det samme kallet rett etter: slås sammen og svarer uten innhold.
  const e = await op('check');
  eq(e.deduplicated, true, 'gjentakelse slås sammen');
  eq(e.activity_id, d.activity_id, 'peker på handlingen som ble gjort');
});

Deno.test('angre en gjenoppretting: stopper når brukeren har lagt noe nytt inn, ellers tilbake i søppelkassen', opts, async () => {
  const { u, c, folderId } = await oppsett('gjenopp');
  const annen = await connect(u, undefined, undefined, 'Annen');
  for (const nytt of [true, false]) {
    const l = await tool(c.access, 'create_list', { name: 'L' + nytt, folder_id: folderId, items: ['melk'] });
    await tool(c.access, 'trash_content', { ids: [l.created.id] });
    const r = await tool(c.access, 'restore_content', { ids: [l.created.id] });
    assert(!r.isError, json(r));
    if (nytt) await tool(annen.access, 'manage_list_items', { list_id: l.created.id, add: ['brød'] });
    const und = await tool(c.access, 'undo_agent_action', {});
    const g = await tool(c.access, 'get_content', { id: l.created.id });
    if (nytt) {
      eq(und.error?.code, 'undo_conflict', 'stopper: ' + json(und));
      assert(!g.in_trash && g.items.some((i: any) => i.text === 'brød'), 'lista og brødet står: ' + json(g));
    } else {
      assert(!und.isError, json(und));
      eq(g.in_trash, true, 'tilbake i søppelkassen');
    }
  }
});

Deno.test('delvis angring legger aldri forelderen til noe i konflikt i søppelkassen', opts, async () => {
  const { u, c, folderId } = await oppsett('delvis');
  const l = await tool(c.access, 'create_list', { name: 'Uke', folder_id: folderId, items: ['melk', 'brød'] });
  const items = (await tool(c.access, 'get_content', { id: l.created.id })).items;
  const melk = items.find((i: any) => i.text === 'melk').id;
  const annen = await connect(u, undefined, undefined, 'Annen');
  await tool(annen.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'update', id: melk, text: 'lettmelk' }] });
  const und = await tool(c.access, 'undo_agent_action', { partial: true });
  assert(!und.isError && und.conflicts.length >= 1, json(und));
  const g = await tool(c.access, 'get_content', { id: l.created.id });
  assert(!g.in_trash, 'lista står: ' + json(g));
  eq(g.items.map((i: any) => i.text), ['lettmelk'], 'lettmelk står synlig, brød er angret');
});

Deno.test('angring som ville slettet for godt (søppelkassen tømmes straks), krever ja', opts, async () => {
  const { u, c, folderId } = await oppsett('tommes');
  const l = await tool(c.access, 'create_list', { name: 'Kort', folder_id: folderId, items: ['a'] });
  await sql`update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"trash_retention": 0}'::jsonb where id = ${u}`;
  const p = await tool(c.access, 'undo_agent_action', {});
  eq(p.status, 'confirmation_required', json(p));
  assert(!(await tool(c.access, 'get_content', { id: l.created.id })).in_trash, 'ingenting angret før ja');
  const ok = await tool(c.access, 'undo_agent_action', { confirm_token: p.confirm_token });
  assert(!ok.isError && ok.undone >= 1, json(ok));
});

Deno.test('angre en gjenoppretting av en mappe: senere arbeid i en liste inni, på et hvilket som helst nivå, stopper angringen', opts, async () => {
  const { u, c, folderId } = await oppsett('dyp');
  const annen = await connect(u, undefined, undefined, 'Annen');
  for (const hva of ['nytt punkt', 'endret punkt']) {
    const l = await tool(c.access, 'create_list', { name: 'Inni ' + hva, folder_id: folderId, items: ['melk'] });
    const melk = (await tool(c.access, 'get_content', { id: l.created.id })).items[0].id;
    const p = await tool(c.access, 'trash_content', { ids: [folderId] });
    await tool(c.access, 'trash_content', { ids: [folderId], confirm_token: p.confirm_token });
    const r = await tool(c.access, 'restore_content', { ids: [folderId] });
    assert(!r.isError, json(r));
    const op = hva === 'nytt punkt'
      ? { list_id: l.created.id, add: ['brød'] }
      : { list_id: l.created.id, operations: [{ op: 'update', id: melk, text: 'lettmelk' }] };
    const w = await tool(annen.access, 'manage_list_items', op);
    assert(!w.isError, json(w));
    const und = await tool(c.access, 'undo_agent_action', {});
    eq(und.error?.code, 'undo_conflict', `${hva}: stopper: ` + json(und));
    assert(!(await tool(c.access, 'get_content', { id: folderId })).in_trash, `${hva}: mappen står`);
  }
});

Deno.test('delvis angring: et punkt brukeren har flyttet, er senere arbeid — lista står', opts, async () => {
  const { u, c, folderId } = await oppsett('stokk');
  const l = await tool(c.access, 'create_list', { name: 'Stokk', folder_id: folderId, items: ['a', 'b', 'c'] });
  const items = (await tool(c.access, 'get_content', { id: l.created.id })).items;
  const cId = items.find((i: any) => i.text === 'c').id;
  const annen = await connect(u, undefined, undefined, 'Annen');
  const mv = await tool(annen.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'move', id: cId, position: 'start' }] });
  assert(!mv.isError, json(mv));
  const und = await tool(c.access, 'undo_agent_action', { partial: true });
  assert(!und.isError && und.conflicts.some((x: any) => x.id === cId), 'det flyttede punktet er i konflikt: ' + json(und));
  const g = await tool(c.access, 'get_content', { id: l.created.id });
  assert(!g.in_trash, 'lista står: ' + json(g));
  eq(g.items.map((i: any) => i.text), ['c'], 'det flyttede punktet står synlig');
});

Deno.test({ name: 'rydd', ...opts, fn: async () => { await sql.end(); await closeDb(); } });
