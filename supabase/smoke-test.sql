-- ============================================================
-- Huskis: SMOKE-TEST etter migrering
--
-- Kjøres mot den LEVENDE databasen rett etter at `setup.sql` +
-- `users-and-sharing.sql` er kjørt, og FØR produksjonsdeployen på Vercel
-- slippes gjennom (.github/workflows/release.yml). Feiler den, blir den nye
-- frontenden aldri publisert — det er hele poenget.
--
-- Den svarer på ett spørsmål: «finnes og virker alt den deployede klienten
-- trenger?». Kontrakten er derfor hentet fra klienten, ikke fra skjemafila:
--
--   * tabellene i `TABLE`-mappingen og realtime-abonnementet i app.js
--   * kolonnene `insertPayload()` / `updatePayload()` faktisk sender
--     (PostgREST avviser HVER skriving for radtypen hvis én mangler — det var
--     nettopp cards/items.collapsed-hendelsen)
--   * RPC-ene klienten kaller med `.rpc(...)`, med riktig signatur OG
--     execute-rettighet for `authenticated`
--   * at RLS er PÅ, at policyene finnes, og at `anon` ikke kommer til
--
-- `tests/db-contract.test.js` holder listene her i takt med app.js.
--
-- TRYGGHET: hele fila kjører i ÉN read-only-transaksjon som avsluttes med
-- rollback. Den kan ikke skrive, ikke låse noe tyngre enn ACCESS SHARE, og
-- kan derfor kjøres mot produksjon mens brukerne er innlogget.
--
-- Kjør:
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/smoke-test.sql
-- ============================================================

\set ON_ERROR_STOP on
\timing off

begin transaction read only;

set local statement_timeout = '60s';
set local lock_timeout = '5s';

-- Feil samles opp underveis (i en session-GUC, siden en read-only-transaksjon
-- ikke får lage temp-tabeller) og rapporteres SAMLET til slutt. Én runde skal
-- vise alt som mangler, ikke bare det første.
--
-- Oppsamlingen bruker `array_append(feil, …)`, ALDRI `feil || '…'`: mot en
-- `text[]` er `||` tvetydig, og PostgreSQL velger `anyarray || anyarray` for en
-- bar strengliteral — den prøver da å tolke meldingen som en array-literal og
-- kaster «malformed array literal». Feilen ville bare vist seg i det øyeblikket
-- en sjekk FAKTISK feilet, altså nøyaktig når testen trengs.
select set_config('huskis.smoke_feil', '', false);

\echo '──────── 1. Tabeller ────────'
do $$
declare
  feil text[] := '{}';
  t text;
begin
  foreach t in array array[
    'profiles', 'universes', 'groups', 'cards', 'items', 'ideas',
    'note_projects', 'note_folders', 'notes', 'note_updates',
    'note_versions', 'object_links', 'favorites',
    'memberships', 'share_invites', 'tombstones',
    'notifications', 'notification_prefs',
    'push_subscriptions', 'push_deliveries', 'device_sessions',
    'native_notif_devices', 'reminders',
    'migration_log', 'app_config', 'email_send_log',
    -- KI-assistentene (docs/mcp.md): MCP-serveren og innstillingene i appen.
    'mcp_clients', 'mcp_grants', 'mcp_auth_requests', 'mcp_tokens', 'mcp_prefs',
    'mcp_activity', 'mcp_confirmations', 'mcp_request_log', 'mcp_rate',
    -- Innlogging med QR-kode (docs/innlogging.md).
    'login_requests'
  ] loop
    if to_regclass('public.' || t) is null then
      feil := array_append(feil, 'tabell public.' || t || ' mangler');
    else
      raise notice '  ✓ public.%', t;
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  end if;
end $$;

\echo '──────── 2. Kolonner klienten skriver ────────'
do $$
declare
  feil text[] := '{}';
  spec text; tbl text; col text; n int;
begin
  -- Nøyaktig de feltene insertPayload()/updatePayload() i app.js sender, pluss
  -- feltene get_my_doc() leser tilbake. Mangler én av dem, stopper synken for
  -- HELE radtypen.
  foreach spec in array array[
    'universes:id', 'universes:owner_id', 'universes:name', 'universes:trashed',
    'universes:locked', 'universes:unlocked', 'universes:collapsed',
    'universes:invite_policy', 'universes:ts', 'universes:org',
    'universes:pos', 'universes:pos_ts', 'universes:pos_org',

    'groups:id', 'groups:owner_id', 'groups:universe_id', 'groups:name',
    'groups:trashed', 'groups:locked', 'groups:unlocked', 'groups:collapsed',
    'groups:cat_id', 'groups:is_cat', 'groups:invite_policy',
    'groups:ts', 'groups:org', 'groups:pos', 'groups:pos_ts', 'groups:pos_org',

    'cards:id', 'cards:owner_id', 'cards:group_id', 'cards:title',
    'cards:trashed', 'cards:locked', 'cards:unlocked', 'cards:collapsed',
    'cards:k', 'cards:p', 'cards:lab_ts', 'cards:lab_org',
    'cards:responsible', 'cards:start_at', 'cards:due_at', 'cards:lock_times',
    'cards:ts', 'cards:org', 'cards:pos', 'cards:pos_ts', 'cards:pos_org',

    -- Skrives bare av login_request_start; mangler den, feiler QR-innloggingen.
    'login_requests:sender', 'login_requests:sender_net',

    'items:id', 'items:owner_id', 'items:card_id', 'items:text',
    'items:trashed', 'items:done', 'items:collapsed',
    'items:cat_id', 'items:is_cat', 'items:lock_times',
    'items:responsible', 'items:start_at', 'items:due_at',
    'items:ts', 'items:org', 'items:pos', 'items:pos_ts', 'items:pos_org',

    -- Idéer (docs/ideer.md): kontoens egne rader, uten forelder i hierarkiet.
    'ideas:id', 'ideas:owner_id', 'ideas:text', 'ideas:trashed',
    'ideas:cat_id', 'ideas:is_cat', 'ideas:collapsed',
    'ideas:ts', 'ideas:org', 'ideas:pos', 'ideas:pos_ts', 'ideas:pos_org',

    -- Notater (docs/notater-plan.md): Bokhylle > Notatbok > Notat.
    -- `folder_id` er null for et fritt notat rett i bokhyllen. Låsen og
    -- invitasjonspolicyen er delingsmodellens (docs/rettigheter-og-deling.md
    -- del 14) — de settes av RPC-er, men kolonnene må finnes.
    'note_projects:id', 'note_projects:owner_id', 'note_projects:name',
    'note_projects:collapsed', 'note_projects:trashed', 'note_projects:archived',
    'note_projects:locked', 'note_projects:unlocked', 'note_projects:invite_policy',
    'note_projects:ts', 'note_projects:org',
    'note_projects:pos', 'note_projects:pos_ts', 'note_projects:pos_org',
    -- Oppskriftene (docs/oppskrifter.md) bor i de samme tabellene: `kind` skiller
    -- en kokebok fra en bokhylle, og `recipe` er oppskriftens innhold.
    'note_projects:kind',

    'note_folders:id', 'note_folders:owner_id', 'note_folders:project_id',
    'note_folders:name', 'note_folders:trashed', 'note_folders:archived',
    'note_folders:locked', 'note_folders:unlocked', 'note_folders:invite_policy',
    'note_folders:ts', 'note_folders:org',
    'note_folders:pos', 'note_folders:pos_ts', 'note_folders:pos_org',
    'note_folders:kind',

    'notes:id', 'notes:owner_id', 'notes:project_id', 'notes:folder_id',
    'notes:title', 'notes:body', 'notes:trashed', 'notes:archived',
    'notes:locked', 'notes:unlocked', 'notes:invite_policy',
    'notes:ts', 'notes:org',
    'notes:pos', 'notes:pos_ts', 'notes:pos_org',
    'notes:kind', 'notes:recipe', 'notes:recipe_base', 'notes:recipe_seen',

    -- De offentlige oppskriftslenkene. Klienten når dem bare gjennom
    -- recipe_link_*/recipe_public_get, men kolonnene må finnes.
    'recipe_links:token', 'recipe_links:note_project_id', 'recipe_links:note_folder_id',
    'recipe_links:note_id', 'recipe_links:created_by', 'recipe_links:created_at',

    -- Hele kokebokbiblioteket delt (seksjon 9h). Klienten når tabellen bare
    -- gjennom recipe_library_*, men kolonnene må finnes — og merket på rollen
    -- er det avslutningen tar tilbake etter.
    'recipe_library_shares:id', 'recipe_library_shares:owner_id',
    'recipe_library_shares:invitee_email', 'recipe_library_shares:member_id',
    'recipe_library_shares:mutual', 'recipe_library_shares:status',
    'recipe_library_shares:created_at', 'recipe_library_shares:responded_at',
    'memberships:library_share_id', 'memberships:library_base_role',

    -- Samskrivingsloggen (docs/notater-plan.md, «Sanntids samskriving»).
    -- Klienten skriver den ikke direkte — alt går gjennom note_crdt_*-RPC-ene
    -- — men kolonnene må finnes, ellers feiler de fire RPC-ene i stedet.
    'note_updates:id', 'note_updates:note_id', 'note_updates:author_id',
    'note_updates:payload', 'note_updates:xid', 'note_updates:created_at',

    -- Notathistorikken (docs/notater-plan.md, «Historikk»). Klienten rører
    -- heller ikke denne direkte — alt går gjennom note_version*-RPC-ene — men
    -- kolonnene må finnes, ellers feiler de fire RPC-ene i stedet.
    'note_versions:id', 'note_versions:note_id', 'note_versions:author_id',
    'note_versions:title', 'note_versions:doc', 'note_versions:excerpt',
    'note_versions:chars', 'note_versions:fingerprint', 'note_versions:pinned',
    'note_versions:created_at',

    -- Koblinger Lister <-> Notater: én fremmednøkkel per koblingsbar type,
    -- nøyaktig én satt per side (docs/notater-plan.md).
    'object_links:id', 'object_links:owner_id',
    'object_links:note_project_id', 'object_links:note_folder_id', 'object_links:note_id',
    'object_links:universe_id', 'object_links:group_id', 'object_links:card_id',
    'object_links:ts', 'object_links:org',
    'favorites:user_id', 'favorites:id', 'favorites:active',
    'favorites:universe_id', 'favorites:group_id', 'favorites:card_id',
    'favorites:note_project_id', 'favorites:note_folder_id', 'favorites:note_id',
    'favorites:ts', 'favorites:org', 'favorites:pos', 'favorites:pos_ts', 'favorites:pos_org',

    'memberships:id', 'memberships:user_id', 'memberships:universe_id',
    'memberships:group_id', 'memberships:role', 'memberships:pos',
    -- Notatsidens tre nivåer deler den samme rolletabellen.
    'memberships:note_project_id', 'memberships:note_folder_id', 'memberships:note_id',
    'share_invites:note_project_id', 'share_invites:note_folder_id', 'share_invites:note_id',

    'profiles:id', 'profiles:email', 'profiles:display_name', 'profiles:avatar',

    'share_invites:id', 'share_invites:inviter_id', 'share_invites:invitee_id',
    'share_invites:invitee_email', 'share_invites:universe_id',
    'share_invites:group_id', 'share_invites:role', 'share_invites:status',
    'share_invites:created_at',

    'tombstones:resource_type', 'tombstones:resource_id', 'tombstones:ts',

    -- Varsler (docs/varsler.md): klienten skriver `read_at` direkte og leser
    -- resten gjennom get_my_doc(); notify_record() fyller radene.
    'notifications:id', 'notifications:user_id', 'notifications:key',
    'notifications:type', 'notifications:obj_type', 'notifications:obj_id',
    'notifications:name', 'notifications:path', 'notifications:value',
    'notifications:at', 'notifications:snoozed',
    'notifications:created_at', 'notifications:read_at',

    'notification_prefs:user_id', 'notification_prefs:due_over',
    'notification_prefs:due_soon', 'notification_prefs:start_now',
    'notification_prefs:start_soon', 'notification_prefs:cursor_at',
    'notification_prefs:tz', 'notification_prefs:tz_at',

    -- Web push (docs/varsler.md): klienten leser sine egne abonnementer og
    -- sletter dem; rader lages av push_subscribe(). Utboksen er serverens.
    'push_subscriptions:id', 'push_subscriptions:user_id',
    'push_subscriptions:endpoint', 'push_subscriptions:p256dh',
    'push_subscriptions:auth', 'push_subscriptions:labels',
    'push_subscriptions:tz', 'push_subscriptions:created_at',
    'push_subscriptions:seen_at', 'push_subscriptions:disabled_at',
    -- Gjenkjennelig metadata + brukerens EGEN avslåing (skilt fra 404/410).
    'push_subscriptions:browser', 'push_subscriptions:platform',
    'push_subscriptions:origin', 'push_subscriptions:device_id',
    'push_subscriptions:revoked_at',

    -- Innloggede økter: sidebordet til auth.sessions (docs/accounts.md).
    'device_sessions:session_id', 'device_sessions:user_id',
    'device_sessions:browser', 'device_sessions:platform',
    'device_sessions:origin', 'device_sessions:device_id',
    'device_sessions:created_at', 'device_sessions:seen_at',

    -- Android-appens varselkanal: statusen som gjør «Enheter med varsler»
    -- sann også for native (docs/varsler.md).
    'native_notif_devices:id', 'native_notif_devices:user_id',
    'native_notif_devices:device_id', 'native_notif_devices:origin',
    'native_notif_devices:browser', 'native_notif_devices:platform',
    'native_notif_devices:enabled', 'native_notif_devices:created_at',
    'native_notif_devices:seen_at', 'native_notif_devices:revoked_at',
    'native_notif_devices:fetch_hash', 'native_notif_devices:fetch_session',
    'native_notif_devices:fetch_at', 'native_notif_devices:fetch_seen_at',

    -- Påminnelsene (docs/varsler.md): skrives kun av reminder_*-RPC-ene og
    -- leses gjennom get_my_doc(); kolonnene er kontrakten de to deler.
    'reminders:id', 'reminders:user_id', 'reminders:obj_type', 'reminders:obj_id',
    'reminders:anchor', 'reminders:at_value', 'reminders:offset_min',
    'reminders:clock', 'reminders:snooze_ms', 'reminders:tz', 'reminders:ts',
    'reminders:created_at', 'reminders:updated_at', 'reminders:deleted_at',

    'push_deliveries:id', 'push_deliveries:notification_id',
    'push_deliveries:subscription_id', 'push_deliveries:user_id',
    'push_deliveries:due_at', 'push_deliveries:status',
    'push_deliveries:attempts', 'push_deliveries:claimed_at',
    'push_deliveries:done_at', 'push_deliveries:error'
  ] loop
    tbl := split_part(spec, ':', 1);
    col := split_part(spec, ':', 2);
    select count(*) into n from information_schema.columns
     where table_schema = 'public' and table_name = tbl and column_name = col;
    if n = 0 then
      feil := array_append(feil, 'kolonne public.' || tbl || '.' || col || ' mangler');
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ alle kolonnene klienten skriver finnes';
  end if;
end $$;

\echo '──────── 2b. Delingstabellenes mål-sjekk + notat-backfillen ────────'
-- Produksjonsfeilen 2026-09-09: den anonyme mål-sjekken fra den aller første
-- `create table` (`memberships_check` / `share_invites_check`) teller bare
-- område, mappe og liste, og avviste derfor hver eneste rolle på notatnivå.
-- Migreringen stoppet midt i backfillen, og bokhylleeierne mistet sine egne
-- notater av syne fordi RLS-en på notatsiden spør `memberships` alene.
--
-- To sjekker, og de er uavhengige: at fella er ryddet bort, og at backfillen
-- FAKTISK kom i mål. Den siste er den som ser brukerens virkelighet — en
-- bokhylle uten en eneste rolle er en bokhylle ingen kan åpne.
do $$
declare
  feil text[] := '{}';
  gamle text; foreldrelose int;
begin
  select string_agg(rel.relname || '.' || con.conname, ', ')
    into gamle
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace ns on ns.oid = rel.relnamespace
   where ns.nspname = 'public'
     and rel.relname in ('memberships', 'share_invites')
     and con.contype = 'c'
     and pg_get_constraintdef(con.oid) like '%num_nonnulls%'
     and pg_get_constraintdef(con.oid) like '%card_id%';
  if gamle is not null then
    feil := array_append(feil,
      'Pensjonert mål-sjekk står igjen og blokkerer notatnivåene: ' || gamle);
  end if;

  select count(*) into foreldrelose
    from public.note_projects np
   where not exists (select 1 from public.memberships m where m.note_project_id = np.id);
  if foreldrelose > 0 then
    feil := array_append(feil,
      foreldrelose || ' bokhylle(r) har ingen rolle i det hele tatt — backfillen kom ikke i mål, og eierne ser dem ikke.');
  end if;

  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ mål-sjekken dekker alle fem nivåene, og hver bokhylle har en eier';
  end if;
end $$;

\echo '──────── 3. RLS er på ────────'
do $$
declare
  feil text[] := '{}';
  t text; paa boolean;
begin
  foreach t in array array[
    'profiles', 'universes', 'groups', 'cards', 'items', 'ideas',
    'note_projects', 'note_folders', 'notes', 'note_updates',
    'note_versions', 'object_links', 'favorites',
    'memberships', 'share_invites', 'tombstones',
    'notifications', 'notification_prefs',
    'push_subscriptions', 'push_deliveries', 'device_sessions',
    'native_notif_devices', 'reminders',
    'migration_log', 'app_config', 'email_send_log', 'login_requests'
  ] loop
    select relrowsecurity into paa from pg_class
     where oid = to_regclass('public.' || t);
    if paa is distinct from true then
      feil := array_append(feil, 'RLS er IKKE på for public.' || t);
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ RLS på alle tabellene';
  end if;
end $$;

\echo '──────── 4. RLS-policyer ────────'
do $$
declare
  feil text[] := '{}';
  p text; n int;
begin
  foreach p in array array[
    'profiles:profiles_select', 'profiles:profiles_update',
    'universes:universes_select', 'universes:universes_insert',
    'universes:universes_update', 'universes:universes_delete',
    'groups:groups_select', 'groups:groups_insert',
    'groups:groups_update', 'groups:groups_delete',
    'cards:cards_select', 'cards:cards_insert',
    'cards:cards_update', 'cards:cards_delete',
    'items:items_select', 'items:items_insert',
    'items:items_update', 'items:items_delete',
    'ideas:ideas_select', 'ideas:ideas_insert',
    'ideas:ideas_update', 'ideas:ideas_delete',
    'note_projects:note_projects_select', 'note_projects:note_projects_insert',
    'note_projects:note_projects_update', 'note_projects:note_projects_delete',
    'note_folders:note_folders_select', 'note_folders:note_folders_insert',
    'note_folders:note_folders_update', 'note_folders:note_folders_delete',
    'notes:notes_select', 'notes:notes_insert',
    'notes:notes_update', 'notes:notes_delete',
    'note_updates:note_updates_select',
    'note_versions:note_versions_select',
    'object_links:object_links_select', 'object_links:object_links_insert',
    'object_links:object_links_delete',
    'favorites:favorites_select', 'favorites:favorites_insert', 'favorites:favorites_update',
    'memberships:memberships_select', 'memberships:memberships_update',
    'memberships:memberships_delete',
    'share_invites:share_invites_select', 'share_invites:share_invites_delete',
    'tombstones:tombstones_select',
    'notifications:notifications_select', 'notifications:notifications_update',
    'notifications:notifications_delete',
    'notification_prefs:notification_prefs_select',
    'push_subscriptions:push_subscriptions_select',
    'push_subscriptions:push_subscriptions_delete'
  ] loop
    select count(*) into n from pg_policies
     where schemaname = 'public'
       and tablename = split_part(p, ':', 1)
       and policyname = split_part(p, ':', 2);
    if n = 0 then
      feil := array_append(feil, 'policy ' || split_part(p, ':', 2) || ' mangler på public.' || split_part(p, ':', 1));
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ alle 34 policyene finnes';
  end if;
end $$;

\echo '──────── 5. RPC-er: signatur + execute-rettigheter ────────'
do $$
declare
  feil text[] := '{}';
  fn text; oid_ oid;
begin
  -- Nøyaktig signaturene klienten kaller via .rpc(...). Feil signatur er like
  -- ille som ingen funksjon: PostgREST finner den ikke.
  foreach fn in array array[
    'public.get_my_doc()',
    'public.import_doc(jsonb)',
    -- Samskrivingsloggen for ett notat (docs/notater-plan.md).
    'public.note_crdt_load(uuid)',
    'public.note_crdt_since(uuid, text)',
    'public.note_crdt_push(uuid, jsonb)',
    'public.note_crdt_compact(uuid, uuid, text, uuid[])',
    -- Notathistorikken (docs/notater-plan.md, «Historikk»).
    'public.note_versions_list(uuid)',
    'public.note_version_get(uuid, uuid)',
    'public.note_version_save(uuid, uuid, text, jsonb, text, integer, boolean)',
    'public.note_version_pin(uuid, uuid, boolean)',
    'public.create_share_invite(text, uuid, text, text)',
    'public.accept_share_invite(uuid, uuid, double precision)',
    'public.decline_share_invite(uuid)',
    'public.revoke_share_invite(uuid)',
    'public.revoke_share(text, uuid, uuid)',
    'public.set_member_role(text, uuid, uuid, text)',
    'public.leave_share(text, uuid)',
    'public.set_locked(text, uuid, boolean)',
    'public.set_unlocked(text, uuid, boolean)',
    'public.set_invite_policy(text, uuid, text)',
    'public.get_members(text, uuid)',
    'public.move_group(uuid, uuid, uuid, double precision)',
    'public.delete_account()',
    'public.notify_record(jsonb, bigint)',
    'public.notify_set_prefs(jsonb)',
    'public.notify_claim_tz(text, bigint)',
    'public.push_subscribe(text, text, text, jsonb, text, text, text, text, text, boolean)',
    'public.push_unsubscribe(text)',
    'public.push_revoke(uuid)',
    'public.push_revoke_others(text)',
    'public.native_notif_touch(boolean, text, text, text, text, boolean)',
    'public.native_notif_revoke(uuid)',
    -- Android henter påminnelser mens appen er lukket (seksjon 8h).
    'public.native_fetch_key(text, text)',
    'public.notif_revoke_others(text, text, text)',
    'public.session_touch(text, text, text, text)',
    'public.list_my_devices(text, text, text)',
    'public.revoke_my_session(uuid)',
    'public.recipe_link_get(text, uuid)',
    'public.recipe_link_create(text, uuid)',
    'public.recipe_link_revoke(text, uuid)',
    'public.recipe_chapter_dissolve(uuid, bigint, text)',
    -- Hele kokebokbiblioteket (docs/oppskrifter.md).
    'public.recipe_library_invite(text, boolean)',
    'public.recipe_library_accept(uuid, boolean)',
    'public.recipe_library_decline(uuid)',
    'public.recipe_library_end(uuid)',
    -- Den automatiske tømmingen av søppelkassene (docs/trash.md).
    'public.purge_my_expired_trash()',
    -- Påminnelsene (docs/varsler.md, «Påminnelser»).
    'public.reminder_upsert(uuid, text, uuid, text, text, integer, text, bigint, text)',
    'public.reminder_delete(uuid, bigint)',
    'public.reminder_snooze(uuid, bigint)',
    'public.reminder_list(text, uuid)',
    'public.reminder_delivery_status()',
    -- KI-assistentene (docs/mcp.md): godkjenning, tilkoblinger, standarder, aktivitet.
    'public.mcp_auth_request_get(uuid)',
    'public.mcp_auth_approve(uuid, text[], jsonb, text)',
    'public.mcp_auth_deny(uuid)',
    'public.mcp_grants_list()',
    'public.mcp_grant_update(uuid, text[], jsonb, text)',
    'public.mcp_grant_revoke(uuid)',
    'public.mcp_prefs_get()',
    'public.mcp_prefs_set(jsonb)',
    'public.mcp_activity_list(integer, timestamptz)',
    -- Innlogging med QR-kode: den innloggede enheten ser og godkjenner.
    'public.login_request_info(text)',
    'public.login_request_approve(text)'
  ] loop
    oid_ := to_regprocedure(fn);
    if oid_ is null then
      feil := array_append(feil, 'RPC ' || fn || ' mangler');
    else
      if not has_function_privilege('authenticated', oid_, 'EXECUTE') then
        feil := array_append(feil, 'RPC ' || fn || ': authenticated mangler EXECUTE');
      end if;
      if has_function_privilege('anon', oid_, 'EXECUTE') then
        feil := array_append(feil, 'RPC ' || fn || ': anon HAR EXECUTE (skal være trukket tilbake)');
      end if;
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ alle RPC-ene finnes med riktig signatur og rettigheter';
  end if;
end $$;

-- RPC-ene klienten kaller FØR innlogging: QR-innloggingen (seksjon 8i). Den
-- nye enheten har ingen økt ennå, så anon må ha EXECUTE.
do $$
declare
  feil text[] := '{}';
  fn text;
begin
  foreach fn in array array['public.login_request_start(text, text)',
                            'public.login_request_status(text, text)'] loop
    if to_regprocedure(fn) is null then
      feil := array_append(feil, 'RPC ' || fn || ' mangler');
    elsif not has_function_privilege('anon', to_regprocedure(fn), 'EXECUTE') then
      feil := array_append(feil, 'anon mangler EXECUTE på ' || fn || ' (innlogging med QR-kode)');
    end if;
  end loop;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ QR-innloggingens anon-RPC-er finnes og er åpne for anon';
  end if;
end $$;

\echo '──────── 6. Interne funksjoner + triggere ────────'
do $$
declare
  feil text[] := '{}';
  fn text; oid_ oid; tg text; n int;
begin
  -- Capability-funksjonene: get_my_doc() kaller dem for HVER rad. Halvmigrert
  -- produksjon 2026-08-01 hadde tabellene, men ikke disse.
  foreach fn in array array[
    'public.universe_caps(uuid, uuid)', 'public.group_caps(uuid, uuid)',
    'public.universe_role(uuid, uuid)', 'public.group_role(uuid, uuid)',
    'public.can_edit_content(text, uuid, uuid)',
    'public.can_create_child(text, uuid, uuid)',
    'public.can_delete_object(text, uuid, uuid)',
    'public.can_move_group(uuid, uuid)',
    'public.is_effectively_locked(text, uuid)',
    'public.effective_invite_policy(text, uuid)',
    'public.universe_member_count(uuid)', 'public.group_member_count(uuid)',
    'public.universe_owner_count(uuid)', 'public.universe_owner_set(uuid)',
    'public.write_tombstone()', 'public.guard_object_insert()',
    'public.handle_new_user()', 'public.send_invite_email()',
    -- Taket på antall abonnementer per bruker. push_subscribe() kaller den for
    -- hver påmelding; mangler den, feiler hver eneste påmelding.
    'public.push_sub_max()',
    -- Hvor lenge et dødt/tilbakekalt spor blir liggende. push_subscribe()
    -- kaller den for hver påmelding.
    'public.push_keep_days()'
  ] loop
    oid_ := to_regprocedure(fn);
    if oid_ is null then feil := array_append(feil, 'funksjon ' || fn || ' mangler'); end if;
  end loop;

  -- Interne hjelpere skal IKKE kunne kalles som RPC.
  foreach fn in array array[
    'public.purge_universe_access(uuid, uuid)',
    'public.purge_group_access(uuid, uuid)',
    'public.notify_prefs_row(uuid)',
    -- Levetiden for en varselrad. notify_record() rydder etter den og
    -- get_my_doc() filtrerer på den; mangler den, feiler begge.
    'public.notify_max_age_ms()',
    -- Senderens kø-teller: leser ALLE brukeres leveringer.
    'public.push_due_count()',
    -- Headerne tikket sender. Tar imot selve secret key-en som argument.
    'public.push_headers(text)',
    -- Avslutter køen til ett abonnement — skriver i utboksen.
    'public.push_end_queue(uuid, bigint, text)',
    -- Serialiserer én brukers abonnementer (advisory lock). En klient som kunne
    -- kalle den, kunne holdt sine egne synk-runder i kø.
    'public.push_lock(uuid)',
    -- Øktlaget: byggeklosser, ikke RPC-er. `session_alive` og
    -- `current_session_id` leser KALLERENS eget claim, men skal likevel ikke
    -- være en inngang klienten kan kalle direkte.
    'public.session_alive(uuid)',
    'public.current_session_id()',
    'public.prune_device_sessions(uuid)',
    -- Det aktive native settet for én bruker. Kallerne sender sin egen
    -- auth.uid() inn; funksjonen har ingen egen autorisasjonssjekk.
    'public.native_notif_active(uuid)',
    -- Den automatiske tømmingen: sletter ANDRES utløpte søppel, og leser
    -- fristen fra kontoens metadata. Kjøreplanen kaller den; klienten kan ikke.
    'public.purge_expired_trash(uuid)',
    'public.trash_retention(uuid)',
    'public.trash_retention_default()',
    -- Påminnelsene: planleggingen skriver i ANDRES varselhistorikk, og
    -- vurderingen svarer om vilkårlige påminnelser og objekter.
    'public.reminder_plan(uuid, uuid[])',
    'public.reminder_tick()',
    'public.reminder_replan(uuid[])',
    'public.notify_doc_rows(uuid, boolean)',
    'public.reminder_eval(public.reminders, bigint)',
    'public.reminder_json(public.reminders, bigint)',
    'public.reminder_obj_readable(text, uuid, uuid)',
    'public.reminder_zone(uuid, text)'
  ] loop
    oid_ := to_regprocedure(fn);
    if oid_ is null then
      feil := array_append(feil, 'funksjon ' || fn || ' mangler');
    elsif has_function_privilege('authenticated', oid_, 'EXECUTE') then
      feil := array_append(feil, fn || ' er eksponert for authenticated (skal være intern)');
    end if;
  end loop;

  /* RLS-UTTRYKKENE PÅ NOTATTABELLENE SKAL BRUKE `(select auth.uid())`.
     Bar `auth.uid()` er volatil, og planleggeren kan kalle den PER RAD;
     pakket i et skalar-subselect blir den en InitPlan som kjøres én gang per
     statement (Supabases `auth_rls_initplan`). Svaret er det samme — økten er
     den samme gjennom hele statementet — men kostnaden vokser med tabellen.
     Sjekken teller: hver forekomst av `auth.uid()` i policy-uttrykket må være
     en `SELECT auth.uid()`. De eldre tabellenes policyer er utenfor denne
     sjekken; her voktes de nye. */
  for tg in
    with uttrykk as (
      select p.tablename || ':' || p.policyname as navn,
             coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '') as txt
        from pg_policies p
       where p.schemaname = 'public'
         and p.tablename in ('note_projects', 'note_folders', 'notes', 'object_links', 'favorites')
    )
    select navn from uttrykk
     -- antall `auth.uid()` i det hele tatt  vs.  antall som står i et subselect
     where (length(txt) - length(replace(txt, 'auth.uid()', ''))) / length('auth.uid()')
        <> (length(txt) - length(replace(txt, 'SELECT auth.uid()', ''))) / length('SELECT auth.uid()')
  loop
    feil := array_append(feil, 'policyen ' || tg || ' kaller auth.uid() direkte (skal være (select auth.uid()))');
  end loop;

  /* TRIGGERFUNKSJONENE ER IKKE RPC-ER. Alle er `security definer` og gjør
     privilegerte ting uten en egen autorisasjonssjekk, og PostgreSQL gir hver
     ny funksjon EXECUTE til `public` som standard. Sjekken er GENERISK — alt i
     `public` som returnerer `trigger` — så en ny trigger ikke kan komme inn
     uten låsen (users-and-sharing.sql, seksjon 12). */
  for tg in
    select p.oid::regprocedure::text
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
       and (has_function_privilege('authenticated', p.oid, 'EXECUTE')
            or has_function_privilege('anon', p.oid, 'EXECUTE'))
  loop
    feil := array_append(feil, 'triggerfunksjonen ' || tg || ' er kallbar som RPC (skal være intern)');
  end loop;

  -- Vaktene og gravsteinstriggerne: uten dem er skjemaet på plass, men
  -- reglene håndheves ikke.
  foreach tg in array array[
    'universes:universes_guard', 'groups:groups_guard',
    'cards:cards_guard', 'items:items_guard', 'ideas:ideas_guard',
    'note_projects:note_projects_guard', 'note_folders:note_folders_guard',
    'notes:notes_guard', 'notes:notes_recipe_keep',
    'universes:universes_tombstone', 'groups:groups_tombstone',
    'cards:cards_tombstone', 'items:items_tombstone', 'ideas:ideas_tombstone',
    'note_projects:note_projects_tombstone', 'note_folders:note_folders_tombstone',
    'notes:notes_tombstone',
    'universes:universes_insert_guard', 'groups:groups_insert_guard',
    'cards:cards_insert_guard', 'items:items_insert_guard',
    'ideas:ideas_insert_guard',
    'note_projects:note_projects_insert_guard',
    'note_folders:note_folders_insert_guard', 'notes:notes_insert_guard',
    'notes:notes_parent_guard', 'note_folders:note_folders_cascade',
    -- Notat eller oppskrift: `kind` arves og kan ikke krysses (docs/oppskrifter.md).
    'note_projects:note_projects_kind_guard',
    'note_folders:note_folders_sync_kind', 'notes:notes_sync_kind',
    'note_folders:note_folders_kind_check', 'notes:notes_kind_check',
    -- En offentlig oppskriftslenke dør VARIG når oppretteren mister myndigheten.
    'memberships:memberships_recipe_links', 'note_folders:note_folders_recipe_links',
    'notes:notes_recipe_links',
    -- En ny kokebok deles med alle som har oppretterens bibliotek.
    'note_projects:note_projects_recipe_library',
    'object_links:object_links_tombstone', 'object_links:object_links_insert_guard',
    -- Favorittene: vakten, og avslaget når tilgangen er tapt (docs/favoritter.md).
    'favorites:favorites_guard', 'memberships:memberships_favorites', 'groups:groups_favorites',
    'cards:cards_favorites', 'note_folders:note_folders_favorites', 'notes:notes_favorites',
    'universes:universes_owner_seed', 'groups:groups_owner_seed',
    'note_projects:note_projects_owner_seed', 'note_folders:note_folders_owner_seed',
    'notes:notes_owner_seed',
    'memberships:memberships_guard', 'memberships:memberships_last_owner_guard',
    'share_invites:on_share_invite_created',
    -- Søppelkassens klokke: uten den får ingenting en frist, og ingenting
    -- tømmes automatisk (docs/trash.md).
    'universes:universes_zz_trash_clock', 'groups:groups_zz_trash_clock',
    'cards:cards_zz_trash_clock', 'items:items_zz_trash_clock',
    'ideas:ideas_zz_trash_clock', 'note_projects:note_projects_zz_trash_clock',
    'note_folders:note_folders_zz_trash_clock', 'notes:notes_zz_trash_clock',
    -- Påminnelsene avlyses/flyttes med en gang innholdet endres (docs/varsler.md).
    'cards:reminders_after_card', 'items:reminders_after_item'
  ] loop
    select count(*) into n from pg_trigger
     where tgrelid = to_regclass('public.' || split_part(tg, ':', 1))
       and tgname = split_part(tg, ':', 2)
       and not tgisinternal;
    if n = 0 then
      feil := array_append(feil, 'trigger ' || split_part(tg, ':', 2) || ' mangler på public.' || split_part(tg, ':', 1));
    end if;
  end loop;

  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ capability-funksjoner, vakter og triggere på plass';
  end if;
end $$;

\echo '──────── 7. Tabellrettigheter ────────'
do $$
declare
  feil text[] := '{}';
  t text;
begin
  foreach t in array array['universes', 'groups', 'cards', 'items', 'ideas',
                           'note_projects', 'note_folders', 'notes'] loop
    if not has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE') then
      feil := array_append(feil, 'authenticated mangler CRUD på public.' || t);
    end if;
  end loop;
  -- object_links har ingen mutable felter: SELECT/INSERT/DELETE, aldri UPDATE.
  if not has_table_privilege('authenticated', 'public.object_links', 'SELECT, INSERT, DELETE') then
    feil := array_append(feil, 'authenticated mangler SELECT/INSERT/DELETE på public.object_links');
  end if;
  if has_table_privilege('authenticated', 'public.object_links', 'UPDATE') then
    feil := array_append(feil, 'authenticated HAR UPDATE på public.object_links (skal være trukket tilbake)');
  end if;
  -- favorites: fjerning er `active = false`, aldri en sletting.
  if not has_table_privilege('authenticated', 'public.favorites', 'SELECT')
     or not has_table_privilege('authenticated', 'public.favorites', 'INSERT')
     or not has_table_privilege('authenticated', 'public.favorites', 'UPDATE') then
    feil := array_append(feil, 'authenticated mangler SELECT/INSERT/UPDATE på public.favorites');
  end if;
  if has_table_privilege('authenticated', 'public.favorites', 'DELETE') then
    feil := array_append(feil, 'authenticated HAR DELETE på public.favorites (skal være trukket tilbake)');
  end if;
  -- KI-assistentenes tabeller (tokens, tilkoblinger, aktivitet) er HELT lukket
  -- for klientrollene: appen når dem bare gjennom RPC-ene, og MCP-serveren
  -- gjennom sin egen databaseforbindelse.
  foreach t in array array['mcp_clients', 'mcp_grants', 'mcp_auth_requests', 'mcp_tokens', 'mcp_prefs',
                           'mcp_activity', 'mcp_confirmations', 'mcp_request_log', 'mcp_rate'] loop
    if to_regclass('public.' || t) is not null
       and (has_table_privilege('authenticated', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE')
            or has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE')) then
      feil := array_append(feil, 'klientrollene har tilgang til public.' || t || ' (skal være trukket tilbake)');
    end if;
  end loop;
  if not has_table_privilege('authenticated', 'public.profiles', 'SELECT') then
    feil := array_append(feil, 'authenticated mangler SELECT på public.profiles');
  end if;
  if not has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE') then
    feil := array_append(feil, 'authenticated mangler UPDATE(display_name) på public.profiles');
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'email', 'UPDATE') then
    feil := array_append(feil, 'authenticated KAN skrive profiles.email (skal være speilet fra auth)');
  end if;
  /* MINSTEPRIVILEGIUM. Klienten leser disse tabellene, men muterer dem aldri
     direkte — roller og invitasjoner går via RPC-ene, gravsteiner skrives av
     delete-triggerne. Supabases standardprivilegier gir ALL på en ny tabell,
     så hver av dem må være EKSPLISITT trukket tilbake; en glemt REVOKE gir
     ingen rød test noe annet sted. Matrisen står i users-and-sharing.sql. */
  if not has_table_privilege('authenticated', 'public.memberships', 'SELECT, UPDATE') then
    feil := array_append(feil, 'authenticated mangler SELECT/UPDATE på memberships (personlig rekkefølge + realtime)');
  end if;
  foreach t in array array['INSERT', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.memberships', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på memberships (roller skal kun endres av RPC-ene)');
    end if;
  end loop;
  if not has_table_privilege('authenticated', 'public.share_invites', 'SELECT') then
    feil := array_append(feil, 'authenticated mangler SELECT på share_invites (innboksen + realtime)');
  end if;
  foreach t in array array['INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.share_invites', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på share_invites (skal kun gå via RPC-ene)');
    end if;
  end loop;
  if not has_table_privilege('authenticated', 'public.tombstones', 'SELECT') then
    feil := array_append(feil, 'authenticated mangler SELECT på tombstones (fetchServerTombs)');
  end if;
  foreach t in array array['INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.tombstones', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på tombstones (skrives kun av delete-triggerne)');
    end if;
  end loop;

  -- Varsler: SELECT + DELETE, UPDATE kun på `read_at`, og ALDRI INSERT —
  -- rader lages av notify_record(), som setter user_id selv (docs/varsler.md).
  if not has_table_privilege('authenticated', 'public.notifications', 'SELECT, DELETE') then
    feil := array_append(feil, 'authenticated mangler SELECT/DELETE på notifications (historikk + «Tøm varsler»)');
  end if;
  if not has_column_privilege('authenticated', 'public.notifications', 'read_at', 'UPDATE') then
    feil := array_append(feil, 'authenticated mangler UPDATE(read_at) på notifications (lest/ulest)');
  end if;
  if has_table_privilege('authenticated', 'public.notifications', 'INSERT') then
    feil := array_append(feil, 'authenticated KAN INSERT på notifications (skal kun gå via notify_record())');
  end if;
  foreach t in array array['key', 'type', 'at', 'user_id'] loop
    if has_column_privilege('authenticated', 'public.notifications', t, 'UPDATE') then
      feil := array_append(feil, 'authenticated KAN skrive notifications.' || t || ' (kun read_at skal være skrivbar)');
    end if;
  end loop;
  if not has_table_privilege('authenticated', 'public.notification_prefs', 'SELECT') then
    feil := array_append(feil, 'authenticated mangler SELECT på notification_prefs');
  end if;
  foreach t in array array['INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.notification_prefs', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på notification_prefs (skal kun gå via notify_set_prefs())');
    end if;
  end loop;

  -- Web push: SELECT + DELETE på egne abonnementer, aldri INSERT/UPDATE (den
  -- veien går gjennom push_subscribe(), som setter user_id selv). Utboksen har
  -- ingen klientvei i det hele tatt, og senderens to funksjoner må være stengt
  -- for både anon og authenticated — de leser ANDRE brukeres leveringer.
  if not has_table_privilege('authenticated', 'public.push_subscriptions', 'SELECT, DELETE') then
    feil := array_append(feil, 'authenticated mangler SELECT/DELETE på push_subscriptions');
  end if;
  foreach t in array array['INSERT', 'UPDATE'] loop
    if has_table_privilege('authenticated', 'public.push_subscriptions', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på push_subscriptions (skal kun gå via push_subscribe())');
    end if;
  end loop;
  foreach t in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.push_deliveries', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på push_deliveries (utboksen er serverens)');
    end if;
    -- Sidebordet til auth.sessions er like låst som utboksen: en direkte vei
    -- ville latt en klient navngi en økt hen ikke eier.
    if has_table_privilege('authenticated', 'public.device_sessions', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på device_sessions (skal kun gå via session_touch())');
    end if;
    -- Android-appens varselstatus er like låst: en direkte vei ville latt en
    -- klient slå av varslene på en enhet hen ikke eier.
    if has_table_privilege('authenticated', 'public.native_notif_devices', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på native_notif_devices (skal kun gå via native_notif_touch())');
    end if;
    -- Påminnelsene: alt går gjennom RPC-ene, som setter user_id og
    -- kontrollerer lesetilgangen til objektet.
    if has_table_privilege('authenticated', 'public.reminders', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på reminders (skal kun gå via reminder_*())');
    end if;
  end loop;
  foreach t in array array['public.push_claim(integer, bigint)', 'public.push_report(jsonb)',
                           'public.push_tick()', 'public.push_enqueue(uuid)'] loop
    if to_regprocedure(t) is null then
      feil := array_append(feil, 'funksjon ' || t || ' mangler');
    else
      if has_function_privilege('authenticated', to_regprocedure(t), 'EXECUTE') then
        feil := array_append(feil, t || ': authenticated HAR EXECUTE (skal være trukket tilbake)');
      end if;
      if has_function_privilege('anon', to_regprocedure(t), 'EXECUTE') then
        feil := array_append(feil, t || ': anon HAR EXECUTE (skal være trukket tilbake)');
      end if;
    end if;
  end loop;

  -- De offentlige oppskriftslenkene: INGEN direkte vei for noen. Nøklene er
  -- hemmeligheter; alt går gjennom RPC-ene (docs/oppskrifter.md).
  foreach t in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.recipe_links', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på recipe_links (skal kun gå via recipe_link_*)');
    end if;
  end loop;
  -- …og den ENE RPC-en anon skal kunne kalle: lesingen bak en offentlig lenke.
  if to_regprocedure('public.recipe_public_get(text)') is null then
    feil := array_append(feil, 'RPC public.recipe_public_get(text) mangler');
  elsif not has_function_privilege('anon', to_regprocedure('public.recipe_public_get(text)'), 'EXECUTE') then
    feil := array_append(feil, 'anon mangler EXECUTE på recipe_public_get (den offentlige oppskriftsvisningen)');
  end if;
  -- … og bakgrunnsjobbens lesing på Android, som sjekker hentenøkkelen selv.
  if to_regprocedure('public.native_fetch(text, text)') is null then
    feil := array_append(feil, 'RPC public.native_fetch(text, text) mangler');
  elsif not has_function_privilege('anon', to_regprocedure('public.native_fetch(text, text)'), 'EXECUTE') then
    feil := array_append(feil, 'anon mangler EXECUTE på native_fetch (Android-appens bakgrunnshenting)');
  end if;
  if to_regprocedure('public.native_fetch_hash(text)') is null then
    feil := array_append(feil, 'funksjon public.native_fetch_hash(text) mangler');
  elsif has_function_privilege('anon', to_regprocedure('public.native_fetch_hash(text)'), 'EXECUTE')
     or has_function_privilege('authenticated', to_regprocedure('public.native_fetch_hash(text)'), 'EXECUTE') then
    feil := array_append(feil, 'public.native_fetch_hash(text): kallbar som RPC (skal være intern)');
  end if;
  -- Innlogging med QR-kode (seksjon 8i): start og status er åpne for anon
  -- (seksjon 5). Innløsningen er bare for edge-funksjonen, og tabellen nås
  -- ikke direkte av noen.
  if to_regprocedure('public.login_request_claim(text, text)') is null then
    feil := array_append(feil, 'funksjon public.login_request_claim(text, text) mangler');
  elsif has_function_privilege('anon', to_regprocedure('public.login_request_claim(text, text)'), 'EXECUTE')
     or has_function_privilege('authenticated', to_regprocedure('public.login_request_claim(text, text)'), 'EXECUTE') then
    feil := array_append(feil, 'public.login_request_claim: kallbar av klienter (skal bare være for service_role)');
  end if;
  foreach t in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('anon', 'public.login_requests', t)
       or has_table_privilege('authenticated', 'public.login_requests', t) then
      feil := array_append(feil, 'klienter KAN ' || t || ' på login_requests (skal kun gå via login_request_*)');
    end if;
  end loop;
  -- Ingen faste passord: triggeren som tømmer dem, og ingen konto med ett.
  if not exists (select 1 from pg_trigger
                  where tgname = 'users_no_password' and tgrelid = 'auth.users'::regclass) then
    feil := array_append(feil, 'trigger users_no_password mangler (faste passord er ikke sperret)');
  end if;
  if exists (select 1 from auth.users where coalesce(encrypted_password, '') <> '') then
    feil := array_append(feil, 'det finnes kontoer med et fast passord');
  end if;
  -- En avslått enhet mister hentenøkkelen i samme skriving.
  if not exists (select 1 from pg_trigger
                  where tgname = 'native_notif_devices_fetch_off'
                    and tgrelid = 'public.native_notif_devices'::regclass) then
    feil := array_append(feil, 'trigger native_notif_devices_fetch_off mangler');
  end if;
  foreach t in array array['public.recipe_obj_live(text, uuid)', 'public.recipe_link_row(text, uuid)',
                           'public.recipe_link_authorize(text, uuid)',
                           'public.recipe_public_items(uuid, uuid)',
                           'public.recipe_obj_book(text, uuid)', 'public.recipe_links_lock(uuid)',
                           'public.recipe_links_sweep(uuid)', 'public.recipe_links_settle(uuid, uuid)'] loop
    if to_regprocedure(t) is null then
      feil := array_append(feil, 'funksjon ' || t || ' mangler');
    elsif has_function_privilege('anon', to_regprocedure(t), 'EXECUTE')
       or has_function_privilege('authenticated', to_regprocedure(t), 'EXECUTE') then
      feil := array_append(feil, t || ': kallbar som RPC (skal være intern)');
    end if;
  end loop;

  -- Kokebokbiblioteket: ingen direkte vei til tabellen, og hjelperne som gir
  -- og tar roller er interne.
  foreach t in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.recipe_library_shares', t) then
      feil := array_append(feil, 'authenticated KAN ' || t || ' på recipe_library_shares (skal kun gå via recipe_library_*)');
    end if;
  end loop;
  foreach t in array array['public.recipe_library_lock(uuid, uuid)',
                           'public.recipe_library_lock_all(uuid[])',
                           'public.recipe_library_books(uuid)',
                           'public.recipe_library_lock_share(uuid, uuid)',
                           'public.recipe_library_end_account(uuid)',
                           'public.recipe_library_grant_book(uuid, uuid, text, uuid)',
                           'public.recipe_library_apply(uuid)',
                           'public.recipe_library_take_back(uuid)',
                           'public.recipe_library_list(uuid)',
                           'public.recipe_library_owner_held(uuid, uuid)',
                           'public.note_project_individual_member(uuid, uuid)',
                           'public.owner_set_lock_all(text, uuid[])',
                           'public.recipe_library_account_parties(uuid)',
                           'public.owner_gate(text, uuid)',
                           'public.can_favorite(text, uuid, uuid)',
                           'public.favorites_sweep(text, uuid, uuid)',
                           'public.favorites_access_lock(boolean)'] loop
    if to_regprocedure(t) is null then
      feil := array_append(feil, 'funksjon ' || t || ' mangler');
    elsif has_function_privilege('anon', to_regprocedure(t), 'EXECUTE')
       or has_function_privilege('authenticated', to_regprocedure(t), 'EXECUTE') then
      feil := array_append(feil, t || ': kallbar som RPC (skal være intern)');
    end if;
  end loop;

  -- anon skal ikke se noe som helst.
  foreach t in array array[
    'profiles', 'universes', 'groups', 'cards', 'items', 'ideas',
    'note_projects', 'note_folders', 'notes', 'note_updates',
    'note_versions', 'object_links', 'favorites',
    'memberships', 'share_invites', 'tombstones',
    'notifications', 'notification_prefs', 'push_subscriptions', 'push_deliveries',
    'device_sessions', 'native_notif_devices', 'reminders', 'recipe_links', 'recipe_library_shares'
  ] loop
    if has_table_privilege('anon', 'public.' || t, 'SELECT') then
      feil := array_append(feil, 'anon har SELECT på public.' || t);
    end if;
  end loop;

  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ rettighetene er som forventet for authenticated og anon';
  end if;
end $$;

\echo '──────── 8. Realtime-publikasjon ────────'
do $$
declare
  feil text[] := '{}';
  t text; n int;
begin
  -- Klienten abonnerer på postgres_changes for disse (app.js:
  -- startCloudRealtime). Utenfor Supabase finnes ikke publikasjonen — da
  -- hoppes sjekken over, akkurat som i users-and-sharing.sql.
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice '  – ingen supabase_realtime-publikasjon (ikke Supabase) — hoppet over';
    return;
  end if;
  foreach t in array array[
    'universes', 'groups', 'cards', 'items', 'ideas',
    'note_projects', 'note_folders', 'notes', 'note_updates', 'object_links',
    'memberships', 'share_invites'
  ] loop
    select count(*) into n from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t;
    if n = 0 then
      feil := array_append(feil, 'public.' || t || ' er ikke med i supabase_realtime');
    end if;
  end loop;
  -- Slettehendelser går til alle som lytter, med primærnøkkelen (docs/favoritter.md).
  if exists (select 1 from pg_publication_tables
              where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'favorites') then
    feil := array_append(feil, 'public.favorites ligger i supabase_realtime (røper hvem som har hvilken favoritt)');
  end if;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ alle tabellene klienten lytter på er i supabase_realtime';
  end if;
end $$;

\echo '──────── 8b. Rekker vi auth.sessions? ────────'
/* Fjern-utlogging virker bare hvis EIEREN av `revoke_my_session()` faktisk kan
   lese og slette i `auth.sessions`. Den tabellen tilhører Supabase Auth, ikke
   oss, og rettigheten der er den ENE forutsetningen ingen annen test kan se:
   funksjonen finnes, granten ser riktig ut, og likevel ville hvert kall feilet.

   Dette er en ADVARSEL, ikke en port. Grunnen er hva som faktisk ryker: appen
   kjører uansett — `session_alive()` svarer «levende» om den ikke får lese, og
   klienten viser en feil på selve knappen — så det er ÉN funksjon som mangler,
   ikke en halvmigrert database. Å stanse hele releasen for det ville vært
   uforholdsmessig, og verre for brukeren enn den knappen den gjelder.

   Sjekken kjøres som migreringsrollen — den samme som eier funksjonene, siden
   det er den som kjørte `create function`. */
do $$
declare mangler text[] := '{}'; n bigint;
begin
  if to_regclass('auth.sessions') is null then
    mangler := array_append(mangler, 'auth.sessions finnes ikke (ingen Supabase Auth?)');
  else
    begin
      execute 'select count(*) from auth.sessions' into n;
    exception when others then
      mangler := array_append(mangler, 'kan ikke LESE auth.sessions (' || sqlerrm || ')');
    end;
    if not has_table_privilege(current_user, 'auth.sessions', 'DELETE') then
      mangler := array_append(mangler, 'mangler DELETE på auth.sessions');
    end if;
  end if;
  if array_length(mangler, 1) > 0 then
    raise warning E'«Innloggede enheter» virker ikke fullt ut som %: %\n  Resten av appen er upåvirket. Se docs/accounts.md.',
      current_user, array_to_string(mangler, '; ');
  else
    raise notice '  ✓ auth.sessions er lesbar og slettbar for %', current_user;
  end if;
end $$;

\echo '──────── 9. Virker det? (get_my_doc som innlogget bruker) ────────'
-- En uuid som aldri kan tilhøre en ekte konto (auth.users bruker v4).
-- Kallet er `stable` og leser kun; transaksjonen er read-only.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000"}', true);
set local role authenticated;

do $$
declare
  feil text[] := '{}';
  doc jsonb;
  k text;
begin
  begin
    doc := public.get_my_doc();
  exception when others then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) ||
      'get_my_doc() KASTET: ' || sqlerrm || E'\n', false);
    return;
  end;

  foreach k in array array['user', 'universes', 'groups', 'cards', 'items',
                           'invites_in', 'invites_out',
                           -- Signalet en Android-app leser hver synk-runde for å
                           -- oppdage at en annen enhet slo varslene av her.
                           'notif_revoked'] loop
    if not (doc ? k) then feil := array_append(feil, 'get_my_doc(): mangler nøkkelen «' || k || '»'); end if;
  end loop;

  -- En ukjent bruker skal få et TOMT doc. Får den rader, lekker RLS/joinene.
  foreach k in array array['universes', 'groups', 'cards', 'items',
                           'invites_in', 'invites_out'] loop
    if jsonb_array_length(coalesce(doc -> k, '[]'::jsonb)) <> 0 then
      feil := array_append(feil, 'get_my_doc(): «' || k || '» er ikke tom for en ukjent bruker — LEKKASJE');
    end if;
  end loop;

  -- Capability-funksjonene svarer uten å kaste (get_my_doc kaller dem per rad).
  if public.universe_caps('00000000-0000-0000-0000-000000000000',
                          '00000000-0000-0000-0000-000000000000') is null then
    feil := array_append(feil, 'universe_caps() returnerte null');
  end if;
  if public.group_caps('00000000-0000-0000-0000-000000000000',
                       '00000000-0000-0000-0000-000000000000') is null then
    feil := array_append(feil, 'group_caps() returnerte null');
  end if;

  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ get_my_doc() svarer med et tomt, komplett doc for en ukjent bruker';
  end if;
end $$;

reset role;

\echo '──────── 10. Virker RLS? (anon slipper ikke inn) ────────'
set local role anon;
do $$
declare feil text[] := '{}';
begin
  begin
    perform 1 from public.universes limit 1;
    feil := array_append(feil, 'anon fikk lese public.universes');
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.profiles limit 1;
    feil := array_append(feil, 'anon fikk lese public.profiles');
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.recipe_links limit 1;
    feil := array_append(feil, 'anon fikk lese public.recipe_links');
  exception when insufficient_privilege then null;
  end;
  -- Den offentlige oppskriftsvisningen: anon SKAL slippe inn her, og en ukjent
  -- nøkkel gir null — ikke en feil, og ikke noe innhold.
  begin
    if public.recipe_public_get(repeat('x', 43)) is not null then
      feil := array_append(feil, 'recipe_public_get svarte med innhold på en ukjent nøkkel');
    end if;
  exception when others then
    feil := array_append(feil, 'anon fikk ikke kalle recipe_public_get(): ' || sqlerrm);
  end;
  -- Android-appens bakgrunnshenting: anon SKAL slippe inn, og en ukjent
  -- hentenøkkel gir bare «revoked» — ingen data.
  begin
    if public.native_fetch(repeat('x', 43)) is distinct from '{"ok": false, "reason": "revoked"}'::jsonb then
      feil := array_append(feil, 'native_fetch svarte noe annet enn «revoked» på en ukjent nøkkel');
    end if;
  exception when others then
    feil := array_append(feil, 'anon fikk ikke kalle native_fetch(): ' || sqlerrm);
  end;
  begin
    perform public.get_my_doc();
    feil := array_append(feil, 'anon fikk kalle get_my_doc()');
  exception when insufficient_privilege then null;
           when others then null;  -- «ikke innlogget» er også avvisning
  end;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  else
    raise notice '  ✓ anon avvises på tabeller og RPC — og når bare den offentlige oppskriftslesingen og Android-hentingen';
  end if;
end $$;
reset role;

\echo '──────── 11. Kjøreplanen (pg_cron) ────────'
-- Det som skjer når appen er LUKKET, kjøres av kjøreplanen i databasen:
-- varseltikket og den automatiske tømmingen av søppelkassene. Migreringen
-- legger jobbene inn, men lar en feil der passere (en manglende rettighet skal
-- ikke velte resten av migreringen) — så det er HER det må stoppe: uten jobben
-- blir ingenting tømt før brukeren selv åpner appen.
--
-- Produksjonen kjører med `-v require_cron=1` (release.yml): da er en manglende
-- pg_cron en feil, og hver jobb må finnes, være aktiv og kjøre det den skal.
-- Den lokale testsuiten har ingen pg_cron og sender ikke flagget; der hoppes
-- seksjonen over. Har en lokal database pg_cron likevel, sjekkes jobbene.
--
-- Lista er hver `cron.schedule(...)` i users-and-sharing.sql, med samme
-- navn, kjøreplan og kommando; `tests/db-contract.test.js` holder dem i takt.
\if :{?require_cron}
\else
\set require_cron 0
\endif
select set_config('huskis.smoke_require_cron', :'require_cron', true);
do $$
declare
  feil text[] := '{}';
  kreves boolean := current_setting('huskis.smoke_require_cron', true) in ('1', 'on', 'true');
  j record;
  r record;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    if kreves then
      feil := array_append(feil, 'pg_cron er ikke installert — varseltikket og tømmingen av søppelkassene kjører aldri');
    else
      raise notice '  – ingen pg_cron her (lokal database): hoppes over';
    end if;
  else
    for j in select * from (values
      ('huskis-push-tick',   '* * * * *',  'select public.push_tick()'),
      ('huskis-login-cleanup', '* * * * *', 'select public.login_request_cleanup()'),
      ('huskis-trash-purge', '* * * * *',  'select public.purge_expired_trash()'),
      ('huskis-mcp-cleanup', '17 * * * *', 'select public.mcp_cleanup()')
    ) as v(navn, plan, kommando) loop
      select c.schedule, c.command, c.active into r from cron.job c where c.jobname = j.navn;
      if not found then
        feil := array_append(feil, 'kjøreplanen mangler jobben «' || j.navn || '» (migreringen fikk ikke lagt den inn — se advarslene i migreringsloggen)');
      elsif not r.active then
        feil := array_append(feil, 'jobben «' || j.navn || '» finnes, men er slått av');
      elsif r.command <> j.kommando or r.schedule <> j.plan then
        feil := array_append(feil, 'jobben «' || j.navn || '» kjører «' || r.command || '» etter «' || r.schedule
          || '», ventet «' || j.kommando || '» etter «' || j.plan || '»');
      else
        raise notice '  ✓ %: aktiv, etter «%»', j.navn, j.plan;
      end if;
    end loop;
  end if;
  if array_length(feil, 1) > 0 then
    perform set_config('huskis.smoke_feil',
      current_setting('huskis.smoke_feil', true) || array_to_string(feil, E'\n') || E'\n', false);
  end if;
end $$;

\echo '──────── Resultat ────────'
do $$
declare f text := coalesce(current_setting('huskis.smoke_feil', true), '');
begin
  if f <> '' then
    raise exception E'Smoke-testen FEILET — databasen er ikke klar for den nye klienten:\n%', f;
  end if;
  raise notice '✅ Smoke-test grønn: skjema, rettigheter, policyer, triggere og RPC-er er på plass og svarer.';
end $$;

rollback;
