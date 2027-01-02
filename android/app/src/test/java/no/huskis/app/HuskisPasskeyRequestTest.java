package no.huskis.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Passkey-broen slipper bare gjennom forespørsler for huskis.no. */
public class HuskisPasskeyRequestTest {

    @Test
    public void huskisSlipperGjennom() {
        assertTrue(HuskisPasskeyRequest.gjelderHuskis("{\"challenge\":\"x\",\"rp\":{\"id\":\"huskis.no\",\"name\":\"Huskis\"}}"));
        assertTrue(HuskisPasskeyRequest.gjelderHuskis("{\"challenge\":\"x\",\"rpId\":\"huskis.no\"}"));
    }

    @Test
    public void andreDomenerAvvises() {
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("{\"rpId\":\"example.com\"}"));
        for (String id : new String[] { "huskis.no.example.com", "app.huskis.no", "xhuskis.no", "HUSKIS.NO", "huskis.no.", " huskis.no", "https://huskis.no", "" }) {
            assertFalse(id, HuskisPasskeyRequest.gjelderHuskis("{\"rpId\":\"" + id + "\"}"));
            assertFalse(id, HuskisPasskeyRequest.gjelderHuskis("{\"rp\":{\"id\":\"" + id + "\"}}"));
        }
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("{\"rp\":{\"id\":\"example.com\"}}"));
        // En registrering avgjøres av rp.id; et rpId ved siden av hjelper ikke.
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("{\"rp\":{\"id\":\"example.com\"},\"rpId\":\"huskis.no\"}"));
    }

    @Test
    public void manglendeEllerUgyldigAvvises() {
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("{}"));
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("{\"rp\":{\"name\":\"Huskis\"}}"));
        assertFalse(HuskisPasskeyRequest.gjelderHuskis("ikke json"));
        assertFalse(HuskisPasskeyRequest.gjelderHuskis(null));
    }
}
