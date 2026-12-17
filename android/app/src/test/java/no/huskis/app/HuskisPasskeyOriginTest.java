package no.huskis.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

/**
 * Appens passkey-origin regnes ut likt her (native), i web-laget og i
 * Auth-oppsettet (begge fra fingeravtrykkene i config.js). Er de uenige, godtar
 * ikke Supabase passkeyen appen lager — og det ses ellers først på en telefon.
 *
 * <p>Fasiten er regnet UAVHENGIG av koden: SHA-256("abc") er testvektoren fra
 * FIPS 180-2 (BA7816BF…15AD), og base64url-formen av den er skrevet ut for hånd
 * fra de samme 32 bytene. {@code tests/android-passkey.test.js} holder web- og
 * Auth-siden mot de samme to strengene.
 *
 * <p>Kjøres på JVM-en: {@code cd android && ./gradlew testDebugUnitTest}
 */
public class HuskisPasskeyOriginTest {

    @Test
    public void originetErSha256AvSertifikatetSomBase64UrlUtenUtfylling() throws Exception {
        assertEquals(
            "android:apk-key-hash:ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
            HuskisPasskeyOrigin.forSertifikat("abc".getBytes(StandardCharsets.US_ASCII)));
    }

    @Test
    public void prefiksetErDetCredentialManagerBruker() {
        assertEquals("android:apk-key-hash:", HuskisPasskeyOrigin.PREFIKS);
    }
}
