package no.huskis.app;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;

import androidx.annotation.ChecksSdkIntAtLeast;
import androidx.annotation.RequiresApi;

import java.security.MessageDigest;
import java.util.Base64;

/**
 * Appens WebAuthn-origin — det Credential Manager skriver i
 * {@code clientDataJSON.origin} når Huskis lager eller bruker en passkey:
 * {@code android:apk-key-hash:} + base64url (uten utfylling) av SHA-256 over
 * signeringssertifikatet.
 *
 * <p>Den samme utregningen gjøres av web-laget og av Auth-oppsettet fra
 * fingeravtrykkene i {@code androidAppCerts} (config.js); JVM-testen
 * {@code HuskisPasskeyOriginTest} og {@code tests/android-passkey.test.js}
 * holder begge mot den samme uavhengige fasiten.
 */
final class HuskisPasskeyOrigin {

    static final String PREFIKS = "android:apk-key-hash:";

    private HuskisPasskeyOrigin() {}

    /** Credential Manager har passkeys fra Android 9 (API 28). */
    @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.P)
    static boolean støttet() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P;
    }

    /**
     * Originet for den installerte appen, eller null når det ikke kan avgjøres
     * entydig (eldre Android, ingen eller flere samtidige signerere). Null
     * betyr: ingen passkey-knapp.
     */
    static String forApp(Context ctx) {
        if (!støttet()) return null;
        try {
            return lesSigner(ctx);
        } catch (Exception e) {
            return null;
        }
    }

    @RequiresApi(api = Build.VERSION_CODES.P)
    private static String lesSigner(Context ctx) throws Exception {
        PackageInfo info = ctx.getPackageManager().getPackageInfo(
            ctx.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        SigningInfo signering = info.signingInfo;
        if (signering == null || signering.hasMultipleSigners()) return null;
        Signature[] signerere = signering.getApkContentsSigners();
        if (signerere == null || signerere.length != 1) return null;
        return forSertifikat(signerere[0].toByteArray());
    }

    /** Ren funksjon: sertifikatet (DER) → origin. */
    @RequiresApi(api = Build.VERSION_CODES.O)
    static String forSertifikat(byte[] der) throws Exception {
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(der);
        return PREFIKS + Base64.getUrlEncoder().withoutPadding().encodeToString(hash);
    }
}
