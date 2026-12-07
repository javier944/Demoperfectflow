/** Pruebas de aprovisionamiento del secreto independiente de aserción de operador en Enterprise sin exponerlo en GET. */
import test from "node:test";
import assert from "node:assert/strict";
import { finishInstallation } from "../src/services/installationEnvironment.service.js";
import { encryptBackofficeSecret, decryptBackofficeSecret } from "../src/services/backofficeSecrets.service.js";

const MASTER_KEY = "a".repeat(64);

test("finishInstallation incluye PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET independiente del puente y JWT en el .env del Backoffice", () => {
    const installation = {
        apiMongoUri: "mongodb://api_user:pass@localhost:27017/client_api",
        reportingUri: "mongodb://ro_user:pass@localhost:27017/client_api",
        backofficeMongoUri: "mongodb://bo_user:pass@localhost:27017/client_bo",
        apiUrl: "http://127.0.0.1:4000",
        apiPublicUrl: "http://127.0.0.1:4000",
        backofficeUrl: "http://127.0.0.1:4001",
        backofficeOrigin: "http://127.0.0.1:8081",
        enterpriseUrl: "http://127.0.0.1:4002",
        awsRegion: "us-east-1",
        awsLivenessRegion: "us-east-1"
    };
    const credentials = {
        BACKOFFICE_JWT_SECRET: "1".repeat(64),
        BACKOFFICE_CLIENT_BRIDGE_SECRET: "2".repeat(64),
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: "3".repeat(64),
        ENTERPRISE_REPORTING_SECRET: "4".repeat(64),
        MFA_ENCRYPTION_KEY: "5".repeat(64)
    };
    const files = finishInstallation("merchant-1", "development", installation, credentials);
    const backofficeEnv = files["perfect-flow-backoffice"];
    assert.ok(backofficeEnv.includes("BACKOFFICE_CLIENT_BRIDGE_SECRET='" + credentials.BACKOFFICE_CLIENT_BRIDGE_SECRET + "'"));
    assert.ok(backofficeEnv.includes("PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET='" + credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET + "'"));
    assert.notEqual(credentials.BACKOFFICE_CLIENT_BRIDGE_SECRET, credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET);

    const encrypted = encryptBackofficeSecret(credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET, MASTER_KEY);
    assert.equal(encrypted.algorithm, "aes-256-gcm");
    assert.ok(!encrypted.ciphertext.includes(credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET));
    assert.equal(decryptBackofficeSecret(encrypted, MASTER_KEY), credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET);
});

test("provisionOperatorAssertionSecret incorpora y rota clave en comercio existente sin tocar puente/JWT/API Key y revoke sincroniza estados", async () => {
    const { provisionOperatorAssertionSecret, revokeBackofficeBridge } = await import("../src/controllers/backofficeSecrets.controller.js");
    const MerchantCompany = (await import("../src/models/MerchantCompany.js")).default;
    const MerchantBackofficeSecret = (await import("../src/models/MerchantBackofficeSecret.js")).default;
    const AdminAuditLog = (await import("../src/models/AdminAuditLog.js")).default;

    const prevEnv = {
        ENTERPRISE_SECRETS_MASTER_KEY: process.env.ENTERPRISE_SECRETS_MASTER_KEY,
        PERFECT_FLOW_INTERNAL_URL: process.env.PERFECT_FLOW_INTERNAL_URL,
        PERFECT_FLOW_INFRASTRUCTURE_SECRET: process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET
    };
    process.env.ENTERPRISE_SECRETS_MASTER_KEY = MASTER_KEY;
    process.env.PERFECT_FLOW_INTERNAL_URL = "http://127.0.0.1:4999";
    process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = "9".repeat(64);

    const origCompFindOne = MerchantCompany.findOne;
    const origSecretFindOne = MerchantBackofficeSecret.findOne;
    const origSecretUpdateOne = MerchantBackofficeSecret.updateOne;
    const origAuditCreate = AdminAuditLog.create;
    const origFetch = globalThis.fetch;

    const existingBridge = encryptBackofficeSecret("b".repeat(64), MASTER_KEY);
    const existingJwt = encryptBackofficeSecret("j".repeat(64), MASTER_KEY);
    const storedRecord = {
        clientId: "merchant-existing",
        bridgeSecret: existingBridge,
        jwtSecret: existingJwt,
        bridgeStatus: "active",
        operatorAssertionSecret: null,
        operatorAssertionStatus: "not_configured"
    };
    const fetchCalls = [];

    MerchantCompany.findOne = () => ({ lean: async () => ({ clientId: "merchant-existing", active: true }) });
    MerchantBackofficeSecret.findOne = () => ({ lean: async () => ({ ...storedRecord }) });
    MerchantBackofficeSecret.updateOne = async (_filter, update) => {
        Object.assign(storedRecord, update.$set);
        return { matchedCount: 1, modifiedCount: 1 };
    };
    AdminAuditLog.create = async doc => doc;
    globalThis.fetch = async (url, opts) => {
        fetchCalls.push({ url: String(url), method: opts?.method || "GET", body: opts?.body ? JSON.parse(opts.body) : null });
        return new Response(JSON.stringify({ success: true, code: "OK", data: { active: true } }), {
            status: 200, headers: { "Content-Type": "application/json" }
        });
    };

    const mockRes = () => ({
        statusCode: 200,
        body: null,
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; }
    });

    try {
        // 1. Primera provisión para comercio ya existente (sin rotate)
        const r1 = mockRes();
        await provisionOperatorAssertionSecret({ params: { clientId: "merchant-existing" }, body: {}, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-1" }, r1, () => {});
        assert.equal(r1.statusCode, 200);
        assert.equal(r1.body.data.operatorAssertionStatus, "active");
        assert.ok(/^[a-f0-9]{64}$/.test(r1.body.data.operatorAssertionSecret));
        assert.equal(storedRecord.bridgeSecret, existingBridge);
        assert.equal(storedRecord.jwtSecret, existingJwt);
        assert.equal(fetchCalls[0].method, "PUT");
        assert.ok(fetchCalls[0].url.endsWith("/bridge-credentials/merchant-existing/operator-assertion"));

        // 2. Segundo intento sin rotate -> 409
        const r2 = mockRes();
        await provisionOperatorAssertionSecret({ params: { clientId: "merchant-existing" }, body: {}, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-2" }, r2, () => {});
        assert.equal(r2.statusCode, 409);
        assert.equal(r2.body.code, "OPERATOR_ASSERTION_ALREADY_EXISTS");

        // 3. Rotación explícita reemplaza únicamente operatorAssertionSecret
        const r3 = mockRes();
        await provisionOperatorAssertionSecret({ params: { clientId: "merchant-existing" }, body: { rotate: true }, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-3" }, r3, () => {});
        assert.equal(r3.statusCode, 200);
        assert.notEqual(r3.body.data.operatorAssertionSecret, r1.body.data.operatorAssertionSecret);
        assert.equal(storedRecord.bridgeSecret, existingBridge);

        // 3b. Si falla la activación al API al rotar, se persiste pending_activation y retryOperatorAssertionActivation la activa SIN generar otra clave.
        const { retryOperatorAssertionActivation } = await import("../src/controllers/backofficeSecrets.controller.js");
        let failNextPut = true;
        globalThis.fetch = async (url, opts) => {
            fetchCalls.push({ url: String(url), method: opts?.method || "GET", body: opts?.body ? JSON.parse(opts.body) : null });
            if (failNextPut && opts?.method === "PUT") {
                failNextPut = false;
                return new Response(JSON.stringify({ success: false, code: "UPSTREAM_DOWN", message: "Temporal" }), { status: 503, headers: { "Content-Type": "application/json" } });
            }
            return new Response(JSON.stringify({ success: true, code: "OK", data: { active: true, operatorAssertionConfigured: true } }), { status: 200, headers: { "Content-Type": "application/json" } });
        };
        const rPending = mockRes();
        await provisionOperatorAssertionSecret({ params: { clientId: "merchant-existing" }, body: { rotate: true }, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-3b" }, rPending, () => {});
        assert.equal(rPending.statusCode, 200);
        assert.equal(rPending.body.data.operatorAssertionStatus, "pending_activation");
        const pendingCipher = storedRecord.operatorAssertionSecret.ciphertext;

        // Reintentar activación conserva exactamente la misma clave cifrada sin rotar.
        const rRetry = mockRes();
        await retryOperatorAssertionActivation({ params: { clientId: "merchant-existing" }, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-3c" }, rRetry, () => {});
        assert.equal(rRetry.statusCode, 200);
        assert.equal(rRetry.body.data.operatorAssertionStatus, "active");
        assert.equal(storedRecord.operatorAssertionSecret.ciphertext, pendingCipher);

        // 4. Revocación sincroniza tanto bridgeStatus como operatorAssertionStatus
        const r4 = mockRes();
        await revokeBackofficeBridge({ params: { clientId: "merchant-existing" }, user: { username: "ent-admin" }, ip: "127.0.0.1", get: () => "", requestId: "req-4" }, r4, () => {});
        assert.equal(r4.statusCode, 200);
        assert.equal(r4.body.data.bridgeStatus, "revoked");
        assert.equal(r4.body.data.operatorAssertionStatus, "revoked");
        assert.equal(storedRecord.bridgeStatus, "revoked");
        assert.equal(storedRecord.operatorAssertionStatus, "revoked");
    } finally {
        MerchantCompany.findOne = origCompFindOne;
        MerchantBackofficeSecret.findOne = origSecretFindOne;
        MerchantBackofficeSecret.updateOne = origSecretUpdateOne;
        AdminAuditLog.create = origAuditCreate;
        globalThis.fetch = origFetch;
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});
