import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import test from "node:test";
import assert from "node:assert/strict";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { previewRiskPolicy } from "../src/services/risk/riskPresentation.js";
import { assertClabeProviderConfigured } from "../src/services/clabeValidation.service.js";
import { enviarOrdenStp } from "../src/services/stp.service.js";
import { startAccountValidation } from "../src/controllers/bankValidation.controller.js";
import { reuseDepositVerification } from "../src/services/depositVerification.service.js";
import { recordProviderCharge } from "../src/services/bankBilling.service.js";
import DepositTransaction from "../src/models/DepositTransaction.js";

const sample = (deposits) => ({
    deposits,
    withdrawalAmount: 20000,
    sharedPlayers: 1,
    recentRequests: 1,
});
const policy = () => {
    const value = defaultRiskPolicy();
    value.enabled = true;
    value.engine = "score";
    return value;
};

for (const [deposits, score] of [
    [100, 40],
    [101, 40],
    [200, 40],
    [201, 30],
]) {
    test(`Depósitos ${deposits} y retiro 20000: score ${score}`, () => {
        const result = previewRiskPolicy({
            settings: policy(),
            sample: sample(deposits),
        });
        assert.equal(result.evaluation.score, score);
        assert.equal(result.simulation, true);
        assert.equal(result.evaluation.status, "partial");
    });
}
for (const action of ["notify", "review"]) {
    test("La política de puntaje conserva la acción " + action, () => {
        const settings = policy();
        settings.ranges = [
            { maxScore: 19, action: "allow" },
            { maxScore: 39, action: "notify" },
            { maxScore: 69, action },
            { maxScore: 100, action },
        ];
        const result = previewRiskPolicy({ settings, sample: sample(100) });
        assert.equal(result.evaluation.action, action);
    });
}
test("Sin monto no hay puntos monetarios, pero sí CLABE y frecuencia", () => {
    const result = previewRiskPolicy({
        settings: policy(),
        sample: { deposits: 100, sharedPlayers: 3, recentRequests: 10 },
    });
    assert.equal(result.evaluation.score, 45);
    assert.equal(result.evaluation.rules[0].state, "not_evaluated");
});
test("Desactivado no equivale a score cero", () => {
    const result = previewRiskPolicy({
        settings: defaultRiskPolicy(),
        sample: sample(100),
    });
    assert.equal(result.evaluation.score, null);
});
test("Borradores e importes inválidos devuelven errores públicos", () => {
    for (const amount of [-1, 0, 1.001, "100", Infinity]) {
        const value = sample(100);
        value.withdrawalAmount = amount;
        assert.throws(() => previewRiskPolicy({ settings: policy(), sample: value }), {
            code: "INVALID_WITHDRAWAL_AMOUNT",
        });
    }
    const settings = policy();
    settings.ranges[0].maxScore = 40;
    assert.throws(() => previewRiskPolicy({ settings, sample: sample(100) }), {
        code: "INVALID_RISK_RANGES",
    });
});
test("STP falla cerrado en todos los entornos, no depende de STP_ENABLED ni de campos incompletos", async t => {
    t.mock.method(BankValidationPolicy, "findOne", () => ({lean: async () => null}));
    const previous = {
        NODE_ENV: process.env.NODE_ENV,
        STP_ENABLED: process.env.STP_ENABLED,
        STP_EMPRESA: process.env.STP_EMPRESA
    };
    const original = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async () => {
        requests++;
        throw new Error("No se permite enviar una orden STP sandbox");
    };
    try {
        process.env.STP_EMPRESA = "";
        for (const mode of ["development", "test", "production"]) {
            process.env.NODE_ENV = mode;
            for (const enabled of ["true", "false"]) {
                process.env.STP_ENABLED = enabled;
                await assert.rejects(assertClabeProviderConfigured(), {
                    code: "STP_PRODUCTION_UNSUPPORTED", status: 503, reconciliationRequired: false,
                });
                // Ni siquiera un request perfectamente formado puede enviar un centavo.
                await assert.rejects(enviarOrdenStp({ monto: "0.01", firma: "fixture-only" }), {
                    code: "STP_PRODUCTION_UNSUPPORTED", status: 503, reconciliationRequired: false,
                });
                await assert.rejects(enviarOrdenStp({}), { code: "STP_PRODUCTION_UNSUPPORTED" });
            }
        }
        assert.equal(requests, 0);
    } finally {
        globalThis.fetch = original;
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});
test("No facturar errores, intentos antiguos ni aceptación no corroborada", async () => {
    assert.equal(
        await recordProviderCharge({
            bankProvider: "stp",
            orderAccepted: false,
            providerResponded: true,
        }),
        null,
    );
    assert.equal(
        await recordProviderCharge({
            providerResponded: true,
            trackingCode: "old",
        }),
        null,
    );
});
test("Una aprobación antigua no autoriza por status verified o nombre coincidente", async () => {
    await assert.rejects(reuseDepositVerification(
        "1",
        {
            websiteUsernameId: "u",
            clabe: "123",
            beneficiaryName: "JUAN PEREZ LOPEZ",
        },
        {},
        {
            _id: "old",
            clientId: "1",
            websiteUsernameId: "u",
            clabe: "123",
            status: "verified",
            source: "external_validation",
            reportedBeneficiaryName: "JUAN PEREZ LOPEZ",
            verifiedBeneficiaryName: "JUAN PEREZ LOPEZ",
        },
        true,
    ), (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.code, "BANK_EVIDENCE_REQUIRED");
        assert.equal(error.verification.canWithdraw, false);
        return true;
    });
});

test("Resultado Verificamex definitivo registra un solo evento y conserva origen manual/automático", async () => {
    const { installMemoryDatabase } = await import("./helpers/memoryDatabase.js");
    const { default: BillingEvent } = await import("../src/models/BillingEvent.js");
    const { default: ProviderBillingAttempt } = await import("../src/models/ProviderBillingAttempt.js");
    const memory = installMemoryDatabase([BillingEvent, ProviderBillingAttempt]);
    try {
        for (const source of ["external_validation", "manual"]) {
            const attempt = {
                id: source,
                bankProvider: "verificamex",
                orderAccepted: true,
                providerResponded: true,
                billingState: "pending",
                source,
                clientId: "test",
                websiteUsernameId: "user",
                clabe: "646180157020911121",
                trackingCode: "PF" + source,
                providerStatus: "FINISHED",
                status: "completed",
                providerEvidenceAppliedAt: new Date(),
                activeClaim: false,
                date: "2026-11-16",
                time: "12:00:00",
            };
            await ProviderBillingAttempt.create(attempt);
            await recordProviderCharge(attempt);
            await recordProviderCharge(attempt);
        }
        const events = await BillingEvent.find({ clientId: "test" });
        assert.equal(events.length, 2);
        assert.deepEqual(events.map((event) => event.eventType).sort(), [
            "bank_account_verification",
            "manual_bank_account_verification",
        ]);
        assert.ok(events.every((event) => event.quantity === 1));
    } finally {
        memory.restore();
    }
});

test("El historial STP de pruebas puede conservarse pero no genera un cargo nuevo al reconciliarse", async () => {
    const { installMemoryDatabase } = await import("./helpers/memoryDatabase.js");
    const { default: BillingEvent } = await import("../src/models/BillingEvent.js");
    const { default: ProviderBillingAttempt } = await import("../src/models/ProviderBillingAttempt.js");
    const memory = installMemoryDatabase([BillingEvent, ProviderBillingAttempt]);
    try {
        const attempt = {
            id: "historic-stp-completed", bankProvider: "stp", orderAccepted: true,
            providerResponded: true, billingState: "pending", source: "manual",
            clientId: "merchant", websiteUsernameId: "user", clabe: "646180157020911121",
            trackingCode: "PFHistoricSTP", providerStatus: "liquidated", status: "completed",
            providerEvidenceAppliedAt: new Date(), activeClaim: false, date: "2026-11-16", time: "12:00:00"
        };
        await ProviderBillingAttempt.create(attempt);
        assert.equal(await recordProviderCharge(attempt), null);
        assert.equal(await recordProviderCharge(attempt), null);
        assert.equal(await BillingEvent.countDocuments({ clientId: "merchant" }), 0);
        assert.ok(await ProviderBillingAttempt.findOne({id: attempt.id, clientId: "merchant"}));
    } finally {
        memory.restore();
    }
});
