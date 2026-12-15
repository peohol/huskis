// Lister, idéer, organisering, søppelkasse og angring — gjennom MCP-verktøyene
// mot den ekte databasen (RLS, vakter og LWW-registre er med).
import { asUser, assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };

async function oppsett() {
  const u = await user('liste');
  const c = await connect(u);
  const area = await tool(c.access, 'create_container', { type: 'area', name: 'Hjem' });
  assert(!area.isError, 'område: ' + JSON.stringify(area));
  const folder = await tool(c.access, 'create_container', { type: 'folder', name: 'Husholdning', parent_id: area.created.id });
  assert(!folder.isError, 'mappe: ' + JSON.stringify(folder));
  const list = await tool(c.access, 'create_list', { name: 'Handleliste', folder_id: folder.created.id, items: ['melk', 'brød', { text: 'epler', category: 'Frukt' }] });
  assert(!list.isError, 'liste: ' + JSON.stringify(list));
  return { u, c, areaId: area.created.id, folderId: folder.created.id, listId: list.created.id };
}

Deno.test('liste med 30 punkter i ett kall, dubletter oppdages, ingen auto-sammenslåing', opts, async () => {
  const { c, listId } = await oppsett();
  const items = Array.from({ length: 30 }, (_, i) => `vare ${i + 1}`);
  const r = await tool(c.access, 'manage_list_items', { list_id: listId, add: [...items, 'melk', 'Melk ', 'brødene'] });
  assert(!r.isError, JSON.stringify(r));
  eq(r.added.length, 31, '30 nye + brødene');
  eq(r.already_on_list.length, 2, 'melk to ganger: allerede på lista');
  eq(r.possible_duplicates.map((d: any) => d.added), ['brødene'], 'brødene ligner brød — meldes, legges til');
  const content = await tool(c.access, 'get_content', { id: listId });
  eq(content.items.filter((i: any) => !i.category).length, 33, '2 + 30 + brødene på nivå 1');
  const frukt = content.items.find((i: any) => i.category === 'Frukt');
  eq(frukt.items.map((x: any) => x.text), ['epler'], 'kategorien har eplene');
});

Deno.test('kryss av, ta fram igjen ved ny tilføyelse, fullfør hele lista', opts, async () => {
  const { c, listId } = await oppsett();
  const l = await tool(c.access, 'get_content', { id: listId });
  const melk = l.items.find((i: any) => i.text === 'melk');
  const r1 = await tool(c.access, 'manage_list_items', { list_id: listId, operations: [{ op: 'check', id: melk.id }] });
  assert(!r1.isError, JSON.stringify(r1));
  const r2 = await tool(c.access, 'manage_list_items', { list_id: listId, add: ['melk'] });
  eq(r2.reactivated?.length, 1, 'avkrysset melk tas fram igjen i stedet for en ny');
  const r3 = await tool(c.access, 'update_list', { id: listId, complete_all: true });
  eq(r3.items_changed, 3, 'tre åpne punkter krysset av');
  const l2 = await tool(c.access, 'get_content', { id: listId });
  eq(l2.done_hidden, 3, 'alle avkrysset');
});

Deno.test('fristinvarianten: barn kan ikke få senere frist enn lista, og omvendt', opts, async () => {
  const { c, listId } = await oppsett();
  const s = await tool(c.access, 'manage_schedule', { id: listId, due: '2027-03-10' });
  assert(!s.isError, JSON.stringify(s));
  const l = await tool(c.access, 'get_content', { id: listId });
  const brod = l.items.find((i: any) => i.text === 'brød');
  const bad = await tool(c.access, 'manage_schedule', { id: brod.id, due: '2027-03-11' });
  eq(bad.error?.code, 'due_conflict', 'senere enn lista avvises');
  const ok = await tool(c.access, 'manage_schedule', { id: brod.id, due: '2027-03-10T12:00' });
  assert(!ok.isError, 'samme dag med klokkeslett går: ' + JSON.stringify(ok));
  const back = await tool(c.access, 'manage_schedule', { id: listId, due: '2027-03-09' });
  eq(back.error?.code, 'due_conflict', 'lista kan ikke flyttes foran barnets frist');
  const tz = await tool(c.access, 'manage_schedule', { id: brod.id, due: '2027-03-10T08:30:00Z' });
  assert(!tz.isError, 'ISO med Z godtas');
  const l2 = await tool(c.access, 'get_content', { id: listId });
  eq(l2.items.find((i: any) => i.text === 'brød').due, '2027-03-10T09:30', 'UTC regnet om til Europe/Oslo veggtid');
  const invalid = await tool(c.access, 'manage_schedule', { id: brod.id, due: '2027-02-30' });
  eq(invalid.error?.code, 'invalid_time', 'ugyldig dato');
});

Deno.test('idempotens: samme kall rett etter et tidsavbrudd gjør ikke jobben to ganger', opts, async () => {
  const { c, listId } = await oppsett();
  const a = await tool(c.access, 'manage_list_items', { list_id: listId, add: ['ost'], request_id: 'k1' });
  const b = await tool(c.access, 'manage_list_items', { list_id: listId, add: ['ost'], request_id: 'k1' });
  eq(b.deduplicated, true, 'gjentatt svar');
  eq(b.activity_id, a.activity_id, 'peker på den samme handlingen');
  eq(b.objects.map((o: any) => o.id), [a.added[0].id], 'samme objekt, uten tekst (loggen holder ikke innhold)');
  const l = await tool(c.access, 'get_content', { id: listId });
  eq(l.items.filter((i: any) => i.text === 'ost').length, 1, 'bare én ost');
});

Deno.test('søppelkasse: hel mappe krever bekreftelse bundet til operasjonen; gjenoppretting; angring', opts, async () => {
  const { c, areaId, folderId, listId } = await oppsett();
  const other = await tool(c.access, 'create_container', { type: 'folder', name: 'Annen', parent_id: areaId });
  await tool(c.access, 'create_list', { name: 'X', folder_id: other.created.id, items: ['a'] });
  const p = await tool(c.access, 'trash_content', { ids: [folderId] });
  eq(p.status, 'confirmation_required', 'krever bekreftelse');
  // Bekreftelsen er bundet til operasjonen: den åpner ikke en annen stor sletting.
  const wrong = await tool(c.access, 'trash_content', { ids: [other.created.id], confirm_token: p.confirm_token });
  eq(wrong.status, 'confirmation_required', 'annen mappe krever egen bekreftelse');
  const ok = await tool(c.access, 'trash_content', { ids: [folderId], confirm_token: p.confirm_token });
  assert(!ok.isError && ok.trashed?.length === 1, 'slettet: ' + JSON.stringify(ok));
  const again = await tool(c.access, 'trash_content', { ids: [listId], confirm_token: p.confirm_token });
  eq(again.error?.code, 'in_trash', 'lista ligger i en slettet mappe');
  const trash = await tool(c.access, 'get_trash');
  eq(trash.items.map((t: any) => t.id), [folderId], 'bare toppen vises');
  assert(trash.items[0].purge_at, 'tidspunkt for endelig sletting');
  const und = await tool(c.access, 'undo_agent_action', {});
  assert(!und.isError, 'angret: ' + JSON.stringify(und));
  const l = await tool(c.access, 'get_content', { id: listId });
  assert(!l.isError && !l.in_trash, 'lista er tilbake');
});

Deno.test('angring stopper ved konflikt: brukeren har endret punktet siden', opts, async () => {
  const { u, c, listId } = await oppsett();
  const r = await tool(c.access, 'manage_list_items', { list_id: listId, add: ['kaffe'] });
  const id = r.added[0].id;
  // Appen (en annen enhet) endrer teksten etterpå.
  await asUser(u, (t) => t`update public.items set text = 'kaffe (Friele)', ts = ${Date.now() + 5000}, org = 'd-app' where id = ${id}`);
  const und = await tool(c.access, 'undo_agent_action', {});
  eq(und.error?.code, 'undo_conflict', 'konflikt');
  const l = await tool(c.access, 'get_content', { id: listId });
  assert(l.items.some((i: any) => i.text === 'kaffe (Friele)'), 'brukerens endring står');
});

Deno.test('organisering: flytt punkt til annen liste, kopier liste, sorter, oppløs kategori', opts, async () => {
  const { c, folderId, listId } = await oppsett();
  const l2 = await tool(c.access, 'create_list', { name: 'Gjøremål', folder_id: folderId });
  const l = await tool(c.access, 'get_content', { id: listId });
  const brod = l.items.find((i: any) => i.text === 'brød');
  const frukt = l.items.find((i: any) => i.category === 'Frukt');
  const r = await tool(c.access, 'organize_content', {
    operations: [
      { op: 'move', id: brod.id, to_id: l2.created.id },
      { op: 'copy', id: listId },
      { op: 'sort', id: listId, by: 'name' },
      { op: 'dissolve_category', id: frukt.id },
      { op: 'rename', id: l2.created.id, name: 'Gjøremål hjemme' },
    ],
  });
  assert(!r.isError, JSON.stringify(r));
  const after = await tool(c.access, 'get_content', { id: listId });
  eq(after.items.map((i: any) => i.text), ['epler', 'melk'], 'brød flyttet, kategori oppløst, eplene beholdt');
  const moved = await tool(c.access, 'get_content', { id: l2.created.id });
  eq(moved.items.map((i: any) => i.text), ['brød'], 'brød i ny liste');
  eq(moved.name, 'Gjøremål hjemme', 'nytt navn');
  const copy = await tool(c.access, 'get_content', { id: r.results[1].copy.id });
  // Operasjonene kjøres i rekkefølge: kopien tas etter at brød er flyttet.
  eq(copy.items.map((i: any) => i.text ?? i.category).sort(), ['Frukt', 'melk'], 'kopien har lista slik den var da');
  eq(copy.items.find((i: any) => i.category === 'Frukt').items.map((x: any) => x.text), ['epler'], 'kategori kopiert med innhold');
});

Deno.test('idéer: kategori, overfør til handleliste via standard, standard som er slettet', opts, async () => {
  const { c, listId } = await oppsett();
  const noDefault = await tool(c.access, 'manage_list_items', { list: 'shopping', add: ['salt'] });
  eq(noDefault.error?.code, 'no_default', 'ingen standard valgt');
  await tool(c.access, 'update_preferences', { shopping_list: listId });
  const i = await tool(c.access, 'manage_ideas', { operations: [{ op: 'add', text: 'Kjøp kanel', category: 'Bakst' }] });
  assert(!i.isError, JSON.stringify(i));
  const t = await tool(c.access, 'manage_ideas', { operations: [{ op: 'transfer_to_list', id: i.results[0].id, list: 'shopping' }] });
  assert(!t.isError, JSON.stringify(t));
  const l = await tool(c.access, 'get_content', { id: listId });
  assert(l.items.some((x: any) => x.text === 'Kjøp kanel'), 'på handlelista');
  const ideas = await tool(c.access, 'get_content', { id: 'ideas' });
  eq(ideas.ideas.find((x: any) => x.category === 'Bakst').ideas.length, 0, 'idéen er flyttet (i søppelkassen)');
  await tool(c.access, 'trash_content', { ids: [listId] });
  const gone = await tool(c.access, 'manage_list_items', { list: 'shopping', add: ['salt'] });
  eq(gone.error?.code, 'default_unavailable', 'slettet standard gjettes ikke om');
});

Deno.test({ name: 'rydd', ...opts, fn: async () => { await sql.end(); await closeDb(); } });
