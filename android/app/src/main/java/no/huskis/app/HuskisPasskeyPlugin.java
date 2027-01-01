package no.huskis.app;

import android.app.Activity;
import android.content.Context;

import androidx.core.content.ContextCompat;
import androidx.credentials.CreateCredentialResponse;
import androidx.credentials.CreatePublicKeyCredentialRequest;
import androidx.credentials.CreatePublicKeyCredentialResponse;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.GetPublicKeyCredentialOption;
import androidx.credentials.PublicKeyCredential;
import androidx.credentials.exceptions.CreateCredentialCancellationException;
import androidx.credentials.exceptions.CreateCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Passkeys i appen ({@code nativePlugins.HuskisPasskey} i app.js,
 * docs/innlogging.md, «Passkeys i Android-appen»).
 *
 * <p>WebView-en kjører fra {@code https://localhost}, og nettleserens WebAuthn
 * der kan aldri lage eller bruke en passkey for huskis.no. Seremonien går derfor
 * gjennom Androids Credential Manager, som signerer med APPENS identitet:
 * {@code clientDataJSON.origin} blir {@code android:apk-key-hash:<sha256 av
 * signeringssertifikatet>}. Supabase godtar den bare når originet står i
 * {@code webauthn_rp_origins}, og Android utleverer passkeyen for huskis.no
 * bare når {@code https://huskis.no/.well-known/assetlinks.json} navngir den
 * samme nøkkelen — begge utledes av {@code androidPasskeyOrigins} i config.js.
 *
 * <p>Broen er bare et rør: forespørselen og svaret er WebAuthn-JSON som
 * Supabase lager og verifiserer ({@code auth.passkey.start…}/{@code verify…}).
 * Ingenting her avgjør hvem som logges inn.
 *
 * <ul>
 *   <li>{@code info} — om enheten kan bruke passkeys her (Android 9+), og
 *       appens eget origin, så web-laget kan holde knappen skjult når nøkkelen
 *       appen er signert med ikke er godkjent (feiler lukket).</li>
 *   <li>{@code create} — lag en passkey: {@code {request}} → {@code {response}}.</li>
 *   <li>{@code get} — bruk en passkey: {@code {request}} → {@code {response}}.</li>
 * </ul>
 *
 * <p>Feil avvises med en kode web-laget kan lese: {@code cancelled} (brukeren
 * lukket dialogen — ingen feilmelding), {@code no_credential} (ingen passkey for
 * Huskis på enheten), {@code unsupported} og {@code failed}.
 */
@CapacitorPlugin(name = "HuskisPasskey")
public class HuskisPasskeyPlugin extends Plugin {

    @PluginMethod
    public void info(PluginCall call) {
        JSObject ut = new JSObject();
        boolean støttet = støttet();
        ut.put("supported", støttet);
        ut.put("origin", støttet ? appOrigin(getContext()) : null);
        call.resolve(ut);
    }

    @PluginMethod
    public void create(PluginCall call) {
        String forespørsel = forespørsel(call);
        Activity aktivitet = getActivity();
        if (forespørsel == null || aktivitet == null) return;
        CredentialManager.create(aktivitet).createCredentialAsync(
            aktivitet,
            new CreatePublicKeyCredentialRequest(forespørsel),
            null,
            ContextCompat.getMainExecutor(aktivitet),
            new CredentialManagerCallback<CreateCredentialResponse, CreateCredentialException>() {
                @Override
                public void onResult(CreateCredentialResponse svar) {
                    if (!(svar instanceof CreatePublicKeyCredentialResponse)) {
                        call.reject("uventet svar fra Credential Manager", "failed");
                        return;
                    }
                    JSObject ut = new JSObject();
                    ut.put("response", ((CreatePublicKeyCredentialResponse) svar).getRegistrationResponseJson());
                    call.resolve(ut);
                }

                @Override
                public void onError(CreateCredentialException e) {
                    String kode = e instanceof CreateCredentialCancellationException ? "cancelled" : "failed";
                    call.reject(e.getType() + ": " + e.getMessage(), kode);
                }
            });
    }

    @PluginMethod
    public void get(PluginCall call) {
        String forespørsel = forespørsel(call);
        Activity aktivitet = getActivity();
        if (forespørsel == null || aktivitet == null) return;
        GetCredentialRequest request = new GetCredentialRequest.Builder()
            .addCredentialOption(new GetPublicKeyCredentialOption(forespørsel))
            .build();
        CredentialManager.create(aktivitet).getCredentialAsync(
            aktivitet,
            request,
            null,
            ContextCompat.getMainExecutor(aktivitet),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse svar) {
                    Credential c = svar.getCredential();
                    if (!(c instanceof PublicKeyCredential)) {
                        call.reject("uventet svar fra Credential Manager", "failed");
                        return;
                    }
                    JSObject ut = new JSObject();
                    ut.put("response", ((PublicKeyCredential) c).getAuthenticationResponseJson());
                    call.resolve(ut);
                }

                @Override
                public void onError(GetCredentialException e) {
                    String kode = e instanceof GetCredentialCancellationException ? "cancelled"
                        : e instanceof NoCredentialException ? "no_credential" : "failed";
                    call.reject(e.getType() + ": " + e.getMessage(), kode);
                }
            });
    }

    /* Felles inngang for create/get: avviser kallet selv og svarer null når det
       ikke kan gå videre. */
    private String forespørsel(PluginCall call) {
        if (!støttet()) {
            call.reject("passkeys krever Android 9 eller nyere", "unsupported");
            return null;
        }
        String forespørsel = call.getString("request");
        if (forespørsel == null || forespørsel.isEmpty()) {
            call.reject("mangler request", "failed");
            return null;
        }
        if (!HuskisPasskeyRequest.gjelderHuskis(forespørsel)) {
            call.reject("forespørselen gjelder ikke " + HuskisPasskeyRequest.RP_ID, "failed");
            return null;
        }
        if (getActivity() == null) {
            call.reject("ingen aktivitet å vise dialogen i", "failed");
            return null;
        }
        return forespørsel;
    }

    static boolean støttet() {
        return HuskisPasskeyOrigin.støttet();
    }

    static String appOrigin(Context ctx) {
        return HuskisPasskeyOrigin.forApp(ctx);
    }
}
