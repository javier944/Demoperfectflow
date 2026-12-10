import test from "node:test";
import assert from "node:assert/strict";
import { previewDemoRisk, metricsForLegacyPreview, readDemoRiskPolicy } from "../src/controllers/demoLab.controller.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { previewRiskPolicy } from "../src/services/risk/riskPresentation.js";
import { presentDemoRiskPolicy } from "../src/services/risk/riskDemoCases.js";
import mongoose from "mongoose";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";

const response = () => ({
    statusCode: null,
    data: null,
    locals: {},
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(data) { this.data = data; return this; },
});

test.beforeEach(() => {
    process.env.DEMO_LAB_RISK_ENABLED = "true";
    process.env.DEMO_LAB_RESET_CLIENT_ID = "demo-1001";
    process.env.DEMO_LAB_RESET_DB_NAME = "pf_lab_risk";
    process.env.MONGO_URI = "mongodb+srv://test.invalid/pf_lab_risk";
    mongoose.connection.name = "pf_lab_risk";
});

test("otro comercio o base quedan fuera del laboratorio en ambos entornos", async () => {
    for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;
        const res = response();
        await readDemoRiskPolicy({ perfectFlowClientId: "otro-comercio" }, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.data.code, "DEMO_LAB_DISABLED");
    }
    mongoose.connection.name = "otra-base";
    const res = response();
    await previewDemoRisk({ body: { sample: {} }, perfectFlowClientId: "demo-1001" }, res);
    assert.equal(res.statusCode, 404);
});

test("el laboratorio usa las pruebas derivadas de la política guardada y las confirma con el motor", () => {
    const policy = defaultRiskPolicy();
    policy.enabled = true;
    policy.currency = "USD";
    policy.minimumAmount = 2300;
    policy.ratioMedium = 4;
    policy.newAccountMinimum = 4500;
    policy.rules.amountRatio = { enabled: true, action: "notify", operators: { ratioMedium: "=" } };
    policy.rules.newAccountAmount = {
        enabled: true,
        action: "review",
        operators: { newAccountMinimum: "BETWEEN" },
        upperBounds: { newAccountMinimum: 5000 },
    };
    const data = presentDemoRiskPolicy({ settings: policy, version: 11, updatedBy: "usuario interno" });
    assert.equal(data.rules.length, 9);
    assert.equal(data.rules.some(rule => rule.id === "sharedDevice"), false);
    assert.ok(data.rules.some(rule => rule.id === "sharedIp"));
    assert.equal(data.rules.some(rule => rule.id === "sharedMac"), false);
    assert.equal(data.currency, "USD");
    assert.equal(data.policyVersion, 11);
    assert.equal(data.updatedBy, undefined);
    const newAccount = data.rules.find(rule => rule.id === "newAccountAmount");
    assert.equal(newAccount.enabled, true);
    assert.equal(newAccount.sample.withdrawalAmount, 4500);
    assert.deepEqual(newAccount.conditions[0], { label: "Monto mínimo de la solicitud", value: 4500, operator: "BETWEEN", upper: 5000 });
    for (const id of ["amountRatio", "newAccountAmount"]) {
        const rule = data.rules.find(item => item.id === id);
        const result = previewRiskPolicy({ settings: policy, sample: rule.sample });
        assert.equal(result.evaluation.rules.find(({ code }) => code === rule.code).state, "triggered");
    }
});

test("la lectura utiliza el comercio autenticado aunque la URL pida otro", async t => {
    const old = process.env.NODE_ENV;
    const record = { settings: defaultRiskPolicy(), version: 9 };
    const find = t.mock.method(MerchantRiskPolicy, "findOne", () => ({
        session: () => ({ lean: async () => record }),
    }));
    try {
        process.env.NODE_ENV = "production";
        process.env.DEMO_LAB_RESET_CLIENT_ID = "comercio-autenticado";
        const res = response();
        await readDemoRiskPolicy({ perfectFlowClientId: "comercio-autenticado", query: { clientId: "otro" } }, res);
        assert.deepEqual(find.mock.calls[0].arguments, [{ clientId: "comercio-autenticado" }]);
        assert.equal(res.statusCode, 200);
        assert.equal(res.data.data.policyVersion, 9);
    } finally {
        if (old === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = old;
    }
});

test("no se aceptan políticas ni clientId desde el navegador", async () => {
    const old = process.env.NODE_ENV;
    try {
        process.env.NODE_ENV = "development";
        const res = response();
        await previewDemoRisk({
            body: { clientId: "otro-comercio", sample: {}, settings: { enabled: false } },
            perfectFlowClientId: "demo-1001",
        }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.data.code, "DEMO_LAB_READ_ONLY");
    } finally {
        if (old === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = old;
    }
});

test("no se aceptan muestras sin contrato válido", async () => {
    const old = process.env.NODE_ENV;
    try {
        process.env.NODE_ENV = "development";
        const res = response();
        await previewDemoRisk({ body: { sample: [] }, perfectFlowClientId: "demo-1001" }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.data.code, "INVALID_RISK_SAMPLE");
    } finally {
        if (old === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = old;
    }
});

test("el adaptador antiguo conserva 8 métricas sin confundir retiros aprobados con pagos", () => {
    const metrics = metricsForLegacyPreview({
        withdrawalAmount: 15000, deposits: 1000, depositsCount: 1,
        approvedWithdrawals: 5000, paidWithdrawals: 200,
        sharedPlayers: 2, recentRequests: 7, trustedRfcAvailable: true,
        sharedRfcProfiles: 1, historicalApprovedCount: 6, historicalPaidCount: 3,
        historicalMedian: 500, recentDepositsCount: 8, recentDepositTotal: 12000,
        minutesSinceDeposit: 2, accountHasApprovedWithdrawal: true,
        accountHasPaidWithdrawal: false,
    }, defaultRiskPolicy());
    assert.equal(metrics.approvedCents, 500000);
    assert.equal(metrics.paidCents, 20000);
    assert.equal(metrics.sharedRfcProfiles, 1);
    assert.equal(metrics.historicalApprovedCount, 6);
    assert.equal(metrics.historicalPaidCount, 3);
    assert.equal(metrics.accountHasApprovedWithdrawal, true);
    assert.equal(metrics.accountHasPaidWithdrawal, false);
    assert.equal(metrics.minutesSinceDeposit, 2);
});
