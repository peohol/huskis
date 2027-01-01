package no.huskis.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.HashMap;
import java.util.Map;
import java.util.TimeZone;

/**
 * Bakgrunnsjobbens beslutninger ({@link HuskisReminderSync}), uten Android.
 *
 * <p>ID-funksjonen testes mot de publiserte FNV-1a-vektorene og mot den SAMME
 * fasiten som app.js (tests/native-ids.json leses ikke her; tallene står i
 * begge testene, regnet ut av en egen implementasjon). Resten er reglene: hva
 * som legges inn, hva som avlyses, og hva jobben aldri rører.</p>
 */
public class HuskisReminderSyncTest {

    private static final TimeZone OSLO = TimeZone.getTimeZone("Europe/Oslo");
    /** 2026-12-15T12:00:00Z. */
    private static final long NOW = 1797336000000L;
    private static final String RID = "e1000000-0000-0000-0000-000000000001";
    private static final String RID2 = "e1000000-0000-0000-0000-000000000002";
    /** Serverens versjon av påminnelsen, og to nyere versjoner bare telefonen har. */
    private static final long T1 = 1797300000000L, T2 = 1797310000000L, T3 = 1797320000000L;
    private static final String KEY = "remindAt|item|4c000000-8888-0000-0000-000000000002|2026-12-15T15:00|r" + RID + "." + T1;
    private static final String KEY_T2 = "remindAt|item|4c000000-8888-0000-0000-000000000002|2026-12-15T16:00|r" + RID + "." + T2;

    private static JSONObject mal() throws Exception {
        return new JSONObject()
                .put("alarm", new JSONObject()
                        .put("schedule", new JSONObject().put("at", "").put("allowWhileIdle", true))
                        .put("isExactNotification", false)
                        .put("largeIcon", "ic_huskis_notification")
                        .put("channelId", "huskis-notif-v1")
                        .put("foreground", true))
                .put("labels", new JSONObject().put("remindAt", "Påminnelse").put("remindDue", "Påminnelse før frist"))
                .put("noName", "Uten navn")
                .put("horizonMs", 30L * 86400000L)
                .put("maxAlarms", 120);
    }

    private static JSONObject svar(JSONObject... rems) throws Exception {
        JSONArray a = new JSONArray();
        for (JSONObject r : rems) a.put(r);
        return new JSONObject().put("ok", true).put("now", NOW).put("reminders", a);
    }

    private static JSONObject rem(String rid, String key, long at, String name) throws Exception {
        return new JSONObject().put("rid", rid).put("ts", T1).put("key", key).put("type", "remindAt")
                .put("objType", "item").put("objId", "4c000000-8888-0000-0000-000000000002")
                .put("name", name).put("value", "2026-12-15T15:00").put("at", at);
    }

    private static String lagret(int id, String key, long at) throws Exception {
        return new JSONObject().put("id", id).put("title", "x").put("body", "y")
                .put("schedule", new JSONObject().put("at", HuskisWallClock.millisToStored(at)))
                .put("extra", new JSONObject().put("key", key)).toString();
    }

    @Test
    public void idErFnv1aSomIAppen() {
        // Publiserte FNV-1a 32-vektorer, maskert til 31 bit.
        assertEquals(0xe40c292c & 0x7fffffff, HuskisReminderSync.notifId("a"));
        assertEquals(0xbf9cf968 & 0x7fffffff, HuskisReminderSync.notifId("foobar"));
        // Med norske tegn (UTF-16-enheter), regnet av en egen implementasjon.
        assertEquals(496223108, HuskisReminderSync.notifId("Ringe tannlegen|Påminnelse"));
        assertEquals(502767069, HuskisReminderSync.notifId(
                "remindAt|item|x|2026-12-16T09:00|r1.2@1797000000000|Kjøpe gave|Påminnelse"));
    }

    @Test
    public void enNyPåminnelseBlirEnAlarmSomAppensEgen() throws Exception {
        long at = NOW + 3 * 3600000L;   // 15:00 UTC = 16:00 i Oslo
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(rem(RID, KEY, at, "Kjøpe gave")), mal(), new HashMap<>(), NOW, OSLO);
        assertEquals(1, p.schedule.size());
        assertEquals(0, p.cancel.size());
        JSONObject a = p.schedule.get(0);
        assertEquals(HuskisReminderSync.notifId(KEY + "@" + at + "|Kjøpe gave|Påminnelse"), a.getInt("id"));
        assertEquals("Kjøpe gave", a.getString("title"));
        assertEquals("Påminnelse", a.getString("body"));
        assertEquals("2026-12-15T15:00:00.000Z", a.getJSONObject("schedule").getString("at"));
        assertTrue(a.getJSONObject("schedule").getBoolean("allowWhileIdle"));
        assertEquals("huskis-notif-v1", a.getString("channelId"));
        JSONObject extra = a.getJSONObject("extra");
        assertEquals(KEY, extra.getString("key"));
        assertEquals("2026-12-15T16:00:00.000", extra.getString("wall"));
    }

    @Test
    public void utenNavnFårMalensTekst() throws Exception {
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(rem(RID, KEY, NOW + 3600000L, "")), mal(), new HashMap<>(), NOW, OSLO);
        assertEquals("Uten navn", p.schedule.get(0).getString("title"));
    }

    @Test
    public void allereddePlanlagtLeggesIkkeInnPåNytt() throws Exception {
        long at = NOW + 3600000L;
        int id = HuskisReminderSync.notifId(KEY + "@" + at + "|Kjøpe gave|Påminnelse");
        Map<String, String> s = new HashMap<>();
        s.put(String.valueOf(id), lagret(id, KEY, at));
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(svar(rem(RID, KEY, at, "Kjøpe gave")), mal(), s, NOW, OSLO);
        assertEquals(0, p.schedule.size());
        assertEquals(0, p.cancel.size());
    }

    @Test
    public void slettetEllerAvkryssetAvlyses() throws Exception {
        Map<String, String> s = new HashMap<>();
        s.put("111", lagret(111, KEY, NOW + 3600000L));
        String key2 = "remindAt|item|y|2026-12-15T18:00|r" + RID2 + ".5";
        s.put("222", lagret(222, key2, NOW + 7200000L));
        // RID finnes ikke lenger; RID2 lever, men ringer ikke (bare rid).
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(new JSONObject().put("rid", RID2)), mal(), s, NOW, OSLO);
        assertTrue(p.cancel.contains(111));
        assertTrue(p.cancel.contains(222));
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void flyttetForekomstErstatterDenGamle() throws Exception {
        long gammel = NOW + 3600000L, ny = NOW + 2 * 3600000L;
        Map<String, String> s = new HashMap<>();
        s.put("333", lagret(333, KEY, gammel));
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(svar(rem(RID, KEY, ny, "Kjøpe gave")), mal(), s, NOW, OSLO);
        assertEquals(1, p.cancel.size());
        assertEquals(333, (int) p.cancel.get(0));
        assertEquals(1, p.schedule.size());
    }

    @Test
    public void standardvarslerUtsettelserOgRingteRøresAldri() throws Exception {
        Map<String, String> s = new HashMap<>();
        s.put("1", lagret(1, "dueOver|item|x|2026-12-20", NOW + 3600000L));           // standardvarsel
        s.put("2", lagret(2, KEY + "|s1797340000000", NOW + 3600000L));                 // brukerens «Utsett»
        s.put("3", lagret(3, KEY, NOW - 60000L));                                       // har ringt
        s.put("4", new JSONObject(lagret(4, KEY, NOW + 3600000L)).put("cancelled", true).toString());
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(svar(), mal(), s, NOW, OSLO);
        assertEquals(0, p.cancel.size());
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void fortidUtenforHorisontOgUkjentTypeHoppesOver() throws Exception {
        JSONObject ukjent = rem(RID2, "remindStart|item|z|2026-12-16T09:00|r" + RID2 + ".9", NOW + 3600000L, "x")
                .put("type", "remindStart");   // ingen tekst for typen i malen
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(svar(
                rem(RID, KEY, NOW - 1000L, "fortid"),
                rem(RID, KEY, NOW + 31L * 86400000L, "for langt fram"),
                ukjent), mal(), new HashMap<>(), NOW, OSLO);
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void taketHoldes() throws Exception {
        JSONObject m = mal().put("maxAlarms", 2);
        Map<String, String> s = new HashMap<>();
        s.put("1", lagret(1, "dueOver|item|x|2026-12-20", NOW + 3600000L));
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(svar(
                rem(RID, KEY, NOW + 2 * 3600000L, "b"),
                rem(RID2, "remindAt|item|y|2026-12-15T13:30|r" + RID2 + ".1", NOW + 1800000L, "a")),
                m, s, NOW, OSLO);
        assertEquals(1, p.schedule.size());
        assertEquals("a", p.schedule.get(0).getString("title"));   // den tidligste først
    }

    // ---- Det telefonen vet mer om enn serveren (appens ventende kø) ----

    @Test
    public void lagetUtenNett_jobbenLarAlarmenStå() throws Exception {
        long at = NOW + 4 * 3600000L;
        Map<String, String> stored = new HashMap<>();
        stored.put("77", lagret(77, KEY_T2, at));
        // Uten køen ville jobben avlyst den (serveren kjenner den ikke) …
        assertEquals(1, HuskisReminderSync.plan(svar(), mal(), stored, NOW, OSLO).cancel.size());
        // … med køen står den.
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(), mal(), stored, new JSONObject().put(RID, T2), NOW, OSLO);
        assertEquals(0, p.cancel.size());
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void flyttetUtenNett_jobbenSetterIkkeDenGamleTilbake() throws Exception {
        long gammel = NOW + 3 * 3600000L, ny = NOW + 4 * 3600000L;
        Map<String, String> stored = new HashMap<>();
        stored.put("77", lagret(77, KEY_T2, ny));
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(rem(RID, KEY, gammel, "Kjøpe gave")), mal(), stored,
                new JSONObject().put(RID, T2), NOW, OSLO);
        assertEquals(0, p.cancel.size());
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void slettetUtenNett_jobbenLeggerDenIkkeInnIgjen() throws Exception {
        long at = NOW + 3 * 3600000L;
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(rem(RID, KEY, at, "Kjøpe gave")), mal(), new HashMap<>(),
                new JSONObject().put(RID, T3), NOW, OSLO);
        assertEquals(0, p.schedule.size());
    }

    @Test
    public void nårServerenHarTattIgjen_gjelderServerenIgjen() throws Exception {
        long at = NOW + 3 * 3600000L;
        // Køen er ikke ryddet ennå, men serveren har samme versjon: vanlig plan.
        HuskisReminderSync.Plan p = HuskisReminderSync.plan(
                svar(rem(RID, KEY, at, "Kjøpe gave")), mal(), new HashMap<>(),
                new JSONObject().put(RID, T1), NOW, OSLO);
        assertEquals(1, p.schedule.size());
        // Og en ventende endring på ÉN påminnelse fryser ikke de andre.
        Map<String, String> stored = new HashMap<>();
        stored.put("88", lagret(88, KEY.replace(RID, RID2), at));
        HuskisReminderSync.Plan q = HuskisReminderSync.plan(
                svar(), mal(), stored, new JSONObject().put(RID, T2), NOW, OSLO);
        assertEquals(1, q.cancel.size());
    }

    // ---- Svaret gjelder bare kontoen/nøkkelen runden startet med ----

    @Test
    public void svarEtterUtloggingEllerKontobytteForkastes() {
        assertTrue(HuskisReminderSync.answerApplies("nøkkel-A", "nøkkel-A"));
        assertFalse(HuskisReminderSync.answerApplies("nøkkel-A", "nøkkel-B"));   // byttet konto / ny nøkkel
        assertFalse(HuskisReminderSync.answerApplies("nøkkel-A", null));         // logget ut (clear)
        assertFalse(HuskisReminderSync.answerApplies(null, null));
        assertFalse(HuskisReminderSync.answerApplies("", ""));
    }

    // ---- apply: hele avgjørelsen etter nettkallet ----

    private static HuskisReminderSync.Outcome utfall(String start, String nå, JSONObject svar, Map<String, String> lagret)
            throws Exception {
        return HuskisReminderSync.apply(start, new HuskisReminderSync.State(nå, mal().toString(), "{}"), svar,
                () -> {
                    if (lagret == null) throw new AssertionError("alarmene skal ikke leses");
                    return lagret;
                }, NOW, OSLO);
    }

    @Test
    public void etSvarForEnAnnenNøkkelRørerIngenting() throws Exception {
        JSONObject trukket = new JSONObject().put("ok", false).put("reason", "revoked");
        for (String nå : new String[] { "ny", null, "" }) {
            for (JSONObject svar : new JSONObject[] { null, trukket, svar(rem(RID, KEY, NOW + 3600000L, "x")) }) {
                HuskisReminderSync.Outcome u = utfall("gammel", nå, svar, null);
                assertFalse(u.forget);
                assertTrue(u.plan == null);
                assertTrue("den nye tilstanden får ikke den gamles resultat", u.result == null);
            }
        }
    }

    @Test
    public void bareTrukketNøkkelGlemmes() throws Exception {
        assertTrue(utfall("k", "k", new JSONObject().put("ok", false).put("reason", "revoked"), null).forget);
        HuskisReminderSync.Outcome strupt =
                utfall("k", "k", new JSONObject().put("ok", false).put("reason", "throttled"), null);
        assertFalse(strupt.forget);
        assertEquals("throttled", strupt.result);
        HuskisReminderSync.Outcome nett = utfall("k", "k", null, null);
        assertFalse(nett.forget);
        assertEquals("network", nett.result);
        assertEquals("refused", utfall("k", "k", new JSONObject(), null).result);
    }

    @Test
    public void etGyldigSvarGirPlanOgTelling() throws Exception {
        Map<String, String> lagret = new HashMap<>();
        lagret.put("7", lagret(7, KEY_T2, NOW + 7200000L));   // serveren vil ha en annen forekomst
        HuskisReminderSync.Outcome u = utfall("k", "k", svar(rem(RID, KEY, NOW + 3600000L, "x")), lagret);
        assertEquals(1, u.plan.schedule.size());
        assertEquals(1, u.plan.cancel.size());
        assertEquals("ok:1+1-", u.result);
    }
}
