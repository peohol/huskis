package no.huskis.app;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.SharedPreferences;

/**
 * Bakgrunnshentingens tilstand på telefonen: hentenøkkelen, adressen, malen
 * for alarmene — og selve jobben i Androids {@link JobScheduler}.
 *
 * <p>Lagret i appens egne {@link SharedPreferences}, som ligger under
 * appens private datakatalog: ingen annen app kan lese dem, og
 * {@code data_extraction_rules.xml} holder hele katalogen utenfor
 * sikkerhetskopi og enhetsoverføring — nøkkelen følger ikke med til en ny
 * telefon.</p>
 *
 * <p>Ingen nye biblioteker: {@link JobScheduler} er en del av Android selv, og
 * tillatelsen en jobb trenger for å overleve en omstart
 * ({@code RECEIVE_BOOT_COMPLETED}) har appen allerede fra varselpluginen.</p>
 */
final class HuskisBackground {

    private HuskisBackground() { }

    static final String PREFS = "huskis_background";
    static final int JOB_ID = 0x48555342;   // «HUSB» — én jobb, alltid den samme
    /** Androids minste periode for en gjentatt jobb. */
    static final long PERIOD_MS = 15L * 60L * 1000L;

    static final String K_URL = "url";
    static final String K_API_KEY = "apiKey";
    static final String K_KEY = "key";
    static final String K_ISSUED_AT = "issuedAt";
    static final String K_USER = "userId";
    static final String K_TEMPLATE = "template";
    static final String K_LANG = "lang";
    /** Appens ventende påminnelsesendringer, rid → ts ({@link HuskisReminderSync#plan}). */
    static final String K_PENDING = "pending";
    static final String K_LAST_RUN = "lastRunAt";
    static final String K_LAST_RESULT = "lastResult";

    /**
     * Én lås for alt som leser eller endrer tilstanden over og alarmene jobben
     * rører: {@code configure}, {@code clear} og jobbens anvendelse av et svar.
     * Et svar som kommer etter en utlogging eller et brukerbytte, skal ikke få
     * endre noe ({@link ReminderFetchJob#runOnce}).
     */
    static final Object LOCK = new Object();

    static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean configured(SharedPreferences p) {
        return p.getString(K_KEY, null) != null && p.getString(K_URL, null) != null
                && p.getString(K_API_KEY, null) != null && p.getString(K_TEMPLATE, null) != null;
    }

    /** Legg inn (eller behold) den gjentatte jobben. Krever nett, overlever omstart. */
    static void schedule(Context ctx) {
        JobScheduler js = ctx.getSystemService(JobScheduler.class);
        if (js == null) return;
        if (js.getPendingJob(JOB_ID) != null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(ctx, ReminderFetchJob.class))
                .setPeriodic(PERIOD_MS)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build();
        js.schedule(job);
    }

    /** Glem alt og ta jobben ned. Brukes ved utlogging, brukerbytte og «slå av». */
    static void clear(Context ctx) {
        synchronized (LOCK) {
            prefs(ctx).edit().clear().commit();
            JobScheduler js = ctx.getSystemService(JobScheduler.class);
            if (js != null) js.cancel(JOB_ID);
        }
    }
}
