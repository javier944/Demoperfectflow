/** BETWEEN inclusivo: validación, unidades, simulador, persistencia y alertas locales. */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { compareRiskValues, normalizeRiskOperator, ruleOperator } from "../src/services/risk/riskOperators.js";
import { calculateRuleRisk } from "../src/services/risk/riskRuleCalculation.js";
import { riskRuleSignature } from "../src/services/risk/riskAuthorizationCalculation.js";
import { riskRuleCatalog } from "../src/services/risk/riskRuleCatalog.js";
import { previewRiskPolicy } from "../src/services/risk/riskPresentation.js";
import { saveRiskPolicy } from "../src/services/risk/riskAdministration.service.js";
import { getRiskPolicy } from "../src/services/risk/withdrawalRisk.service.js";
import { evaluateDepositRisk } from "../src/services/risk/depositRisk.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import Deposit from "../src/models/DepositTransaction.js";
import RiskAlert from "../src/models/RiskAlert.js";

function policy(ruleId, field, lower, upper) {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings[field] = lower;
    settings.rules[ruleId] = {
        enabled: true, action: "review", operators: { [field]: "BETWEEN" }, upperBounds: { [field]: upper }
    };
    return settings;
}
const metrics = () => ({
    amountCents: 1000000, currency: "MXN", depositCents: 10000,
    pendingCents: 0, approvedCents: 0, unknownWithdrawals: 0,
    sharedPlayers: 2, clabesCount: 1, trustedRfcAvailable: true, sharedRfcProfiles: 1,
    recentRequests: 2, minutesSinceDeposit: 5, recentDepositsCount: 2, recentDepositCents: 1000000,
    historicalApprovedCount: 10, historicalMedianCents: 10000, accountHasApprovedWithdrawal: false
});

for (const value of [4, 5, 7, 10, 11]) {
    test("BETWEEN 5 Y 10 incluye extremos: " + value, () => {
        assert.equal(compareRiskValues(value, "BETWEEN", 5, 10), value >= 5 && value <= 10);
    });
}
test("comparación tipada, alias y rango puntual", () => {
    assert.equal(normalizeRiskOperator(" between "), "BETWEEN");
    assert.equal(compareRiskValues(5, "between", 5, 5), true);
    for (const [value, lower, upper] of [[null, 1, 2], [NaN, 1, 2], ["1", 1, 2], [1, "1", 2], [1, 1, "2"], [1, 1, Infinity], [1, 1, undefined], [1, 2, 1]]) {
        assert.equal(compareRiskValues(value, "BETWEEN", lower, upper), false);
    }
});

const cases = [
    ["amountRatio", "minimumAmount", 1000, 2000, (m, p, value) => { m.amountCents = Math.round(value * 100); p.ratioMedium = 1; }],
    ["amountRatio", "ratioMedium", 3, 6, (m, p, value) => { m.amountCents = value * 10000; p.minimumAmount = .01; }],
    ["sharedClabe", "sharedPlayers", 2, 4, (m, p, value) => { m.sharedPlayers = value; }],
    ["sharedRfc", "sharedRfcMinimum", 1, 3, (m, p, value) => { m.sharedRfcProfiles = value; }],
    ["sharedMac", "sharedMacMinimum", 1, 3, (m, p, value) => { m.sharedMacAvailable = true; m.sharedMacProfiles = value; }],
    ["requestFrequency", "velocityCount", 2, 4, (m, p, value) => { m.recentRequests = value; }],
    ["quickWithdrawal", "quickWithdrawalMinutes", 2, 5, (m, p, value) => { m.minutesSinceDeposit = value; }],
    ["depositFrequency", "depositCount", 2, 4, (m, p, value) => { m.recentDepositsCount = value; p.depositTotalMinimum = .01; }],
    ["depositFrequency", "depositTotalMinimum", 500, 1000, (m, p, value) => { m.recentDepositCents = Math.round(value * 100); p.depositCount = 2; }],
    ["unusualAmount", "historyMultiplier", 2, 4, (m, p, value) => { m.amountCents = value * 10000; }],
    ["newAccountAmount", "newAccountMinimum", 500, 1000, (m, p, value) => { m.amountCents = Math.round(value * 100); }]
];
for (const [id, field, lower, upper, configure] of cases) {
    test(`Motor ${id}.${field}: debajo, Desde, Hasta y encima`, () => {
        const settings = policy(id, field, lower, upper);
        for (const value of [lower - 1, lower, upper, upper + 1]) {
            const sample = metrics();
            configure(sample, settings, value);
            const validated = validateRiskPolicy(settings);
            const evaluation = calculateRuleRisk(validated, sample);
            const code = riskRuleCatalog().find(rule => rule.id === id).code;
            const rule = evaluation.rules.find(rule => rule.code === code);
            assert.equal(rule.state, value >= lower && value <= upper ? "triggered" : "clear", String(value));
            assert.match(rule.explanation, /BETWEEN.*límites incluidos/);
        }
    });
}

test("moneda en centavos y simulador usan ambos extremos con decimales", () => {
    const settings = policy("newAccountAmount", "newAccountMinimum", 10.01, 20.02);
    for (const value of [10, 10.01, 15, 20.02, 20.03]) {
        const result = previewRiskPolicy({ settings, sample: { withdrawalAmount: value } });
        assert.equal(result.evaluation.action, value >= 10.01 && value <= 20.02 ? "review" : "allow");
    }
});
test("BETWEEN no inventa métricas y conserva Y/O", () => {
    const settings = policy("depositFrequency", "depositCount", 2, 4);
    settings.rules.depositFrequency.operators.depositTotalMinimum = "BETWEEN";
    settings.rules.depositFrequency.upperBounds.depositTotalMinimum = 2000;
    const sample = { ...metrics(), recentDepositsCount: 3, recentDepositCents: 50000 };
    assert.equal(calculateRuleRisk(settings, sample).action, "allow");
    settings.rules.depositFrequency.combination = "or";
    assert.equal(calculateRuleRisk(settings, sample).action, "review");
    sample.recentDepositsCount = undefined;
    assert.equal(calculateRuleRisk(settings, sample).rules.find(rule => rule.code === "deposit_velocity").state, "not_evaluated");
});
test("rechaza extremos ausentes, invertidos, fuera de límites, fracciones y campos ajenos", () => {
    for (const upper of [undefined, null, "10", NaN, Infinity, 1, 1001, 3.5]) {
        assert.throws(() => validateRiskPolicy(policy("sharedClabe", "sharedPlayers", 2, upper)), { code: "INVALID_RISK_INTERVAL" });
    }
    const settings = policy("sharedClabe", "sharedPlayers", 2, 4);
    settings.rules.sharedClabe.upperBounds.velocityMinutes = 5;
    assert.throws(() => validateRiskPolicy(settings), { code: "INVALID_RISK_INTERVAL" });
    settings.rules.sharedClabe.upperBounds = [];
    assert.throws(() => validateRiskPolicy(settings), { code: "INVALID_RISK_INTERVAL" });
    assert.throws(() => validateRiskPolicy(policy("newAccountAmount", "newAccountMinimum", 10, 20.001)), { code: "INVALID_WITHDRAWAL_AMOUNT" });
    assert.throws(() => validateRiskPolicy(policy("newAccountAmount", "newAccountMinimum", 10.001, 20)), { code: "INVALID_WITHDRAWAL_AMOUNT" });
});
test("modificar Hasta cambia la firma de la autorización de esa regla", () => {
    const settings = validateRiskPolicy(policy("newAccountAmount", "newAccountMinimum", 500, 1000));
    const signature = riskRuleSignature(settings, "new_account_amount");
    settings.rules.newAccountAmount.upperBounds.newAccountMinimum = 1200;
    assert.notEqual(riskRuleSignature(settings, "new_account_amount"), signature);
    settings.rules.requestFrequency.action = "reject";
    const same = riskRuleSignature(settings, "new_account_amount");
    settings.rules.requestFrequency.upperBounds = { velocityCount: 20 };
    assert.equal(riskRuleSignature(settings, "new_account_amount"), same);
});
test("las firmas de reglas anteriores se conservan", () => {
    const settings = defaultRiskPolicy();
    for (const rule of riskRuleCatalog()) {
        const previous = [settings.engine, rule.code, settings.currency, settings.periodDays,
            settings.rules[rule.id].action || null, "and",
            rule.fields.map(field => [field.key, settings[field.key] ?? null, ruleOperator(settings, rule.id, field.key)]), null];
        assert.equal(riskRuleSignature(settings, rule.code), createHash("sha256").update(JSON.stringify(previous)).digest("hex"));
    }
});

let memory;
before(() => { memory = installMemoryDatabase(Object.values(mongoose.models)); });
beforeEach(() => memory.clear());
after(() => memory.restore());
test("guarda y recupera Hasta con el esquema estricto de Mongo", async () => {
    const settings = policy("newAccountAmount", "newAccountMinimum", 500, 1000);
    await saveRiskPolicy("between", { version: 0, settings }, "operador");
    const record = await getRiskPolicy("between");
    assert.equal(record.settings.rules.newAccountAmount.upperBounds.newAccountMinimum, 1000);
    assert.equal(record.settings.rules.newAccountAmount.operators.newAccountMinimum, "BETWEEN");
});

async function recordedDeposit(index, amount, rfc = null, user = "user") {
    return Deposit.create({ clientId: "between", websiteUsernameId: user, customerName: "CLIENTE PRUEBA",
        transactionId: "between-" + index, paymentProcessor: "test", amount, currency: "MXN", rfc,
        recordedAt: new Date(), createdDate: "2026-11-16", createdTime: "12:00:00", updatedDate: "2026-11-16", updatedTime: "12:00:00" });
}
test("alertas de depósitos respetan Desde/Hasta y no disparan fuera del intervalo", async () => {
    const settings = policy("depositFrequency", "depositCount", 2, 3);
    settings.depositTotalMinimum = 100;
    settings.rules.depositFrequency.operators.depositTotalMinimum = "BETWEEN";
    settings.rules.depositFrequency.upperBounds.depositTotalMinimum = 150;
    await saveRiskPolicy("between", { version: 0, settings }, "operador");
    for (let index = 1; index <= 4; index++) {
        const deposit = await recordedDeposit(index, 50);
        await evaluateDepositRisk(deposit);
        const count = await RiskAlert.countDocuments({ relatedDepositId: deposit.transactionId });
        assert.equal(count, index === 2 || index === 3 ? 1 : 0, "Depósito " + index);
    }
});
test("la alerta de RFC usa su BETWEEN configurado", async () => {
    const settings = policy("sharedRfc", "sharedRfcMinimum", 2, 3);
    await saveRiskPolicy("between", { version: 0, settings }, "operador");
    await recordedDeposit(1, 50, "BEIJ870827ABC", "other-1");
    const first = await recordedDeposit(2, 50, "BEIJ870827ABC");
    await evaluateDepositRisk(first);
    assert.equal(await RiskAlert.countDocuments({ relatedDepositId: first.transactionId }), 0);
    await recordedDeposit(3, 50, "BEIJ870827ABC", "other-2");
    const second = await recordedDeposit(4, 50, "BEIJ870827ABC");
    await evaluateDepositRisk(second);
    assert.equal(await RiskAlert.countDocuments({ relatedDepositId: second.transactionId }), 1);
});

test("coincidencias opcionales de dispositivo e IP generan alertas sin duplicar usuarios ni cruzar comercios", async () => {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings.engine = "rules";
    settings.rules.sharedDevice = { enabled: true, action: "review" };
    settings.rules.sharedIp = { enabled: true, action: "notify" };
    settings.rules.sharedMac = { enabled: true, action: "notify" };
    settings.sharedDeviceMinimum = 1;
    settings.sharedIpMinimum = 1;
    await saveRiskPolicy("between", { version: 0, settings }, "operador");
    const create = async (id, user, clientId = "between") => Deposit.create({
        clientId, websiteUsernameId: user, transactionId: "signal-" + id,
        customerName: "CLIENTE PRUEBA", paymentProcessor: "test", amount: 20, currency: "MXN",
        deviceId: "fixture-device-01", clientIp: "192.0.2.10", deviceMac: "02:AA:BB:CC:DD:01", recordedAt: new Date(),
        createdDate: "2026-11-16", createdTime: "12:00:00", updatedDate: "2026-11-16", updatedTime: "12:00:00"
    });
    await create("foreign", "foreign", "other-merchant");
    const first = await create("first", "same-user");
    await evaluateDepositRisk(first);
    assert.equal(await RiskAlert.countDocuments({ relatedDepositId: first.transactionId }), 0);
    await create("repeat", "same-user");
    const second = await create("second", "different-user");
    await evaluateDepositRisk(second);
    const alert = await RiskAlert.findOne({ relatedDepositId: second.transactionId }).lean();
    assert.deepEqual(alert.relatedProfiles, ["same-user"]);
    assert.equal(alert.evaluation.action, "review");
    assert.ok(alert.evaluation.rules.some(rule => rule.code === "SHARED_DEVICE"));
    assert.ok(alert.evaluation.rules.some(rule => rule.code === "SHARED_IP"));
    assert.ok(alert.evaluation.rules.some(rule => rule.code === "SHARED_MAC"));
    assert.doesNotMatch(JSON.stringify(alert), /192\.0\.2\.10|fixture-device-01|02:AA:BB:CC:DD:01/i);
});