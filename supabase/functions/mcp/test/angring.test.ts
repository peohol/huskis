// Angring overskriver aldri senere arbeid, og «angre den siste» betyr den
// faktisk siste handlingen. Gjentatte kall uten request_id slås bare sammen
// når de er nøyaktig det forrige kallet (docs/mcp.md, «Angring»).
import { appOpen, appPush, asUser, assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb, tx } from '../lib/db.ts';
import { undoActivity } from '../lib/activity.ts';
import { b64url } from '../lib/util.ts';
import { Yjs } from '../lib/shared.ts';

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

/** Angring fra appens Aktivitet-visning (samme vei som /mcp/api/undo). */
const appUndo = (u: string, id: string, partial = false) =>
  tx((t) => undoActivity(t, u, id, { partial, allowPurge: false }))
    .catch((e: any) => ({ error: { code: e.code, details: e.details ?? null } }));
const status = async (id: string) => (await sql`
  select a.undone_at, (select count(*)::int from public.mcp_activity x where x.undo_of = a.id) as n
    from public.mcp_activity a where a.id = ${id}`)[0];

Deno.test('delvis angring: resten står igjen og kan angres, og det som er angret, kjøres ikke på nytt', opts, async () => {
  const { u, c, folderId } = await oppsett('rest');
  const l = await tool(c.access, 'create_list', { name: 'Uke', folder_id: folderId, items: ['melk', 'brød'] });
  const melk = (await tool(c.access, 'get_content', { id: l.created.id })).items.find((i: any) => i.text === 'melk').id;
  const annen = await connect(u, undefined, undefined, 'Annen');
  await tool(annen.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'update', id: melk, text: 'lettmelk' }] });
  // Uten partial: ingenting angres, ingenting registreres.
  const hel = await tool(c.access, 'undo_agent_action', { activity_id: l.activity_id });
  eq(hel.error?.code, 'undo_conflict', 'hel angring stopper: ' + json(hel));
  eq(await status(l.activity_id), { undone_at: null, n: 0 }, 'ikke registrert som angret');
  // Delvis: brød angres, resten står igjen som angrebart.
  const del = await tool(c.access, 'undo_agent_action', { activity_id: l.activity_id, partial: true });
  assert(!del.isError && del.state === 'partly_undone' && del.undone >= 1 && del.remaining >= 1, json(del));
  eq(await status(l.activity_id), { undone_at: null, n: 1 }, 'delvis angret: originalen kan angres videre');
  const liste = await asUser(u, (t) => t`select public.mcp_activity_list(50) as r`);
  const rad = liste[0].r.find((x: any) => x.id === l.activity_id);
  eq([rad.undoable, rad.undo_state], [true, 'partly_undone'], 'appen ser «delvis angret» og kan angre resten');
  // Et nytt forsøk der ingenting mer kan angres: feil, ingen ny registrering, brød kommer ikke tilbake.
  const igjen = await tool(c.access, 'undo_agent_action', { activity_id: l.activity_id, partial: true });
  eq([igjen.error?.code, igjen.error?.details?.nothing_undone], ['undo_conflict', true], 'ingenting ble angret: ' + json(igjen));
  eq((await status(l.activity_id)).n, 1, 'fortsatt bare én angring registrert');
  eq((await tool(c.access, 'get_content', { id: l.created.id })).items.map((i: any) => i.text), ['lettmelk'], 'brød er fortsatt angret');
});

Deno.test('gjentakelse etter angring: et nytt bevisst kall utføres, men samme request_id gjør aldri noe to ganger', opts, async () => {
  const { u, c, folderId } = await oppsett('igjen');
  const l = await tool(c.access, 'create_list', { name: 'L', folder_id: folderId, items: ['ost'] });
  const id = (await tool(c.access, 'get_content', { id: l.created.id })).items[0].id;
  const done = async () => (await tool(c.access, 'get_content', { id: l.created.id, include_done: true })).items[0].done === true;
  const kryss = (extra = {}) => tool(c.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'check', id }], ...extra });
  // Kryss av → angre i appen → kryss av igjen innen et minutt: et nytt kall, ikke slått sammen.
  const a = await kryss();
  const ua = await appUndo(u, a.activity_id);
  assert(!(ua as any).error && (ua as any).state === 'undone', 'angret i appen: ' + json(ua));
  eq(await done(), false, 'ikke avkrysset etter angring');
  const b = await kryss();
  assert(!b.isError && !b.deduplicated && b.activity_id !== a.activity_id, 'ny handling: ' + json(b));
  eq(await done(), true, 'avkrysset igjen');
  // Samme gjennom MCP-angring.
  const ub = await tool(c.access, 'undo_agent_action', { activity_id: b.activity_id });
  assert(!ub.isError, json(ub));
  const d = await kryss();
  assert(!d.deduplicated && d.activity_id !== b.activity_id, 'ny handling etter MCP-angring: ' + json(d));
  // Med request_id: gjentakelsen gjør ALDRI noe på nytt, men sier at handlingen er angret.
  const rid = crypto.randomUUID();
  const e = await tool(c.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'uncheck', id }], request_id: rid });
  assert(!e.isError && !e.deduplicated, json(e));
  await tool(c.access, 'undo_agent_action', { activity_id: e.activity_id });
  eq(await done(), true, 'avkryssingen er tilbake');
  const f = await tool(c.access, 'manage_list_items', { list_id: l.created.id, operations: [{ op: 'uncheck', id }], request_id: rid });
  eq([f.deduplicated, f.activity_id, f.undo_state], [true, e.activity_id, 'undone'], 'svaret fra første gang, merket som angret: ' + json(f));
  eq(await done(), true, 'ingen ny endring');
});

Deno.test('samtidige angringer av samme handling fra app og MCP: én lykkes, ingenting dobbelt', opts, async () => {
  const { u, c, folderId } = await oppsett('samtidig');
  const l = await tool(c.access, 'create_list', { name: 'To ganger', folder_id: folderId, items: ['a', 'b'] });
  const [x, y] = await Promise.all([
    tool(c.access, 'undo_agent_action', { activity_id: l.activity_id }),
    appUndo(u, l.activity_id),
  ]);
  const ok = [x, y].filter((r: any) => !r.isError && !r.error);
  eq(ok.length, 1, 'nøyaktig én lyktes: ' + json([x, y]));
  const st = await status(l.activity_id);
  assert(st.undone_at && st.n === 1, 'én angring registrert: ' + json(st));
  eq((await tool(c.access, 'get_content', { id: l.created.id })).in_trash, true, 'lista er angret');
});

Deno.test('angring og tømming av søppelkassen samtidig: ingen vranglås', opts, async () => {
  const { c, folderId } = await oppsett('vrang');
  const l = await tool(c.access, 'create_list', { name: 'V', folder_id: folderId, items: ['x'] });
  const x = (await tool(c.access, 'get_content', { id: l.created.id })).items[0].id;
  const tr = await tool(c.access, 'trash_content', { ids: [x] });
  assert(!tr.isError, json(tr));
  const vranglåser = async () => (await sql`select deadlocks::int as n from pg_stat_database where datname = current_database()`)[0].n;
  const før = await vranglåser();
  // Tømmingen låser punktet (slik purge_expired_trash gjør) mens angringen starter …
  let und: any;
  await sql.begin(async (t: any) => {
    await t`select 1 from public.items where id = ${x} for update`;
    const p = tool(c.access, 'undo_agent_action', { activity_id: tr.activity_id });
    und = p;
    for (let i = 0; i < 100; i++) {
      const v = await sql`select count(*)::int as n from pg_locks where not granted`;
      if (v[0].n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // … og sletter det for godt; gravsteinen rydder angredataene i samme transaksjon.
    await t`delete from public.items where id = ${x}`;
  });
  const r = await und;
  assert(r.isError, 'angringen avvises: ' + json(r));
  await new Promise((r) => setTimeout(r, 600));   // statistikken oppdateres litt etter
  eq(await vranglåser() - før, 0, 'ingen vranglås (gammel rekkefølge: aktivitetsraden låst før innholdet)');
  eq((await sql`select count(*)::int as n from public.items where id = ${x}`)[0].n, 0, 'slettet for godt');
});

Deno.test('delvis angring: noe slettet for godt mens angringen venter, gir «prøv igjen» — angredata om det slettede kommer ikke tilbake', opts, async () => {
  const { c, folderId } = await oppsett('travel');
  const l = await tool(c.access, 'create_list', { name: 'T', folder_id: folderId, items: ['x', 'y'] });
  const items = (await tool(c.access, 'get_content', { id: l.created.id })).items;
  const [x, y] = ['x', 'y'].map((t) => items.find((i: any) => i.text === t).id);
  const e = await tool(c.access, 'manage_list_items', { list_id: l.created.id,
    operations: [{ op: 'update', id: x, text: 'x2' }, { op: 'update', id: y, text: 'y2' }] });
  assert(!e.isError, json(e));
  // En annen transaksjon (som tømmingen av søppelkassen) holder y mens den delvise angringen starter …
  let und: any;
  await sql.begin(async (t: any) => {
    await t`select 1 from public.items where id = ${y} for update`;
    und = tool(c.access, 'undo_agent_action', { activity_id: e.activity_id, partial: true });
    for (let i = 0; i < 100; i++) {
      const v = await sql`select count(*)::int as n from pg_locks where not granted`;
      if (v[0].n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    // … og sletter y for godt; gravsteinen rydder angredataene om y.
    await t`delete from public.items where id = ${y}`;
  });
  const r = await und;
  eq(r.error?.code, 'busy', 'angringen gjelder ikke lenger: ' + json(r));
  const [act] = await sql`select undo, undone_at from public.mcp_activity where id = ${e.activity_id}`;
  eq(act.undone_at, null, 'ikke registrert som angret');
  assert(!json(act.undo).includes(y), 'angredata om det slettede punktet er borte: ' + json(act.undo));
  eq((await sql`select count(*)::int as n from public.mcp_activity where undo_of = ${e.activity_id}`)[0].n, 0, 'ingen angring registrert');
  eq((await tool(c.access, 'get_content', { id: l.created.id })).items.map((i: any) => i.text), ['x2'], 'x er urørt');
});

Deno.test('notat laget av agenten: angring stopper når appen har skrevet i det — også før projeksjonen er oppdatert', opts, async () => {
  const { u, c, shelfId } = await oppsett('nyttnotat');
  const n = await tool(c.access, 'create_note', { title: 'Ny', content: 'Agentens tekst.', shelf_id: shelfId });
  const app = await appOpen(u, n.created.id);
  app.ydoc.getArray('blocks').get(0).get('x').insert(0, 'Brukerens. ');
  await appPush(u, n.created.id, app, false);
  const und = await tool(c.access, 'undo_agent_action', { activity_id: n.activity_id });
  eq(und.error?.code, 'undo_conflict', 'stopper: ' + json(und));
  eq(und.error?.details?.conflicts?.[0]?.reason, 'changed_since', 'grunnen er senere skriving');
  assert(!(await tool(c.access, 'get_content', { id: n.created.id })).in_trash, 'notatet står');
});

Deno.test('notat: angring etter at appen har komprimert loggen virker når ingen har skrevet siden', opts, async () => {
  const { u, c, shelfId } = await oppsett('kompakt');
  const n = await tool(c.access, 'create_note', { title: 'K', content: 'Første.', shelf_id: shelfId });
  const ed = await tool(c.access, 'edit_note', { id: n.created.id, mode: 'append', content: 'Andre.' });
  assert(!ed.isError, json(ed));
  // Appen slår loggen sammen til ett øyeblikksbilde (note_crdt_compact) uten å endre innholdet.
  const app = await appOpen(u, n.created.id);
  const ids = (await sql`select id from public.note_updates where note_id = ${n.created.id}`).map((r: any) => r.id);
  await asUser(u, (t) => t`select public.note_crdt_compact(${n.created.id}::uuid, ${crypto.randomUUID()}::uuid,
                                                            ${b64url(Yjs.encodeStateAsUpdate(app.ydoc))}, ${ids}::uuid[])`);
  const und = await tool(c.access, 'undo_agent_action', { activity_id: ed.activity_id });
  assert(!und.isError, 'angres: ' + json(und));
  eq((await tool(c.access, 'get_content', { id: n.created.id })).content, 'Første.', 'tilbake');
});

Deno.test('angre en gjenoppretting: en endring med gammel klienttid (feil klokke, sent synket) er likevel senere arbeid', opts, async () => {
  const { u, c, folderId } = await oppsett('klokke');
  const l = await tool(c.access, 'create_list', { name: 'Klokke', folder_id: folderId, items: ['a'] });
  const a = (await tool(c.access, 'get_content', { id: l.created.id })).items[0];
  const [{ ts: t0 }] = await sql`select ts from public.items where id = ${a.id}`;
  await tool(c.access, 'trash_content', { ids: [l.created.id] });
  await new Promise((r) => setTimeout(r, 50));
  const r = await tool(c.access, 'restore_content', { ids: [l.created.id] });
  assert(!r.isError, json(r));
  // En enhet med klokka bak skriver punktet etter gjenopprettingen, med et stempel fra FØR den.
  await asUser(u, (t) => t`update public.items set text = 'endret på mobilen', ts = ${Number(t0) + 1}, org = 'd-old' where id = ${a.id}`);
  eq((await tool(c.access, 'get_content', { id: l.created.id })).items[0].text, 'endret på mobilen', 'endringen er lagret');
  const und = await tool(c.access, 'undo_agent_action', { activity_id: r.activity_id });
  eq(und.error?.code, 'undo_conflict', 'stopper: ' + json(und));
  assert(!(await tool(c.access, 'get_content', { id: l.created.id })).in_trash, 'lista står');
  // Bare plasseringen endret (pos_ts), uten at updated_at er rørt: også senere arbeid.
  const m = await tool(c.access, 'create_list', { name: 'Flytt', folder_id: folderId, items: ['b'] });
  const b = (await tool(c.access, 'get_content', { id: m.created.id })).items[0].id;
  await sql.begin(async (t: any) => {
    await t.unsafe(`set local session_replication_role = replica`);
    await t`update public.items set pos = 99, pos_ts = ${Date.now() + 1000}, pos_org = 'd-app' where id = ${b}`;
  });
  const und2 = await tool(c.access, 'undo_agent_action', { activity_id: m.activity_id });
  eq(und2.error?.code, 'undo_conflict', 'plassering er senere arbeid: ' + json(und2));
  assert(!(await tool(c.access, 'get_content', { id: m.created.id })).in_trash, 'lista står');
});

Deno.test('angre en gjenoppretting: bare en flytting (pos_ts), og bare bildet av hva som lå der, er hver for seg nok til å stoppe', opts, async () => {
  const { u, c, folderId } = await oppsett('bildet');
  // Det som skjer i basen uten at serverens egne tidspunkter røres.
  const stille = (fn: (t: any) => Promise<unknown>) => sql.begin(async (t: any) => {
    await t.unsafe('set local session_replication_role = replica');
    await fn(t);
  });
  for (const hva of ['flyttet', 'nytt']) {
    const l = await tool(c.access, 'create_list', { name: hva, folder_id: folderId, items: ['a'] });
    const a = (await tool(c.access, 'get_content', { id: l.created.id })).items[0].id;
    await tool(c.access, 'trash_content', { ids: [l.created.id] });
    const r = await tool(c.access, 'restore_content', { ids: [l.created.id] });
    assert(!r.isError, json(r));
    await stille((t) => hva === 'flyttet'
      ? t`update public.items set pos = 9, pos_ts = ${Date.now() + 1000}, pos_org = 'd-app' where id = ${a}`
      : t`insert into public.items (id, owner_id, card_id, text, ts, org, pos_ts, pos_org, created_at, updated_at)
          values (gen_random_uuid(), ${u}, ${l.created.id}, 'sent synket', 1, 'd-old', 1, 'd-old', '2020-01-01', '2020-01-01')`);
    const und = await tool(c.access, 'undo_agent_action', { activity_id: r.activity_id });
    eq(und.error?.code, 'undo_conflict', hva + ': ' + json(und));
    assert(!(await tool(c.access, 'get_content', { id: l.created.id })).in_trash, hva + ': lista står');
  }
});

Deno.test({ name: 'rydd', ...opts, fn: async () => { await sql.end(); await closeDb(); } });
