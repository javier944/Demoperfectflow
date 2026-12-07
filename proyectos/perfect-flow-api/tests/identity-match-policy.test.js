/** La política nominal se valida sin bases reales, proveedores ni operaciones financieras. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { IDENTITY_MATCH_MODES, normalizeIdentityMatchMode, resolveIdentityMatchMode } from "../src/services/risk/identityMatchPolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

test("Modo nominal: default equilibrado, escritura estricta y datos inválidos no relajan controles", () => {
    const settings = defaultRiskPolicy();
    assert.equal(settings.identityMatchMode, "balanced");
    const legacy = { ...settings };
    delete legacy.identityMatchMode;
    assert.equal(validateRiskPolicy(legacy).identityMatchMode, "balanced");
    for (const mode of IDENTITY_MATCH_MODES) {
        const normalized = validateRiskPolicy({ ...settings, identityMatchMode: mode, pldEnabled: false, withdrawalIdentityEnabled: false });
        assert.equal(normalized.identityMatchMode, mode);
        assert.equal(normalized.enabled, false);
        assert.equal(normalized.pldEnabled, false);
        assert.equal(normalized.withdrawalIdentityEnabled, false);
        const model = new MerchantRiskPolicy({ clientId: "fixture", settings: normalized, updatedBy: "tester" });
        assert.equal(model.validateSync(), undefined);
        assert.equal(model.toObject().settings.identityMatchMode, mode);
    }
    const invalidValues = [null, false, true, 0, "", "off", "BALANCED", " strict", [], ["balanced"], {}, { $ne: "strict" }];
    for (const invalid of invalidValues) {
        assert.throws(() => normalizeIdentityMatchMode(invalid), { code: "INVALID_IDENTITY_MATCH_MODE" });
        assert.equal(resolveIdentityMatchMode(invalid), "strict");
    }
    assert.equal(resolveIdentityMatchMode(undefined), "balanced");
    assert.throws(() => validateRiskPolicy({ ...settings, identityMatchMode: [] }), { code: "INVALID_IDENTITY_MATCH_MODE" });
    const invalidModel = new MerchantRiskPolicy({ clientId: "fixture", settings: { ...settings, identityMatchMode: "off" }, updatedBy: "tester" });
    assert.ok(invalidModel.validateSync()?.errors["settings.identityMatchMode"]);
});

test("HTTP local: elección del comercio, persistencia, versión y omisión desde clientes anteriores", async () => {
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "f".repeat(64);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const endpoint = "http://127.0.0.1:" + server.address().port + "/internal/backoffice/risk/policy";
    const secret = "e".repeat(64);
    const request = async (client, method = "GET", body, scope = client) => {
        const response = await fetch(endpoint + "?clientId=" + client, {
            method, headers: { "Content-Type": "application/json", "X-Backoffice-Secret": secret, "X-Backoffice-Client-Id": scope },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, body: await response.json() };
    };
    try {
        for (const clientId of ["nominal-a", "nominal-b"]) await BackofficeBridgeCredential.create({
            clientId, active: true, secretHash: createHash("sha256").update(secret).digest("hex")
        });
        const a = await request("nominal-a");
        const b = await request("nominal-b");
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.equal(a.body.data.settings.identityMatchMode, "balanced");
        assert.equal(b.body.data.settings.identityMatchMode, "balanced");
        const settings = { ...defaultRiskPolicy(), identityMatchMode: "strict", pldEnabled: false, withdrawalIdentityEnabled: false };
        const body = { clientId: "nominal-a", operator: "fixture-admin", version: 0, settings };
        const saved = await request("nominal-a", "PUT", body);
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        assert.equal(saved.body.data.settings.identityMatchMode, "strict");
        assert.equal(saved.body.data.settings.pldEnabled, false);
        assert.equal(saved.body.data.settings.withdrawalIdentityEnabled, false);
        assert.equal((await request("nominal-b")).body.data.settings.identityMatchMode, "balanced");
        const legacy = { ...settings };
        delete legacy.identityMatchMode;
        const replaced = await request("nominal-a", "PUT", { ...body, version: 1, settings: legacy });
        assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
        assert.equal(replaced.body.data.settings.identityMatchMode, "strict");
        const changed = await request("nominal-a", "PUT", { ...body, version: 2, settings: { ...settings, identityMatchMode: "flexible" } });
        assert.equal(changed.status, 200, JSON.stringify(changed.body));
        assert.equal(changed.body.data.settings.identityMatchMode, "flexible");
        assert.equal((await request("nominal-b", "GET", undefined, "nominal-a")).status, 403);
        const invalid = await request("nominal-a", "PUT", { ...body, version: 3, settings: { ...settings, identityMatchMode: "anything" } });
        assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
        assert.equal(invalid.body.code, "INVALID_IDENTITY_MATCH_MODE");
        const read = await request("nominal-a");
        assert.equal(read.body.data.version, 3);
        assert.equal(read.body.data.settings.identityMatchMode, "flexible");
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    }
});
