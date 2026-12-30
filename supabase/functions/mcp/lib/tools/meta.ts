// Angring og innstillinger for tilkoblingen.
import type { ToolDef } from '../mcp.ts';
import type { Row } from '../model.ts';
import { undoActivity } from '../activity.ts';
import { fail, isUuid, ToolError } from '../util.ts';
import { CONFIRM, confirmRisks, mutating, need, PREF_LABEL, PREF_TYPES, prefRefs, REQUEST_ID, sharedLoss } from './common.ts';

const undo: ToolDef = {
  name: 'undo_agent_action',
  title: 'Angre en agenthandling',
  description: 'Angrer en hel handling DENNE tilkoblingen har gjort (alt det ene verktøykallet endret), innenfor tilkoblingens nåværende fullmakter og avgrensning. Uten activity_id gjelder det den siste handlingen; kan den ikke angres (for eksempel en sletting for godt), angres ingenting. Kan angringen slette noe for godt (brukerens søppelkasse tømmes straks), kreves bekreftelse. Har brukeren eller andre endret det samme siden, angres ingenting og du får en liste over konfliktene; partial: true angrer da det som går, og resten står igjen og kan angres senere (state: partly_undone, remaining). Kan ingenting angres, endres ingenting.',
  inputSchema: {
    type: 'object',
    properties: { activity_id: { type: 'string' }, partial: { type: 'boolean' }, confirm_token: CONFIRM, request_id: REQUEST_ID },
    additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: true, idempotentHint: false }, perm: null, mutating: true,
  // «Angre den siste» to ganger på rad er to angringer, ikke et gjentatt kall.
  autoDedupe: false,
  async run(ctx, a) {
    let id = a.activity_id;
    if (id !== undefined && !isUuid(id)) fail('invalid', 'Ugyldig activity_id.');
    if (!id) {
      const r: Row[] = await ctx.system(() => ctx.t`select id from public.mcp_activity
        where grant_id = ${ctx.grant.id} and undone_at is null and undo_of is null
          and created_at > now() - interval '30 days' order by created_at desc limit 1`);
      // Den faktisk siste handlingen — kan den ikke angres, sies det, i stedet
      // for at en eldre handling angres i stedet.
      if (!r[0]) fail('nothing_to_undo', 'Fant ingen handling fra denne tilkoblingen som kan angres.');
      id = r[0].id;
    }
    // Tilkoblingens fullmakter og avgrensning slik de er NÅ — ikke da handlingen ble gjort.
    // Uten «redigere» kan bare en handling som KUN endret påminnelser angres,
    // og da kreves «påminnelser» — og likedan for favorittene. Avgjøres FØR angringen, så verken
    // avgrensningen, delvis angring eller søppelkassevakten rekker å røre
    // noe annet eller markere handlingen som angret.
    if (!ctx.grant.perms.includes('edit')) {
      const r: Row[] = await ctx.system(() => ctx.t`select undo from public.mcp_activity
        where id = ${id} and grant_id = ${ctx.grant.id}`);
      const entries: Row[] = r[0]?.undo?.entries || [];
      const PERSONAL: Record<string, string> = { reminder: 'reminders', favorite: 'favorites' };
      if (!entries.length) ctx.need('edit');
      for (const e of entries) ctx.need(PERSONAL[e.op] || 'edit');
    }
    const m = await ctx.model();
    const guard = {
      need: (p: string) => ctx.need(p),
      sees: (oid: string) => !!m.get(oid),
      sharedLoss: (ids: string[]) => sharedLoss(m, ids.map((x) => m.objs.get(x)).filter(Boolean) as never),
    };
    // Angringen gjør selv rollebyttet til brukeren og fører sin egen aktivitetsrad.
    const run = (allowPurge: boolean) => ctx.system(() => undoActivity(ctx.t, ctx.uid, id, {
      partial: !!a.partial, grantId: ctx.grant.id, label: ctx.grant.label, guard, allowPurge }));
    let out: Row;
    try {
      out = await run(false);
    } catch (e) {
      // Angringen ville slettet for godt (søppelkassen tømmes straks) eller
      // fått noe delt til å forsvinne for andre: brukerens ja først. Spørsmålet
      // kommer bare når angringen ellers ville lykkes.
      if (!(e instanceof ToolError && e.code === 'purge_confirm')) throw e;
      await confirmRisks(ctx, { undo: id, partial: !!a.partial }, [],
        { reasons: e.details?.reasons || [e.message], retention_seconds: e.details?.retention_seconds });
      out = await run(true);
    }
    ctx.refresh();
    return out;
  },
};

const prefs: ToolDef = {
  name: 'update_preferences',
  title: 'Standardplasseringer',
  description: "Setter brukerens standardplasseringer for KI-assistenter: shopping_list og todo_list (lister), list_folder (mappe for nye lister), note_project/note_folder (bokhylle/notatbok for nye notater), recipe_book/recipe_chapter (kokebok/kapittel for nye oppskrifter), idea_category, og time_zone (IANA, f.eks. 'Europe/Oslo'). null fjerner en standard. Sett bare noe brukeren faktisk har bedt om eller bekreftet.",
  inputSchema: {
    type: 'object',
    properties: {
      ...Object.fromEntries(Object.keys(PREF_TYPES).map((k) => [k, { type: ['string', 'null'], description: `Id for ${PREF_LABEL[k]}.` }])),
      time_zone: { type: ['string', 'null'] },
      request_id: REQUEST_ID,
    },
    additionalProperties: false,
  },
  annotations: { ...mutating, destructiveHint: false, idempotentHint: true }, perm: 'edit', mutating: true,
  async run(ctx, a) {
    const m = await ctx.model();
    const patch: Row = {};
    for (const k of Object.keys(PREF_TYPES)) {
      if (a[k] === undefined) continue;
      patch[k] = a[k] === null ? null : need(m, a[k], PREF_TYPES[k]).id;
    }
    if (a.time_zone !== undefined) patch.tz = a.time_zone;
    if (!Object.keys(patch).length) fail('invalid', 'Ingenting å endre.');
    const before = await prefRefs(ctx, m);
    try {
      await ctx.w.safe((s) => s`select public.mcp_prefs_set(${patch}::jsonb)`);
    } catch (e) {
      fail('invalid', String((e as Error).message).slice(0, 160));
    }
    // Innstillinger er ikke innhold: ingen aktivitetsrad, men svaret viser før
    // og etter — bare det tilkoblingen ser (en plassering utenfor er «utilgjengelig»).
    return { before, after: await prefRefs(ctx, m) };
  },
};

export const metaTools: ToolDef[] = [undo, prefs];

