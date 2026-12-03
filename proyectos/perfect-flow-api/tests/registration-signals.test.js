import { profileContactFixture } from "./helpers/profileFixtures.js";
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { evaluateDepositRisk } from "../src/services/risk/depositRisk.service.js";
import { sharedDepositSignal } from "../src/services/risk/sharedDepositSignals.service.js";
import { normalizeRegistrationEvidence, normalizeDepositDeviceEvidence } from "../src/utils/depositDeviceEvidence.js";

test("registro y juego son opcionales y las IP son normalizadas", () => {
    assert.deepEqual(normalizeRegistrationEvidence({}), {});
    assert.deepEqual(normalizeDepositDeviceEvidence({}), {});
    assert.deepEqual(normalizeDepositDeviceEvidence({ gameIp: "2001:0db8:0:0::1", deviceId: "device-fixture" }), { clientIp: "2001:db8::1", deviceId: "device-fixture" });
    assert.throws(() => normalizeRegistrationEvidence({ registrationIp: "invalid" }), { code: "INVALID_CLIENT_IP" });
    assert.throws(() => normalizeDepositDeviceEvidence({ gameIp: "192.0.2.1", clientIp: "192.0.2.2" }), { code: "IP_EVIDENCE_CONFLICT" });
});

test("registro HTTP conserva primera IP/dispositivo y alerta coincidencias sin mezclar comercios", async () => {
    process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "";
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const owner = "registration-fixture", key = "fixture-key";
    const url = "http://127.0.0.1:" + server.address().port + "/api/v1/accounts/profile";
    const register = async (id, fields = {}) => {
        const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Client-Id": owner, "X-API-Key": key },
            body: JSON.stringify({ ...profileContactFixture, websiteUsernameId: id, customerName: "USUARIO DE PRUEBA", ...fields }) });
        return { status: response.status, body: await response.json() };
    };
    try {
        await seedMerchant(owner, key);
        const policy = defaultRiskPolicy();
        policy.enabled = true;
        policy.sharedIpMinimum = 1;
        policy.rules.sharedIp = { enabled: true, action: "notify" };
        policy.rules.sharedDevice = { enabled: true, action: "notify" };
        policy.rules.sharedMac = { enabled: true, action: "notify" };
        await MerchantRiskPolicy.create({ clientId: owner, updatedBy: "fixture", version: 1, settings: policy });
        assert.equal((await register("no-signals")).status, 201);
        assert.equal((await register("invalid", { registrationIp: "bad" })).status, 400);
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: owner, websiteUsernameId: "invalid" }), 0);
        const evidence = { registrationIp: "192.0.2.25", registrationDeviceId: "fixture-device", registrationDeviceMac: "02:AB:CD:EF:01:23" };
        assert.equal((await register("first", evidence)).status, 201);
        const second = await register("second", evidence);
        assert.equal(second.status, 201, JSON.stringify(second.body));
        assert.equal(second.body.profile.registrationIp == null, true);
        assert.doesNotMatch(JSON.stringify(second.body), /02:AB:CD:EF:01:23/i);
        await register("second", { registrationIp: "192.0.2.26", registrationDeviceId: "other-device", registrationDeviceMac: "02:AB:CD:EF:01:24" });
        const saved = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: "second" }).select("+registrationIp +registrationDeviceId +registrationDeviceMac +registrationDeviceMacEvidenceAt +registrationEvidenceAt").lean();
        assert.equal(saved.registrationIp, evidence.registrationIp);
        assert.equal(saved.registrationDeviceId, evidence.registrationDeviceId);
        assert.equal(saved.registrationDeviceMac, evidence.registrationDeviceMac);
        assert.ok(saved.registrationDeviceMacEvidenceAt);
        const alerts = await RiskAlert.find({ clientId: owner, websiteUsernameId: "second", operationType: "registration" }).lean();
        assert.equal(alerts.length, 1);
        assert.deepEqual(new Set(alerts[0].evaluation.rules.map(r => r.code)), new Set(["SHARED_DEVICE", "SHARED_IP", "SHARED_MAC"]));
        assert.deepEqual(alerts[0].relatedProfiles, ["first"]);
        await WithdrawalProfile.create({ clientId: "another", websiteUsernameId: "other", customerName: "OTRO", ...evidence, registrationEvidenceAt: new Date(), registrationDeviceMacEvidenceAt: new Date() });
        const deposit = await DepositTransaction.create({ clientId: owner, websiteUsernameId: "third", customerName: "PRUEBA", transactionId: "d1",
            paymentProcessor: "fixture", amount: 10, currency: "MXN", clientIp: evidence.registrationIp, deviceId: evidence.registrationDeviceId, deviceMac: evidence.registrationDeviceMac, recordedAt: new Date(), createdDate: "2026-11-28", updatedDate: "2026-11-28", createdTime: "12:00:00", updatedTime: "12:00:00" });
        await evaluateDepositRisk(deposit);
        assert.equal(await RiskAlert.countDocuments({ clientId: owner, websiteUsernameId: "third", operationType: "deposit" }), 1);
        const signal = await sharedDepositSignal({ clientId: owner, websiteUsernameId: "second", field: "clientIp", values: [evidence.registrationIp], start: new Date(Date.now()-86400000) });
        assert.deepEqual(signal.profiles, ["first", "third"]);
        const mac = await sharedDepositSignal({ clientId: owner, websiteUsernameId: "second", field: "deviceMac", values: [evidence.registrationDeviceMac, evidence.registrationDeviceMac], start: new Date(Date.now()-86400000) });
        assert.deepEqual(mac.profiles, ["first", "third"]);
        assert.equal(mac.count, 2);
        assert.match(mac.fingerprint, /^[a-f0-9]{64}$/);
        const depositAlert = await RiskAlert.findOne({ clientId: owner, websiteUsernameId: "third", operationType: "deposit" }).lean();
        assert.ok(depositAlert.evaluation.rules.some(rule => rule.code === "SHARED_MAC"));
        assert.doesNotMatch(JSON.stringify([alerts, depositAlert, mac]), /02:AB:CD:EF:01:23/i);
        // Una MAC recibida después del registro conserva su propia fecha de captura.
        await register("late-mac", { registrationIp: "192.0.2.99" });
        const past = new Date(Date.now() - 60 * 86400000);
        await WithdrawalProfile.updateOne({ clientId: owner, websiteUsernameId: "late-mac" }, { $set: { registrationEvidenceAt: past } });
        await register("late-mac", { registrationDeviceMac: evidence.registrationDeviceMac });
        const lateAlert = await RiskAlert.findOne({ clientId: owner, websiteUsernameId: "late-mac", operationType: "registration" }).lean();
        assert.deepEqual(lateAlert.evaluation.rules.map(rule => rule.code), ["SHARED_MAC"]);
        assert.deepEqual(lateAlert.relatedProfiles, ["first", "second", "third"]);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    }
});