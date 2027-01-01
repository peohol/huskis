package no.huskis.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * Hva bakgrunnsjobben skal gjøre med alarmene, gitt serverens svar.
 *
 * <p>Ren logikk uten Android: inn går svaret fra {@code native_fetch}, malen
 * appen sist ga jobben, alarmene pluginen har lagret og klokka; ut kommer
 * alarmene som skal legges inn og ID-ene som skal avlyses. Selve
 * planleggingen gjør {@link ReminderFetchJob} gjennom pluginens egne klasser.</p>
 *
 * <p>Alarmen bygges NØYAKTIG som {@code nativeAlarm()} i app.js — samme ID
 * ({@link #notifId}), samme tekst, samme {@code extra} — så appens neste
 * speiling ser den som allerede planlagt. Se docs/varsler.md, «Android henter
 * påminnelser mens appen er lukket».</p>
 *
 * <p>Jobben rører bare PÅMINNELSER i serverens nøkkelform
 * ({@code remind…|r<id>.<ts>[.<utsatt>]}). Standardvarslene og brukerens egne
 * «Utsett»-kopier ({@code …|s<tid>}) er appens, og står urørt.</p>
 */
public final class HuskisReminderSync {

    private HuskisReminderSync() { }

    /** En påminnelse i serverens nøkkelform. */
    static final Pattern SERVER_KEY = Pattern.compile(
            "^remind(?:At|Due|Start)\\|[^|]*\\|[^|]*\\|[^|]*\\|r([0-9a-fA-F-]{36})\\.\\d+(?:\\.\\d+)?$");

    private static final String VEGG_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS";

    /** Resultatet: alarmer som skal legges inn, og ID-er som skal avlyses. */
    public static final class Plan {
        public final List<JSONObject> schedule = new ArrayList<>();
        public final List<Integer> cancel = new ArrayList<>();
    }

    /**
     * FNV-1a over UTF-16-enhetene, 31 bit — {@code nativeNotifId()} i app.js.
     * Javas {@code charAt} gir de samme enhetene som JS' {@code charCodeAt}, og
     * int-multiplikasjonen er {@code Math.imul}.
     */
    public static int notifId(String sig) {
        int h = 0x811c9dc5;
        for (int i = 0; i < sig.length(); i++) {
            h ^= sig.charAt(i);
            h *= 0x01000193;
        }
        return h & 0x7fffffff;
    }

    /** {@code nativeNotifSig()} i app.js: nøkkel, tidspunkt og tekst. */
    public static String sig(String key, long at, String title, String body) {
        return key + "@" + at + "|" + title + "|" + body;
    }

    /** {@code notifWallClock()} i app.js: lokal veggtid i {@code tz}, med millisekunder. */
    public static String wall(long ms, TimeZone tz) {
        SimpleDateFormat sdf = new SimpleDateFormat(VEGG_FORMAT, Locale.US);
        sdf.setTimeZone(tz);
        return sdf.format(new Date(ms));
    }

    /**
     * Gjelder et svar fortsatt? Bare når nøkkelen runden startet med, ennå er
     * den lagrede: en utlogging, et brukerbytte eller en ny nøkkel mens
     * nettkallet pågikk gjør svaret til en annens ({@link ReminderFetchJob}).
     */
    public static boolean answerApplies(String startedWith, String current) {
        return startedWith != null && !startedWith.isEmpty() && startedWith.equals(current);
    }

    /** Det jobben har lagret, lest under låsen ETTER nettkallet. */
    public static final class State {
        final String key, template, pending;

        public State(String key, String template, String pending) {
            this.key = key;
            this.template = template;
            this.pending = pending;
        }
    }

    /** Hva jobben skal gjøre med et svar. */
    public static final class Outcome {
        /** Glem nøkkelen og ta jobben ned. */
        public final boolean forget;
        /** Alarmene som skal endres, eller null når ingen alarm skal røres. */
        public final Plan plan;
        /** Resultatet som noteres, eller null når runden ikke skal etterlate spor. */
        public final String result;

        private Outcome(boolean forget, Plan plan, String result) {
            this.forget = forget;
            this.plan = plan;
            this.result = result;
        }
    }

    /** Pluginens lagrede alarmer, lest bare når svaret faktisk skal brukes. */
    public interface Stored {
        Map<String, String> read() throws JSONException;
    }

    /**
     * Hele avgjørelsen etter nettkallet, i den rekkefølgen som teller: gjelder
     * svaret fortsatt, kom det noe, er nøkkelen trukket — og først da alarmene.
     *
     * @param startedWith nøkkelen runden startet med
     * @param answer      serverens svar, null ved nettfeil
     */
    public static Outcome apply(String startedWith, State state, JSONObject answer, Stored stored,
                                long now, TimeZone tz) throws JSONException {
        if (!answerApplies(startedWith, state.key)) return new Outcome(false, null, null);
        if (answer == null) return new Outcome(false, null, "network");
        if (!answer.optBoolean("ok", false)) {
            String reason = answer.optString("reason", "");
            if ("revoked".equals(reason)) return new Outcome(true, null, null);
            return new Outcome(false, null, reason.isEmpty() ? "refused" : reason);
        }
        Plan plan = plan(answer, new JSONObject(state.template), stored.read(),
                new JSONObject(state.pending), now, tz);
        return new Outcome(false, plan, "ok:" + plan.schedule.size() + "+" + plan.cancel.size() + "-");
    }

    /** {@code plan} uten ventende endringer på telefonen. */
    public static Plan plan(JSONObject response, JSONObject template, Map<String, String> stored,
                            long now, TimeZone tz) throws JSONException {
        return plan(response, template, stored, null, now, tz);
    }

    /**
     * @param response svaret fra {@code native_fetch} ({@code ok: true})
     * @param template malen fra appen: {@code alarm} (de faste feltene),
     *                 {@code labels} (tekst per type), {@code noName},
     *                 {@code horizonMs} og {@code maxAlarms}
     * @param stored   pluginens lagrede alarmer: id → JSON slik pluginen lagret den
     * @param pending  appens ventende påminnelsesendringer: rid → ts (opprettet,
     *                 endret eller slettet på telefonen, ennå ikke bekreftet av
     *                 serveren). Har serveren en eldre versjon — eller ingen — av
     *                 en slik påminnelse, er TELEFONEN fasiten for den: jobben
     *                 verken avlyser, flytter eller legger inn alarmer for den.
     */
    public static Plan plan(JSONObject response, JSONObject template, Map<String, String> stored,
                            JSONObject pending, long now, TimeZone tz) throws JSONException {
        Plan plan = new Plan();
        JSONObject labels = template.optJSONObject("labels");
        JSONObject alarmMal = template.optJSONObject("alarm");
        if (labels == null || alarmMal == null) return plan;
        String noName = template.optString("noName", "");
        long horisont = now + template.optLong("horizonMs", 30L * 86400000L);
        int maks = template.optInt("maxAlarms", 120);

        JSONArray rems = response.optJSONArray("reminders");
        // Hvilke påminnelser telefonen vet mer om enn serveren.
        Map<String, Long> serverTs = new HashMap<>();
        if (rems != null) {
            for (int i = 0; i < rems.length(); i++) {
                JSONObject r = rems.optJSONObject(i);
                if (r != null) serverTs.put(r.optString("rid", "").toLowerCase(Locale.ROOT), r.optLong("ts", -1));
            }
        }
        Set<String> fryst = new HashSet<>();
        if (pending != null) {
            for (java.util.Iterator<String> it = pending.keys(); it.hasNext(); ) {
                String rid = it.next();
                String k = rid.toLowerCase(Locale.ROOT);
                Long hos = serverTs.get(k);
                if (hos == null || pending.optLong(rid, Long.MAX_VALUE) > hos) fryst.add(k);
            }
        }

        // Det serveren sier: forekomstene som skal ringe nå.
        Map<Integer, JSONObject> vil = new HashMap<>();
        List<JSONObject> ønsket = new ArrayList<>();
        if (rems != null) {
            for (int i = 0; i < rems.length(); i++) {
                JSONObject r = rems.optJSONObject(i);
                if (r == null) continue;
                if (fryst.contains(r.optString("rid", "").toLowerCase(Locale.ROOT))) continue;
                String key = r.optString("key", "");
                long at = r.optLong("at", 0);
                if (key.isEmpty() || !SERVER_KEY.matcher(key).matches()) continue;
                if (at <= now || at > horisont) continue;
                String body = labels.optString(r.optString("type", ""), "");
                if (body.isEmpty()) continue;   // ukjent type: ingen tekst å vise
                String name = r.optString("name", "");
                String title = name.isEmpty() ? noName : name;
                int id = notifId(sig(key, at, title, body));
                JSONObject a = new JSONObject(alarmMal.toString());
                a.put("id", id);
                a.put("title", title);
                a.put("body", body);
                JSONObject sch = a.optJSONObject("schedule");
                if (sch == null) { sch = new JSONObject(); a.put("schedule", sch); }
                sch.put("at", HuskisWallClock.millisToStored(at));
                JSONObject extra = new JSONObject();
                extra.put("objType", r.optString("objType", ""));
                extra.put("objId", r.optString("objId", ""));
                extra.put("key", key);
                extra.put("wall", wall(at, tz));
                a.put("extra", extra);
                if (vil.put(id, a) == null) ønsket.add(a);
            }
        }

        // Det telefonen har: framtidige alarmer, og hvilke av dem som er våre å rydde i.
        Set<Integer> finnes = new HashSet<>();
        int framtidige = 0;
        for (Map.Entry<String, String> e : stored.entrySet()) {
            int id;
            try { id = Integer.parseInt(e.getKey()); } catch (NumberFormatException x) { continue; }
            JSONObject o;
            try { o = new JSONObject(e.getValue()); } catch (JSONException | NullPointerException x) { continue; }
            if (o.optBoolean("cancelled", false)) continue;
            JSONObject sch = o.optJSONObject("schedule");
            long at = sch == null ? HuskisWallClock.UGYLDIG : HuskisWallClock.storedToMillis(sch.optString("at", null));
            if (at == HuskisWallClock.UGYLDIG || at <= now) continue;   // har ringt: ikke rør
            finnes.add(id);
            framtidige++;
            JSONObject extra = o.optJSONObject("extra");
            String key = extra == null ? "" : extra.optString("key", "");
            java.util.regex.Matcher m = SERVER_KEY.matcher(key);
            if (!m.matches()) continue;                                // ikke en påminnelse fra serveren
            if (fryst.contains(m.group(1).toLowerCase(Locale.ROOT))) continue;   // telefonen er fasiten
            /* Avlys en påminnelsesalarm serveren ikke vil ha akkurat slik:
               påminnelsen er borte, ringer ikke lenger (avkrysset, tapt tilgang),
               eller har fått en annen forekomst (ny frist, ny tekst). */
            if (!vil.containsKey(id)) {
                plan.cancel.add(id);
                framtidige--;
            }
        }

        // Det som mangler, tidligste først, innenfor taket appen selv holder.
        Collections.sort(ønsket, (x, y) -> Long.compare(
                HuskisWallClock.storedToMillis(x.optJSONObject("schedule").optString("at")),
                HuskisWallClock.storedToMillis(y.optJSONObject("schedule").optString("at"))));
        for (JSONObject a : ønsket) {
            int id = a.optInt("id");
            if (finnes.contains(id) && !plan.cancel.contains(id)) continue;   // allerede planlagt
            if (framtidige >= maks) break;
            plan.schedule.add(a);
            framtidige++;
        }
        return plan;
    }
}
