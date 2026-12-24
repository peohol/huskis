// Personlige påminnelser (docs/varsler.md, «Påminnelser»): et tynt lag over
// RPC-ene reminder_upsert/_delete/_snooze/_list og reminder_delivery_status,
// som er den ene regelen for app, server og assistent. Verktøyet legger bare
// til det en tilkobling trenger: avgrensningen (bare påminnelser på objekter
// den ser), angring, og et ærlig svar om varselet faktisk når fram.
import type { Ctx, ToolDef } from '../mcp.ts';
import type { ExtType, Model, Obj, Row } from '../model.ts';
import { fail, isUuid } from '../util.ts';
import { ID, mutating, need, normTime, REQUEST_ID, TABLE_OF } from './common.ts';

const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const TARGETS: ExtType[] = ['list', 'item_category', 'item'];
/** Objekttypen i påminnelsestabellen for hver av typene agenten ser. */
const OBJ_TYPE: Partial<Record<ExtType, string>> = { list: 'card', item_category: 'category', item: 'item' };
const MAX_OPS = 50;
/** Hvor ofte Android-appen henter nye påminnelser mens den er lukket (docs/varsler.md, 8h). */
const BACKGROUND_FETCH_MS = 15 * 60 * 1000;

const REASON: Record<string, string> = {
  missing: 'objektet finnes ikke lenger',
  no_access: 'brukeren har ikke tilgang til objektet lenger',
  inactive: 'det er ingenting igjen å minne om (objektet ligger i søppelkassen, er krysset av, eller listen/kategorien har ingen aktive punkter)',
  no_anchor: 'objektet har ingen frist eller start å regne fra',
  past: 'tidspunktet har passert',
};

// Upsert-RPC-ens parametre, i rekkefølge, med typene PostgreSQL skal se.
const UPSERT_CAST = ['uuid', 'text', 'uuid', 'text', 'text', 'int', 'text', 'bigint', 'text'];
type Settings = { anchor: string; at: string | null; offsetMin: number; clock: string | null; snoozeMs: number | null; tz: string | null };
const settingsOf = (r: Row): Settings => ({
  anchor: r.anchor, at: r.at ?? null, offsetMin: Number(r.offsetMin) || 0, clock: r.clock ?? null,
  snoozeMs: r.snoozeMs == null ? null : Number(r.snoozeMs), tz: r.tz ?? null,
});

export async function upsertReminder(w: Ctx['w'], id: string, objType: string, objId: string, s: Settings): Promise<Row> {
  const res = await w.rpc('reminder_upsert', [id, objType, objId, s.anchor, s.at, s.offsetMin, s.clock, null, s.tz], UPSERT_CAST);
  if (res?.status !== 'ok') fail('gone', 'Påminnelsen er slettet.');
  return res;
}
export const deleteReminder = (w: Ctx['w'], id: string) => w.rpc('reminder_delete', [id, null], ['uuid', 'bigint']);
export const snoozeReminder = (w: Ctx['w'], id: string, ms: number | null) => w.rpc('reminder_snooze', [id, ms], ['uuid', 'bigint']);
/**
 * Den samme transaksjonslåsen som RPC-ene tar for én påminnelse. Tatt FØR
 * påminnelsen leses, så en kontroll av stempelet og skrivingen etter den er
 * atomiske: en samtidig endring venter, eller er allerede synlig.
 */
export async function lockReminder(w: Ctx['w'], id: string): Promise<void> {
  await w.t.unsafe(`select pg_advisory_xact_lock(hashtextextended('reminder:' || $1::text, 0))`, [id]);
}

/** Én påminnelse, låst og fersk — eller undefined. */
export async function lockedReminder(w: Ctx['w'], id: string, objType: string | null = null, objId: string | null = null): Promise<Row | undefined> {
  await lockReminder(w, id);
  return (await listReminders(w, objType, objId)).find((r) => r.id === id);
}

export async function listReminders(w: Ctx['w'], objType: string | null = null, objId: string | null = null): Promise<Row[]> {
  return ((await w.rpc('reminder_list', [objType, objId], ['text', 'uuid'])) || []) as unknown as Row[];
}

/** Objektet påminnelsen henger på, slik denne tilkoblingen ser det — eller null. */
function targetOf(m: Model, r: Row): Obj | null {
  const o = m.get(String(r.objId));
  return o && OBJ_TYPE[o.type] === r.objType ? o : null;
}

/** Kan varselet nå fram, og hva kan agenten trygt love? */
export function delivery(status: Row, r: Row | null): Row {
  const out: Row = {
    push_when_closed: !!status.closedDelivery,
    web_push_devices: Number(status.webPush) || 0,
    android_apps: Number(status.androidApps) || 0,
    android_background: Number(status.androidBackground) || 0,
    zone: status.zone,
  };
  if (r && !r.willFire) {
    out.guidance = `Påminnelsen kommer IKKE til å varsle: ${REASON[r.reason] || r.reason}. Si det til brukeren.`;
  } else if (!status.closedDelivery) {
    out.guidance = 'Ingen av brukerens enheter kan få et varsel mens Huskis er lukket (verken web push eller Android-appens bakgrunnshenting er på). Varselet vises i Huskis når appen er åpen. Ikke lov et varsel på telefonen; foreslå å slå på varsler under Innstillinger › Varsler i Huskis.';
  } else if (out.web_push_devices > 0) {
    out.guidance = 'Varsles på brukerens enheter med varsler på, også når Huskis er lukket.';
  } else if (r?.nextAt && Number(r.nextAt) - Date.now() < BACKGROUND_FETCH_MS + 5 * 60 * 1000) {
    out.guidance = 'Bare Android-appen leverer mens Huskis er lukket, og den henter nye påminnelser omtrent hvert kvarter (lenger ved strømsparing). Si «innen ca. et kvarter», ikke et eksakt klokkeslett.';
  } else {
    out.guidance = 'Varsles på telefonen (Android-appen henter nye påminnelser omtrent hvert kvarter, så ved strømsparing kan det komme litt etter klokkeslettet).';
  }
  return out;
}

function show(m: Model, r: Row, o: Obj, status: Row): Row {
  const when: Row = r.anchor === 'at' ? { at: r.at }
    : { relative_to: r.anchor, ...(r.clock ? { days_before: Math.floor(Number(r.offsetMin) / 1440), clock: r.clock } : { minutes_before: Number(r.offsetMin) }) };
  return {
    id: r.id, target: m.ref(o), when,
    ...(r.snoozeMs ? { snoozed: true } : {}),
    next_local: r.nextLocal ?? null, zone: r.zone,
    will_fire: !!r.willFire, ...(r.willFire ? {} : { reason: r.reason, reason_text: REASON[r.reason] || r.reason }),
    delivery: delivery(status, r),
  };
}

/** Tidspunktet agenten ga, som veggtid i påminnelsenes sone. */
async function wallMs(ctx: Ctx, wall: string, zone: string): Promise<number> {
  const r: Row[] = await ctx.system(() => ctx.t`select public.wall_ms(${wall}::timestamp, ${zone}) as ms`);
  return Number(r[0].ms);
}

/** Agentens beskrivelse → registrene RPC-en tar imot. */
function settingsFrom(op: Row, zone: string): Settings {
  const hasAt = op.at !== undefined && op.at !== null;
  const rel = op.relative_to;
  if (hasAt === (rel !== undefined && rel !== null)) fail('invalid', 'Oppgi enten at (et fast tidspunkt) eller relative_to (due/start).');
  if (hasAt) {
    if (op.minutes_before != null || op.days_before != null || op.clock != null) {
      fail('invalid', 'Et fast tidspunkt (at) har verken minutes_before, days_before eller clock.');
    }
    const at = normTime(op.at, zone);
    if (!at || at.length !== 16) fail('invalid_time', "at må være et tidspunkt: 'YYYY-MM-DDTHH:MM' (lokal tid).");
    return { anchor: 'at', at: at!, offsetMin: 0, clock: null, snoozeMs: null, tz: zone };
  }
  if (rel !== 'due' && rel !== 'start') fail('invalid', "relative_to må være 'due' (frist) eller 'start'.");
  const days = op.days_before == null ? null : Number(op.days_before);
  const mins = op.minutes_before == null ? null : Number(op.minutes_before);
  if ((days != null && (!Number.isInteger(days) || days < 0)) || (mins != null && (!Number.isInteger(mins) || mins < 0))) {
    fail('invalid', 'days_before og minutes_before må være hele tall ≥ 0.');
  }
  if (op.clock != null) {
    if (mins != null) fail('invalid', 'Med clock oppgis days_before (hele døgn), ikke minutes_before.');
    return { anchor: rel, at: null, offsetMin: (days ?? 0) * 1440, clock: String(op.clock), snoozeMs: null, tz: zone };
  }
  if (days != null && mins != null) fail('invalid', 'Oppgi enten days_before eller minutes_before.');
  return { anchor: rel, at: null, offsetMin: mins ?? (days ?? 0) * 1440, clock: null, snoozeMs: null, tz: zone };
}

const WHEN_DOC = "Tidspunkt: enten at: 'YYYY-MM-DDTHH:MM' (lokal tid i brukerens sone), eller relative_to: 'due' | 'start' med minutes_before (f.eks. 30), eller days_before + clock: 'HH:MM' (f.eks. dagen før kl. 09:00). Uten tall er det på selve fristen/starten; en frist uten klokkeslett regnes som kl. 23:59, en start uten klokkeslett som kl. 00:00.";

const getReminders: ToolDef = {
  name: 'get_reminders',
  title: 'Påminnelser',
  description: 'Brukerens personlige påminnelser (på lister, kategorier og listepunkter), eventuelt for ett objekt: når de ringer neste gang og om de kommer til å varsle. Svaret har også delivery: om et varsel kan nå brukeren mens Huskis er lukket, og hva du trygt kan love.',
  inputSchema: { type: 'object', properties: { target_id: ID }, additionalProperties: false },
  annotations: RO, perm: 'reminders', mutating: false,
  async run(ctx, a) {
    const m = await ctx.model();
    const o = a.target_id === undefined ? null : need(m, a.target_id, TARGETS, { allowDead: true });
    const status = await ctx.w.rpc('reminder_delivery_status', []);
    const out: Row[] = [];
    for (const r of await listReminders(ctx.w, o ? OBJ_TYPE[o.type]! : null, o?.id ?? null)) {
      const t = targetOf(m, r);
      if (t) out.push(show(m, r, t, status));
    }
    return { reminders: out, delivery: delivery(status, null) };
  },
};

const manageReminders: ToolDef = {
  name: 'manage_reminders',
  title: 'Sette påminnelser',
  description: `Setter, endrer, utsetter eller fjerner brukerens personlige påminnelser på lister, kategorier og listepunkter. Påminnelsen varsler brukeren (i Huskis, og med push der brukeren har slått det på). operations: { op: 'set', target_id, ... } lager en ny; { op: 'set', reminder_id, ... } endrer en (nullstiller en utsettelse) · { op: 'snooze', reminder_id, until: 'YYYY-MM-DDTHH:MM' | null } flytter neste varsel (null tar utsettelsen bort) · { op: 'delete', reminder_id }. ${WHEN_DOC} Les delivery.guidance i svaret før du forteller brukeren når/om varselet kommer — lov aldri et push-varsel når push_when_closed er false.`,
  inputSchema: {
    type: 'object',
    properties: {
      operations: {
        type: 'array', minItems: 1, maxItems: MAX_OPS,
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['set', 'snooze', 'delete'] },
            reminder_id: ID, target_id: ID,
            at: { type: 'string' },
            relative_to: { type: 'string', enum: ['due', 'start'] },
            minutes_before: { type: 'integer', minimum: 0 },
            days_before: { type: 'integer', minimum: 0 },
            clock: { type: 'string', description: "'HH:MM'" },
            until: { type: ['string', 'null'] },
          },
          required: ['op'], additionalProperties: false,
        },
      },
      request_id: REQUEST_ID,
    },
    required: ['operations'], additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: false }, perm: 'reminders', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const status = await ctx.w.rpc('reminder_delivery_status', []);
    const zone = String(status.zone);
    const results: Row[] = [];
    // Påminnelsene tilkoblingen ser (lest én gang; oppdateres etter hver skriving).
    const mine = new Map<string, Row>();
    let loaded = false;
    const existing = async (id: unknown): Promise<{ r: Row; o: Obj }> => {
      if (!isUuid(id)) fail('invalid', 'Ugyldig reminder_id. Bruk en id fra get_reminders eller et tidligere svar.');
      if (!loaded) for (const r of await listReminders(ctx.w)) mine.set(String(r.id), r);
      loaded = true;
      const seen = mine.get(String(id));
      const o = seen && targetOf(m, seen);
      if (!seen || !o) fail('not_found', 'Fant ikke påminnelsen, eller denne tilkoblingen har ikke tilgang til objektet den hører til.');
      // Låst og lest på nytt: før-verdien til angringen er den som faktisk overskrives.
      const r = await lockedReminder(ctx.w, String(id), seen!.objType, o!.id);
      if (!r) fail('not_found', 'Fant ikke påminnelsen.');
      return { r: r!, o: o! };
    };
    /** Én angreoppføring per påminnelse og kall: den FØRSTE før-verdien og det SISTE stempelet. */
    const record = (o: Obj, entry: Row, role: string, r: Row | null) => {
      const prev = ctx.w.undo.find((u) => u.op === 'reminder' && u.id === entry.id) as Row | undefined;
      if (prev) {
        prev.ts = entry.ts;
        // Laget og slettet i det samme kallet: ingenting å angre.
        if (prev.before === null && prev.ts === null) ctx.w.undo.splice(ctx.w.undo.indexOf(prev as never), 1);
      } else {
        ctx.w.undo.push({ op: 'reminder', obj: o.id, objType: OBJ_TYPE[o.type]!, ...entry } as never);
      }
      ctx.w.touch(TABLE_OF[o.type], o.id, o.name, role);
      if (r) mine.set(String(r.id), r);
    };

    for (const op of a.operations as Row[]) {
      if (op.op === 'set') {
        if (op.reminder_id !== undefined) {
          const { r, o } = await existing(op.reminder_id);
          if (op.target_id !== undefined && op.target_id !== o.id) fail('invalid', 'En påminnelse kan ikke flyttes til et annet objekt. Slett den og lag en ny.');
          if (o.dead) fail('in_trash', `«${o.name}» ligger i søppelkassen. Gjenopprett det med restore_content først.`);
          const res = await upsertReminder(ctx.w, r.id, r.objType, o.id, settingsFrom(op, zone));
          record(o, { id: r.id, before: settingsOf(r), ts: Number(res.reminder.ts) }, 'reminder_changed', res.reminder);
          results.push({ op: 'set', changed: true, ...show(m, res.reminder, o, status) });
        } else {
          if (op.target_id === undefined) fail('invalid', "op 'set' trenger target_id (ny påminnelse) eller reminder_id (endre en).");
          const o = need(m, op.target_id, TARGETS);
          const id = crypto.randomUUID();
          const res = await upsertReminder(ctx.w, id, OBJ_TYPE[o.type]!, o.id, settingsFrom(op, zone));
          record(o, { id, before: null, ts: Number(res.reminder.ts) }, 'reminder_set', res.reminder);
          results.push({ op: 'set', created: true, ...show(m, res.reminder, o, status) });
        }
      } else if (op.op === 'snooze') {
        const { r, o } = await existing(op.reminder_id);
        if (op.until === undefined) fail('invalid', "op 'snooze' trenger until: 'YYYY-MM-DDTHH:MM' (lokal tid) eller null.");
        let ms: number | null = null;
        if (op.until !== null) {
          const wall = normTime(op.until, zone);
          if (!wall || wall.length !== 16) fail('invalid_time', "until må være et tidspunkt: 'YYYY-MM-DDTHH:MM' (lokal tid).");
          ms = await wallMs(ctx, wall!, zone);
        }
        const res = await snoozeReminder(ctx.w, r.id, ms);
        record(o, { id: r.id, before: settingsOf(r), ts: Number(res.reminder.ts) }, 'reminder_snoozed', res.reminder);
        results.push({ op: 'snooze', ...show(m, res.reminder, o, status) });
      } else if (op.op === 'delete') {
        const { r, o } = await existing(op.reminder_id);
        await deleteReminder(ctx.w, r.id);
        // De andre påminnelsene på objektet nå: lager brukeren en ny etterpå,
        // vekker ikke en angring den slettede i tillegg (activity.ts).
        const others = [...mine.values()].filter((x) => String(x.objId) === o.id && String(x.id) !== String(r.id)).map((x) => String(x.id));
        record(o, { id: r.id, before: settingsOf(r), ts: null, others }, 'reminder_deleted', null);
        mine.delete(String(r.id));
        results.push({ op: 'delete', id: r.id, target: m.ref(o), deleted: true });
      } else {
        fail('invalid', `Ukjent op «${op.op}».`);
      }
    }
    ctx.summary = { verb: 'reminders', n: results.length };
    return { results, delivery: delivery(status, null) };
  },
};

export const reminderTools: ToolDef[] = [getReminders, manageReminders];
