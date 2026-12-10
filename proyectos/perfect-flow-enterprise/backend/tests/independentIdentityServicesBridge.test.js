/** Contrato del puente de servicios independientes. Solo HTTP local y dobles. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";

const secret = "bridge-test-" + "a".repeat(48);
const jwtSecret = "synthetic-jwt-secret-at-least-32-characters";
const userId = "507f1f77bcf86cd799439011";
const supported = { ine_ocr_front: ["aws", "verificamex", "apimarket"], ine_ocr_back: ["aws", "verificamex", "apimarket"],
    face_comparison: ["aws", "verificamex"], face_liveness: ["aws"], ine_nominal: ["verificamex"],
    curp_renapo: ["verificamex", "apimarket"], fiscal_rfc_validation: ["verificamex", "apimarket"] };
const services = Object.fromEntries(Object.entries(supported).map(([id, choices]) =>
    [id, { enabled: false, primaryProvider: choices[0], fallbackProvider: null, timeoutSeconds: 20 }]));
const configured = Object.fromEntries(Object.entries(supported).map(([id, choices]) =>
    [id, Object.fromEntries(choices.map(provider => [provider, true]))]));
const calls = [];
let mode = "ok";
const upstream = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    calls.push({ method: req.method, url, headers: req.headers, body });
    res.setHeader("Content-Type", "application/json");
    if (mode === "conflict") {
        res.statusCode = 409;
        return res.end(JSON.stringify({ success: false, code: "IDENTITY_SERVICE_VERSION_CONFLICT", requestId: "conflict", message: "Recarga la configuración." }));
    }
    if (mode === "malformed") return res.end(JSON.stringify({ success: true, data: {} }));
    const clientId = mode === "wrongClient" ? "other" : url.searchParams.get("clientId");
    res.end(JSON.stringify({ success: true, code: "IDENTITY_SERVICE_POLICY", privateValue: "PRIVATE_TEST",
        requestId: "upstream", data: { policy: { clientId, version: body ? 1 : 0, services: body?.settings.services || services,
            allowTrustedOcrAutoReplace: body?.settings?.allowTrustedOcrAutoReplace === true, secret: "PRIVATE_TEST" },
            supported, configured, warnings: [], internalSecret: "PRIVATE_TEST" } }));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
process.env.PERFECT_FLOW_INTERNAL_URL = "http://127.0.0.1:" + upstream.address().port;
process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = secret;
process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = secret;
process.env.ENTERPRISE_JWT_SECRET = jwtSecret;
process.env.ENTERPRISE_REPORTING_SECRET = "";
const { default: app } = await import("../src/app.js");
const { default: AdminUser } = await import("../src/models/AdminUser.js");
const originalFind = AdminUser.findOne;
let role = "admin";
AdminUser.findOne = () => ({ lean: async () => ({ _id: userId, username: "operador-prueba", role, active: true, tokenVersion: 0, mfaEnabled: true }) });
const headers = { Authorization: "Bearer " + jwt.sign({ version: 0, purpose: "access", mfa: true }, jwtSecret,
    { issuer: "perfect-flow-enterprise", audience: "perfect-flow-admin", subject: userId, expiresIn: "5m" }), "Content-Type": "application/json" };
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const endpoint = "http://127.0.0.1:" + server.address().port + "/api/identity-services";
const get = query => fetch(endpoint + query, { headers });
const put = (query, body) => fetch(endpoint + query, { headers, method: "PUT", body: JSON.stringify(body) });
const change = { clientId: "merchant-a", expectedVersion: 0, changeId: randomUUID(), reason: "Prueba de contratación de OCR independiente",
    services: { ...services, ine_ocr_front: { ...services.ine_ocr_front, enabled: true } },
    actor: { role: "fake" } };

after(async () => {
    AdminUser.findOne = originalFind;
    await Promise.all([server, upstream].map(instance => new Promise(resolve => instance.close(resolve))));
});

test("lectura requiere acceso y comercio explícito y nunca expone secretos/propiedades del puente", async () => {
    assert.equal((await fetch(endpoint + "?clientId=merchant-a")).status, 401);
    role = "marketing";
    assert.equal((await get("?clientId=merchant-a")).status, 403);
    const before = calls.length;
    role = "admin";
    for (const query of ["", "?clientId=", "?clientId=a&clientId=b", "?clientId=%2Fmalformed"]) assert.equal((await get(query)).status, 400);
    assert.equal(calls.length, before);
    for (const allowed of ["admin", "auditor", "systems"]) {
        role = allowed;
        const response = await get("?clientId=merchant-a");
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.data.policy.clientId, "merchant-a");
        assert.ok(body.data.supported.curp_renapo.includes("apimarket"));
        assert.equal(body.data.configured.curp_renapo.apimarket, true);
        assert.equal(body.upstreamRequestId, "upstream");
        assert.equal(body.requestId, response.headers.get("x-request-id"));
        assert(!JSON.stringify(body).includes("PRIVATE_TEST"));
        assert(!JSON.stringify(body).includes(secret));
        const call = calls.at(-1);
        assert.equal(call.url.pathname, "/internal/backoffice/identity-services");
        assert.equal(call.url.searchParams.get("clientId"), "merchant-a");
        assert.equal(call.headers["x-backoffice-secret"], secret);
    }
});

test("guardar sólo admin y actor autenticado, versión y referencia se preservan", async () => {
    const before = calls.length;
    for (const denied of ["auditor", "systems", "marketing"]) {
        role = denied;
        assert.equal((await put("?clientId=merchant-a", change)).status, 403);
    }
    role = "admin";
    assert.equal((await put("?clientId=merchant-b", change)).status, 400);
    assert.equal(calls.length, before);
    const response = await put("?clientId=merchant-a", change);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.policy.services.ine_ocr_front.enabled, true);
    assert.equal(body.data.policy.services.face_liveness.enabled, false);
    assert.equal(body.data.policy.version, 1);
    const call = calls.at(-1);
    assert.deepEqual(call.body.actor, { userId, username: "operador-prueba", role: "admin" });
    assert.equal(call.body.settings.expectedVersion, 0);
    assert.equal(call.body.settings.changeId, change.changeId);
    assert.equal(call.body.settings.reason, change.reason);
    assert.equal(call.body.settings.services.ine_ocr_front.enabled, true);
    assert.equal(call.body.settings.allowTrustedOcrAutoReplace, false);
    assert.equal(call.url.searchParams.get("clientId"), "merchant-a");

    assert.equal((await put("?clientId=merchant-a", { ...change, allowTrustedOcrAutoReplace: "si" })).status, 400);
    const allowedRes = await put("?clientId=merchant-a", { ...change, changeId: randomUUID(), allowTrustedOcrAutoReplace: true,
        services: { ...change.services, curp_renapo: { ...services.curp_renapo, enabled: true, primaryProvider: "apimarket", fallbackProvider: "verificamex" } } });
    assert.equal(allowedRes.status, 200);
    const allowedBody = await allowedRes.json();
    assert.equal(allowedBody.data.policy.allowTrustedOcrAutoReplace, true);
    assert.equal(allowedBody.data.policy.services.curp_renapo.primaryProvider, "apimarket");
    assert.equal(allowedBody.data.policy.services.curp_renapo.fallbackProvider, "verificamex");
    assert.equal(calls.at(-1).body.settings.allowTrustedOcrAutoReplace, true);
});

test("respuesta incompleta, alcance incorrecto y conflicto no se muestran como guardado", async () => {
    role = "admin";
    for (const invalid of ["malformed", "wrongClient"]) {
        mode = invalid;
        const response = await get("?clientId=merchant-a");
        assert.equal(response.status, 502);
        assert.equal((await response.json()).code, "IDENTITY_SERVICES_INVALID_RESPONSE");
    }
    mode = "conflict";
    const response = await put("?clientId=merchant-a", change);
    assert.equal(response.status, 409);
    const body = await response.json();
    assert.equal(body.code, "IDENTITY_SERVICE_VERSION_CONFLICT");
    assert.equal(body.upstreamRequestId, "conflict");
});
