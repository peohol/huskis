// Påminnelser gjennom MCP (get_reminders, manage_reminders): fullmakten,
// tidspunktene mot en fasit regnet for hånd (Europe/Oslo), avgrensningen,
// ærlig leveringsstatus, feilene fra RPC-ene og angring.
import { asUser, assert, connect, eq, sql, tool, user } from './hjelp.ts';
import { closeDb } from '../lib/db.ts';
import { delivery } from '../lib/tools/reminders.ts';

const opts = { sanitizeOps: false, sanitizeResources: false };
const ALLE = ['read', 'create', 'edit', 'delete', 'shared', 'reminders'];
const json = (x: unknown) => JSON.stringify(x);

/** Et område med en liste der «tannlege» har frist 2030-03-10 kl. 12:00 (Oslo, vintertid). */
async function oppsett(navn: string) {
  const u = await user(navn);
  const c = await connect(u, ALLE);
  const area = await tool(c.access, 'create_container', { type: 'area', name: 'Hjem' });
  const folder = await tool(c.access, 'create_container', { type: 'folder', name: 'Avtaler', parent_id: area.created.id });
  const list = await tool(c.access, 'create_list', { name: 'Huskeliste', folder_id: folder.created.id, items: [{ text: 'tannlege', due: '2030-03-10T12:00' }, 'vaske bilen'] });
  assert(!list.isError, 'liste: ' + json(list));
  const content = await tool(c.access, 'get_content', { id: list.created.id });
  const id = (t: string) => content.items.find((i: any) => i.text === t).id;
  return { u, c, areaId: area.created.id, listId: list.created.id, tannlege: id('tannlege'), bil: id('vaske bilen') };
}

const sett = (access: string, op: Record<string, unknown>) => tool(access, 'manage_reminders', { operations: [{ op: 'set', ...op }] });

Deno.test('påminnelser: krever fullmakten «påminnelser»', opts, async () => {
  const { u, tannlege } = await oppsett('pm-fullmakt');
  const uten = await connect(u, ['read', 'create', 'edit', 'delete', 'shared']);
  eq((await tool(uten.access, 'get_reminders', {})).error?.code, 'permission_missing', 'lesing');
  eq((await sett(uten.access, { target_id: tannlege, relative_to: 'due' })).error?.code, 'permission_missing', 'skriving');
});

Deno.test('påminnelser: tidspunktene stemmer med fasiten, og ugyldige kombinasjoner avvises', opts, async () => {
  const { c, tannlege, listId } = await oppsett('pm-tid');
  // Fasit (regnet for hånd): frist 12:00 − 30 min = 11:30; dagen før kl. 09:00 = 2030-03-09T09:00.
  const a = await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 });
  assert(!a.isError, json(a));
  eq(a.results[0].next_local, '2030-03-10T11:30', '30 min før fristen');
  eq(a.results[0].zone, 'Europe/Oslo', 'sonen');
  eq(a.results[0].will_fire, true, 'ringer');
  const b = await sett(c.access, { target_id: tannlege, relative_to: 'due', days_before: 1, clock: '09:00' });
  eq(b.results[0].next_local, '2030-03-09T09:00', 'dagen før kl. 09');
  // Fast tidspunkt på lista, også som ISO med sone: 2030-06-01T10:00Z = 12:00 i Oslo (sommertid).
  const d = await sett(c.access, { target_id: listId, at: '2030-06-01T10:00:00Z' });
  eq(d.results[0].next_local, '2030-06-01T12:00', 'UTC → Oslo sommertid');
  eq(d.results[0].target.type, 'list', 'på lista');

  // Ugyldig: begge eller ingen ankre, minutes_before med clock, ukjent tid.
  eq((await sett(c.access, { target_id: tannlege, at: '2030-01-01T10:00', relative_to: 'due' })).error?.code, 'invalid', 'både at og relative_to');
  eq((await sett(c.access, { target_id: tannlege })).error?.code, 'invalid', 'verken at eller relative_to');
  eq((await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 5, clock: '09:00' })).error?.code, 'invalid', 'clock med minutter');
  eq((await sett(c.access, { target_id: tannlege, at: '2030-02-30T10:00' })).error?.code, 'invalid_time', 'ugyldig dato');
  // Serverens egen validering (SQLSTATE 22023) blir «invalid», ikke en intern feil.
  const srv = await sett(c.access, { target_id: tannlege, relative_to: 'due', clock: '25:00' });
  eq(srv.error?.code, 'invalid', 'ugyldig klokkeslett fra serveren: ' + json(srv));
  assert(/klokkeslett/.test(srv.error?.message || ''), 'serverens melding: ' + json(srv));
  // Ingenting av de avviste ble lagret.
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.length, 2, 'bare de to gyldige på punktet');
});

Deno.test('påminnelser: leveringen sies ærlig — ingen push-løfte uten en kanal som når en lukket app', opts, async () => {
  const { u, c, tannlege, bil } = await oppsett('pm-levering');
  const a = await sett(c.access, { target_id: tannlege, relative_to: 'due' });
  eq(a.results[0].delivery.push_when_closed, false, 'ingen kanal');
  assert(/Ikke lov/.test(a.results[0].delivery.guidance), 'sier fra: ' + a.results[0].delivery.guidance);
  // En påminnelse som ikke kan ringe (punktet har ingen frist) sies som det er.
  const ingen = await sett(c.access, { target_id: bil, relative_to: 'due' });
  eq(ingen.results[0].will_fire, false, 'uten frist');
  eq(ingen.results[0].reason, 'no_anchor', 'grunnen');
  assert(/IKKE/.test(ingen.results[0].delivery.guidance), 'sier at den ikke varsler');
  // Web push på: da kan varselet love levering også når appen er lukket.
  await sql`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (${u}, 'https://push.test/x', 'k', 'a')`;
  const r = await tool(c.access, 'get_reminders', { target_id: tannlege });
  eq(r.delivery.push_when_closed, true, 'web push');
  eq(r.reminders[0].delivery.web_push_devices, 1, 'én enhet');
});

Deno.test('påminnelser: bare det tilkoblingen ser — avgrensningen gjelder også påminnelser', opts, async () => {
  const { u, c, tannlege, areaId } = await oppsett('pm-avgrensning');
  const annet = await tool(c.access, 'create_container', { type: 'area', name: 'Jobb' });
  const mappe = await tool(c.access, 'create_container', { type: 'folder', name: 'Prosjekt', parent_id: annet.created.id });
  const hemmelig = await tool(c.access, 'create_list', { name: 'Hemmelig', folder_id: mappe.created.id, items: [{ text: 'lønnssamtale', due: '2030-05-05T10:00' }] });
  const skjult = await sett(c.access, { target_id: hemmelig.created.id, relative_to: 'due', minutes_before: 60 });
  assert(!skjult.isError, json(skjult));
  await sett(c.access, { target_id: tannlege, relative_to: 'due' });

  const smal = await connect(u, ALLE, [{ type: 'universe', id: areaId }]);
  const sett_ = await tool(smal.access, 'get_reminders', {});
  eq(sett_.reminders.length, 1, 'bare påminnelsen i området');
  assert(!json(sett_).includes('Hemmelig') && !json(sett_).includes('lønnssamtale'), 'ingen lekkasje: ' + json(sett_));
  eq((await sett(smal.access, { target_id: hemmelig.created.id, at: '2030-01-01T10:00' })).error?.code, 'not_found', 'kan ikke sette utenfor');
  const slett = await tool(smal.access, 'manage_reminders', { operations: [{ op: 'delete', reminder_id: skjult.results[0].id }] });
  eq(slett.error?.code, 'not_found', 'kan ikke slette utenfor: ' + json(slett));
  eq((await tool(c.access, 'get_reminders', { target_id: hemmelig.created.id })).reminders.length, 1, 'står fortsatt');
});

Deno.test('påminnelser: utsett, endre og slett kan angres — men ikke over brukerens senere endring', opts, async () => {
  const { u, c, tannlege } = await oppsett('pm-angre');
  const ny = await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 });
  const rid = ny.results[0].id;

  // Endre → angre: tilbake til 30 min før.
  await sett(c.access, { reminder_id: rid, relative_to: 'due', minutes_before: 120 });
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0].next_local, '2030-03-10T10:00', 'to timer før');
  const u1 = await tool(c.access, 'undo_agent_action', {});
  assert(!u1.isError && u1.undone === 1, json(u1));
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0].next_local, '2030-03-10T11:30', 'tilbake til 30 min før');

  // Utsett → angre: utsettelsen er borte igjen.
  const until = new Date(Date.now() + 2 * 86400000);
  const wall = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo', dateStyle: 'short', timeStyle: 'short' }).format(until).replace(' ', 'T');
  const sn = await tool(c.access, 'manage_reminders', { operations: [{ op: 'snooze', reminder_id: rid, until: wall }] });
  assert(!sn.isError, json(sn));
  eq(sn.results[0].next_local, wall, 'utsatt til ' + wall);
  await tool(c.access, 'undo_agent_action', {});
  const etter = (await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0];
  eq([etter.next_local, !!etter.snoozed], ['2030-03-10T11:30', false], 'utsettelsen angret');

  // Slett → angre: lages på nytt med de samme innstillingene (gravsteinen står).
  await tool(c.access, 'manage_reminders', { operations: [{ op: 'delete', reminder_id: rid }] });
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.length, 0, 'slettet');
  const u3 = await tool(c.access, 'undo_agent_action', {});
  assert(!u3.isError, json(u3));
  const igjen = (await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders;
  eq(igjen.map((r: any) => r.next_local), ['2030-03-10T11:30'], 'tilbake med samme tidspunkt');
  assert(igjen[0].id !== rid, 'ny id — den slettede vekkes ikke');

  // Brukeren endrer påminnelsen agenten laget → angring gir konflikt og rører den ikke.
  const ny2 = await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 15 });
  const r2 = ny2.results[0].id;
  await asUser(u, (t) => t`select public.reminder_upsert(${r2}::uuid, 'item', ${tannlege}::uuid, 'due', null, 45, null, null, null)`);
  const kon = await tool(c.access, 'undo_agent_action', {});
  eq(kon.error?.code, 'undo_conflict', 'konflikt: ' + json(kon));
  const står = (await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.find((r: any) => r.id === r2);
  eq(står?.next_local, '2030-03-10T11:15', 'brukerens 45 min står');
});

Deno.test('påminnelser: en tilkobling med bare «påminnelser» kan angre sine egne', opts, async () => {
  const { u, tannlege } = await oppsett('pm-bare');
  const p = await connect(u, ['read', 'reminders']);
  const ny = await sett(p.access, { target_id: tannlege, relative_to: 'start' });
  assert(!ny.isError, json(ny));
  const und = await tool(p.access, 'undo_agent_action', {});
  assert(!und.isError && und.undone === 1, 'angret: ' + json(und));
  eq((await tool(p.access, 'get_reminders', { target_id: tannlege })).reminders.length, 0, 'borte');
  // … men kan fortsatt ikke angre innhold (det krever «redigere»/«slette»).
  const full = await connect(u, ALLE);
  await tool(full.access, 'manage_list_items', { list_id: (await tool(full.access, 'search', { query: 'Huskeliste' })).results[0].id, add: ['ny ting'] });
  const act = (await sql`select id from public.mcp_activity where grant_id = ${full.grantId} order by created_at desc limit 1`)[0].id;
  await sql`update public.mcp_grants set perms = ${['read', 'reminders']} where id = ${full.grantId}`;
  eq((await tool(full.access, 'undo_agent_action', { activity_id: act })).error?.code, 'permission_missing', 'innhold krever mer');
  // Heller ikke delvis, og ikke utenfor avgrensningen: handlingen markeres ikke som angret.
  await sql`update public.mcp_grants set scope = ${sql.json([{ type: 'universe', id: crypto.randomUUID() }])} where id = ${full.grantId}`;
  eq((await tool(full.access, 'undo_agent_action', { activity_id: act, partial: true })).error?.code, 'permission_missing', 'delvis avvist');
  eq((await sql`select undone_at from public.mcp_activity where id = ${act}`)[0].undone_at, null, 'ikke markert som angret');
});

Deno.test('påminnelser: uten «påminnelser» kan en påminnelse ikke angres — heller ikke delvis utenfor avgrensningen', opts, async () => {
  const { u, tannlege } = await oppsett('pm-bare-les');
  const p = await connect(u, ['read', 'reminders']);
  const ny = await sett(p.access, { target_id: tannlege, relative_to: 'due' });
  assert(!ny.isError, json(ny));
  const act = (await sql`select id from public.mcp_activity where grant_id = ${p.grantId} order by created_at desc limit 1`)[0].id;
  // Tilkoblingen snevres inn til bare lesing og et annet område etter at påminnelsen ble satt.
  await sql`update public.mcp_grants set perms = ${['read']}, scope = ${sql.json([{ type: 'universe', id: crypto.randomUUID() }])} where id = ${p.grantId}`;
  eq((await tool(p.access, 'undo_agent_action', { activity_id: act, partial: true })).error?.code, 'permission_missing', 'delvis avvist');
  eq((await tool(p.access, 'undo_agent_action', { activity_id: act })).error?.code, 'permission_missing', 'avvist');
  eq((await sql`select undone_at from public.mcp_activity where id = ${act}`)[0].undone_at, null, 'ikke markert som angret');
  const full = await connect(u, ALLE);
  eq((await tool(full.access, 'get_reminders', { target_id: tannlege })).reminders.length, 1, 'påminnelsen står');
});

Deno.test('påminnelser: «bare påminnelser» blir ikke spurt om å slette for godt ved angring av innhold', opts, async () => {
  const u = await user('pm-purge');
  const full = await connect(u, ALLE);
  const area = await tool(full.access, 'create_container', { type: 'area', name: 'Hjem' });
  const act = (await sql`select id from public.mcp_activity where grant_id = ${full.grantId} order by created_at desc limit 1`)[0].id;
  await sql`update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || '{"trash_retention": 0}'::jsonb where id = ${u}`;
  await sql`update public.mcp_grants set perms = ${['read', 'reminders']} where id = ${full.grantId}`;
  const r = await tool(full.access, 'undo_agent_action', { activity_id: act });
  eq(r.error?.code, 'permission_missing', 'avvist før noen bekreftelse: ' + JSON.stringify(r));
  assert(r.status !== 'confirmation_required', 'ingen bekreftelse');
  assert(area.created?.id, 'området står');
});

Deno.test('påminnelser: bare Android-bakgrunnshenting — «innen ca. et kvarter» når varselet er nært, ellers klokkeslettet', () => {
  const st = { closedDelivery: true, webPush: 0, androidApps: 1, androidBackground: 1, zone: 'Europe/Oslo' };
  const nær = delivery(st, { willFire: true, nextAt: Date.now() + 10 * 60000 });
  assert(/innen ca\. et kvarter/.test(nær.guidance), 'nær: ' + nær.guidance);
  const sen = delivery(st, { willFire: true, nextAt: Date.now() + 3 * 3600000 });
  assert(!/innen ca\. et kvarter/.test(sen.guidance) && /telefonen/.test(sen.guidance), 'senere: ' + sen.guidance);
  const web = delivery({ ...st, webPush: 2 }, { willFire: true, nextAt: Date.now() + 60000 });
  assert(/også når Huskis er lukket/.test(web.guidance), 'web push: ' + web.guidance);
  eq(delivery({ ...st, closedDelivery: false, androidBackground: 0 }, null).push_when_closed, false, 'ingen kanal');
});

Deno.test('påminnelser: flere endringer av samme påminnelse i ett kall angres som én', opts, async () => {
  const { c, tannlege } = await oppsett('pm-samlet');
  const rid = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 })).results[0].id;
  const to = await tool(c.access, 'manage_reminders', { operations: [
    { op: 'set', reminder_id: rid, relative_to: 'due', minutes_before: 60 },
    { op: 'set', reminder_id: rid, relative_to: 'due', minutes_before: 90 },
  ] });
  assert(!to.isError, json(to));
  const und = await tool(c.access, 'undo_agent_action', {});
  assert(!und.isError, 'ingen falsk konflikt: ' + json(und));
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0].next_local, '2030-03-10T11:30', 'tilbake til før kallet');
});

Deno.test('påminnelser: angringen låser før den sjekker — en samtidig endring fra brukeren går ikke tapt', opts, async () => {
  const { u, c, tannlege } = await oppsett('pm-lås');
  const rid = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 })).results[0].id;
  // Brukerens økt holder påminnelsens lås mens angringen starter …
  const holdt = sql.begin(async (t: any) => {
    await t`select set_config('request.jwt.claim.sub', ${u}, true), set_config('request.jwt.claims', ${json({ sub: u, role: 'authenticated' })}, true)`;
    await t.unsafe('set local role authenticated');
    await t`select pg_advisory_xact_lock(hashtextextended('reminder:' || ${rid}::text, 0))`;
    // … og venter til angringen står i kø på den samme låsen.
    for (let i = 0; i < 100; i++) {
      const v = await sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`;
      if (v[0].n > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await t`select public.reminder_upsert(${rid}::uuid, 'item', ${tannlege}::uuid, 'due', null, 45, null, null, null)`;
  });
  const angring = tool(c.access, 'undo_agent_action', {});
  await holdt;
  const und = await angring;
  eq(und.error?.code, 'undo_conflict', 'brukerens endring ble sett: ' + json(und));
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0]?.next_local, '2030-03-10T11:15', 'brukerens 45 min står');
});

Deno.test('påminnelser: angring av en utsettelse som allerede har ringt, gir ikke et nytt varsel', opts, async () => {
  const { c, tannlege } = await oppsett('pm-ringt');
  const rid = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 })).results[0].id;
  const until = new Date(Date.now() + 2 * 86400000);
  const wall = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo', dateStyle: 'short', timeStyle: 'short' }).format(until).replace(' ', 'T');
  const sn = await tool(c.access, 'manage_reminders', { operations: [{ op: 'snooze', reminder_id: rid, until: wall }] });
  assert(!sn.isError, json(sn));
  // Tiden går: den utsatte forekomsten har ringt (stempelet er uendret).
  await sql`update public.reminders set snooze_ms = ${Date.now() - 60000} where id = ${rid}`;
  const før = (await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0];
  eq(før.will_fire, false, 'brukt opp');
  const und = await tool(c.access, 'undo_agent_action', { activity_id: sn.activity_id });
  eq(und.error?.code, 'undo_conflict', 'angres ikke: ' + json(und));
  eq(und.error?.details?.conflicts?.[0]?.reason, 'already_fired', 'grunnen');
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders[0].will_fire, false, 'ringer ikke igjen');
});

Deno.test('påminnelser: en slettet påminnelse gjenskapes ikke når brukeren har laget en ny på det samme', opts, async () => {
  const { u, c, tannlege } = await oppsett('pm-erstattet');
  const rid = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 })).results[0].id;
  const del = await tool(c.access, 'manage_reminders', { operations: [{ op: 'delete', reminder_id: rid }] });
  assert(!del.isError, json(del));
  const ny = crypto.randomUUID();
  await asUser(u, (t) => t`select public.reminder_upsert(${ny}::uuid, 'item', ${tannlege}::uuid, 'due', null, 60, null, null, null)`);
  const und = await tool(c.access, 'undo_agent_action', { activity_id: del.activity_id });
  eq(und.error?.code, 'undo_conflict', 'stopper: ' + json(und));
  eq(und.error?.details?.conflicts?.[0]?.reason, 'replaced', 'grunnen');
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.map((r: any) => r.id), [ny], 'bare brukerens nye');
});

Deno.test('påminnelser: klokkeslettet 24:00 avvises', opts, async () => {
  const { c, tannlege } = await oppsett('pm-24');
  const r = await sett(c.access, { target_id: tannlege, relative_to: 'due', days_before: 1, clock: '24:00' });
  eq(r.error?.code, 'invalid', json(r));
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.length, 0, 'ingenting lagret');
});

Deno.test('påminnelser: to slettet i samme kall angres samlet — angringens egne gjenskapinger er ikke «erstattet»', opts, async () => {
  const { c, tannlege } = await oppsett('pm-to');
  const a = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 30 })).results[0].id;
  const b = (await sett(c.access, { target_id: tannlege, relative_to: 'due', minutes_before: 60 })).results[0].id;
  const del = await tool(c.access, 'manage_reminders', { operations: [{ op: 'delete', reminder_id: a }, { op: 'delete', reminder_id: b }] });
  assert(!del.isError, json(del));
  const und = await tool(c.access, 'undo_agent_action', { activity_id: del.activity_id });
  assert(!und.isError && und.state === 'undone' && und.undone === 2, 'begge angres: ' + json(und));
  eq((await tool(c.access, 'get_reminders', { target_id: tannlege })).reminders.map((r: any) => r.next_local).sort(),
    ['2030-03-10T11:00', '2030-03-10T11:30'], 'begge tilbake');
});

Deno.test('rydd', opts, async () => { await closeDb(); await sql.end(); });
