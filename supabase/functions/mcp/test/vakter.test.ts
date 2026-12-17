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
  // Delvis angring der ingenting kan angres: en feil, ingenting registreres.
  const part = await tool(a.access, 'undo_agent_action', { partial: true });
  eq(part.error?.code, 'undo_conflict', 'delvis angring rører ingenting utenfor: ' + json(part));
  eq(part.error?.details?.nothing_undone, true, 'sier at ingenting ble angret');
  assert(!json(part).includes('budsjett'), 'ingen lekkasje i konflikten: ' + json(part));
  assert(await itemId(c.access, jobb.listId, 'budsjett'), 'punktet står fortsatt');
  const [act] = await sql`select undone_at, (select count(*)::int from public.mcp_activity u where u.undo_of = a.id) as n
                            from public.mcp_activity a where a.grant_id = ${a.grantId} and a.undo_of is null`;
  assert(!act.undone_at && act.n === 0, 'handlingen er ikke registrert som angret: ' + json(act));
  // Når avgrensningen tas bort igjen, kan den samme handlingen angres.
  await sql`update public.mcp_grants set scope = '[]'::jsonb where id = ${a.grantId}`;
  const again = await tool(a.access, 'undo_agent_action', {});
  assert(!again.isError && again.undone === 1 && again.state === 'undone', 'angres etterpå: ' + json(again));
  assert(!(await itemId(c.access, jobb.listId, 'budsjett')), 'punktet er angret');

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

const retention = (u: string, s: number) =>
  sql`update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || ${sql.json({ trash_retention: s })} where id = ${u}`;

Deno.test('slettevern likt i alle verktøy: umiddelbar tømming, delte kategorier, idéer', opts, async () => {
  const { u, c, hjem } = await oppsett('slettevern');
  // Vanlige listepunkter i en delt liste: å stryke og rydde er selve bruken.
  const melk = await itemId(c.access, hjem.listId, 'melk');
  const del = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'delete', id: melk }] });
  assert(!del.isError && !del.status, 'punkt i delt liste uten bekreftelse: ' + json(del));
  // En kategori i en delt liste forsvinner for alle: bekreftelse.
  const cat = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'add_category', name: 'Frukt' }] });
  const catId = cat.changed[0].id;
  const dis = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'dissolve_category', id: catId }] });
  eq(dis.status, 'confirmation_required', 'delt kategori: ' + json(dis));
  const org = await tool(c.access, 'organize_content', { operations: [{ op: 'dissolve_category', id: catId }] });
  eq(org.status, 'confirmation_required', 'samme regel i organize_content: ' + json(org));
  // Søppelkassen tømmes umiddelbart: alle slettinger bekreftes, og ingenting skrives før ja.
  await retention(u, 0);
  await tool(c.access, 'manage_list_items', { list_id: hjem.listId, add: ['brød'] });
  const brod = await itemId(c.access, hjem.listId, 'brød');
  const d2 = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'delete', id: brod }] });
  eq(d2.status, 'confirmation_required', 'umiddelbar tømming: ' + json(d2));
  assert(json(d2.preview).includes('for godt'), 'forhåndsvisningen sier at det er for godt');
  await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'check', id: brod }] });
  const cl = await tool(c.access, 'update_list', { id: hjem.listId, name: 'Nytt navn', clear_done: true });
  eq(cl.status, 'confirmation_required', 'fjern avkryssede: ' + json(cl));
  eq((await tool(c.access, 'get_content', { id: hjem.listId })).name, 'Felles handleliste', 'navnet er ikke endret før ja');
  const idea = await tool(c.access, 'manage_ideas', { operations: [{ op: 'add', text: 'tur' }] });
  const ideaId = idea.results[0].id;
  eq((await tool(c.access, 'manage_ideas', { operations: [{ op: 'delete', id: ideaId }] })).status, 'confirmation_required', 'idé');
  const tf = await tool(c.access, 'manage_ideas', { operations: [{ op: 'transfer_to_list', id: ideaId, list_id: hjem.listId }] });
  eq(tf.status, 'confirmation_required', 'overføring uten keep sletter idéen: ' + json(tf));
  const ok = await tool(c.access, 'manage_ideas', { operations: [{ op: 'delete', id: ideaId }], confirm_token: (await tool(c.access, 'manage_ideas', { operations: [{ op: 'delete', id: ideaId }] })).confirm_token });
  assert(!ok.isError && !ok.status, 'slettet etter ja: ' + json(ok));
});

Deno.test('fristregelen gjelder flytting inn i kategorier og mellom lister, i alle verktøy', opts, async () => {
  const { c, hjem, jobb } = await oppsett('fristflytt');
  const add = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, add: [{ text: 'epler', due: '2027-03-10' }], operations: [{ op: 'add_category', name: 'Frukt' }] });
  assert(!add.isError, json(add));
  const id = add.added[0].id;
  const catId = add.changed[0].id;
  const sc = await tool(c.access, 'manage_schedule', { id: catId, due: '2027-03-01' });
  assert(!sc.isError, json(sc));
  const u1 = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'update', id, category: catId }] });
  eq(u1.error?.code, 'due_conflict', 'update med kategori: ' + json(u1));
  const u2 = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'move', id, category: catId }] });
  eq(u2.error?.code, 'due_conflict', 'move i samme liste: ' + json(u2));
  const u3 = await tool(c.access, 'organize_content', { operations: [{ op: 'move', id, to_id: catId }] });
  eq(u3.error?.code, 'due_conflict', 'organize_content: ' + json(u3));
  // En kategori med et punkt som har senere frist enn mållista.
  await tool(c.access, 'manage_schedule', { id: catId, due: null });
  const inn = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, add: [{ text: 'pærer', due: '2027-04-01', category: catId }] });
  assert(!inn.isError, json(inn));
  await tool(c.access, 'update_list', { id: jobb.listId, due: '2027-03-15' });
  const mc = await tool(c.access, 'organize_content', { operations: [{ op: 'move', id: catId, to_id: jobb.listId }] });
  eq(mc.error?.code, 'due_conflict', 'kategori med punkter til liste med tidligere frist: ' + json(mc));
  const mc2 = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'move', id: catId, to_list_id: jobb.listId }] });
  eq(mc2.error?.code, 'due_conflict', 'samme i manage_list_items: ' + json(mc2));
});

Deno.test('slettevern: et privat område med en delt mappe inni slettes ikke av en tilkobling uten «delt», og krever ja med', opts, async () => {
  const u = await user('deltinni');
  const full = await connect(u);
  const area = await tool(full.access, 'create_container', { type: 'area', name: 'Privat' });
  const folder = await tool(full.access, 'create_container', { type: 'folder', name: 'DeltMappe', parent_id: area.created.id });
  await tool(full.access, 'create_list', { name: 'Felles', folder_id: folder.created.id, items: ['x'] });
  const b = await user('deltinni-b');
  await sql`insert into public.memberships (user_id, group_id, role) values (${b}, ${folder.created.id}, 'member')`;
  const uten = await connect(u, ['read', 'create', 'edit', 'delete']);
  const r = await tool(uten.access, 'trash_content', { ids: [area.created.id] });
  eq(r.error?.code, 'outside_access', 'avvist uten «delt»: ' + json(r));
  assert(!json(r).includes('DeltMappe') && !json(r).includes(folder.created.id), 'nevner ikke det skjulte');
  assert(!(await tool(full.access, 'get_content', { id: area.created.id })).in_trash, 'området står');
  const p = await tool(full.access, 'trash_content', { ids: [area.created.id] });
  eq(p.status, 'confirmation_required', 'med «delt»: bekreftelse');
  assert(p.preview.reasons.some((x: string) => /delt/.test(x)), 'grunnen er delt innhold: ' + json(p.preview));
});

Deno.test('delvis angring utenfor avgrensningen: resten kan angres når avgrensningen tas bort', opts, async () => {
  const { u, c, hjem, jobb } = await oppsett('restvakt');
  const a = await connect(u);
  const melk = await itemId(c.access, hjem.listId, 'melk');
  const lo = await itemId(c.access, jobb.listId, 'lønnsoppgjør');
  const tr = await tool(a.access, 'trash_content', { ids: [melk, lo] });
  assert(!tr.isError && !tr.status, json(tr));
  await sql`update public.mcp_grants set scope = ${sql.json([{ type: 'universe', id: hjem.areaId }])} where id = ${a.grantId}`;
  const del = await tool(a.access, 'undo_agent_action', { activity_id: tr.activity_id, partial: true });
  assert(!del.isError && del.state === 'partly_undone' && del.undone === 1 && del.remaining === 1, json(del));
  assert(!json(del).includes(lo) && !json(del).includes('lønnsoppgjør'), 'ingen lekkasje: ' + json(del));
  await sql`update public.mcp_grants set scope = '[]'::jsonb where id = ${a.grantId}`;
  const rest = await tool(a.access, 'undo_agent_action', { activity_id: tr.activity_id });
  assert(!rest.isError && rest.state === 'undone' && rest.undone === 1, 'resten angres: ' + json(rest));
  assert(await itemId(c.access, jobb.listId, 'lønnsoppgjør'), 'lønnsoppgjør er tilbake');
  assert(await itemId(c.access, hjem.listId, 'melk'), 'melk er tilbake');
  const [act] = await sql`select undone_at from public.mcp_activity where id = ${tr.activity_id}`;
  assert(act.undone_at, 'nå helt angret');
});

Deno.test('tilgang sjekkes før bekreftelse: ingen forhåndsvisning eller ja-spørsmål uten fullmakten', opts, async () => {
  const { u, c, hjem, jobb } = await oppsett('forja');
  const a = await connect(u, ['read', 'create', 'edit', 'shared']);
  const add = await tool(a.access, 'manage_list_items', { list_id: jobb.listId, add: ['notat'] });
  assert(!add.isError, json(add));
  // Søppelkassen tømmes straks: sletting og angring ville krevd ja — uten «slette» er svaret mangel på fullmakt.
  await retention(u, 0);
  const melk = await itemId(c.access, hjem.listId, 'melk');
  const d = await tool(a.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'delete', id: melk }] });
  eq(d.error?.code, 'permission_missing', 'sletting: ' + json(d));
  const und = await tool(a.access, 'undo_agent_action', { activity_id: add.activity_id });
  eq(und.error?.code, 'permission_missing', 'angring: ' + json(und));
  // Med «slette» kommer spørsmålet.
  const p = await tool(c.access, 'manage_list_items', { list_id: hjem.listId, operations: [{ op: 'delete', id: melk }] });
  eq(p.status, 'confirmation_required', 'med fullmakt: ' + json(p));
});

Deno.test('bekreftelsen er bundet til hele kallet, også punktene som legges til', opts, async () => {
  const { c, hjem, jobb } = await oppsett('bundet');
  const id = await itemId(c.access, jobb.listId, 'lønnsoppgjør');
  const args = { list_id: jobb.listId, add: ['kaffe'], operations: [{ op: 'move', id, to_list_id: hjem.listId }] };
  const p = await tool(c.access, 'manage_list_items', args);
  eq(p.status, 'confirmation_required', json(p));
  const annet = await tool(c.access, 'manage_list_items', { ...args, add: ['noe helt annet'], confirm_token: p.confirm_token });
  assert(annet.isError || annet.status === 'confirmation_required', 'ja-et gjelder ikke et annet kall: ' + json(annet));
  eq(await itemId(c.access, jobb.listId, 'noe helt annet'), undefined, 'ingenting lagt til');
  eq(await itemId(c.access, jobb.listId, 'lønnsoppgjør'), id, 'ingenting flyttet');
});

Deno.test('gjentatt svar (request_id) viser bare det tilkoblingen ser nå', opts, async () => {
  const { u, c, hjem, jobb } = await oppsett('replay');
  const a = await connect(u);
  const args = { list_id: jobb.listId, add: ['hemmelig punkt'], request_id: crypto.randomUUID() };
  const f = await tool(a.access, 'manage_list_items', args);
  assert(!f.isError, json(f));
  const nyId = await itemId(c.access, jobb.listId, 'hemmelig punkt');
  assert(json(f).includes(nyId), 'første svar har id-en');
  await sql`update public.mcp_grants set scope = ${sql.json([{ type: 'universe', id: hjem.areaId }])} where id = ${a.grantId}`;
  const g = await tool(a.access, 'manage_list_items', args);
  eq(g.deduplicated, true, 'gjentatt: ' + json(g));
  assert(!json(g).includes(nyId) && !json(g).includes(jobb.listId) && !json(g).includes('hemmelig'), 'ingen id-er utenfor: ' + json(g));
});

Deno.test('oppløsning av et kapittel sletter det for godt og krever ja', opts, async () => {
  const u = await user('kapittel');
  const c = await connect(u);
  const bok = await tool(c.access, 'create_container', { type: 'cookbook', name: 'Middag' });
  const kap = await tool(c.access, 'create_container', { type: 'chapter', name: 'Supper', parent_id: bok.created.id });
  assert(!bok.isError && !kap.isError, json([bok, kap]));
  const r = await tool(c.access, 'create_recipe', { title: 'Løksuppe', ingredients: ['3 løk'], steps: ['Kok'], chapter_id: kap.created.id });
  assert(!r.isError, json(r));
  const args = { operations: [{ op: 'dissolve_category', id: kap.created.id }] };
  const p = await tool(c.access, 'organize_content', args);
  eq(p.status, 'confirmation_required', 'krever ja: ' + json(p));
  assert(!(await tool(c.access, 'get_content', { id: kap.created.id })).isError, 'kapittelet står før ja');
  const ok = await tool(c.access, 'organize_content', { ...args, confirm_token: p.confirm_token });
  assert(!ok.isError && !ok.status, json(ok));
  assert(!(await tool(c.access, 'get_content', { id: r.created.id })).isError, 'oppskriften står');
});

Deno.test('angring som får noe delt til å forsvinne for andre, krever ja', opts, async () => {
  const { u, hjem } = await oppsett('deltangre');
  const a = await connect(u);
  const folder = (await sql`select id from public.groups where universe_id = ${hjem.areaId} limit 1`)[0].id;
  const l = await tool(a.access, 'create_list', { name: 'Ny felles', folder_id: folder, items: ['egg'] });
  assert(!l.isError, json(l));
  const und = await tool(a.access, 'undo_agent_action', { activity_id: l.activity_id });
  eq(und.status, 'confirmation_required', 'angringen spør først: ' + json(und));
  assert(und.preview.reasons.some((x: string) => /delt med andre/.test(x)), 'grunnen er delt innhold: ' + json(und.preview));
  assert(!(await tool(a.access, 'get_content', { id: l.created.id })).in_trash, 'lista står til brukeren sier ja');
  const [act] = await sql`select undone_at from public.mcp_activity where id = ${l.activity_id}`;
  eq(act.undone_at, null, 'ikke registrert som angret');
});

Deno.test('avgrensningen og standardplasseringene nevner ikke det tilkoblingen ikke ser', opts, async () => {
  const { u, c, hjem, jobb } = await oppsett('refs');
  // Avgrenset til det delte området, men uten «delt»: roten er like utilgjengelig som en slettet.
  const a = await connect(u, ['read', 'create', 'edit', 'delete'], [{ type: 'universe', id: hjem.areaId }]);
  const o = await tool(a.access, 'get_overview', {});
  assert(!o.isError, json(o));
  eq(o.connection.restricted_to, [{ type: 'universe', unavailable: true }], 'bare «utilgjengelig»: ' + json(o.connection));
  assert(!json(o).includes(hjem.areaId) && !json(o).includes('Hjem'), 'verken navn eller id: ' + json(o));
  // Med «delt» vises roten.
  const b = await connect(u, ['read', 'shared'], [{ type: 'universe', id: hjem.areaId }]);
  const ob = await tool(b.access, 'get_overview', {});
  eq(ob.connection.restricted_to, [{ id: hjem.areaId, type: 'area', name: 'Hjem', shared: true }], 'synlig rot: ' + json(ob.connection));
  // Standard handleliste utenfor avgrensningen: «utilgjengelig», uten navn eller id — før og etter.
  const s = await tool(c.access, 'update_preferences', { shopping_list: jobb.listId });
  assert(!s.isError, json(s));
  const d = await connect(u, ['read', 'create', 'edit', 'delete', 'shared'], [{ type: 'universe', id: hjem.areaId }]);
  const p = await tool(d.access, 'update_preferences', { todo_list: hjem.listId });
  assert(!p.isError, json(p));
  eq(p.before.shopping_list?.unavailable, true, 'før: ' + json(p.before));
  eq(p.after.shopping_list?.unavailable, true, 'etter: ' + json(p.after));
  eq(p.after.todo_list?.id, hjem.listId, 'det tilkoblingen ser, vises');
  assert(!json(p).includes(jobb.listId) && !json(p).includes('Hemmelig'), 'ingen lekkasje: ' + json(p));
  const ov = await tool(d.access, 'get_overview', {});
  assert(!json(ov).includes(jobb.listId) && !json(ov).includes('Hemmelig'), 'heller ikke i oversikten: ' + json(ov));
});

Deno.test('rydd', opts, async () => { await closeDb(); await sql.end(); });
