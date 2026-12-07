/** Contrato HTTP local del puente; no carga .env, bases de datos ni conectores externos. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import jwt from "jsonwebtoken";

const secret = "bridge-test-" + "a".repeat(48);
const jwtSecret = "synthetic-jwt-secret-at-least-32-characters";
const userId = "507f1f77bcf86cd799439011";
const data = {
    catalog: [{ id: "aws", name: "AWS", status: "candidate", configured: false, active: false, capabilities: [] }],
    services: [{ id: "bank_validation", label: "Validación bancaria", primaryProvider: "stp", complementaryProviders: [], fallbackProvider: null, required: true, enabled: true, configured: true, editable: true, reason: "" }],
    warnings: [], configurationVersion: 1, identityConfigurationVersion: 7
};
let mode = "ok";
const calls = [];
const upstream = createServer((req, res) => {
    calls.push({ url: new URL(req.url, "http://localhost"), method: req.method, headers: req.headers });
    res.setHeader("Content-Type", "application/json");
    if (mode === "invalid") return res.end(JSON.stringify({ success: true, code: "BAD", data: {} }));
    if (mode === "denied") {
        res.statusCode = 403;
        return res.end(JSON.stringify({ success: false, code: "BACKOFFICE_ACCESS_DENIED", message: "Acceso denegado.", requestId: "upstream-denied" }));
    }
    return res.end(JSON.stringify({ success: true, code: "PROVIDER_SERVICES", data, requestId: "upstream-catalog", privateValue: "never-forward" }));
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
process.env.PERFECT_FLOW_INTERNAL_URL = `http://127.0.0.1:${upstream.address().port}`;
process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = secret;
process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = secret;
process.env.ENTERPRISE_JWT_SECRET = jwtSecret;
process.env.ENTERPRISE_REPORTING_SECRET = "";
const { default: app } = await import("../src/app.js");
const { default: AdminUser } = await import("../src/models/AdminUser.js");
const originalFind = AdminUser.findOne;
let role = "admin";
AdminUser.findOne = () => ({ lean: async () => ({ _id: userId, username: "operador-prueba", role, active: true, tokenVersion: 0, mfaEnabled: true }) });
const headers = { Authorization: `Bearer ${jwt.sign({ version: 0, purpose: "access", mfa: true }, jwtSecret, { issuer: "perfect-flow-enterprise", audience: "perfect-flow-admin", subject: userId, expiresIn: "5m" })}` };
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const endpoint = `http://127.0.0.1:${server.address().port}/api/provider-services`;
after(async () => {
    AdminUser.findOne = originalFind;
    await Promise.all([server, upstream].map(instance => new Promise(resolve => instance.close(resolve))));
});

test("catálogo requiere autenticación, rol permitido y comercio explícito sin enviar solicitudes ajenas", async () => {
    const count = calls.length;
    assert.equal((await fetch(endpoint + "?clientId=merchant-a")).status, 401);
    role = "marketing";
    assert.equal((await fetch(endpoint + "?clientId=merchant-a", { headers })).status, 403);
    role = "admin";
    for (const query of ["", "?clientId=", "?clientId=merchant-a&clientId=merchant-b", "?clientId=%2Fmalformado"]) {
        assert.equal((await fetch(endpoint + query, { headers })).status, 400);
    }
    assert.equal(calls.length, count);
});

test("catálogo conserva alcance, autenticación de puente, roles de consulta y correlación", async () => {
    for (const allowedRole of ["admin", "auditor", "systems"]) {
        role = allowedRole;
        const response = await fetch(endpoint + "?clientId=merchant-a", { headers });
        const body = await response.json();
        assert.equal(response.status, 200);
        assert.deepEqual(body.data, data);
        assert.equal(body.upstreamRequestId, "upstream-catalog");
        assert.equal(body.requestId, response.headers.get("x-request-id"));
        assert.equal(body.privateValue, undefined);
        assert.equal(JSON.stringify(body).includes(secret), false);
        const call = calls.at(-1);
        assert.equal(call.method, "GET");
        assert.equal(call.url.pathname, "/internal/backoffice/provider-services");
        assert.equal(call.url.searchParams.get("clientId"), "merchant-a");
        assert.equal(call.headers["x-backoffice-secret"], secret);
    }
});

test("catálogo no devuelve éxito con respuesta incompleta ni convierte un rechazo en disponibilidad", async () => {
    role = "admin";
    mode = "invalid";
    let response = await fetch(endpoint + "?clientId=merchant-a", { headers });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).code, "PROVIDER_SERVICES_INVALID_RESPONSE");
    mode = "denied";
    response = await fetch(endpoint + "?clientId=merchant-a", { headers });
    assert.equal(response.status, 403);
    const body = await response.json();
    assert.equal(body.code, "BACKOFFICE_ACCESS_DENIED");
    assert.equal(body.upstreamRequestId, "upstream-denied");
});

test("rutas de política bancaria exigen clientId explícito, validan formato/coincidencia y RBAC sin filtrar secretos", async () => {
    const baseApi = `http://127.0.0.1:${server.address().port}/api/validation-providers`;
    const before = calls.length;
    role = "admin";
    // Vacíos u omitidos: nunca deben consultar una configuración por defecto ni de otro comercio
    for (const empty of ["", "?clientId=", "?clientId=%20%20"]) {
        const resGet = await fetch(baseApi + empty, { headers });
        assert.equal(resGet.status, 400);
        assert.equal((await resGet.json()).code, "DEPLOYMENT_CLIENT_REQUIRED");
        const resHist = await fetch(baseApi + "/history" + empty, { headers });
        assert.equal(resHist.status, 400);
        assert.equal((await resHist.json()).code, "DEPLOYMENT_CLIENT_REQUIRED");
    }
    for (const emptyPut of [{}, { clientId: "" }, { clientId: "   " }]) {
        const resPut = await fetch(baseApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(emptyPut),
        });
        assert.equal(resPut.status, 400);
        assert.equal((await resPut.json()).code, "DEPLOYMENT_CLIENT_REQUIRED");
    }
    // Malformados o duplicados
    for (const bad of ["?clientId=a&clientId=b", "?clientId=%2Fmalformado"]) {
        assert.equal((await fetch(baseApi + bad, { headers })).status, 400);
        assert.equal((await fetch(baseApi + "/history" + bad, { headers })).status, 400);
    }
    assert.equal((await fetch(baseApi, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: ["a", "b"] }),
    })).status, 400);
    assert.equal((await fetch(baseApi, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "../bad" }),
    })).status, 400);
    // Desajuste entre query y body en PUT
    const mismatch = await fetch(baseApi + "?clientId=1", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "2" }),
    });
    assert.equal(mismatch.status, 400);
    assert.equal((await mismatch.json()).code, "DEPLOYMENT_CLIENT_MISMATCH");
    // Roles sin permiso
    for (const deniedRole of ["marketing", "moderator", "user"]) {
        role = deniedRole;
        assert.equal((await fetch(baseApi + "?clientId=1", { headers })).status, 403);
        assert.equal((await fetch(baseApi + "/history?clientId=1", { headers })).status, 403);
        assert.equal((await fetch(baseApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "1" }),
        })).status, 403);
    }
    for (const readOnlyRole of ["auditor", "systems"]) {
        role = readOnlyRole;
        assert.equal((await fetch(baseApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "1" }),
        })).status, 403);
    }
    assert.equal(calls.length, before);
});

test("aislamiento multi-comercio: clientes 1 y 2 separados, comercio inexistente e incompleto jamás usan otro despliegue", async t => {
    const { default: MerchantDeployment } = await import("../src/models/MerchantDeployment.js");
    const { encryptBackofficeSecret } = await import("../src/services/backofficeSecrets.service.js");
    const { initializeDeploymentRegistry, closeDeploymentPools } = await import("../src/services/merchantDeployment.service.js");
    const prevMasterKey = process.env.ENTERPRISE_SECRETS_MASTER_KEY;
    const prevLegacy = process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;
    process.env.ENTERPRISE_SECRETS_MASTER_KEY = "c".repeat(64);
    process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = "{}";
    const secret1 = "1".repeat(64);
    const secret2 = "2".repeat(64);
    const hits1 = [];
    const hits2 = [];
    const srv1 = createServer((req, res) => {
        hits1.push({ url: req.url, method: req.method, secret: req.headers["x-backoffice-secret"] });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: true, code: "OK", data: { merchant: "1", policy: { version: 1 }, rows: [], total: 0, page: 1, pageSize: 25, ...data }, requestId: "req-m1" }));
    });
    const srv2 = createServer((req, res) => {
        hits2.push({ url: req.url, method: req.method, secret: req.headers["x-backoffice-secret"] });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: true, code: "OK", data: { merchant: "2", policy: { version: 2 }, rows: [], total: 0, page: 1, pageSize: 25, ...data }, requestId: "req-m2" }));
    });
    srv1.listen(0, "127.0.0.1");
    srv2.listen(0, "127.0.0.1");
    await Promise.all([once(srv1, "listening"), once(srv2, "listening")]);
    const records = new Map([
        ["1", { clientId: "1", environment: "development", apiUrl: `http://127.0.0.1:${srv1.address().port}`, infrastructureSecret: encryptBackofficeSecret(secret1) }],
        ["2", { clientId: "2", environment: "development", apiUrl: `http://127.0.0.1:${srv2.address().port}`, infrastructureSecret: encryptBackofficeSecret(secret2) }],
        ["3-no-url", { clientId: "3-no-url", environment: "development", apiUrl: "", infrastructureSecret: encryptBackofficeSecret(secret1) }],
        ["4-no-secret", { clientId: "4-no-secret", environment: "development", apiUrl: `http://127.0.0.1:${srv1.address().port}`, infrastructureSecret: "" }],
    ]);
    t.mock.method(MerchantDeployment, "findOne", filter => ({ lean: async () => records.get(filter.clientId) || null }));
    t.mock.method(MerchantDeployment, "exists", async () => ({ _id: "exists" }));
    initializeDeploymentRegistry();
    const baseApi = `http://127.0.0.1:${server.address().port}/api/validation-providers`;
    const beforeDefaultCalls = calls.length;
    try {
        role = "admin";
        // Cliente 1 va SOLO a srv1 con secret1
        const r1 = await fetch(baseApi + "?clientId=1", { headers });
        assert.equal(r1.status, 200);
        assert.equal((await r1.json()).data.merchant, "1");
        assert.equal(hits1.length, 1);
        assert.equal(hits1[0].secret, secret1);
        assert.equal(hits2.length, 0);

        // Cliente 2 va SOLO a srv2 con secret2 (GET, history y PUT)
        const r2 = await fetch(baseApi + "?clientId=2", { headers });
        assert.equal(r2.status, 200);
        assert.equal((await r2.json()).data.merchant, "2");
        const h2 = await fetch(baseApi + "/history?clientId=2&page=1", { headers });
        assert.equal(h2.status, 200);
        const p2 = await fetch(baseApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "2", expectedVersion: 2, reason: "Prueba aislada cliente 2" }),
        });
        assert.equal(p2.status, 200);
        assert.equal(hits2.length, 3);
        assert.ok(hits2.every(hit => hit.secret === secret2));
        assert.equal(hits1.length, 1);

        // Comercio inexistente "999" falla con 503 DEPLOYMENT_NOT_CONFIGURED sin tocar srv1, srv2 ni upstream default
        for (const pathSuffix of ["?clientId=999", "/history?clientId=999"]) {
            const missing = await fetch(baseApi + pathSuffix, { headers });
            assert.equal(missing.status, 503);
            assert.equal((await missing.json()).code, "DEPLOYMENT_NOT_CONFIGURED");
        }
        const missingPut = await fetch(baseApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "999", expectedVersion: 0, reason: "No debe redirigir" }),
        });
        assert.equal(missingPut.status, 503);
        assert.equal((await missingPut.json()).code, "DEPLOYMENT_NOT_CONFIGURED");

        // Configuraciones incompletas (sin apiUrl o sin infrastructureSecret) fallan con 503 DEPLOYMENT_INCOMPLETE y jamás caen en otro comercio
        for (const incompleteId of ["3-no-url", "4-no-secret"]) {
            const res = await fetch(baseApi + "?clientId=" + incompleteId, { headers });
            assert.equal(res.status, 503);
            assert.equal((await res.json()).code, "DEPLOYMENT_INCOMPLETE");
        }
        assert.equal(hits1.length, 1);
        assert.equal(hits2.length, 3);
        assert.equal(calls.length, beforeDefaultCalls);
    } finally {
        await closeDeploymentPools();
        if (prevMasterKey === undefined) delete process.env.ENTERPRISE_SECRETS_MASTER_KEY;
        else process.env.ENTERPRISE_SECRETS_MASTER_KEY = prevMasterKey;
        if (prevLegacy === undefined) delete process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;
        else process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = prevLegacy;
        await Promise.all([srv1, srv2].map(s => new Promise(resolve => s.close(resolve))));
    }
});

test("rutas de identidad PLD exigen clientId explícito, RBAC, aislamiento cliente 1 vs 2 y /api/provider-costs ya no existe", async t => {
    const baseIdApi = `http://127.0.0.1:${server.address().port}/api/identity-providers`;
    const removedCosts = await fetch(`http://127.0.0.1:${server.address().port}/api/provider-costs?clientId=1`, { headers });
    assert.equal(removedCosts.status, 404);

    const before = calls.length;
    role = "admin";
    for (const empty of ["", "?clientId=", "?clientId=%20%20"]) {
        const resGet = await fetch(baseIdApi + empty, { headers });
        assert.equal(resGet.status, 400);
        assert.equal((await resGet.json()).code, "DEPLOYMENT_CLIENT_REQUIRED");
        const resHist = await fetch(baseIdApi + "/history" + empty, { headers });
        assert.equal(resHist.status, 400);
        assert.equal((await resHist.json()).code, "DEPLOYMENT_CLIENT_REQUIRED");
    }
    const mismatch = await fetch(baseIdApi + "?clientId=1", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "2" }),
    });
    assert.equal(mismatch.status, 400);
    assert.equal((await mismatch.json()).code, "DEPLOYMENT_CLIENT_MISMATCH");

    for (const deniedRole of ["marketing", "moderator", "user"]) {
        role = deniedRole;
        assert.equal((await fetch(baseIdApi + "?clientId=1", { headers })).status, 403);
        assert.equal((await fetch(baseIdApi + "/history?clientId=1", { headers })).status, 403);
    }
    for (const readOnlyRole of ["auditor", "systems"]) {
        role = readOnlyRole;
        assert.equal((await fetch(baseIdApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "1" }),
        })).status, 403);
    }
    assert.equal(calls.length, before);

    // Aislamiento multi-comercio en identidad PLD
    const { default: MerchantDeployment } = await import("../src/models/MerchantDeployment.js");
    const { encryptBackofficeSecret } = await import("../src/services/backofficeSecrets.service.js");
    const { initializeDeploymentRegistry, closeDeploymentPools } = await import("../src/services/merchantDeployment.service.js");
    const prevMasterKey = process.env.ENTERPRISE_SECRETS_MASTER_KEY;
    const prevLegacy = process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;
    process.env.ENTERPRISE_SECRETS_MASTER_KEY = "d".repeat(64);
    process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = "{}";
    const s1 = "a".repeat(64);
    const s2 = "b".repeat(64);
    const h1 = [];
    const h2 = [];
    const srv1 = createServer((req, res) => {
        h1.push({ url: req.url, method: req.method, secret: req.headers["x-backoffice-secret"] });
        res.setHeader("Content-Type", "application/json");
        if (req.method === "PUT") {
            res.statusCode = 403;
            return res.end(JSON.stringify({ success: false, code: "PLD_CONFIGURATION_DISABLED", message: "Identidad PLD desactivada.", requestId: "id-m1" }));
        }
        res.end(JSON.stringify({ success: true, code: "OK", data: { merchant: "1", pldEnabled: false, policy: { version: 1, primaryProvider: "aws" } }, requestId: "id-m1" }));
    });
    const srv2 = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk.toString();
        h2.push({ url: req.url, method: req.method, secret: req.headers["x-backoffice-secret"], body: body ? JSON.parse(body) : null });
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: true, code: "OK", data: { merchant: "2", pldEnabled: true, policy: { version: 2, primaryProvider: "verificamex" } }, requestId: "id-m2" }));
    });
    srv1.listen(0, "127.0.0.1");
    srv2.listen(0, "127.0.0.1");
    await Promise.all([once(srv1, "listening"), once(srv2, "listening")]);
    const records = new Map([
        ["1", { clientId: "1", environment: "development", apiUrl: `http://127.0.0.1:${srv1.address().port}`, infrastructureSecret: encryptBackofficeSecret(s1) }],
        ["2", { clientId: "2", environment: "development", apiUrl: `http://127.0.0.1:${srv2.address().port}`, infrastructureSecret: encryptBackofficeSecret(s2) }],
    ]);
    t.mock.method(MerchantDeployment, "findOne", filter => ({ lean: async () => records.get(filter.clientId) || null }));
    t.mock.method(MerchantDeployment, "exists", async () => ({ _id: "exists" }));
    initializeDeploymentRegistry();
    try {
        role = "admin";
        const g1 = await fetch(baseIdApi + "?clientId=1", { headers });
        assert.equal(g1.status, 200);
        const g1Data = (await g1.json()).data;
        assert.equal(g1Data.merchant, "1");
        assert.equal(g1Data.pldEnabled, false);
        assert.equal(h1.length, 1);
        assert.equal(h1[0].url, "/internal/backoffice/identity-providers?clientId=1");
        assert.equal(h2.length, 0);

        const serviceAssignments = { ine_ocr_front: "aws", ine_ocr_back: "aws", face_comparison: "aws", face_liveness: "aws", ine_nominal: "verificamex", curp_renapo: "verificamex" };
        const p2 = await fetch(baseIdApi, {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({
                clientId: "2",
                expectedVersion: 2,
                reason: "Configurar AWS híbrido en comercio 2",
                primaryProvider: "aws",
                officialComplement: "verificamex",
                serviceAssignments,
                fallbackEnabled: true,
                providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
            }),
        });
        assert.equal(p2.status, 200);
        assert.equal(h2.length, 1);
        assert.equal(h2[0].method, "PUT");
        assert.equal(h2[0].url, "/internal/backoffice/identity-providers?clientId=2");
        assert.equal(h2[0].secret, s2);
        assert.deepEqual(h2[0].body.settings.serviceAssignments, serviceAssignments);
        assert.equal(h1.length, 1);

        const blocked = await fetch(baseIdApi + "?clientId=1", {
            method: "PUT",
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify({ clientId: "1" })
        });
        assert.equal(blocked.status, 403);
        assert.equal((await blocked.json()).code, "PLD_CONFIGURATION_DISABLED");
        assert.equal(h1.length, 2);
        assert.equal(h1[1].url, "/internal/backoffice/identity-providers?clientId=1");
        assert.equal(h2.length, 1);

        const missing = await fetch(baseIdApi + "?clientId=999", { headers });
        assert.equal(missing.status, 503);
        assert.equal((await missing.json()).code, "DEPLOYMENT_NOT_CONFIGURED");
    } finally {
        await closeDeploymentPools();
        if (prevMasterKey === undefined) delete process.env.ENTERPRISE_SECRETS_MASTER_KEY;
        else process.env.ENTERPRISE_SECRETS_MASTER_KEY = prevMasterKey;
        if (prevLegacy === undefined) delete process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;
        else process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = prevLegacy;
        await Promise.all([srv1, srv2].map(s => new Promise(resolve => s.close(resolve))));
    }
});
