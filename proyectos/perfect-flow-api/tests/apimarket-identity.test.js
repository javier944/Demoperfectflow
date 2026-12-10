import test from "node:test";
import assert from "node:assert/strict";
import { readApiMarket, querySatRfcApiMarket, isApiMarketConfigured } from "../src/services/apimarketIdentity.service.js";
import { standaloneIdentityConfiguration, STANDALONE_IDENTITY_SERVICES } from "../src/services/standaloneIdentityPolicy.service.js";
const env = { APIMARKET_ENABLED: "true", APIMARKET_API_KEY: "fixture-only-token", IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64) };
const curp = "XAXX010101HDFXXX01";
const rfc = "XAXX010101ABC";
const fixture = (data) => ({ success: true, status: 200, codigoValidacion: "fixture-reference", data });
const sender = (payload, check = () => {}) => async (url, options) => {
    check(new URL(url), options);
    return Response.json(payload);
};
test("API Market requiere activación explícita y mantiene Lista Nominal separada", () => {
    assert.equal(isApiMarketConfigured(env), true);
    assert.equal(isApiMarketConfigured({ ...env, APIMARKET_ENABLED: "false" }), false);
    assert.equal(standaloneIdentityConfiguration(env).curp_renapo.apimarket, true);
    assert.equal(STANDALONE_IDENTITY_SERVICES.ine_nominal.includes("apimarket"), false);
});
test("CURP consulta oficial con coincidencia exacta y referencia", async () => {
    const result = await readApiMarket("curp_renapo", { curp }, 20, env, {
        send: sender(fixture({ curp, nombres: "PERSONA DEMO", apellidoPaterno: "PRUEBA", apellidoMaterno: "EJEMPLO", fechaNacimiento: "2001-01-01" }), (url, options) => {
            assert.equal(url.pathname, "/api/renapo/grupo/valida-curp");
            assert.equal(url.searchParams.get("curp"), curp);
            assert.equal(options.method, "POST");
            assert.equal(options.headers.Authorization, "Bearer fixture-only-token");
            assert.equal(options.headers["x-sandbox"], undefined);
        })
    });
    assert.equal(result.valid, true);
    assert.equal(result.providerReference, "fixture-reference");
});
test("CURP distinta, error y respuesta sin datos no acreditan identidad", async () => {
    for (const payload of [fixture({ curp: "OTRA", nombres: "PERSONA", apellidoPaterno: "PRUEBA", fechaNacimiento: "2001-01-01" }), { success: false, status: 404 }, fixture({ curp })]) {
        await assert.rejects(readApiMarket("curp_renapo", { curp }, 20, env, { send: sender(payload) }), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
    }
});
test("SAT requiere RFC, nombre y resultado fiscal comprobable", async () => {
    const result = await querySatRfcApiMarket(rfc, { env, send: sender({ rfc, nombreCompleto: "PERSONA DEMO", puedeFacturar: true }, (url) => {
        assert.equal(url.pathname, "/api/sat/grupo/obtener-datos");
        assert.equal(url.searchParams.get("rfc"), rfc);
    }) });
    assert.equal(result.satValid, true);
    await assert.rejects(querySatRfcApiMarket(rfc, { env, send: sender({ rfc, nombreCompleto: "PERSONA DEMO", puedeFacturar: false }) }), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
});
test("OCR devuelve extracción sin acreditación oficial y rechaza discrepancias", async () => {
    const input = { image: { mimeType: "image/jpeg", bytes: Buffer.from([255,216,255]) } };
    const data = { document_type: "ID", document_country: "Mexico", document_name: "Voter Card (2019)", valid: true,
        ocr: { Nombres: "PERSONA", ApellidoPaterno: "PRUEBA", Curp: curp, FechaNacimiento: "2001-01-01", FechaExpiracion: "2030-12-31" }, validations: {} };
    const result = await readApiMarket("ine_ocr_front", input, 20, env, { send: sender(fixture(data), (url, options) => {
        assert.equal(url.pathname, "/api/ai/v2/ocr-id");
        assert.equal(JSON.parse(options.body).files.length, 1);
    }) });
    assert.equal(result.officialValidation, false);
    await assert.rejects(readApiMarket("ine_ocr_front", input, 20, env, { send: sender(fixture({ ...data, validations: { INE: ["ocr_id_validation_curp_name_mismatch"] } })) }), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
});
test("No envía solicitud sin configuración ni repite un timeout", async () => {
    await assert.rejects(readApiMarket("curp_renapo", { curp }, 20, {}, { send: async () => assert.fail("sin autorización") }), { requestNotSentConfirmed: true });
    await assert.rejects(readApiMarket("curp_renapo", { curp }, 20, env, { send: async () => { throw new DOMException("timeout", "TimeoutError"); } }), { requestNotSentConfirmed: false });
});
test("OCR reverso requiere lectura MRZ valida y conserva los ceros", async () => {
    const input = { image: { mimeType: "image/png", bytes: Buffer.from([137,80,78,71]) } };
    const row = { document_type: "ID", document_country: "Mexico", document_name: "Voter Card (2019)", valid: true,
        ocr: {}, MRZ: { valid: true, fields: { DocumentNumber: "012345678", PersonalNumber: "0123001234567" } } };
    const result = await readApiMarket("ine_ocr_back", input, 20, env, { send: sender(fixture(row)) });
    assert.equal(result.fields.cic, "012345678");
    assert.equal(result.fields.id_ciudadano, "001234567");
    assert.equal(result.officialValidation, false);
    await assert.rejects(readApiMarket("ine_ocr_back", input, 20, env, { send: sender(fixture({ ...row, MRZ: { ...row.MRZ, valid: false } })) }), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
});
