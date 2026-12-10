import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import DepositTransaction from "../src/models/DepositTransaction.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import RiskAlert from "../src/models/RiskAlert.js";
import RiskAuthorization from "../src/models/RiskAuthorization.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { getDateTimeParts } from "../src/utils/dateTime.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { sharedDepositSignal } from "../src/services/risk/sharedDepositSignals.service.js";
import { loadRiskMetrics } from "../src/services/risk/riskMetrics.service.js";
import { calculateRuleRisk } from "../src/services/risk/riskRuleCalculation.js";
import { previewRiskPolicy } from "../src/services/risk/riskPresentation.js";
import { applyRiskAuthorizations, riskIdentitySignature, riskRuleSignature } from "../src/services/risk/riskAuthorizationCalculation.js";
import { listRiskAlerts } from "../src/services/risk/riskAdministration.service.js";
import { evaluateDepositRisk } from "../src/services/risk/depositRisk.service.js";
import { refreshCustomerRisk } from "../src/services/risk/customerRisk.service.js";

const sharedIp = "198.51.100.44";
const otherIp = "198.51.100.45";
const merchant = "ip-risk-fixture";
const makePolicy = () => {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings.periodDays = 3;
    settings.sharedIpMinimum = 1;
    settings.rules.sharedIp = { enabled: true, action: "review" };
    return validateRiskPolicy(settings);
};
const rule = evaluation => evaluation.rules.find(item => item.code === "shared_ip");

test("IP compartida: regla única de red (sin sharedDevice ni sharedMac), desactivada por defecto y sin penalización por ausencia", () => {
    const old = defaultRiskPolicy();
    assert.equal(old.rules.sharedDevice, undefined);
    assert.equal(old.rules.sharedMac, undefined);
    delete old.rules.sharedIp;
    delete old.sharedIpMinimum;
    const restored = validateRiskPolicy(old);
    assert.equal(restored.rules.sharedIp.enabled, false);
    assert.equal(restored.sharedIpMinimum, 2);
    assert.equal(restored.rules.sharedDevice, undefined);
    assert.equal(restored.rules.sharedMac, undefined);

    const settings = makePolicy();
    const metrics = { currency: "MXN", amountCents: 1000, unknownWithdrawals: 0 };
    let evaluation = calculateRuleRisk(settings, metrics);
    assert.equal(rule(evaluation).state, "not_evaluated");
    assert.equal(evaluation.action, "allow");
    assert.equal(evaluation.score, 0);

    evaluation = calculateRuleRisk(settings, { ...metrics, sharedIpAvailable: true, sharedIpProfiles: 0 });
    assert.equal(rule(evaluation).state, "clear");

    evaluation = calculateRuleRisk(settings, { ...metrics, sharedIpAvailable: true, sharedIpProfiles: 1 });
    assert.equal(rule(evaluation).state, "triggered");
    assert.equal(evaluation.action, "review");
    assert.equal(evaluation.score, 10);
});

test("IP compartida: autorización ilustrativa y real sólo cubren la huella y coincidencias observadas", () => {
    const settings = makePolicy();
    const subject = { clientId: merchant, websiteUsernameId: "owner", customerName: "USUARIO", clabe: "012345678901234567", currency: "MXN", amountCents: 10000 };
    const metrics = { amountCents: subject.amountCents, currency: "MXN", sharedIpAvailable: true, sharedIpProfiles: 2, sharedIpFingerprint: "fingerprint-fixture", unknownWithdrawals: 0 };
    const evaluate = values => ({ ...calculateRuleRisk(settings, values), metrics: values });
    const authorization = new RiskAuthorization({
        id: "fixture", ...subject, sourceSessionId: "fixture-session", ruleCode: "shared_ip",
        active: true, maxAmountCents: subject.amountCents, approvedAt: new Date(), ruleSignature: riskRuleSignature(settings, "shared_ip"),
        identitySignature: riskIdentitySignature(subject), metricLimits: { sharedIpFingerprint: metrics.sharedIpFingerprint, sharedIpProfiles: 2 }
    });
    assert.equal(authorization.metricLimits.sharedIpProfiles, 2);
    assert.equal(authorization.metricLimits.sharedIpFingerprint, metrics.sharedIpFingerprint);
    assert.equal(rule(applyRiskAuthorizations(evaluate(metrics), settings, subject, [authorization])).state, "authorized");
    assert.equal(rule(applyRiskAuthorizations(evaluate({ ...metrics, sharedIpFingerprint: "changed" }), settings, subject, [authorization])).state, "triggered");
    assert.equal(rule(applyRiskAuthorizations(evaluate({ ...metrics, sharedIpProfiles: 3 }), settings, subject, [authorization])).state, "triggered");
    const preview = previewRiskPolicy({ settings, sample: { sharedIpAvailable: true, sharedIpProfiles: 2, withdrawalAmount: 100, previousApprovalAmount: 100, approvedRules: ["shared_ip"] } });
    assert.equal(rule(preview.evaluation).state, "authorized");
    assert.equal(preview.simulation, true);
});

test("IP de registro y juego: aislamiento, periodo, deduplicación, alertas y perfil de riesgo", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const now = new Date();
    const past = new Date(now.getTime() - 4 * 86400000);
    const future = new Date(now.getTime() + 86400000);
    const settings = makePolicy();
    const makeProfile = (user, value, created, clientId = merchant) => WithdrawalProfile.create({
        clientId, websiteUsernameId: user, customerName: "USUARIO", registrationIp: value, registrationEvidenceAt: created
    });
    const makeDeposit = (id, user, value, recordedAt, clientId = merchant) => {
        const parts = getDateTimeParts(recordedAt);
        return DepositTransaction.create({
            clientId, websiteUsernameId: user, customerName: "USUARIO", transactionId: id, amount: 10, currency: "MXN", paymentProcessor: "fixture",
            clientIp: value, recordedAt, createdDate: parts.date, updatedDate: parts.date, createdTime: parts.time, updatedTime: parts.time
        });
    };
    try {
        await MerchantRiskPolicy.create({ clientId: merchant, version: 1, updatedBy: "fixture", settings });
        await makeProfile("owner", sharedIp, now);
        await makeProfile("peer", sharedIp, now);
        await makeProfile("deposit-only", null, now);
        await makeProfile("old", sharedIp, past);
        await makeProfile("future", sharedIp, future);
        await makeProfile("foreign", sharedIp, now, "another-merchant");
        await makeDeposit("duplicate-1", "peer", sharedIp, now);
        await makeDeposit("duplicate-2", "peer", sharedIp, now);
        await makeDeposit("different", "deposit-only", sharedIp, now);
        await makeDeposit("not-matching", "different-ip", otherIp, now);
        await makeDeposit("old", "old-deposit", sharedIp, past);
        await makeDeposit("future", "future-deposit", sharedIp, future);
        await makeDeposit("foreign", "foreign", sharedIp, now, "another-merchant");

        const options = { clientId: merchant, websiteUsernameId: "owner", field: "clientIp", start: new Date(now.getTime() - 3 * 86400000), end: now };
        const matches = await sharedDepositSignal({ ...options, values: [sharedIp, sharedIp, null] });
        assert.equal(matches.available, true);
        assert.equal(matches.count, 2);
        assert.deepEqual(matches.profiles, ["deposit-only", "peer"]);
        assert.equal((await sharedDepositSignal({ ...options, values: [sharedIp] })).fingerprint, matches.fingerprint);
        assert.deepEqual(await sharedDepositSignal({ ...options, values: [] }), { available: false, count: 0, profiles: [], fingerprint: null });

        const owner = { clientId: merchant, websiteUsernameId: "owner", currency: "MXN", amountCents: 10000 };
        const metrics = await loadRiskMetrics(owner, settings, now, null, true);
        assert.equal(metrics.sharedIpAvailable, true);
        assert.equal(metrics.sharedIpProfiles, 2);
        assert.equal(metrics.sharedIpFingerprint, matches.fingerprint);
        assert.deepEqual(metrics.relatedProfiles, ["deposit-only", "peer"]);
        assert.equal(rule(calculateRuleRisk(settings, metrics)).state, "triggered");

        await refreshCustomerRisk({ clientId: merchant, websiteUsernameId: "owner" });
        const saved = await WithdrawalProfile.findOne({ clientId: merchant, websiteUsernameId: "owner" }).lean();
        assert.equal(saved.customerRiskScore, 10);
        assert.equal(rule(saved.customerRiskEvaluation).state, "triggered");

        const missing = await makeDeposit("missing", "no-evidence", null, now);
        await evaluateDepositRisk(missing);
        assert.equal(await RiskAlert.countDocuments({ relatedDepositId: "missing" }), 0);

        const incoming = await makeDeposit("incoming", "third", sharedIp, now);
        await evaluateDepositRisk(incoming);
        await evaluateDepositRisk(incoming);
        assert.equal(await RiskAlert.countDocuments({ relatedDepositId: "incoming" }), 1);

        const alert = await RiskAlert.findOne({ relatedDepositId: "incoming" }).lean();
        assert.ok(alert.evaluation.rules.some(item => item.code === "SHARED_IP"));
        assert.deepEqual([...alert.relatedProfiles].sort(), ["deposit-only", "owner", "peer"]);

        const report = await listRiskAlerts(merchant, { type: "deposit" });
        assert.equal(report.rows[0].currentEvaluation, true);
        assert.equal(report.rows[0].withdrawalStatus, null);
        assert.doesNotMatch(JSON.stringify([metrics, saved.customerRiskEvaluation, alert, report]), /198\.51\.100\.44/i);
    } finally {
        memory.restore();
    }
});
