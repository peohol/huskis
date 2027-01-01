package no.huskis.app;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * Hvem en WebAuthn-forespørsel gjelder. Broen ({@link HuskisPasskeyPlugin})
 * lager og bruker passkeys for Huskis og ingen andre: en forespørsel som
 * navngir en annen RP-ID — eller ingen — når aldri Credential Manager.
 *
 * <p>Ren logikk uten Android. {@link #RP_ID} holdes lik Auth-oppsettets
 * {@code webauthn_rp_id} av {@code tests/android-passkey.test.js}.</p>
 */
final class HuskisPasskeyRequest {

    static final String RP_ID = "huskis.no";

    private HuskisPasskeyRequest() {}

    /** Registrering har {@code rp.id}, innlogging har {@code rpId}. */
    static boolean gjelderHuskis(String json) {
        try {
            JSONObject f = new JSONObject(json);
            JSONObject rp = f.optJSONObject("rp");
            return RP_ID.equals(rp != null ? rp.opt("id") : f.opt("rpId"));
        } catch (JSONException | NullPointerException e) {
            return false;
        }
    }
}
