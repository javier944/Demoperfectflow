/** Pruebas aisladas de contratos y decisiones. Los datos de prueba nunca se usan en el demo. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { calculateRuleRisk } from "../src/services/risk/riskRuleCalculation.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { riskRuleCatalog } from "../src/services/risk/riskRuleCatalog.js";
import { normalizeStpEvidence } from "../src/services/stpEvidence.service.js";
import { requireMerchantAction } from "../src/middlewares/merchantAction.middleware.js";
import {
    renameIdentityFields,
    copyIdentityFields,
    hasLegacyIdentity,
} from "../src/maintenance/customerIdentityMigration.js";
import {
    setBankAccountBlock,
    isBankAccountBlocked,
} from "../src/services/bankAccountControl.service.js";
import BankAccountControl from "../src/models/BankAccountControl.js";
import MerchantAction from "../src/models/MerchantAction.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

const signals = () => ({
    amountCents: 2000000,
    currency: "MXN",
    pendingCents: 0,
    paidCents: 0,
    depositCents: 10000,
    clabesCount: 1,
    sharedPlayers: 3,
    trustedRfcAvailable: true,
    sharedRfcProfiles: 2,
    recentRequests: 10,
    minutesSinceDeposit: 2,
    recentDepositsCount: 10,
    recentDepositCents: 500000,
    historicalPaidCount: 8,
    historicalMedianCents: 10000,
    accountHasPaidWithdrawal: false,
    unknownWithdrawals: 0,
});

test("Las 65,536 combinaciones de acciones conservan la más restrictiva sin duplicar grupos", () => {
    const policy = defaultRiskPolicy();
    policy.enabled = true;
    const definitions = riskRuleCatalog().filter(rule => !["sharedDevice", "sharedIp", "sharedMac"].includes(rule.id));
    const actions = ["allow", "notify", "review", "reject"];
    for (let combination = 0; combination < 65536; combination++) {
        let value = combination;
        let highest = 0;
        for (const rule of definitions) {
            const index = value % 4;
            value = Math.floor(value / 4);
            highest = Math.max(highest, index);
            policy.rules[rule.id] = { enabled: true, action: actions[index] };
        }
        const result = calculateRuleRisk(policy, signals());
        assert.equal(result.action, actions[highest]);
        assert.equal(result.score, 95);
        assert.equal(result.status, "complete");
        assert.equal(result.rules.filter((item) => item.state === "triggered").length, 8);
    }
});
test("Las 256 selecciones de reglas solo evalúan las que eligió el comercio", () => {
    for (let mask = 0; mask < 256; mask++) {
        const policy = defaultRiskPolicy();
        policy.enabled = true;
        riskRuleCatalog().filter(rule => !["sharedDevice", "sharedIp", "sharedMac"].includes(rule.id)).forEach((rule, index) => {
            policy.rules[rule.id] = {
                enabled: Boolean(mask & (1 << index)),
                action: "review",
            };
        });
        const result = calculateRuleRisk(policy, signals());
        assert.equal(
            result.rules.filter((item) => item.state !== "disabled").length,
            mask.toString(2).replaceAll("0", "").length,
        );
        if (!mask)
            assert.throws(() => validateRiskPolicy(policy), {
                code: "RISK_RULE_REQUIRED",
            });
        else assert.equal(validateRiskPolicy(policy).engine, "rules");
    }
});
test("Ausencia de monto y moneda distinta no suman puntos monetarios", () => {
    const policy = defaultRiskPolicy();
    policy.enabled = true;
    for (const rule of riskRuleCatalog())
        policy.rules[rule.id] = { enabled: true, action: "notify" };
    for (const metric of [
        Object.assign(signals(), { amountCents: null }),
        Object.assign(signals(), { currency: "USD" }),
    ]) {
        const result = calculateRuleRisk(policy, metric);
        assert.equal(result.status, "partial");
        for (const code of [
            "amount_ratio",
            "historical_amount",
            "quick_withdrawal",
            "new_account_amount",
        ])
            assert.equal(result.rules.find((rule) => rule.code === code).state, "not_evaluated");
    }
});
test("Ninguna regla activa obtiene una acción implícita", () => {
    const policy = defaultRiskPolicy();
    policy.enabled = true;
    policy.rules.sharedClabe.enabled = true;
    assert.throws(() => validateRiskPolicy(policy), {
        code: "RISK_ACTION_REQUIRED",
    });
});
const order = {
    _id: new mongoose.Types.ObjectId(),
    clientId: "test",
    websiteUsernameId: "user",
    empresa: "EMPRESA",
    claveRastreo: "PF12345678",
    clabe: "646180157020911121",
    stpOrderId: "123",
};
const response = () => ({
    estado: 0,
    datos: {
        idEF: 123,
        empresa: order.empresa,
        claveRastreo: order.claveRastreo,
        cuentaBeneficiario: order.clabe,
        monto: "0.01",
        estado: "Liquidado",
        nombreBeneficiario: "NOMBRE ENVIADO",
    },
});
test("La aceptación y el nombre enviado a STP nunca se convierten en CEP", () => {
    const result = normalizeStpEvidence(order, response());
    assert.equal(result.nombreCep, null);
    assert.equal(result.sello, null);
    assert.equal(normalizeStpEvidence(order, { estado: 1 }), null);
});
test("Correlación STP rechaza otra cuenta, orden, empresa, monto o rastreo", () => {
    for (const [key, value] of [
        ["idEF", 99],
        ["empresa", "OTRA"],
        ["claveRastreo", "OTRO"],
        ["cuentaBeneficiario", "012345678901234567"],
        ["monto", "1.00"],
    ]) {
        const data = response();
        data.datos[key] = value;
        assert.throws(() => normalizeStpEvidence(order, data), {
            code: "STP_EVIDENCE_CONFLICT",
        });
    }
});
test("CEP completo conserva su evidencia; CURP y RFC genéricos no prueban identidad", () => {
    for (const rfc of ["XAXX010101000", "XEXX010101000", "GALA900515MDFRPN09"]) {
        const data = response();
        data.datos.rfcCep = rfc;
        assert.equal(normalizeStpEvidence(order, data).rfcCep, null);
    }
    const data = response();
    Object.assign(data.datos, {
        nombreCep: "ANA GARCIA",
        rfcCep: "GALA900515741",
        sello: "evidencia-de-prueba",
        urlCEP: "https://ejemplo.test/cep",
    });
    assert.equal(normalizeStpEvidence(order, data).nombreCep, "ANA GARCIA");
    assert.equal(normalizeStpEvidence(order, data).urlCep, "https://ejemplo.test/cep");
    for (const [state, expected] of [
        ["LQ", "liquidated"],
        ["D", "returned"],
        ["CN", "cancelled"],
    ]) {
        data.datos.estado = state;
        assert.equal(normalizeStpEvidence(order, data).transferStatus, expected);
    }
});
test("Enterprise no puede decidir bloqueos, políticas ni autorizaciones del cliente", () => {
    for (const scope of ["infrastructure", undefined, "merchant"]) {
        let passed = false;
        const res = {
            status(value) {
                this.http = value;
                return this;
            },
            json(value) {
                this.body = value;
                return this;
            },
        };
        requireMerchantAction(
            {
                backofficeAuthScope: scope,
                backofficeClientId: scope === "merchant" ? "test" : null,
            },
            res,
            () => {
                passed = true;
            },
        );
        assert.equal(passed, scope === "merchant");
        if (!passed) assert.equal(res.http, 403);
    }
});
test("Migración conserva BSON, fechas y campos; detecta identificadores contradictorios", () => {
    const id = new mongoose.Types.ObjectId();
    const date = new Date();
    const value = {
        _id: id,
        webSiteId: "u",
        nested: [{ webSiteId: "v", date }],
        key: { "profile.webSiteId": 1 },
    };
    const copy = copyIdentityFields(value);
    assert.equal(copy.websiteUsernameId, "u");
    assert.equal(copy.webSiteId, "u");
    const migrated = renameIdentityFields(copy);
    assert.equal(migrated._id, id);
    assert.equal(migrated.nested[0].date, date);
    assert.equal(migrated.key["profile.websiteUsernameId"], 1);
    assert.equal(hasLegacyIdentity(migrated), false);
    assert.throws(
        () => renameIdentityFields({ webSiteId: "a", websiteUsernameId: "b" }),
        /CUSTOMER_ID_CONFLICT/,
    );
});
test("Bloqueo, desbloqueo e historial son idempotentes y no afectan otro comercio", async () => {
    const memory = installMemoryDatabase([BankAccountControl, MerchantAction]);
    try {
        const body = {
            clabe: order.clabe,
            blocked: true,
            version: 0,
            reason: "Solicitud verificada del titular",
        };
        const first = await setBankAccountBlock("test", body, "admin");
        assert.equal(first.version, 1);
        await setBankAccountBlock("test", body, "admin");
        assert.equal(await MerchantAction.countDocuments({ clientId: "test" }), 1);
        assert.equal(await isBankAccountBlocked("test", order.clabe), true);
        assert.equal(await isBankAccountBlocked("other", order.clabe), false);
        await assert.rejects(
            setBankAccountBlock("test", Object.assign({}, body, { blocked: false }), "admin"),
            { code: "ACCOUNT_CONTROL_CHANGED" },
        );
        await setBankAccountBlock(
            "test",
            Object.assign({}, body, { blocked: false, version: 1 }),
            "admin",
        );
        assert.equal(await isBankAccountBlocked("test", order.clabe), false);
        assert.equal(await MerchantAction.countDocuments({ clientId: "test" }), 2);
    } finally {
        memory.restore();
    }
});

// Fechas rechazadas antes de consultar MongoDB, tanto en errores como en acciones del cliente.
for (const query of [
    { startDate: "2026-02-31" },
    { startDate: "2026-11-06", endDate: "2026-11-01" },
]) {
    test("Reportes rechazan fecha inválida " + JSON.stringify(query), async () => {
        const { listMerchantActions } = await import("../src/services/merchantAction.service.js");
        const { readProcessEvents } = await import("../src/services/processEvent.service.js");
        await assert.rejects(listMerchantActions("tenant", query), {
            code: "INVALID_DATE",
        });
        await assert.rejects(readProcessEvents("tenant", query, true), {
            code: "INVALID_DATE",
        });
    });
}
