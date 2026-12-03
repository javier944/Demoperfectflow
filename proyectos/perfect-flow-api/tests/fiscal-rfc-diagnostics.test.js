import test from "node:test";
import assert from "node:assert/strict";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { normalizeCapturedRfc, querySatRfc, validateCapturedRfc } from "../src/services/fiscalRfcValidation.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

test("Consulta SAT usa el contrato fiscal real y distingue errores sin filtrar el cuerpo", async () => {
    const previous = process.env.VERIFICAMEX_API_KEY;
    process.env.VERIFICAMEX_API_KEY = "credential-fixture";
    try {
        const rfc = normalizeCapturedRfc("GAÑ&900515ABC");
        const valid = await querySatRfc(rfc, async (url, options) => {
            assert.equal(url, "https://api.verificamex.com/identity/v1/miscellaneous/sat/rfc-data/GA%C3%91%26900515ABC");
            assert.equal(options.method, "GET");
            assert.equal(options.body, undefined);
            assert.deepEqual(options.headers, { Accept: "application/json", Authorization: "Bearer credential-fixture" });
            return Response.json({ valor: rfc, rfc: { valor: rfc, es_valido: true, razon_social: "ANA MARIA GARCIA LOPEZ" }, codigo_postal: { valor: "06000" } });
        });
        assert.equal(valid.satValid, true);
        assert.equal((await querySatRfc(rfc, async () => Response.json({ rfc: { valor: rfc, es_valido: false, razon_social: null } }))).satValid, false);
        for (const [status, reason] of [[401, "provider_authentication"], [403, "provider_balance"], [417, "provider_balance"], [422, "provider_input"], [429, "provider_rate_limit"], [500, "provider_server_error"]]) {
            await assert.rejects(querySatRfc(rfc, async () => Response.json({ message: "private message" }, { status })), error => {
                assert.equal(error.code, "RFC_PROVIDER_UNAVAILABLE");
                assert.equal(error.fiscalDiagnostic.reason, reason);
                assert.equal(error.fiscalDiagnostic.httpStatus, status);
                assert.ok(Number.isFinite(error.fiscalDiagnostic.elapsedMs));
                assert.doesNotMatch(JSON.stringify(error), /private message|credential-fixture|GAÑ/);
                return true;
            });
        }
        await assert.rejects(querySatRfc(rfc, async () => { throw new DOMException("private", "TimeoutError"); }), error => error.fiscalDiagnostic.reason === "request_timeout");
        await assert.rejects(querySatRfc(rfc, async () => { throw new Error("private"); }), error => error.fiscalDiagnostic.reason === "request_network_error");
        await assert.rejects(querySatRfc(rfc, async () => new Response("private")), error => error.fiscalDiagnostic.reason === "response_not_json");
        await assert.rejects(querySatRfc(rfc, async () => Response.json({ data: { rfc } })), error => error.fiscalDiagnostic.reason === "response_invalid_format");
        await assert.rejects(querySatRfc(rfc, async () => Response.json({ rfc: { valor: "GALA900515ZZZ", es_valido: true, razon_social: "Fixture" } })), error => error.fiscalDiagnostic.reason === "response_rfc_mismatch");
    } finally { if (previous === undefined) delete process.env.VERIFICAMEX_API_KEY; else process.env.VERIFICAMEX_API_KEY = previous; }
});

test("El fallo fiscal queda pendiente en este retiro y se consulta en el siguiente", async () => {
    const memory = installMemoryDatabase([FiscalRfcValidation, BillingEvent]);
    const session = { clientId: "fixture", websiteUsernameId: "player", sessionId: "withdrawal" };
    const profile = { kycReferenceId: "fixture-kyc", fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" } };
    const request = { session, profile, rfc: "GALA900515ABC", requestId: "fixture-request" };
    const oldWarn = console.warn;
    const logs = [];
    console.warn = (...args) => logs.push(args);
    let calls = 0;
    const query = async () => {
        calls++;
        if (calls === 1) throw Object.assign(new Error("private provider body"), { code: "RFC_PROVIDER_UNAVAILABLE", status: 503, fiscalDiagnostic: { reason: "provider_server_error", httpStatus: 500, elapsedMs: 150 } });
        return { satValid: true, registeredName: "ANA MARIA GARCIA LOPEZ" };
    };
    try {
        await assert.rejects(validateCapturedRfc(request, { query }), { code: "RFC_PROVIDER_DEFERRED" });
        const saved = await FiscalRfcValidation.findOne({ requestId: request.requestId }).lean();
        assert.equal(saved.status, "unavailable");
        assert.deepEqual(saved.diagnostic, { reason: "provider_server_error", httpStatus: 500, elapsedMs: 150 });
        assert.equal(logs.length, 1);
        assert.doesNotMatch(JSON.stringify(logs), /private provider body|GALA900515ABC|ANA MARIA/);
        await assert.rejects(validateCapturedRfc(request, { query }), { code: "RFC_PROVIDER_DEFERRED" });
        await assert.rejects(validateCapturedRfc({ ...request, retry: true }, { query }), { code: "RFC_PROVIDER_DEFERRED" });
        await assert.rejects(validateCapturedRfc({ ...request, rfc: "GALA900515DEF" }, { query }), { code: "RFC_PROVIDER_DEFERRED" });
        assert.equal(calls, 1);
        assert.equal(await BillingEvent.countDocuments({}), 0);
        const next = { ...request, session: { ...session, sessionId: "next-withdrawal" }, requestId: "next-request" };
        const verified = await validateCapturedRfc(next, { query });
        assert.equal(verified.status, "verified");
        assert.equal((await validateCapturedRfc(next, { query })).status, "verified");
        assert.equal(calls, 2);
        assert.equal(await BillingEvent.countDocuments({ clientId: "fixture", eventType: "fiscal_rfc_validation" }), 1);
        const billed = await BillingEvent.findOne({ eventType: "fiscal_rfc_validation" }).lean();
        assert.equal(billed.referenceId, String(verified._id));
        assert.equal(billed.providerStatus, "VALID");
        assert.equal((await FiscalRfcValidation.findOne({ requestId: request.requestId }).lean()).status, "unavailable");
    } finally { console.warn = oldWarn; memory.restore(); }
});

test("Un timeout no se repite en el mismo retiro; un RFC no válido se conserva como revisión", async () => {
    const memory = installMemoryDatabase([FiscalRfcValidation, BillingEvent]);
    const profile = { kycReferenceId: "fixture-kyc", fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" } };
    const make = sessionId => ({ session: { clientId: "fixture", websiteUsernameId: "player", sessionId }, profile, rfc: "GALA900515ABC", requestId: "fixture" });
    let calls = 0;
    const fail = async () => { calls++; throw Object.assign(new Error("fixture"), { code: "RFC_PROVIDER_UNAVAILABLE", status: 503, fiscalDiagnostic: { reason: "request_timeout", httpStatus: null } }); };
    try {
        await assert.rejects(validateCapturedRfc(make("timeout"), { query: fail }), { code: "RFC_PROVIDER_DEFERRED" });
        await assert.rejects(validateCapturedRfc({ ...make("timeout"), retry: true }, { query: fail }), { code: "RFC_PROVIDER_DEFERRED" });
        assert.equal(calls, 1);
        assert.equal(await BillingEvent.countDocuments({}), 0);
        assert.equal((await validateCapturedRfc(make("next"), { query: async () => ({ satValid: false, registeredName: "" }) })).status, "review");
        assert.equal(await BillingEvent.countDocuments({ eventType: "fiscal_rfc_validation", providerStatus: "INVALID" }), 1);
    } finally { memory.restore(); }
});
test("Una consulta concurrente o repetida sólo factura una vez y no expone el RFC", async () => {
    const memory = installMemoryDatabase([FiscalRfcValidation, BillingEvent]);
    const request = {
        session: { clientId: "fixture", websiteUsernameId: "player", sessionId: "concurrent" },
        profile: { kycReferenceId: "fixture-kyc", fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" } },
        rfc: "GALA900515ABC", requestId: "fixture"
    };
    let calls = 0;
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const query = async () => { calls++; enter(); await gate; return { satValid: true, registeredName: "ANA MARIA GARCIA LOPEZ" }; };
    try {
        const first = validateCapturedRfc(request, { query });
        await entered;
        await assert.rejects(validateCapturedRfc(request, { query }), { code: "RFC_VALIDATION_PENDING" });
        release();
        await first;
        await validateCapturedRfc(request, { query });
        assert.equal(calls, 1);
        const rows = await BillingEvent.find({ clientId: "fixture", eventType: "fiscal_rfc_validation" }).lean();
        assert.equal(rows.length, 1);
        assert.doesNotMatch(JSON.stringify(rows), /GALA900515ABC|ANA MARIA/);
    } finally {
        release();
        memory.restore();
    }
});
