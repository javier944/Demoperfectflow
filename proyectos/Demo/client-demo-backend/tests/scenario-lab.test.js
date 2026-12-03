import test from "node:test";
import assert from "node:assert/strict";
import { previewScenarioRisk, readScenarioRiskPolicy } from "../src/controllers/scenarioLab.controller.js";

const response = () => ({
    statusCode: null,
    data: null,
    locals: {},
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(data) { this.data = data; return this; },
});

test("el Demo bloquea el laboratorio fuera de sandbox", async () => {
    const oldNode = process.env.NODE_ENV;
    const oldSandbox = process.env.DEMO_SANDBOX_KYC;
    const oldEnabled = process.env.DEMO_LAB_RISK_ENABLED;
    try {
        process.env.NODE_ENV = "development";
        process.env.DEMO_SANDBOX_KYC = "false";
        process.env.DEMO_LAB_RISK_ENABLED = "true";
        const res = response();
        await previewScenarioRisk({ body: { sample: {} } }, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.data.code, "DEMO_LAB_DISABLED");
        await readScenarioRiskPolicy({}, res);
        assert.equal(res.statusCode, 404);
        assert.equal(res.data.code, "DEMO_LAB_DISABLED");
    } finally {
        if (oldNode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNode;
        if (oldSandbox === undefined) delete process.env.DEMO_SANDBOX_KYC; else process.env.DEMO_SANDBOX_KYC = oldSandbox;
        if (oldEnabled === undefined) delete process.env.DEMO_LAB_RISK_ENABLED; else process.env.DEMO_LAB_RISK_ENABLED = oldEnabled;
    }
});

test("el Demo aplica la bandera de riesgo en desarrollo y producción", async () => {
    const oldNode = process.env.NODE_ENV;
    const oldSandbox = process.env.DEMO_SANDBOX_KYC;
    const oldEnabled = process.env.DEMO_LAB_RISK_ENABLED;
    try {
        process.env.DEMO_SANDBOX_KYC = "false";
        const request = { demoScenario: { id: "processor-confirmed" }, body: { settings: {}, sample: {} } };
        for (const environment of ["development", "production"]) {
            process.env.NODE_ENV = environment;
            process.env.DEMO_LAB_RISK_ENABLED = "false";
            const disabled = response();
            await previewScenarioRisk(request, disabled);
            assert.equal(disabled.statusCode, 404);
            assert.equal(disabled.data.code, "DEMO_LAB_DISABLED");

            process.env.DEMO_LAB_RISK_ENABLED = "true";
            const allowed = response();
            await previewScenarioRisk(request, allowed);
            assert.equal(allowed.statusCode, 400);
            assert.equal(allowed.data.code, "DEMO_LAB_READ_ONLY");
            const withoutScenario = response();
            await previewScenarioRisk({ body: { sample: {} } }, withoutScenario);
            assert.equal(withoutScenario.statusCode, 404);
        }
    } finally {
        if (oldNode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNode;
        if (oldSandbox === undefined) delete process.env.DEMO_SANDBOX_KYC; else process.env.DEMO_SANDBOX_KYC = oldSandbox;
        if (oldEnabled === undefined) delete process.env.DEMO_LAB_RISK_ENABLED; else process.env.DEMO_LAB_RISK_ENABLED = oldEnabled;
    }
});

test("el Demo rechaza cualquier configuración o comercio inyectado", async () => {
    const oldNode = process.env.NODE_ENV;
    const oldSandbox = process.env.DEMO_SANDBOX_KYC;
    const oldEnabled = process.env.DEMO_LAB_RISK_ENABLED;
    try {
        process.env.NODE_ENV = "development";
        process.env.DEMO_SANDBOX_KYC = "true";
        process.env.DEMO_LAB_RISK_ENABLED = "true";
        const res = response();
        await previewScenarioRisk({ body: { settings: {}, sample: {}, clientId: "ajeno" } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.data.code, "DEMO_LAB_READ_ONLY");
    } finally {
        if (oldNode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNode;
        if (oldSandbox === undefined) delete process.env.DEMO_SANDBOX_KYC; else process.env.DEMO_SANDBOX_KYC = oldSandbox;
        if (oldEnabled === undefined) delete process.env.DEMO_LAB_RISK_ENABLED; else process.env.DEMO_LAB_RISK_ENABLED = oldEnabled;
    }
});
