package no.huskis.app;

import android.content.SharedPreferences;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Broen fra web-laget til bakgrunnshentingen ({@code nativePlugins.HuskisBackground}
 * i app.js). Fire kall, og ingen av dem leser noe annet enn det appen selv
 * har gitt jobben:
 *
 * <ul>
 *   <li>{@code configure} — lagre hentenøkkelen, adressen og malen, og legg
 *       inn jobben. Uten {@code key} oppdateres bare malen (et språkbytte)
 *       og/eller de ventende påminnelsesendringene ({@code pending}).</li>
 *   <li>{@code clear} — glem alt og ta jobben ned.</li>
 *   <li>{@code status} — hvem jobben henter for, når nøkkelen ble utstedt,
 *       og hvordan siste runde gikk. Aldri selve nøkkelen.</li>
 *   <li>{@code runNow} — én runde med det samme (den maskinelle runden på
 *       emulatoren; appen selv bruker den ikke).</li>
 * </ul>
 */
@CapacitorPlugin(name = "HuskisBackground")
public class HuskisBackgroundPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        synchronized (HuskisBackground.LOCK) {
            configureLocked(call);
        }
    }

    private void configureLocked(PluginCall call) {
        SharedPreferences.Editor e = HuskisBackground.prefs(getContext()).edit();
        String key = call.getString("key");
        if (key != null) {
            String url = call.getString("url");
            String apiKey = call.getString("apiKey");
            String user = call.getString("userId");
            if (url == null || !url.startsWith("https://") || apiKey == null || user == null) {
                call.reject("mangler url, apiKey eller userId");
                return;
            }
            e.putString(HuskisBackground.K_URL, url)
             .putString(HuskisBackground.K_API_KEY, apiKey)
             .putString(HuskisBackground.K_KEY, key)
             .putString(HuskisBackground.K_USER, user)
             .putLong(HuskisBackground.K_ISSUED_AT, call.getData().optLong("issuedAt", System.currentTimeMillis()));
        }
        /* De ventende endringene gjelder bare kontoen jobben henter for: et kall
           fra en annen konto (et brukerbytte i farten) skal ikke fryse noe her. */
        JSObject ventende = call.getObject("pending");
        if (ventende != null) {
            String eier = key != null ? call.getString("userId")
                    : HuskisBackground.prefs(getContext()).getString(HuskisBackground.K_USER, null);
            if (eier != null && eier.equals(call.getString("userId"))) {
                e.putString(HuskisBackground.K_PENDING, ventende.toString());
            }
        }
        JSObject mal = call.getObject("template");
        if (mal != null) {
            e.putString(HuskisBackground.K_TEMPLATE, mal.toString())
             .putString(HuskisBackground.K_LANG, mal.getString("lang", ""));
        }
        e.commit();
        if (HuskisBackground.configured(HuskisBackground.prefs(getContext()))) {
            HuskisBackground.schedule(getContext());
        }
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        HuskisBackground.clear(getContext());
        call.resolve();
    }

    @PluginMethod
    public void status(PluginCall call) {
        SharedPreferences p = HuskisBackground.prefs(getContext());
        JSObject ut = new JSObject();
        ut.put("configured", HuskisBackground.configured(p));
        ut.put("userId", p.getString(HuskisBackground.K_USER, null));
        ut.put("issuedAt", p.getLong(HuskisBackground.K_ISSUED_AT, 0));
        ut.put("lang", p.getString(HuskisBackground.K_LANG, null));
        ut.put("lastRunAt", p.getLong(HuskisBackground.K_LAST_RUN, 0));
        ut.put("lastResult", p.getString(HuskisBackground.K_LAST_RESULT, null));
        call.resolve(ut);
    }

    @PluginMethod
    public void runNow(PluginCall call) {
        final android.content.Context ctx = getContext().getApplicationContext();
        new Thread(() -> {
            try {
                ReminderFetchJob.runOnce(ctx);
                call.resolve();
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        }, "huskis-reminder-fetch-now").start();
    }
}
