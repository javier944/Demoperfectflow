/** HTTP real con upstream local y modelos simulados. No carga .env ni abre bases/proveedores reales. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import jwt from "jsonwebtoken";

const portal = "enterprise";
const secret = "bridge-synthetic-only-" + "a".repeat(40);
const userId = "507f1f77bcf86cd799439011";
const upstreamCalls = [];
let mode = "success";
const alert = { _id: "alert-1", clientId: "merchant-a", state: "open", operationType: "withdrawal" };
const upstream = createServer((req, res) => {
    upstreamCalls.push({ url: new URL(req.url, "http://127.0.0.1"), headers: req.headers });
    res.setHeader("X-Request-Id", "upstream-header-id");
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
    const response = await fetch(`${url}/api/risk/alerts?${range}&clientId=merchant-b&websiteUsernameId=cliente-a`, { headers });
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
    assert.equal(call.url.searchParams.get("websiteUsernameId"), "cliente-a");
    assert.equal(call.headers["x-backoffice-secret"], secret);
    if (portal === "backoffice") assert.equal(call.headers["x-backoffice-client-id"], "merchant-a");
    else assert.equal(call.headers["x-backoffice-client-id"], undefined);
});

test("El monitor de Enterprise traslada los filtros de cliente final y comercio", async () => {
    mode = "success";
    role = "admin";
    const response = await fetch(`${url}/api/api-errors?${range}&clientId=merchant-b&websiteUsernameId=cliente-a`, { headers });
    assert.equal(response.status, 200);
    const call = upstreamCalls.at(-1);
    assert.equal(call.url.pathname, "/internal/backoffice/reports/errors");
    assert.equal(call.url.searchParams.get("clientId"), "merchant-b");
    assert.equal(call.url.searchParams.get("websiteUsernameId"), "cliente-a");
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


test("Enterprise puede solicitar el agregado autorizado sin inventar un comercio", async () => {
    mode = "success";
    const response = await fetch(`${url}/api/risk/alerts?${range}`, { headers });
    assert.equal(response.status, 200);
    assert.equal(upstreamCalls.at(-1).url.searchParams.has("clientId"), false);
});

test("Enterprise rechaza un filtro de comercio inválido antes de consultar el puente", async () => {
    const count = upstreamCalls.length;
    const response = await fetch(`${url}/api/risk/alerts?${range}&clientId=%24ne`, { headers });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.code, "INVALID_CLIENT_ID");
    assert.equal(upstreamCalls.length, count);
});
