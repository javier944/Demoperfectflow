/** Política de identidad adicional sin contacto con AWS, Verificamex ni Atlas. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { defaultWithdrawalIdentityPolicy, normalizeWithdrawalIdentityPolicy, readWithdrawalIdentityAvailability,
    requireWithdrawalIdentityAvailability } from "../src/services/risk/withdrawalIdentityPolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

const withControls = (...controls) => ({
    ...defaultRiskPolicy(), pldEnabled: false,
    withdrawalIdentityEnabled: true,
    withdrawalIdentityServices: Object.fromEntries(controls.map(id => [id, true]))
});

test("Políticas antiguas siguen desactivadas; la nueva política no activa PLD ni el score", () => {
    const old = defaultRiskPolicy();
    for (const key of Object.keys(defaultWithdrawalIdentityPolicy())) delete old[key];
    const normalized = validateRiskPolicy(old);
    assert.equal(normalized.withdrawalIdentityEnabled, false);
    assert.equal(Object.values(normalized.withdrawalIdentityServices).some(Boolean), false);
    const configured = validateRiskPolicy({ ...withControls("ine_ocr_front"), withdrawalIdentityNumber: 4,
        withdrawalIdentityAccumulatedAmount: 5000.25, withdrawalIdentityValidityDays: 30 });
    assert.equal(configured.enabled, false);
    assert.equal(configured.pldEnabled, false);
    assert.equal(configured.withdrawalIdentityEnabled, true);
    assert.equal(configured.withdrawalIdentityNumber, 4);
    assert.equal(configured.withdrawalIdentityAccumulatedAmount, 5000.25);
    assert.equal(configured.withdrawalIdentityValidityDays, 30);
    const document = new MerchantRiskPolicy({ clientId: "policy-a", updatedBy: "tester", settings: configured });
    assert.equal(document.validateSync(), undefined);
    assert.equal(document.toObject().settings.withdrawalIdentityServices.ine_ocr_front, true);
});

test("Solo permite flags booleanos y exige dependencias reales de controles", () => {
    for (const ids of [[], ["ine_ocr_back"], ["face_liveness"], ["ine_ocr_front", "face_comparison"], ["ine_ocr_front", "ine_nominal"], ["curp_renapo"]]) {
        assert.throws(() => validateRiskPolicy(withControls(...ids)), { code: "INVALID_WITHDRAWAL_IDENTITY_POLICY" }, ids.join(","));
    }
    for (const invalid of [
        { withdrawalIdentityEnabled: "true" }, { withdrawalIdentityEnabled: null },
        { withdrawalIdentityServices: { ine_ocr_front: "true" } },
        { withdrawalIdentityServices: { fiscal_rfc_validation: true } }, { withdrawalIdentityServices: [] },
        { withdrawalIdentityNumber: 0 }, { withdrawalIdentityNumber: 1.5 }, { withdrawalIdentityNumber: null },
        { withdrawalIdentityAccumulatedAmount: -1 }, { withdrawalIdentityAccumulatedAmount: 1.005 },
        { withdrawalIdentityValidityDays: -1 }, { withdrawalIdentityValidityDays: 366 }, { withdrawalIdentityValidityDays: 0.5 }
    ]) {
        assert.throws(() => normalizeWithdrawalIdentityPolicy(invalid), { code: "INVALID_WITHDRAWAL_IDENTITY_POLICY" });
    }
    assert.equal(validateRiskPolicy(withControls("ine_ocr_front", "ine_ocr_back", "ine_nominal", "face_liveness", "face_comparison", "curp_renapo")).withdrawalIdentityEnabled, true);
    const disabled = validateRiskPolicy({ ...withControls("ine_ocr_front", "face_comparison"), withdrawalIdentityEnabled: false });
    assert.equal(disabled.withdrawalIdentityEnabled, false);
    assert.equal(disabled.withdrawalIdentityServices.face_comparison, true);
});

test("Exige únicamente servicios contratados con proveedor configurado localmente y no consulta al desactivar", async () => {
    const calls = [];
    const make = async clientId => {
        calls.push(clientId);
        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: clientId === "a", primaryProvider: "aws", fallbackProvider: "verificamex" };
        services.face_liveness = { enabled: true, primaryProvider: "aws" };
        return { policy: { services }, configured: {
            ine_ocr_front: { aws: false, verificamex: true }, face_liveness: { aws: false }
        } };
    };
    const read = clientId => readWithdrawalIdentityAvailability(clientId, make);
    const a = await read("a");
    assert.equal(a.ine_ocr_front.contracted, true);
    assert.equal(a.ine_ocr_front.available, true);
    assert.equal(a.face_liveness.contracted, true);
    assert.equal(a.face_liveness.available, false);
    assert.equal((await read("b")).ine_ocr_front.available, false);
    await requireWithdrawalIdentityAvailability("a", validateRiskPolicy(withControls("ine_ocr_front")), read);
    await assert.rejects(requireWithdrawalIdentityAvailability("b", validateRiskPolicy(withControls("ine_ocr_front")), read),
        { code: "WITHDRAWAL_IDENTITY_SERVICE_UNAVAILABLE", details: { services: ["ine_ocr_front"] } });
    await assert.rejects(requireWithdrawalIdentityAvailability("a", validateRiskPolicy(withControls("ine_ocr_front", "face_liveness")), read),
        { code: "WITHDRAWAL_IDENTITY_SERVICE_UNAVAILABLE" });
    const before = calls.length;
    await requireWithdrawalIdentityAvailability("b", { ...withControls("ine_ocr_front"), withdrawalIdentityEnabled: false }, read);
    assert.equal(calls.length, before);
});

test("HTTP local: historial/versiones y disponibilidad de identidad pertenecen al comercio elegido", async () => {
    // Sólo configuración sintética; nunca realiza una operación de proveedor.
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "f".repeat(64);
    process.env.VERIFICAMEX_API_KEY = "synthetic-not-real";
    process.env.IDENTITY_SERVICE_EVIDENCE_KEY = "a".repeat(64);
    process.env.PLD_IDENTITY_ENABLED = "false";
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const path = "http://127.0.0.1:" + server.address().port + "/internal/backoffice/risk/policy";
    const key = "e".repeat(64);
    const request = async (clientId, method = "GET", data, scope = clientId) => {
        const response = await fetch(path + "?clientId=" + clientId, { method, headers: {
            "Content-Type": "application/json", "X-Backoffice-Secret": key, "X-Backoffice-Client-Id": scope
        }, ...(data ? { body: JSON.stringify(data) } : {}) });
        return { status: response.status, body: await response.json() };
    };
    try {
        for (const clientId of ["identity-a", "identity-b"]) await BackofficeBridgeCredential.create({
            clientId, active: true, secretHash: createHash("sha256").update(key).digest("hex")
        });
        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 15 };
        await StandaloneIdentityServicePolicy.create({ clientId: "identity-a", version: 1, services,
            changeId: randomUUID(), payloadHash: "fixture", actor: { role: "admin" }, reason: "Fixture synthetic policy", changedAt: new Date() });
        const readA = await request("identity-a");
        const readB = await request("identity-b");
        assert.equal(readA.status, 200, JSON.stringify(readA.body));
        assert.equal(readA.body.data.withdrawalIdentityAvailability.ine_ocr_front.available, true);
        assert.equal(readB.body.data.withdrawalIdentityAvailability.ine_ocr_front.available, false);
        assert.equal(readA.body.data.settings.withdrawalIdentityEnabled, false);
        const body = { operator: "test-admin", version: 0, settings: withControls("ine_ocr_front") };
        let result = await request("identity-b", "PUT", { ...body, clientId: "identity-b" });
        assert.equal(result.status, 400, JSON.stringify(result.body));
        assert.equal(result.body.code, "WITHDRAWAL_IDENTITY_SERVICE_UNAVAILABLE");
        assert.equal(await MerchantRiskPolicy.countDocuments({ clientId: "identity-b" }), 0);
        result = await request("identity-a", "PUT", { ...body, clientId: "identity-a" });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.data.settings.withdrawalIdentityEnabled, true);
        assert.equal(result.body.data.settings.pldEnabled, false);
        assert.equal(result.body.data.settings.enabled, false);
        assert.equal(result.body.data.version, 1);
        const legacy = { ...defaultRiskPolicy(), pldEnabled: false };
        for (const field of Object.keys(defaultWithdrawalIdentityPolicy())) delete legacy[field];
        result = await request("identity-a", "PUT", { clientId: "identity-a", operator: "test-admin", version: 1, settings: legacy });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.data.settings.withdrawalIdentityEnabled, true);
        assert.equal(result.body.data.settings.withdrawalIdentityServices.ine_ocr_front, true);
        result = await request("identity-a", "PUT", { clientId: "identity-a", operator: "test-admin", version: 2,
            settings: { ...result.body.data.settings, withdrawalIdentityEnabled: false } });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.data.settings.withdrawalIdentityEnabled, false);
        assert.equal(result.body.data.settings.withdrawalIdentityServices.ine_ocr_front, true);
        assert.equal((await request("identity-b", "GET", undefined, "identity-a")).status, 403);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    }
});