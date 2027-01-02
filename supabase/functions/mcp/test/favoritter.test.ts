// Favoritter gjennom MCP (get_favorites, manage_favorites): fullmakten, typene,
// ønsket tilstand, rekkefølgen, avgrensningen, tapt tilgang og angring.
import { asUser, assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';
import { place } from '../lib/tools/favorites.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };
const ALLE = ['read', 'create', 'edit', 'delete', 'shared', 'favorites'];
const json = (x: unknown) => JSON.stringify(x);

async function oppsett(navn: string) {
  const u = await user(navn);
  const c = await connect(u, ALLE);
  const lag = async (type: string, name: string, parent_id?: string) =>
    (await tool(c.access, 'create_container', { type, name, ...(parent_id ? { parent_id } : {}) })).created.id;
  const area = await lag('area', 'Hjem');
  const folder = await lag('folder', 'Avtaler', area);
  const liste = async (name: string, folder_id = folder) => (await tool(c.access, 'create_list', { name, folder_id, items: ['ting'] })).created.id;
  return { u, c, area, folder, lag, liste };
}
const endre = (access: string, ...operations: Record<string, unknown>[]) =>
  tool(access, 'manage_favorites', { operations, request_id: crypto.randomUUID() });
const navn = async (access: string) => (await tool(access, 'get_favorites', {})).favorites.map((f: any) => f.name).join(',');
/** Hele rekken slik brukeren har den, uansett avgrensning. */
const alle = async (u: string) => (await sql`select id from public.favorites where user_id = ${u} and active order by pos, id`)
  .map((r: any) => r.id.split(':')[1]);

/**
 * Noe skjer midt i et kall: `liste` holdes låst til kallet står og venter på
 * den, så kjøres `imens` i en egen tilkobling, og låsen slippes. Returnerer
 * `imens` en funksjon, kjøres den etterpå, mens kallet fortsetter.
 */
async function underveis(liste: string, kjør: () => Promise<any>, imens: (t: any) => Promise<void | ((kall: Promise<any>) => Promise<void>)>) {
  const holder = await sql.reserve(), annen = await sql.reserve();
  try {
    await holder`begin`;
    await holder`select 1 from public.cards where id = ${liste} for update`;
    const kall = kjør();
    for (let i = 0; ; i++) {
      if ((await holder`select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`)[0].n) break;
      if (i > 60) throw new Error('FEIL: kallet ventet ikke på listen');
      await new Promise((r) => setTimeout(r, 50));
    }
    const etter = await imens(annen);
    await holder`commit`;
    if (etter) await etter(kall);
    return await kall;
  } finally {
    await holder`rollback`; await annen`rollback`;
    holder.release(); annen.release();
  }
}

Deno.test('favoritter: krever den egne fullmakten, også for å lese og angre', opts, async () => {
  const { u, c, area } = await oppsett('fav-fullmakt');
  const uten = await connect(u, ['read', 'create', 'edit', 'delete', 'shared', 'reminders']);
  for (const [t, a] of [['get_favorites', {}], ['get_favorites', { target_ids: [area] }], ['manage_favorites', { operations: [{ op: 'add', target_id: area }] }]] as const) {
    eq((await tool(uten.access, t, a)).error?.code, 'permission_missing', t);
  }
  eq((await alle(u)).length, 0, 'ingenting skrevet');
  const r = await endre(c.access, { op: 'add', target_id: area });
  assert(!r.isError && r.activity_id, json(r));
  // Fullmakten tas bort: tilkoblingen kan ikke lenger angre favoritten.
  await sql`update public.mcp_grants set perms = array['read','edit'] where id = (select grant_id from public.mcp_activity where id = ${r.activity_id})`;
  eq((await tool(c.access, 'undo_agent_action', { activity_id: r.activity_id })).error?.code, 'permission_missing', 'angring');
  eq((await alle(u)).length, 1, 'står fortsatt');
  // … og bare favorittfullmakten holder for å angre en ren favorittendring.
  await sql`update public.mcp_grants set perms = array['read','favorites'] where id = (select grant_id from public.mcp_activity where id = ${r.activity_id})`;
  const a = await tool(c.access, 'undo_agent_action', { activity_id: r.activity_id });
  eq(a.undone, 1, json(a));
  eq((await alle(u)).length, 0, 'angret');
});

Deno.test('favoritter: de ni typene kan merkes, resten ikke — og objektet endres ikke', opts, async () => {
  const { u, c, area, folder, lag, liste } = await oppsett('fav-typer');
  const list = await liste('Liste');
  const shelf = await lag('shelf', 'Hylle'), book = await lag('notebook', 'Bok', shelf);
  const cook = await lag('cookbook', 'Kokebok'), chap = await lag('chapter', 'Kapittel', cook);
  const [n] = await sql`insert into public.notes (id, owner_id, project_id, folder_id, kind, title, body, ts, org) values (gen_random_uuid(), ${u}, ${shelf}, ${book}, 'note', 'Notatet', '{"v":1,"blocks":[]}'::jsonb, 1, 'x') returning id`;
  const [r] = await sql`insert into public.notes (id, owner_id, project_id, folder_id, kind, title, body, recipe, ts, org) values (gen_random_uuid(), ${u}, ${cook}, ${chap}, 'recipe', 'Suppe', '{"v":1,"blocks":[]}'::jsonb, '{"v":1}'::jsonb, 1, 'x') returning id`;
  const før = await sql`select ts, org, pos_ts, updated_at from public.cards where id = ${list}`;
  const ids = [area, folder, list, shelf, book, n.id, cook, chap, r.id];
  const ok = await endre(c.access, ...ids.map((target_id) => ({ op: 'add', target_id })));
  assert(!ok.isError, json(ok));
  eq(json(await alle(u)), json(ids), 'alle ni, i rekkefølgen de ble lagt til');
  const les = await tool(c.access, 'get_favorites', {});
  eq(json(les.favorites.map((f: any) => f.type)), json(['area', 'folder', 'list', 'shelf', 'notebook', 'note', 'cookbook', 'chapter', 'recipe']), 'typene');
  eq(json(les.favorites.map((f: any) => f.position)), json([0, 1, 2, 3, 4, 5, 6, 7, 8]), 'plassene');
  eq(json(await sql`select ts, org, pos_ts, updated_at from public.cards where id = ${list}`), json(før), 'lista er urørt');

  const kat = await lag('folder_category', 'Mappekategori', area);
  const punkt = (await tool(c.access, 'get_content', { id: list })).items[0].id;
  const ide = (await tool(c.access, 'manage_ideas', { operations: [{ op: 'add', text: 'idé' }] }));
  const [{ id: ideId }] = await sql`select id from public.ideas where owner_id = ${u} limit 1`;
  assert(!ide.isError, json(ide));
  for (const [hva, id] of [['mappekategori', kat], ['listepunkt', punkt], ['idé', ideId]]) {
    eq((await endre(c.access, { op: 'add', target_id: id })).error?.code, 'wrong_type', hva);
    eq((await tool(c.access, 'get_favorites', { target_ids: [id] })).error?.code, 'wrong_type', hva + ' (lesing)');
  }
  eq((await alle(u)).length, 9, 'ingen av dem ble skrevet');
});

Deno.test('favoritter: ønsket tilstand, plassering og avviste kall', opts, async () => {
  const { u, c, liste } = await oppsett('fav-rekke');
  const [a, b, d, e] = [await liste('A'), await liste('B'), await liste('D'), await liste('E')];
  await endre(c.access, ...[a, b, d].map((target_id) => ({ op: 'add', target_id })));
  const igjen = await endre(c.access, { op: 'add', target_id: a }, { op: 'remove', target_id: e });
  eq(json(igjen.results.map((r: any) => [r.changed, r.favorite])), json([[false, true], [false, false]]), 'ingen endring');
  eq(igjen.activity_id, undefined, 'og ingen aktivitetsrad');
  eq(await navn(c.access), 'A,B,D', 'uendret rekkefølge, ingen dublett');

  await endre(c.access, { op: 'move', target_id: d, position: 'start' });
  eq(await navn(c.access), 'D,A,B', 'først');
  await endre(c.access, { op: 'move', target_id: d, position: { after: a } });
  eq(await navn(c.access), 'A,D,B', 'etter A');
  await endre(c.access, { op: 'add', target_id: e, position: 1 }, { op: 'move', target_id: a, position: 'end' });
  eq(await navn(c.access), 'E,D,B,A', 'flere i ett kall');
  const sp = await tool(c.access, 'get_favorites', { target_ids: [b, a] });
  eq(json(sp.results.map((r: any) => [r.favorite, r.position])), json([[true, 2], [true, 3]]), 'spørsmål om bestemte objekter');

  // Avvist: hele kallet, også det som sto foran.
  const feil = await endre(c.access, { op: 'remove', target_id: e }, { op: 'move', target_id: crypto.randomUUID(), position: 0 });
  eq(feil.error?.code, 'not_found', json(feil));
  await endre(c.access, { op: 'remove', target_id: b });
  eq((await endre(c.access, { op: 'move', target_id: b, position: 0 })).error?.code, 'not_favorite', 'flytte noe som ikke er favoritt');
  eq((await endre(c.access, { op: 'move', target_id: a, position: { after: b } })).error?.code, 'not_found', 'ved noe som ikke er favoritt');
  eq(await navn(c.access), 'E,D,A', 'uendret av de avviste');
  eq((await alle(u)).length, 3, 'tre igjen');
});

Deno.test('favoritter: søppelkasse og arkiv skjuler, og plassen beholdes', opts, async () => {
  const { u, c, area, liste, lag } = await oppsett('fav-skjult');
  const folder2 = await lag('folder', 'Annen', area);
  const [a, b, d] = [await liste('A'), await liste('B', folder2), await liste('D')];
  await endre(c.access, ...[a, b, d].map((target_id) => ({ op: 'add', target_id })));
  await sql`update public.groups set trashed = true, ts = ts + 1 where id = ${folder2}`;
  eq(await navn(c.access), 'A,D', 'forelderen i søppelkassen skjuler');
  const s = (await tool(c.access, 'get_favorites', { target_ids: [b] })).results[0];
  eq(json([s.favorite, s.hidden, s.position]), json([true, 'in_trash', undefined]), 'fortsatt favoritt, skjult');
  eq((await endre(c.access, { op: 'add', target_id: b })).error?.code, 'in_trash', 'kan ikke legge til noe i søppelkassen');
  await endre(c.access, { op: 'move', target_id: d, position: 0 });
  await sql`update public.groups set trashed = false, ts = ts + 1 where id = ${folder2}`;
  eq(await navn(c.access), 'D,A,B', 'gjenopprettet på plass');

  const shelf = await lag('shelf', 'Hylle'), book = await lag('notebook', 'Bok', shelf);
  await endre(c.access, { op: 'add', target_id: book });
  await sql`update public.note_projects set archived = true, ts = ts + 1 where id = ${shelf}`;
  eq(await navn(c.access), 'D,A,B', 'arkivert forelder skjuler');
  eq((await tool(c.access, 'get_favorites', { target_ids: [book] })).results[0].hidden, 'archived', 'sies når man spør');
  eq((await alle(u)).length, 4, 'raden består');
});

Deno.test('favoritter: avgrensningen — ingenting utenfor synes, og rekkefølgen der endres ikke', opts, async () => {
  const { u, c, area, liste, lag } = await oppsett('fav-avgrensning');
  const jobb = await lag('area', 'Hemmelig jobb'), jm = await lag('folder', 'Hemmelig mappe', jobb);
  const [a, x, b, y, d] = [await liste('A'), await liste('Hemmelig X', jm), await liste('B'), await liste('Hemmelig Y', jm), await liste('D')];
  await endre(c.access, ...[x, a, y, b, d].map((target_id) => ({ op: 'add', target_id })));
  const smal = await connect(u, ALLE, [{ type: 'universe', id: area }]);
  const les = await tool(smal.access, 'get_favorites', {});
  eq(json(les.favorites.map((f: any) => [f.position, f.name])), json([[0, 'A'], [1, 'B'], [2, 'D']]), 'bare egne, nummerert uten hull');
  assert(!/Hemmelig|hidden|total|count/.test(json(les)), 'verken navn eller antall lekker: ' + json(les));
  // Det samme svaret på noe utenfor som på noe som ikke finnes.
  const ute = await tool(smal.access, 'get_favorites', { target_ids: [x] });
  const ukjent = await tool(smal.access, 'get_favorites', { target_ids: [crypto.randomUUID()] });
  eq(json(ute), json(ukjent), 'utenfor = ukjent');
  for (const op of [{ op: 'add', target_id: x }, { op: 'remove', target_id: x }, { op: 'move', target_id: x, position: 0 }, { op: 'move', target_id: a, position: { after: x } }]) {
    eq((await endre(smal.access, op)).error?.code, 'not_found', json(op));
  }

  const andre = async () => (await alle(u)).filter((i: string) => i === x || i === y).join();
  // Tallet er plassen blant dem tilkoblingen SER, ikke i hele rekken.
  for (const [position, ventet] of [['end', 'A,B,D'], ['start', 'D,A,B'], [1, 'A,D,B'], [2, 'A,B,D'], [0, 'D,A,B'], [{ before: a }, 'D,A,B'], [{ after: b }, 'A,B,D']] as const) {
    const r = await endre(smal.access, { op: 'move', target_id: d, position });
    assert(!r.isError && !json(r).includes('Hemmelig'), json(r));
    eq(await navn(smal.access), ventet, 'plassen etter ' + json(position));
    eq(await andre(), [x, y].join(), 'de skjultes innbyrdes rekkefølge etter ' + json(position));
  }
  // Like posisjoner: hele rekken telles opp på nytt, de skjulte i samme orden,
  // og verken svaret eller angringen forteller at det skjedde.
  await sql`update public.favorites set pos = 7, pos_ts = pos_ts + 1 where user_id = ${u}`;
  const lik = await alle(u);
  // Den siste av A og B har alltid en nabo foran seg med samme tall: ingen plass imellom.
  const mål = lik.filter((i: string) => i === a || i === b).at(-1);
  const flytt = await endre(smal.access, { op: 'move', target_id: d, position: { before: mål } });
  assert(!flytt.isError, json(flytt));
  eq(json((await alle(u)).filter((i: string) => i !== d)), json(lik.filter((i: string) => i !== d)), 'alle andre i samme orden');
  const [{ n: omnummerert }] = await sql`select count(*)::int as n from public.favorites where user_id = ${u} and card_id <> ${d} and pos <> 7`;
  assert(omnummerert > 0, 'rekken ble telt opp på nytt');
  const [logg] = await sql`select objects from public.mcp_activity where id = ${flytt.activity_id}`;
  eq(json(logg.objects.map((o: any) => o.id)), json([d]), 'loggen nevner bare det som ble bedt om');
  const ang = await tool(smal.access, 'undo_agent_action', { activity_id: flytt.activity_id });
  eq(json([ang.undone, ang.remaining, ang.conflicts]), json([1, 0, []]), 'svaret teller bare det ene');
  eq(json(await alle(u)), json(lik), 'og rekken er tilbake');
});

Deno.test('favoritter: delt innhold krever «shared», og en annen brukers favoritter synes aldri', opts, async () => {
  const { c, area, liste } = await oppsett('fav-delt');
  const annen = await user('fav-delt-b');
  const list = await liste('Felles');
  await sql`insert into public.memberships (universe_id, user_id, role) values (${area}, ${annen}, 'member')`;
  const bUten = await connect(annen, ['read', 'favorites']);
  eq((await endre(bUten.access, { op: 'add', target_id: list })).error?.code, 'not_found', 'uten «shared»');
  const b = await connect(annen, ['read', 'shared', 'favorites']);
  const r = await endre(b.access, { op: 'add', target_id: list });
  assert(!r.isError, 'lesetilgang er nok: ' + json(r));
  eq(await navn(b.access), 'Felles', 'hos den som merket');
  eq(await navn(bUten.access), '', 'ikke uten «shared»');
  eq(await navn(c.access), '', 'eieren ser den ikke');
  eq((await tool(c.access, 'get_favorites', { target_ids: [list] })).results[0].favorite, false, 'og får ikke vite det');

  // Tilgangen forsvinner og kommer tilbake: favoritten er borte, og angring av
  // handlingen som la den til, vekker den ikke.
  await sql`delete from public.memberships where user_id = ${annen} and universe_id = ${area}`;
  eq((await alle(annen)).length, 0, 'slått av');
  eq((await tool(b.access, 'undo_agent_action', { activity_id: r.activity_id })).error?.code, 'undo_conflict', 'utenfor rekkevidde');
});

Deno.test('favoritter: angring av legg til, fjern og flytt — ikke over brukerens senere endring', opts, async () => {
  const { u, c, liste } = await oppsett('fav-angre');
  const [a, b, d] = [await liste('A'), await liste('B'), await liste('D')];
  await endre(c.access, ...[a, b, d].map((target_id) => ({ op: 'add', target_id })));
  const angre = () => tool(c.access, 'undo_agent_action', {});
  await endre(c.access, { op: 'remove', target_id: b });
  eq(await navn(c.access), 'A,D', 'fjernet');
  await angre();
  eq(await navn(c.access), 'A,B,D', 'tilbake på samme plass');
  await endre(c.access, { op: 'move', target_id: d, position: 0 }, { op: 'move', target_id: b, position: 0 }, { op: 'remove', target_id: a });
  eq(await navn(c.access), 'B,D', 'tre endringer i ett kall');
  await angre();
  eq(await navn(c.access), 'A,B,D', 'alle tre angret');

  // Brukeren slår favoritten av og på i appen etterpå: det er nyere arbeid.
  const m = await endre(c.access, { op: 'remove', target_id: b });
  await asUser(u, (t) => t`update public.favorites set active = true, ts = ts + 5, org = 'telefon' where id = ${'card:' + b}`);
  const k = await tool(c.access, 'undo_agent_action', { activity_id: m.activity_id });
  eq(k.error?.code, 'undo_conflict', json(k));
  eq(await navn(c.access), 'A,B,D', 'brukerens valg står');

  // Aktivitetsloggen viser objektet, og gjentatt request_id gjør ingenting to ganger.
  const rid = { operations: [{ op: 'move', target_id: d, position: 0 }], request_id: 'samme' };
  const første = await tool(c.access, 'manage_favorites', rid);
  await tool(c.access, 'manage_favorites', { operations: [{ op: 'move', target_id: d, position: 'end' }] });
  eq((await tool(c.access, 'manage_favorites', rid)).deduplicated, true, 'gjentatt kall');
  eq(await navn(c.access), 'A,B,D', 'ikke utført på nytt');
  const [akt] = await sql`select tool, summary, objects from public.mcp_activity where id = ${første.activity_id}`;
  eq(json([akt.tool, akt.summary.verb, akt.objects.length, akt.objects[0].role]), json(['manage_favorites', 'favorites', 1, 'favorite_moved']), 'loggen');
});

Deno.test('favoritter: angring og opprydding etter tapt tilgang låser ikke hverandre', opts, async () => {
  const { u, c, liste } = await oppsett('fav-las');
  const [a, b] = [await liste('A'), await liste('B')];
  await endre(c.access, { op: 'add', target_id: a }, { op: 'add', target_id: b });
  const m = await endre(c.access, { op: 'move', target_id: b, position: 0 });
  let angring!: Promise<any>;
  // Som `favorites_sweep`: favorittlåsen først, så raden — mens angringen er i gang.
  await sql.begin(async (t: any) => {
    await t`select public.favorites_access_lock(true)`;
    angring = tool(c.access, 'undo_agent_action', { activity_id: m.activity_id });
    for (let i = 0; i < 100; i++) {
      const [w] = await t`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`;
      if (w.n) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await t`update public.favorites set active = active where user_id = ${u} and id = ${'card:' + b}`;
  });
  const r = await angring;
  eq(r.undone, 1, json(r));
  eq(await navn(c.access), 'A,B', 'angret etter at oppryddingen var ferdig');
});

Deno.test('favoritter: eieren sletter området mens et medlem endrer favorittene sine — ingen vranglås', opts, async () => {
  const { u, area, liste, lag } = await oppsett('fav-slett');
  const annet = await lag('area', 'Består'), mappe = await lag('folder', 'M', annet);
  const [a, b] = [await liste('A'), await liste('B', mappe)];
  const annen = await user('fav-slett-b');
  for (const id of [area, annet]) await sql`insert into public.memberships (universe_id, user_id, role) values (${id}, ${annen}, 'member')`;
  const c = await connect(annen, ['read', 'shared', 'favorites']);
  await endre(c.access, { op: 'add', target_id: a });
  let kall!: Promise<any>;
  await asUser(u, async (t: any) => {
    await t`delete from public.universes where id = ${area}`;
    kall = endre(c.access, { op: 'add', target_id: b });
    for (let i = 0; i < 40; i++) {
      const [w] = await sql`select count(*)::int as n from pg_locks where not granted`;
      if (w.n) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  const r = await kall;
  assert(!r.isError, json(r));
  eq(json(await alle(annen)), json([b]), 'den ene er borte, den andre lagt til');
});

Deno.test('favoritter: et notat løsnes og notatboken slettes mens et medlem endrer favorittene sine — ingen vranglås', opts, async () => {
  const { u, liste, lag, area } = await oppsett('fav-losne');
  const l = await liste('L'), hylle = await lag('shelf', 'Hylle'), bok = await lag('notebook', 'Bok', hylle);
  const [n] = await sql`insert into public.notes (id, owner_id, project_id, folder_id, kind, title, body, ts, org) values (gen_random_uuid(), ${u}, ${hylle}, ${bok}, 'note', 'N', '{"v":1,"blocks":[]}'::jsonb, 1, 'x') returning id`;
  const annen = await user('fav-losne-b');
  await sql`insert into public.memberships (universe_id, user_id, role) values (${area}, ${annen}, 'member')`;
  await sql`insert into public.memberships (note_project_id, user_id, role) values (${hylle}, ${annen}, 'member')`;
  const c = await connect(annen, ['read', 'shared', 'favorites']);
  await endre(c.access, { op: 'add', target_id: bok });
  let kall!: Promise<any>;
  // Som søppeltømmingen: favorittraden er tatt av kaskaden, og oppryddingen
  // etter det løsnede notatet ber om favorittlåsen først når alt committes.
  await sql.begin(async (t: any) => {
    await t`update public.notes set folder_id = null, pos_ts = pos_ts + 1000, pos_org = 'z' where id = ${n.id}`;
    await t`delete from public.note_folders where id = ${bok}`;
    kall = endre(c.access, { op: 'add', target_id: l });
    let venter = 0;
    for (let i = 0; i < 60 && !venter; i++) {
      await new Promise((r) => setTimeout(r, 50));
      venter = (await sql`select count(*)::int as n from pg_locks where not granted`)[0].n;
    }
    assert(venter > 0, 'kallet står og venter på slettingen');
  });
  const r = await kall;
  assert(!r.isError, json(r));
  eq(json(await alle(annen)), json([l]), 'boken er borte, listen lagt til');
});

Deno.test('favoritter: en notatbok merkes på en annen enhet og slettes av eieren midt i kallet — ingen vranglås', opts, async () => {
  const { u, liste, lag, area } = await oppsett('fav-midt');
  const l = await liste('L'), hylle = await lag('shelf', 'Hylle'), bok = await lag('notebook', 'Bok', hylle);
  await sql`insert into public.notes (id, owner_id, project_id, folder_id, kind, title, body, ts, org) values (gen_random_uuid(), ${u}, ${hylle}, ${bok}, 'note', 'N', '{"v":1,"blocks":[]}'::jsonb, 1, 'x')`;
  const annen = await user('fav-midt-b');
  await sql`insert into public.memberships (universe_id, user_id, role) values (${area}, ${annen}, 'member')`;
  await sql`insert into public.memberships (note_project_id, user_id, role) values (${hylle}, ${annen}, 'member')`;
  await sql`insert into public.memberships (note_folder_id, user_id, role) values (${bok}, ${annen}, 'member')`;   // slettingen må rydde favorittene
  const c = await connect(annen, ['read', 'shared', 'favorites']);
  // Kallet har lest favorittene og venter på listen …
  const r = await underveis(l, () => endre(c.access, { op: 'add', target_id: l }), async (eier) => {
    // … da merkes boken, og eieren sletter den med notatet fortsatt i seg.
    await eier`insert into public.favorites (user_id, id, note_folder_id, active, ts, org) values (${annen}, ${'noteFolder:' + bok}, ${bok}, true, 1, 'd-b')`;
    await eier`begin`;
    await eier`delete from public.note_folders where id = ${bok}`;
    // Kallet skal fullføre uten å vente på den slettede raden; venter det, låser committen.
    return async (kall) => {
      await Promise.race([kall, new Promise((f) => setTimeout(f, 500))]);
      await eier`commit`;
    };
  });
  assert(!r.isError, json(r));
  eq(json(await alle(annen)), json([l]), 'listen er lagt til, boken er borte');
});

Deno.test('favoritter: kallet venter på målene før det låser en favoritt, og ser det andre enheter gjorde imens', opts, async () => {
  const { u, c, liste } = await oppsett('fav-imens');
  const [l1, l2, l3, l4, l5] = [await liste('L1'), await liste('L2'), await liste('L3'), await liste('L4'), await liste('L5')];
  await endre(c.access, { op: 'add', target_id: l1 }, { op: 'add', target_id: l2 });
  const ny = (t: any, id: string) => t`insert into public.favorites (user_id, id, card_id, active, ts, org, pos, pos_ts, pos_org)
    select ${u}, ${'card:' + id}, ${id}, true, 1, 'd-b', max(pos) + 1, 1, 'd-b' from public.favorites where user_id = ${u}`;
  let r = await underveis(l3, () => endre(c.access, { op: 'add', target_id: l3 }), async (annen) => {
    eq((await annen`select 1 from public.favorites where user_id = ${u} for update nowait`).length, 2, 'ingen favoritt låst mens det ventes på et mål');
    await ny(annen, l4);   // den andre enheten legger til sist …
  });
  assert(!r.isError, json(r));
  eq(json(await alle(u)), json([l1, l2, l4, l3]), '… så kallet kommer etter den');
  eq((await sql`select count(distinct pos)::int as n from public.favorites where user_id = ${u}`)[0].n, 4, 'ingen deler plass');

  // En flytting som ikke er ferdig skrevet: kallet venter på raden.
  const annen = await sql.reserve();
  try {
    await annen`begin`;
    await annen`update public.favorites set pos = 50, pos_ts = pos_ts + 1 where user_id = ${u} and card_id = ${l1}`;
    const kall = endre(c.access, { op: 'move', target_id: l2, position: 'end' });
    await new Promise((f) => setTimeout(f, 300));
    await annen`commit`;
    assert(!(r = await kall).isError, json(r));
  } finally { await annen`rollback`; annen.release(); }
  eq(json(await alle(u)), json([l4, l3, l1, l2]), 'flyttet bak den som ble flyttet imens');

  // Må rekken telles opp, og en av radene er for ny til å være låst: prøv igjen.
  await sql`update public.favorites set pos = 1, pos_ts = pos_ts + 1 where user_id = ${u}`;
  const før = await alle(u), flytt = () => endre(c.access, { op: 'move', target_id: før[3], position: 1 });
  r = await underveis(før[0], flytt, async (t) => { await ny(t, l5); });
  eq(r.error?.code, 'busy', json(r));
  eq(json(await alle(u)), json([...før, l5]), 'ingenting er skrevet');
  assert(!(r = await flytt()).isError, json(r));
  eq(json(await alle(u)), json([før[0], før[3], før[1], før[2], l5]), 'det nye forsøket lykkes');
});

Deno.test('favoritter: plasseringen teller opp på nytt når det ikke er plass mellom naboene', opts, () => {
  const f = (id: string, pos: number) => ({ id, active: true, pos, ts: 0, org: '', pos_ts: 0, pos_org: '' });
  const rows = [f('a', 1), f('b', 1), f('c', 2)];
  place(rows, rows[2], 1);
  eq(rows.slice().sort((x, y) => x.pos - y.pos).map((x) => x.id).join(''), 'acb', 'mellom to like');
  const tett = [f('a', 1), f('b', 1 + Number.EPSILON), f('c', 9)];
  place(tett, tett[2], 1);
  eq(tett.slice().sort((x, y) => x.pos - y.pos).map((x) => x.id).join(''), 'acb', 'ingen tall imellom');
});

Deno.test('favoritter: rydd', opts, async () => { await sql.end({ timeout: 2 }); await closeDb(); });
