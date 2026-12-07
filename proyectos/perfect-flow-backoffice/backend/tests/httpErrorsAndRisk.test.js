/** HTTP real con upstream local y modelos simulados. No carga .env ni abre bases/proveedores reales. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import jwt from "jsonwebtoken";

const portal = "backoffice";
const secret = "bridge-synthetic-only-" + "a".repeat(40);
const userId = "507f1f77bcf86cd799439011";
const upstreamCalls = [];
let mode = "success";
const alert = { _id: "alert-1", clientId: "merchant-a", state: "open", operationType: "withdrawal" };
const manualVerificationId = "507f1f77bcf86cd799439019";
const upstream = createServer((req, res) => {
    upstreamCalls.push({ url: new URL(req.url, "http://127.0.0.1"), headers: req.headers });
    res.setHeader("X-Request-Id", "upstream-header-id");
    if (mode === "withdrawal-identity-policy") {
        const call = upstreamCalls.at(-1);
        const chunks = [];
        req.on("data", chunk => chunks.push(chunk));
        req.on("end", () => {
            call.method = req.method;
            call.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : null;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ success: true, data: {
                clientId: "merchant-a", version: req.method === "PUT" ? 2 : 1,
                settings: call.body?.settings || { withdrawalIdentityEnabled: false },
                withdrawalIdentityAvailability: { ine_ocr_front: { contracted: true, available: true } }
            } }));
        });
        return;
    }
    if (mode === "pld-write") {
        const chunks = [];
        const call = upstreamCalls.at(-1);
        req.on("data", chunk => chunks.push(chunk));
        req.on("end", () => {
            call.method = req.method;
            call.body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ success: true, data: { stored: true } }));
        });
        return;
    }
    if (mode === "pld-export") {
        res.setHeader("Content-Type", "application/json");
        const media = req.url.includes("/files/");
        const file = { storageId: "a".repeat(64), mimeType: "video/webm", size: 5, type: "VIDEO" };
        const data = media ? { mimeType: file.mimeType, content: Buffer.from([1,2,3,4,5]).toString("base64") } :
            { websiteUsernameId: "player+test", identity: { verified: true, status: "verified" }, identityData: { legalName: "CLIENTE DE PRUEBA" }, documents: [file], identityAttempts: [] };
        res.end(JSON.stringify({ success: true, data })); return;
    }
    if (mode === "pld-media") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: true, data: { mimeType: "video/webm", content: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]).toString("base64") } }));
        return;
    }
    if (mode === "billing-prices") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({
            success: true,
            data: {
                rows: [{ _id: "event-manual", eventType: "manual_bank_account_verification", accountVerificationId: manualVerificationId,
                    verificationSource: "manual", unitPrice: 3.5, currency: "USD", amountUsd: 3.5, status: "registered" }],
                totals: { amountUsd: 3.5 },
                note: "Precios de prueba"
            }
        }));
        return;
    }
    if (mode === "invalid") {
        res.setHeader("Content-Type", "text/html");
        res.end("<html>Una respuesta del proxy sin contrato JSON</html>");
        return;
    }
    res.setHeader("Content-Type", "application/json");
    if (mode === "denied") {
        res.statusCode = 403;
        res.end(JSON.stringify({ success: false, code: "BACKOFFICE_ACCESS_DENIED", message: "Acceso al puente denegado.", data: null, requestId: "upstream-body-id" }));
        return;
    }
    res.end(JSON.stringify({ success: true, code: "RISK_ALERTS", message: "Alertas consultadas.", data: { rows: [alert], page: 1, limit: 30, total: 1, open: 1 } }));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
process.env.PERFECT_FLOW_INTERNAL_URL = `http://127.0.0.1:${upstream.address().port}`;
process.env.BACKOFFICE_CLIENT_ID = "merchant-a";
process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = secret;
process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = secret;
process.env[portal === "backoffice" ? "BACKOFFICE_JWT_SECRET" : "ENTERPRISE_JWT_SECRET"] = "synthetic-jwt-secret-at-least-32-characters";
process.env.ENTERPRISE_REPORTING_SECRET = "";
const { default: app } = await import("../src/app.js");
const { default: AdminUser } = await import("../src/models/AdminUser.js");
const { default: DepositTransaction } = await import("../src/models/source/DepositTransaction.js");
const { default: AccountVerification } = await import("../src/models/source/AccountVerification.js");
let role = "admin";
let authFailure = false;
const originalFind = AdminUser.findOne;
AdminUser.findOne = () => ({ lean: async () => {
    if (authFailure) throw new Error("Detalle interno de conexión que no debe salir por HTTP");
    return { _id: userId, username: "operador-prueba", role, active: true, tokenVersion: 0, mfaEnabled: true };
} });
const token = jwt.sign({ version: 0, purpose: "access", mfa: true }, "synthetic-jwt-secret-at-least-32-characters", {
    issuer: `perfect-flow-${portal}`, audience: "perfect-flow-admin", subject: userId, expiresIn: "5m",
});
const headers = { Authorization: `Bearer ${token}` };
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}`;
const range = "startDate=2026-11-06&endDate=2026-11-12";
after(async () => {
    AdminUser.findOne = originalFind;
    await Promise.all([server, upstream].map(instance => new Promise(resolve => instance.close(resolve))));
});

test("La ruta de alertas exige sesión y conserva la correlación de la respuesta", async () => {
    const count = upstreamCalls.length;
    const response = await fetch(`${url}/api/risk/alerts?${range}`);
    const body = await response.json();
    assert.equal(response.status, 401);
    assert.equal(body.code, "AUTH_REQUIRED");
    assert.equal(body.requestId, response.headers.get("x-request-id"));
    assert.match(body.requestId, /^[a-f0-9-]{36}$/i);
    assert.equal(upstreamCalls.length, count);
});

test("El radar consulta alertas de riesgo y respeta fechas, credencial y alcance del panel", async () => {
    mode = "success";
    role = "admin";
    const response = await fetch(`${url}/api/risk/alerts?${range}&clientId=merchant-b`, { headers });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.code, "RISK_ALERTS");
    assert.deepEqual(body.data.rows, [alert]);
    assert.equal(body.data.total, 1);
    const call = upstreamCalls.at(-1);
    assert.equal(call.url.pathname, "/internal/backoffice/risk/alerts");
    assert.equal(call.url.searchParams.get("startDate"), "2026-11-06");
    assert.equal(call.url.searchParams.get("endDate"), "2026-11-12");
    assert.equal(call.url.searchParams.get("clientId"), portal === "backoffice" ? "merchant-a" : "merchant-b");
    assert.equal(call.headers["x-backoffice-secret"], secret);
    if (portal === "backoffice") assert.equal(call.headers["x-backoffice-client-id"], "merchant-a");
    else assert.equal(call.headers["x-backoffice-client-id"], undefined);
});

test("Un rechazo del puente conserva HTTP 403, código y los dos requestId", async () => {
    mode = "denied";
    const response = await fetch(`${url}/api/risk/alerts?${range}`, { headers });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal(body.success, false);
    assert.equal(body.code, "BACKOFFICE_ACCESS_DENIED");
    assert.equal(body.message, "Acceso al puente denegado.");
    assert.equal(body.data, null);
    assert.equal(body.requestId, response.headers.get("x-request-id"));
    assert.equal(body.upstreamRequestId, "upstream-body-id");
    assert.notEqual(body.requestId, body.upstreamRequestId);
});

test("HTML del upstream con HTTP 200 produce 502 controlado y conserva el ID remoto", async () => {
    mode = "invalid";
    const response = await fetch(`${url}/api/risk/alerts?${range}`, { headers });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.equal(body.code, "UPSTREAM_INVALID_RESPONSE");
    assert.equal(body.upstreamRequestId, "upstream-header-id");
    assert.equal(body.requestId, response.headers.get("x-request-id"));
    assert.equal(JSON.stringify(body).includes("<html>"), false);
});

test("Los roles sin acceso al radar no consultan el upstream", async () => {
    const count = upstreamCalls.length;
    try {
        for (role of ["user", "marketing", "systems"]) {
            const response = await fetch(`${url}/api/risk/alerts?${range}`, { headers });
            const body = await response.json();
            assert.equal(response.status, 403);
            assert.equal(body.code, "ROLE_FORBIDDEN");
            assert.equal(body.requestId, response.headers.get("x-request-id"));
        }
        assert.equal(upstreamCalls.length, count);
    } finally { role = "admin"; }
});

test("JSON inválido y body excesivo responden con errores de lectura específicos", async () => {
    for (const [body, status, code] of [["{", 400, "INVALID_JSON"], [JSON.stringify({ value: "x".repeat(70_000) }), 413, "PAYLOAD_TOO_LARGE"]]) {
        const response = await fetch(`${url}/api/auth/signin`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
        const result = await response.json();
        assert.equal(response.status, status);
        assert.equal(result.code, code);
        assert.equal(result.requestId, response.headers.get("x-request-id"));
    }
});

test("La indisponibilidad de autenticación devuelve 503 sin tratar el token como inválido", async () => {
    authFailure = true;
    try {
        const response = await fetch(`${url}/api/risk/alerts?${range}`, { headers });
        const body = await response.json();
        assert.equal(response.status, 503);
        assert.equal(body.code, "AUTH_SERVICE_UNAVAILABLE");
        assert.doesNotMatch(JSON.stringify(body), /Detalle interno/);
    } finally { authFailure = false; }
});

test("El controlador de depósitos responde 500 seguro ante un fallo de persistencia", async t => {
    t.mock.method(DepositTransaction, "countDocuments", () => { throw new Error("diagnostico-interno-privado"); });
    const response = await fetch(`${url}/api/reports/deposits?${range}`, { headers });
    const body = await response.json();
    assert.equal(response.status, 500);
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.doesNotMatch(JSON.stringify(body), /diagnostico-interno-privado/);
    assert.equal(body.requestId, response.headers.get("x-request-id"));
});


test("La cuenta comercial sin canal configurado devuelve 503 y no deja una promesa sin manejar", async () => {
    const response = await fetch(`${url}/api/billing/account`, { headers, signal: AbortSignal.timeout(2000) });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.code, "COMMERCIAL_CHANNEL_NOT_CONFIGURED");
    assert.equal(body.requestId, response.headers.get("x-request-id"));
});

test("El reporte manual conserva la evidencia y aplica los precios comerciales por verificación", async t => {
    const previousMode = mode;
    const previousUrl = process.env.ENTERPRISE_REPORTING_URL;
    const previousSecret = process.env.ENTERPRISE_REPORTING_SECRET;
    mode = "billing-prices";
    process.env.ENTERPRISE_REPORTING_URL = process.env.PERFECT_FLOW_INTERNAL_URL;
    process.env.ENTERPRISE_REPORTING_SECRET = secret;
    t.mock.method(AccountVerification, "aggregate", () => ({ exec: async () => [{ count: [{ total: 1 }], rows: [{
        _id: manualVerificationId, clientId: "merchant-a", websiteUsernameId: "jugador-prueba", recordType: "verification",
        source: "manual", status: "verified", createdDate: "2026-11-08", createdTime: "10:00:00"
    }] }] }));
    try {
        const response = await fetch(url + "/api/reports/manual_verifications?" + range, { headers });
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.code, "REPORT_FOUND");
        assert.equal(result.data.rows[0]._id, manualVerificationId);
        assert.equal(result.data.rows[0].source, "manual");
        assert.equal(result.data.rows[0].amountUsd, 3.5);
        assert.equal(result.data.billingTotals.amountUsd, 3.5);
        const call = upstreamCalls.at(-1);
        assert.equal(call.url.pathname, "/internal/commercial/clients/merchant-a/billing");
        assert.equal(call.url.searchParams.get("eventType"), "manual_bank_account_verification");
    } finally {
        mode = previousMode;
        if (previousUrl === undefined) delete process.env.ENTERPRISE_REPORTING_URL;
        else process.env.ENTERPRISE_REPORTING_URL = previousUrl;
        if (previousSecret === undefined) delete process.env.ENTERPRISE_REPORTING_SECRET;
        else process.env.ENTERPRISE_REPORTING_SECRET = previousSecret;
    }
});

test("Backoffice rechaza cambios de procesador con JSON 403 sin invocar la API", async () => {
    const count = upstreamCalls.length;
    const response = await fetch(`${url}/api/processors`, { method: "PUT", headers, signal: AbortSignal.timeout(2000) });
    const body = await response.json();
    assert.equal(response.status, 403);
    assert.equal(body.code, "PROCESSOR_MANAGED_BY_ENTERPRISE");
    assert.equal(upstreamCalls.length, count);
});

test("Reporte de identidad PLD fija comercio, reenvia filtros y exige rol autorizado", async () => {
    const previousRole = role;
    try {
        mode = "success";
        role = "auditor";
        const path = "/api/pld/identity-sessions?status=verified&websiteUsernameId=player&page=2&startDate=2026-11-01&endDate=2026-11-27";
        const response = await fetch(url + path, { headers });
        assert.equal(response.status, 200);
        const call = upstreamCalls.at(-1);
        assert.equal(call.url.pathname, "/internal/backoffice/pld/identity-sessions");
        assert.equal(call.url.searchParams.get("clientId"), "merchant-a");
        assert.equal(call.url.searchParams.get("status"), "verified");
        assert.equal(call.url.searchParams.get("page"), "2");
        const count = upstreamCalls.length;
        assert.equal((await fetch(url + path + "&clientId=merchant-b", { headers })).status, 403);
        role = "moderator";
        assert.equal((await fetch(url + path, { headers })).status, 403);
        assert.equal(upstreamCalls.length, count);
    } finally { role = previousRole; }
});

test("Descarga de video PLD conserva autorizacion y comercio; la consulta detallada selecciona intento", async () => {
    const previousRole = role, previousMode = mode;
    const sessionId = "12345678-1234-1234-1234-123456789abc";
    const storageId = "ab".repeat(32);
    try {
        role = "auditor"; mode = "success";
        const casePath = "/api/pld/expedients/player%2Btest?identitySessionId=" + sessionId;
        const detail = await fetch(url + casePath, { headers });
        assert.equal(detail.status, 200);
        const call = upstreamCalls.at(-1);
        assert.equal(call.url.pathname, "/internal/backoffice/pld/expedients/player%2Btest");
        assert.equal(call.url.searchParams.get("clientId"), "merchant-a");
        assert.equal(call.url.searchParams.get("identitySessionId"), sessionId);
        mode = "pld-media";
        const path = "/api/pld/expedients/player%2Btest/files/" + storageId;
        const downloaded = await fetch(url + path, { headers });
        assert.equal(downloaded.status, 200);
        assert.match(downloaded.headers.get("content-type"), /^video\/webm/i);
        assert.equal(downloaded.headers.get("cache-control"), "no-store");
        assert.equal(downloaded.headers.get("content-disposition"), 'attachment; filename="evidencia-pld-abababababab.webm"');
        assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
        assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]));
        const downloadCall = upstreamCalls.at(-1);
        assert.equal(downloadCall.url.searchParams.get("clientId"), "merchant-a");
        assert.equal(downloadCall.url.searchParams.get("operator"), "operador-prueba");
        const count = upstreamCalls.length;
        assert.equal((await fetch(url + path + "?clientId=merchant-b", { headers })).status, 403);
        role = "moderator";
        assert.equal((await fetch(url + path, { headers })).status, 403);
        assert.equal(upstreamCalls.length, count);
    } finally { role = previousRole; mode = previousMode; }
});

test("Backoffice registra expediente PLD sólo con rol administrativo y fija comercio y operador", async () => {
    const previousRole = role, previousMode = mode;
    try {
        mode = "pld-write";
        const path = "/api/pld/expedients/player%2Btest/";
        const post = (section, body, auth = headers) => fetch(url + path + section, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const profile = { countryOfBirth: "fixture", nationality: "fixture", occupation: "fixture", addressSource: "verified_ine", addressConfirmed: true };
        const declarations = { fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true, privacyNoticeVersion: "v1", signatureReference: "fixture-evidence", recordedByMerchant: true };
        const review = { declarationFingerprint: "digest", status: "accepted", reason: "fixture-review", evidenceReference: "review-doc" };
        const doc = { category: "address_proof", mimeType: "application/pdf", contentBase64: Buffer.alloc(100000).toString("base64") };
        role = "auditor";
        const originalCount = upstreamCalls.length;
        assert.equal((await post("profile", profile)).status, 403);
        assert.equal((await post("declarations", declarations)).status, 403);
        assert.equal((await post("declarations/review", review)).status, 403);
        assert.equal((await post("documents", doc)).status, 403);
        assert.equal((await post("documents", doc, {})).status, 401);
        assert.equal(upstreamCalls.length, originalCount);
        role = "admin";
        for (const [section, payload] of [["profile", profile], ["declarations", declarations], ["declarations/review", review], ["documents", doc]]) {
            const response = await post(section, { ...payload, operator: "forged", clientId: "other", websiteUsernameId: "forged", signatureReference: payload.signatureReference });
            assert.equal(response.status, 200);
            assert.equal((await response.json()).success, true);
            const call = upstreamCalls.at(-1);
            assert.equal(call.method, "POST");
            assert.equal(call.url.pathname, "/internal/backoffice/pld/expedients/player%2Btest/" + section);
            assert.equal(call.url.searchParams.get("clientId"), "merchant-a");
            assert.equal(call.headers["x-backoffice-client-id"], "merchant-a");
            assert.equal(call.body.operator, "operador-prueba");
            assert.equal(call.body.clientId, "merchant-a");
            assert.equal(call.body.websiteUsernameId, undefined);
            for (const [key, value] of Object.entries(payload)) assert.deepEqual(call.body[key], value);
        }
        const count = upstreamCalls.length;
        assert.equal((await post("profile?clientId=other", profile)).status, 403);
        assert.equal((await post("profile", { ...profile, oversized: "x".repeat(70000) })).status, 413);
        assert.equal(upstreamCalls.length, count);
        role = "superadmin";
        assert.equal((await post("declarations", declarations)).status, 200);
    } finally { role = previousRole; mode = previousMode; }
});
test("Exportar PDF y ZIP exige rol, comercio y conserva las referencias de evidencia", async () => {
    const previousRole = role, previousMode = mode;
    const endpoint = "/api/pld/expedients/player%2Btest/export/";
    try {
        mode = "pld-export"; role = "auditor";
        const pdf = await fetch(url + endpoint + "pdf", { headers });
        assert.equal(pdf.status, 200);
        assert.match(pdf.headers.get("content-type"), /application\/pdf/);
        assert.equal(pdf.headers.get("cache-control"), "no-store");
        assert.match(Buffer.from(await pdf.arrayBuffer()).subarray(0,8).toString(), /%PDF-/);
        const zip = await fetch(url + endpoint + "zip", { headers });
        assert.equal(zip.status, 200);
        assert.match(zip.headers.get("content-type"), /application\/zip/);
        assert.equal(Buffer.from(await zip.arrayBuffer()).subarray(0,2).toString(), "PK");
        assert.equal(upstreamCalls.at(-1).url.searchParams.get("clientId"), "merchant-a");
        const count = upstreamCalls.length;
        assert.equal((await fetch(url + endpoint + "zip?clientId=merchant-b", { headers })).status, 403);
        role = "moderator";
        assert.equal((await fetch(url + endpoint + "zip", { headers })).status, 403);
        assert.equal(upstreamCalls.length, count);
    } finally { role = previousRole; mode = previousMode; }
});

test("Backoffice: consulta y guardado de identidad adicional conservan alcance, rol y versión", async () => {
    const previousRole = role, previousMode = mode;
    try {
        mode = "withdrawal-identity-policy";
        role = "admin";
        const endpoint = url + "/api/risk/policy";
        const read = await fetch(endpoint, { headers });
        assert.equal(read.status, 200);
        assert.equal((await read.json()).data.withdrawalIdentityAvailability.ine_ocr_front.available, true);
        const settings = { withdrawalIdentityEnabled: true, withdrawalIdentityServices: { ine_ocr_front: true },
            withdrawalIdentityNumber: 3, withdrawalIdentityAccumulatedAmount: 1000, withdrawalIdentityValidityDays: 20, pldEnabled: false, enabled: false, identityMatchMode: "strict" };
        const put = () => fetch(endpoint, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "forged-other", operator: "forged", version: 1, settings }) });
        const count = upstreamCalls.length;
        role = "auditor";
        assert.equal((await put()).status, 403);
        assert.equal(upstreamCalls.length, count);
        role = "admin";
        const saved = await put();
        assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
        assert.deepEqual((await saved.json()).data.settings, settings);
        const call = upstreamCalls.at(-1);
        assert.equal(call.body.clientId, "merchant-a");
        assert.equal(call.body.operator, "operador-prueba");
        assert.equal(call.body.version, 1);
        assert.deepEqual(call.body.settings, settings);
        assert.equal(call.headers["x-backoffice-client-id"], "merchant-a");
    } finally { role = previousRole; mode = previousMode; }
});