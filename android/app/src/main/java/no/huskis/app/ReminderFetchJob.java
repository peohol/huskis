package no.huskis.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.UserManager;

import com.capacitorjs.plugins.localnotifications.LocalNotification;
import com.capacitorjs.plugins.localnotifications.LocalNotificationManager;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;

/**
 * Bakgrunnsjobben: omtrent hvert kvarter (når Android slipper den til, og bare
 * med nett) spør den serveren om brukerens kommende påminnelser og legger inn
 * de lokale alarmene som mangler — også mens Huskis er helt lukket.
 *
 * <p>Den eneste autorisasjonen er hentenøkkelen ({@code native_fetch} i
 * users-and-sharing.sql, seksjon 8h). Sier serveren {@code revoked} — utlogget,
 * varslene slått av, fjern-avslått — glemmer jobben nøkkelen og tar seg selv
 * ned. Alt annet (nettfeil, struping) prøves igjen ved neste runde.</p>
 *
 * <p>Hva den gjør med alarmene, avgjøres av {@link HuskisReminderSync}; her er
 * bare nettverket og pluginens lagring.</p>
 */
public class ReminderFetchJob extends JobService {

    private static final int TIMEOUT_MS = 15000;
    private static final int MAX_SVAR = 1 << 20;   // 1 MiB: tusen påminnelser med god margin

    @Override
    public boolean onStartJob(JobParameters params) {
        final Context ctx = getApplicationContext();
        new Thread(() -> {
            try {
                runOnce(ctx);
            } catch (Exception e) {
                record(ctx, "error");
            } finally {
                jobFinished(params, false);
            }
        }, "huskis-reminder-fetch").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;   // neste periode prøver igjen
    }

    static void runOnce(Context ctx) throws Exception {
        UserManager um = ctx.getSystemService(UserManager.class);
        if (um != null && !um.isUserUnlocked()) return;   // lagringen er ikke åpen ennå
        SharedPreferences p = HuskisBackground.prefs(ctx);
        if (!HuskisBackground.configured(p)) return;

        JSONObject svar = hent(p);
        if (svar == null) { record(ctx, "network"); return; }
        if (!svar.optBoolean("ok", false)) {
            String grunn = svar.optString("reason", "");
            if ("revoked".equals(grunn)) {
                HuskisBackground.clear(ctx);
                return;
            }
            record(ctx, grunn.isEmpty() ? "refused" : grunn);
            return;
        }

        NotificationStorage storage = new NotificationStorage(ctx);
        Map<String, String> lagret = new HashMap<>();
        for (String id : storage.getSavedNotificationIds()) {
            JSObject o = storage.getSavedNotificationAsJSObject(id);
            if (o != null) lagret.put(id, o.toString());
        }
        JSONObject mal = new JSONObject(p.getString(HuskisBackground.K_TEMPLATE, "{}"));
        HuskisReminderSync.Plan plan = HuskisReminderSync.plan(
                svar, mal, lagret, System.currentTimeMillis(), TimeZone.getDefault());

        for (int id : plan.cancel) {
            avlys(ctx, id);
            storage.deleteNotification(String.valueOf(id));
        }
        if (!plan.schedule.isEmpty()) {
            List<LocalNotification> nye = new ArrayList<>();
            for (JSONObject a : plan.schedule) {
                nye.add(LocalNotification.Companion.buildNotificationFromJSObject(new JSObject(a.toString())));
            }
            storage.appendNotifications(nye);
            new LocalNotificationManager(storage, null, ctx, CapConfig.loadDefault(ctx)).schedule(null, nye);
        }
        record(ctx, "ok:" + plan.schedule.size() + "+" + plan.cancel.size() + "-");
    }

    /** POST til {@code native_fetch}. {@code null} ved nettfeil eller et svar som ikke er JSON. */
    private static JSONObject hent(SharedPreferences p) {
        HttpURLConnection c = null;
        try {
            String base = p.getString(HuskisBackground.K_URL, "");
            if (!base.startsWith("https://")) return null;   // nøkkelen sendes aldri i klartekst
            String apiKey = p.getString(HuskisBackground.K_API_KEY, "");
            c = (HttpURLConnection) new URL(base + "/rest/v1/rpc/native_fetch").openConnection();
            c.setConnectTimeout(TIMEOUT_MS);
            c.setReadTimeout(TIMEOUT_MS);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("apikey", apiKey);
            c.setRequestProperty("Authorization", "Bearer " + apiKey);
            byte[] kropp = new JSONObject().put("p_key", p.getString(HuskisBackground.K_KEY, ""))
                    .toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = c.getOutputStream()) { out.write(kropp); }
            if (c.getResponseCode() != 200) return null;
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            try (InputStream in = c.getInputStream()) {
                byte[] b = new byte[8192];
                int n;
                while ((n = in.read(b)) > 0) {
                    buf.write(b, 0, n);
                    if (buf.size() > MAX_SVAR) return null;
                }
            }
            return new JSONObject(buf.toString("UTF-8"));
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /**
     * Avlys en armert alarm slik pluginen selv gjør det
     * ({@code LocalNotificationManager.cancelTimerForNotification}, som er
     * privat): den samme {@link PendingIntent}-en — samme mottaker og samme
     * request code — finnes og avlyses.
     */
    private static void avlys(Context ctx, int id) {
        Intent intent = new Intent(ctx, TimedNotificationPublisher.class);
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        PendingIntent pi = PendingIntent.getBroadcast(ctx, id, intent, flags);
        if (pi == null) return;
        AlarmManager am = ctx.getSystemService(AlarmManager.class);
        if (am != null) am.cancel(pi);
        pi.cancel();
    }

    private static void record(Context ctx, String resultat) {
        HuskisBackground.prefs(ctx).edit()
                .putLong(HuskisBackground.K_LAST_RUN, System.currentTimeMillis())
                .putString(HuskisBackground.K_LAST_RESULT, resultat)
                .apply();
    }
}
