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

test("IP de registro y de juego son obligatorias y se normalizan a formato canónico", () => {
    assert.throws(() => normalizeRegistrationEvidence({}), { code: "REGISTRATION_IP_REQUIRED" });
    assert.throws(() => normalizeDepositDeviceEvidence({}), { code: "GAME_IP_REQUIRED" });
    assert.deepEqual(normalizeRegistrationEvidence({}, { required: false }), {});
    assert.deepEqual(normalizeDepositDeviceEvidence({}, { required: false }), {});
    assert.deepEqual(normalizeDepositDeviceEvidence({ gameIp: "2001:0db8:0:0::1" }), { clientIp: "2001:db8::1" });
    assert.throws(() => normalizeRegistrationEvidence({ registrationIp: "invalid" }), { code: "INVALID_CLIENT_IP" });
    assert.throws(() => normalizeDepositDeviceEvidence({ gameIp: "192.0.2.1", clientIp: "192.0.2.2" }), { code: "IP_EVIDENCE_CONFLICT" });
});

test("registro HTTP exige y conserva primera registrationIp y alerta coincidencias sin mezclar comercios", async () => {
    process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "";
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const owner = "registration-fixture", key = "fixture-key";
    const url = "http://127.0.0.1:" + server.address().port + "/api/v1/accounts/profile";
    const { registrationIp: _ignoredRegIp, ...contactOnly } = profileContactFixture;
    const register = async (id, fields = {}) => {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Client-Id": owner, "X-API-Key": key },
            body: JSON.stringify({ ...contactOnly, websiteUsernameId: id, customerName: "USUARIO DE PRUEBA", ...fields })
        });
        return { status: response.status, body: await response.json() };
    };
    try {
        await seedMerchant(owner, key);
        const policy = defaultRiskPolicy();
        policy.enabled = true;
        policy.sharedIpMinimum = 1;
        policy.rules.sharedIp = { enabled: true, action: "notify" };
        await MerchantRiskPolicy.create({ clientId: owner, updatedBy: "fixture", version: 1, settings: policy });

        const withoutIp = await register("no-signals");
        assert.equal(withoutIp.status, 400);
        assert.equal(withoutIp.body.code, "REGISTRATION_IP_REQUIRED");

        const invalidIp = await register("invalid", { registrationIp: "bad" });
        assert.equal(invalidIp.status, 400);
        assert.equal(invalidIp.body.code, "INVALID_CLIENT_IP");
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: owner, websiteUsernameId: "invalid" }), 0);

        const evidence = { registrationIp: "192.0.2.25" };
        assert.equal((await register("first", evidence)).status, 201);
        const second = await register("second", evidence);
        assert.equal(second.status, 201, JSON.stringify(second.body));
        assert.equal(second.body.profile.registrationIp == null, true);
        assert.doesNotMatch(JSON.stringify(second.body), /192\.0\.2\.25/);

        // Reintentar con otra IP no sustituye la IP inicial de registro
        await register("second", { registrationIp: "192.0.2.26" });
        const saved = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: "second" })
            .select("+registrationIp +registrationEvidenceAt").lean();
        assert.equal(saved.registrationIp, evidence.registrationIp);
        assert.ok(saved.registrationEvidenceAt instanceof Date);

        const alerts = await RiskAlert.find({ clientId: owner, websiteUsernameId: "second", operationType: "registration" }).lean();
        assert.equal(alerts.length, 1);
        assert.deepEqual(alerts[0].evaluation.rules.map(r => r.code), ["SHARED_IP"]);
        assert.deepEqual(alerts[0].relatedProfiles, ["first"]);

        await WithdrawalProfile.create({
            clientId: "another", websiteUsernameId: "other", customerName: "OTRO",
            registrationIp: evidence.registrationIp, registrationEvidenceAt: new Date()
        });
        const deposit = await DepositTransaction.create({
            clientId: owner, websiteUsernameId: "third", customerName: "PRUEBA", transactionId: "d1",
            paymentProcessor: "fixture", amount: 10, currency: "MXN", clientIp: evidence.registrationIp,
            recordedAt: new Date(), createdDate: "2026-11-28", updatedDate: "2026-11-28", createdTime: "12:00:00", updatedTime: "12:00:00"
        });
        await evaluateDepositRisk(deposit);
        assert.equal(await RiskAlert.countDocuments({ clientId: owner, websiteUsernameId: "third", operationType: "deposit" }), 1);

        const signal = await sharedDepositSignal({
            clientId: owner, websiteUsernameId: "second", field: "clientIp",
            values: [evidence.registrationIp], start: new Date(Date.now() - 86400000)
        });
        assert.deepEqual(signal.profiles, ["first", "third"]);
        assert.equal(signal.count, 2);
        assert.match(signal.fingerprint, /^[a-f0-9]{64}$/);

        const depositAlert = await RiskAlert.findOne({ clientId: owner, websiteUsernameId: "third", operationType: "deposit" }).lean();
        assert.ok(depositAlert.evaluation.rules.some(rule => rule.code === "SHARED_IP"));
        assert.doesNotMatch(JSON.stringify([alerts, depositAlert, signal]), /192\.0\.2\.25/);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    }
});
