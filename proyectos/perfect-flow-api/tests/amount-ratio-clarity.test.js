/** La presentación de la proporción conserva el cálculo acumulado y sus condiciones. */
import test from "node:test";
import assert from "node:assert/strict";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { previewRiskPolicy } from "../src/services/risk/riskPresentation.js";
import { calculateRuleRisk } from "../src/services/risk/riskRuleCalculation.js";

function policy(combination = "and") {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings.ratioMedium = 3;
    settings.minimumAmount = 2000;
    settings.rules.amountRatio = { enabled: true, action: "review", combination, operators: { ratioMedium: ">=", minimumAmount: ">=" } };
    return settings;
}

test("ejemplo 1000 + 500 + 1500 = 3000, proporción 3 y revisión", () => {
    const result = previewRiskPolicy({ settings: policy(), sample: { deposits: 1000, withdrawalAmount: 1000, pendingWithdrawals: 500, approvedWithdrawals: 1500 } });
    assert.equal(result.evaluation.exposureCents, 300000);
    assert.equal(result.evaluation.ratio, 3);
    assert.equal(result.evaluation.action, "review");
    const rule = result.evaluation.rules.find(rule => rule.code === "amount_ratio");
    assert.equal(rule.label, "Relación entre retiros y depósitos");
    assert.match(rule.explanation, /Solicitud actual: 1000; otros pendientes vigentes: 500; aprobados.*1500/);
    assert.match(rule.explanation, /Total de retiros: 3000/);
    assert.match(rule.explanation, /proporción retiros \/ depósitos >= 3 Y total de retiros acumulados >= 2000/);
});

for (const sample of [
    { deposits: 100, withdrawalAmount: 500 },
    { deposits: 10000, withdrawalAmount: 5000 }
]) {
    test("Y exige ambas condiciones y O permite cualquiera: " + sample.withdrawalAmount, () => {
        assert.equal(previewRiskPolicy({ settings: policy("and"), sample }).evaluation.action, "allow");
        assert.equal(previewRiskPolicy({ settings: policy("or"), sample }).evaluation.action, "review");
    });
}

test("los pagados incluidos en aprobados no vuelven a sumarse", () => {
    const result = calculateRuleRisk(policy(), { amountCents: 100000, currency: "MXN", pendingCents: 50000, approvedCents: 150000, paidCents: 100000, depositCents: 100000, unknownWithdrawals: 0 });
    assert.equal(result.exposureCents, 300000);
    assert.equal(result.ratio, 3);
});

test("sin depósitos o sin monto comparable se informa que no se puede calcular", () => {
    for (const sample of [{ deposits: 0, withdrawalAmount: 5000 }, { deposits: 1000 }]) {
        const evaluation = previewRiskPolicy({ settings: policy(), sample }).evaluation;
        assert.equal(evaluation.ratio, null);
        assert.equal(evaluation.rules.find(rule => rule.code === "amount_ratio").state, "not_evaluated");
        assert.doesNotMatch(JSON.stringify(evaluation), /Infinity|NaN/);
    }
});

test("el perfil sin solicitud actual puede evaluar acumulados disponibles", () => {
    const result = calculateRuleRisk(policy(), { amountCents: null, currency: null, profileMode: true, pendingCents: 50000, approvedCents: 250000, depositCents: 100000, unknownWithdrawals: 0 });
    assert.equal(result.exposureCents, 300000);
    assert.equal(result.action, "review");
    assert.match(result.rules[0].explanation, /sin solicitud actual/);
});

test("BETWEEN incluye 3 y 5, pero deja fuera 6 veces", () => {
    const settings = policy();
    settings.rules.amountRatio.operators.ratioMedium = "BETWEEN";
    settings.rules.amountRatio.upperBounds = { ratioMedium: 5 };
    for (const value of [3, 5, 6]) {
        const result = previewRiskPolicy({ settings, sample: { deposits: 1000, withdrawalAmount: value * 1000 } });
        assert.equal(result.evaluation.action, value === 6 ? "allow" : "review");
        assert.match(result.evaluation.rules[0].explanation, /proporción retiros \/ depósitos BETWEEN 3 Y 5/);
    }
});

test("no redondea una proporción inferior al umbral como si lo alcanzara", () => {
    const evaluation = previewRiskPolicy({ settings: policy(), sample: { deposits: 1000, withdrawalAmount: 2999.99 } }).evaluation;
    assert.equal(evaluation.action, "allow");
    assert.equal(evaluation.ratio, 2.99999);
    assert.match(evaluation.rules[0].explanation, /2\.99999 veces/);
});
