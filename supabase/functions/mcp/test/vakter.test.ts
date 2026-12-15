// Vaktene rundt flytting og angring: innhold som blir synlig for flere krever
// bekreftelse uansett verktøy, angring følger tilkoblingens fullmakter slik de
// er NÅ, og ett kall som skriver samme register flere ganger kan angres.
import { assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };
const json = (x: unknown) => JSON.stringify(x);

/** Eier med et delt område (Hjem, delt med et medlem) og et privat (Jobb), en liste i hver. */
async function oppsett(navn: string) {
  const u = await user(navn);
  const c = await connect(u);
  const mk = async (name: string, list: string, items: string[]) => {
    const area = await tool(c.access, 'create_container', { type: 'area', name });
    const folder = await tool(c.access, 'create_container', { type: 'folder', name: name + ' mappe', parent_id: area.created.id });
    const l = await tool(c.access, 'create_list', { name: list, folder_id: folder.created.id, items });
    assert(!l.isError, json(l));
    return { areaId: area.created.id, listId: l.created.id };
  };
  const hjem = await mk('Hjem', 'Felles handleliste', ['melk']);
  const jobb = await mk('Jobb', 'Hemmelig prosjekt', ['lønnsoppgjør']);
  const medlem = await user(navn + '-medlem');
  await sql`insert into public.memberships (user_id, universe_id, role) values (${medlem}, ${hjem.areaId}, 'member')`;
  return { u, c, hjem, jobb };
}

const itemId = async (access: string, listId: string, text: string) =>
  (await tool(access, 'get_content', { id: listId })).items.find((i: any) => i.text === text)?.id;

Deno.test('flytting av et privat punkt til en delt liste krever bekreftelse — også i manage_list_items', opts, async () => {
  const { c, hjem, jobb } = await oppsett('eksponer');
  assert((await tool(c.access, 'get_content', { id: hjem.listId })).shared, 'Hjem-lista er delt');
  const id = await itemId(c.access, jobb.listId, 'lønnsoppgjør');
  const args = { list_id: jobb.listId, operations: [{ op: 'move', id, to_list_id: hjem.listId }] };
  const p = await tool(c.access, 'manage_list_items', args);
  eq(p.status, 'confirmation_required', 'krever bekreftelse: ' + json(p));
  assert(json(p.preview).includes('lønnsoppgjør'), 'forhåndsvisningen viser punktet');
  eq(await itemId(c.access, jobb.listId, 'lønnsoppgjør'), id, 'ingenting flyttet før ja');
  const ok = await tool(c.access, 'manage_list_items', { ...args, confirm_token: p.confirm_token });
  assert(!ok.isError && !ok.status, 'flyttet etter ja: ' + json(ok));
  eq(await itemId(c.access, hjem.listId, 'lønnsoppgjør'), id, 'ligger i den delte lista');
  // Innenfor samme publikum trengs ingen bekreftelse.
  const back = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'move', id, to_list_id: hjem.listId, position: 'start' }] });
  assert(!back.isError && !back.status, 'flytting i samme liste: ' + json(back));
});

Deno.test('overføring av en privat idé til en delt liste krever bekreftelse', opts, async () => {
  const { c, hjem } = await oppsett('ide');
  const add = await tool(c.access, 'manage_ideas', { operations: [{ op: 'add', text: 'overraskelsesfest' }] });
  const ideaId = add.results?.[0]?.id;
  assert(ideaId, 'idé laget: ' + json(add));
  const args = { operations: [{ op: 'transfer_to_list', id: ideaId, list_id: hjem.listId }] };
  const p = await tool(c.access, 'manage_ideas', args);
  eq(p.status, 'confirmation_required', 'krever bekreftelse: ' + json(p));
  eq(await itemId(c.access, hjem.listId, 'overraskelsesfest'), undefined, 'ikke på lista før ja');
  const ok = await tool(c.access, 'manage_ideas', { ...args, confirm_token: p.confirm_token });
  assert(!ok.isError && !ok.status, 'overført etter ja: ' + json(ok));
  assert(await itemId(c.access, hjem.listId, 'overraskelsesfest'), 'på lista etter ja');
});

Deno.test('angring følger tilkoblingens fullmakter og avgrensning slik de er nå, og bare egne handlinger', opts, async () => {
  const { u, c, hjem, jobb } = await oppsett('angrevakt');
  const a = await connect(u);
  const add = await tool(a.access, 'manage_list_items', { list_id: jobb.listId, add: ['budsjett'] });
  assert(!add.isError, json(add));
  // Brukeren avgrenser tilkoblingen til Hjem etterpå.
  await sql`update public.mcp_grants set scope = ${sql.json([{ type: 'universe', id: hjem.areaId }])} where id = ${a.grantId}`;
  const und = await tool(a.access, 'undo_agent_action', {});
  assert(und.isError, 'avvist utenfor avgrensningen: ' + json(und));
  assert(!json(und).includes('budsjett') && !json(und).includes('Hemmelig'), 'ingen lekkasje: ' + json(und));
  const part = await tool(a.access, 'undo_agent_action', { partial: true });
  assert(!part.isError && part.undone === 0, 'delvis angring rører ingenting utenfor: ' + json(part));
  assert(await itemId(c.access, jobb.listId, 'budsjett'), 'punktet står fortsatt');

  // Bare lesing nå: ingen angring.
  const b = await connect(u);
  await tool(b.access, 'manage_list_items', { list_id: hjem.listId, add: ['te'] });
  await sql`update public.mcp_grants set perms = ${['read']} where id = ${b.grantId}`;
  eq((await tool(b.access, 'undo_agent_action', {})).error?.code, 'permission_missing', 'lesetilgang kan ikke angre');

  // Uten «slette» kan ikke en oppretting angres (det legger i søppelkassen).
  await sql`update public.mcp_grants set perms = ${['read', 'create', 'edit', 'shared']} where id = ${b.grantId}`;
  const nd = await tool(b.access, 'undo_agent_action', {});
  eq(nd.error?.code, 'permission_missing', 'oppretting angres ikke uten «slette»: ' + json(nd));
  assert(await itemId(c.access, hjem.listId, 'te'), 'te står fortsatt');

  // En annen tilkoblings handling: finnes ikke for denne.
  const other = (await sql`select id from public.mcp_activity where grant_id = ${b.grantId} order by created_at desc limit 1`)[0].id;
  eq((await tool(c.access, 'undo_agent_action', { activity_id: other })).error?.code, 'not_found', 'annen tilkoblings handling');
});

Deno.test('ett kall som endrer samme punkt flere ganger, angres i sin helhet', opts, async () => {
  const { c, hjem } = await oppsett('register');
  const id = await itemId(c.access, hjem.listId, 'melk');
  const upd = await tool(c.access, 'manage_list_items', {
    list_id: hjem.listId,
    operations: [{ op: 'update', id, text: 'lettmelk', due: '2027-01-10' }, { op: 'update', id, text: 'skummet melk' }],
  });
  assert(!upd.isError, json(upd));
  const und = await tool(c.access, 'undo_agent_action', {});
  assert(!und.isError && !und.conflicts?.length, 'ingen falsk konflikt: ' + json(und));
  const item = (await tool(c.access, 'get_content', { id: hjem.listId })).items.find((i: any) => i.id === id);
  eq(item.text, 'melk', 'teksten tilbake');
  eq(item.due, undefined, 'fristen tilbake');
  // Et punkt kallet selv laget og så endret: angringen fjerner det.
  const add = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, add: [{ text: 'kaffe', due: '2027-01-11' }] });
  assert(!add.isError, json(add));
  const kaffe = await itemId(c.access, hjem.listId, 'kaffe');
  await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'update', id: kaffe, text: 'kaffe og te' }, { op: 'move', id: kaffe, position: 'start' }] });
  const u2 = await tool(c.access, 'undo_agent_action', {});
  assert(!u2.isError && !u2.conflicts?.length, 'angret: ' + json(u2));
  eq(await itemId(c.access, hjem.listId, 'kaffe'), kaffe, 'tilbake til «kaffe»: ' + json(u2) + json((await tool(c.access, 'get_content', { id: hjem.listId })).items));
});

Deno.test('rydd', opts, async () => { await closeDb(); await sql.end(); });
