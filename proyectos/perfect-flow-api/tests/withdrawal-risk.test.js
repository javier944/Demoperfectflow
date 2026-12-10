// Pruebas de cálculo, contratos y modelos con persistencia en memoria.
// No llaman STP ni demuestran aislamiento o durabilidad de un replica set real.
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import {
    defaultRiskPolicy,
    validateRiskPolicy,
    withdrawalMoney,
    moneyToCents,
    riskRangeForScore,
} from "../src/services/risk/riskPolicy.js";
import { calculateWithdrawalRisk } from "../src/services/risk/riskCalculation.js";
import {
    createRiskWithdrawalSession as rawCreateRiskWithdrawalSession,
    evaluateBeforeAccountApproval,
    markWithdrawalAuthorized,
} from "../src/services/risk/withdrawalRisk.service.js";
import {
    saveRiskPolicy,
    decideWithdrawalRisk,
    notifyWithdrawalPayment,
    listRiskAlerts,
    listRiskWithdrawals,
} from "../src/services/risk/riskAdministration.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { getDateTimeParts } from "../src/utils/dateTime.js";

/** Datos aislados de prueba; ninguna respuesta sustituye una consulta al proveedor. */
const metrics = () => ({
    amountCents: 100000,
    currency: "MXN",
    depositCents: 100000,
    depositsCount: 1,
    pendingCents: 0,
    paidCents: 0,
    unknownWithdrawals: 0,
    recentRequests: 1,
    sharedPlayers: 1,
    clabesCount: 1,
    historicalPaidCount: 5,
    historicalMedianCents: 100000,
});
const activePolicy = () => {
    const policy = defaultRiskPolicy();
    policy.enabled = true;
    policy.engine = "score";
    return policy;
};

test("Monto opcional: ausencia es desconocido; centavos y moneda conservan exactitud", () => {
    assert.deepEqual(withdrawalMoney({}), {
        amountCents: null,
        currency: null,
    });
    assert.deepEqual(withdrawalMoney({ withdrawalAmount: 12.34 }), {
        amountCents: 1234,
        currency: "MXN",
    });
    assert.equal(moneyToCents(0.29), 29);
    assert.equal(withdrawalMoney({ withdrawalAmount: 2, currency: "USD" }).currency, "USD");
    for (const value of [
        null,
        "100",
        0,
        -1,
        1.001,
        Infinity,
        NaN,
        {},
        [],
        Number.MAX_SAFE_INTEGER,
    ]) {
        assert.throws(() => withdrawalMoney({ withdrawalAmount: value }), {
            code: "INVALID_WITHDRAWAL_AMOUNT",
        });
    }
    assert.throws(() => withdrawalMoney({ withdrawalAmount: 1, currency: "EUR" }));
    assert.throws(() => withdrawalMoney({ montoRetiro: 2 }), {
        code: "USE_WITHDRAWAL_AMOUNT",
    });
});

test("Los 101 scores tienen exactamente una acción y cada límite superior es inclusivo", () => {
    const policy = defaultRiskPolicy();
    for (let score = 0; score <= 100; score += 1) {
        const range = riskRangeForScore(score, policy.ranges);
        const expected =
            score <= 19 ? "allow" : score <= 39 ? "notify" : score <= 69 ? "review" : "reject";
        assert.equal(range.action, expected);
        assert.ok(range.minimum <= score && score <= range.maximum);
    }
});

test("Configuración rechaza rangos repetidos, incompletos y múltiplos invertidos", () => {
    assert.equal(validateRiskPolicy(defaultRiskPolicy()).ranges.length, 4);
    const invalid = defaultRiskPolicy();
    invalid.engine = "score";
    invalid.ranges[1].maxScore = 19;
    assert.throws(() => validateRiskPolicy(invalid), {
        code: "INVALID_RISK_RANGES",
    });
    invalid.ranges[1].maxScore = 39;
    invalid.ranges[3].maxScore = 99;
    assert.throws(() => validateRiskPolicy(invalid));
    const ratio = defaultRiskPolicy();
    ratio.engine = "score";
    ratio.ratioMedium = 10;
    assert.throws(() => validateRiskPolicy(ratio));
});

test("Combinaciones de señales: suma única por grupo y nunca supera 100", () => {
    const policy = activePolicy();
    for (const ratio of [1, 3, 10, 100])
        for (const shared of [1, 2, 3])
            for (const velocity of [1, 5, 10])
                for (const historical of [false, true]) {
                    const data = metrics();
                    data.amountCents = 100000 * ratio;
                    data.sharedPlayers = shared;
                    data.recentRequests = velocity;
                    data.historicalMedianCents = historical
                        ? data.amountCents / 10
                        : data.amountCents;
                    const result = calculateWithdrawalRisk(policy, data);
                    const expected =
                        (ratio === 100 ? 40 : ratio === 10 ? 30 : ratio === 3 ? 15 : 0) +
                        (shared === 3 ? 25 : shared === 2 ? 15 : 0) +
                        (velocity === 10 ? 20 : velocity === 5 ? 10 : 0) +
                        (historical ? 15 : 0);
                    assert.equal(result.score, expected);
                    assert.ok(result.score >= 0 && result.score <= 100);
                    assert.equal(
                        result.rules.reduce((sum, rule) => sum + rule.points, 0),
                        expected,
                    );
                }
});

test("Depósito 100 y retiro 100000: 40 puntos por desproporción, revisión por defecto", () => {
    const data = metrics();
    data.depositCents = 10000;
    data.amountCents = 10000000;
    data.historicalPaidCount = 0;
    const result = calculateWithdrawalRisk(activePolicy(), data);
    assert.equal(result.score, 40);
    assert.equal(result.action, "review");
    assert.equal(result.ratio, 1000);
    assert.equal(result.status, "partial");
});

test("Sin monto, otra moneda o sin depósitos no se inventa un saldo; CLABEs y frecuencia siguen evaluándose", () => {
    for (const mode of ["missing", "currency", "deposits"]) {
        const data = metrics();
        data.sharedPlayers = 3;
        if (mode === "missing") data.amountCents = null;
        if (mode === "currency") data.currency = "USD";
        if (mode === "deposits") {
            data.depositsCount = 0;
            data.depositCents = 0;
        }
        const result = calculateWithdrawalRisk(activePolicy(), data);
        assert.equal(result.rules[0].state, "not_evaluated");
        assert.equal(result.score, 25);
        assert.equal(result.status, "partial");
    }
    assert.equal(calculateWithdrawalRisk(defaultRiskPolicy(), metrics()).score, null);
});

let memory;
before(() => {
    memory = installMemoryDatabase([WithdrawalSession, DepositTransaction]);
});
beforeEach(() => memory.clear());
after(() => memory.restore());

/** Solicitud de prueba sin CLABE: permite evaluar la proporción sin consultar servicios bancarios. */
const values = (clientId = "commerce-a", websiteUsernameId = "user-a") => ({
    clientId,
    websiteUsernameId,
    customerName: "USUARIO DE PRUEBA",
    sessionId: randomUUID(),
    matchEvaluation: null,
    expiresAt: new Date(Date.now() + 600000),
});
const createRiskWithdrawalSession = (v, b = {}, k) => rawCreateRiskWithdrawalSession(v, { gameIp: "198.51.100.20", ...b }, k);
const seedDeposit = async () => {
    const now = getDateTimeParts();
    await DepositTransaction.create({
        clientId: "commerce-a",
        websiteUsernameId: "user-a",
        transactionId: randomUUID(),
        paymentProcessor: "test-persistence",
        amount: 100,
        currency: "MXN",
        customerName: "USUARIO DE PRUEBA",
        createdDate: now.date,
        createdTime: now.time,
        updatedDate: now.date,
        updatedTime: now.time,
    });
};

test("Persistencia: idempotencia conserva sesión, rechaza otro monto y separa comercios", async () => {
    const first = await createRiskWithdrawalSession(
        values(),
        { withdrawalAmount: 100 },
        "same-key",
    );
    const repeated = await createRiskWithdrawalSession(
        values(),
        { withdrawalAmount: 100 },
        "same-key",
    );
    assert.equal(repeated.reused, true);
    assert.equal(repeated.session.sessionId, first.session.sessionId);
    await assert.rejects(
        createRiskWithdrawalSession(values(), { withdrawalAmount: 200 }, "same-key"),
        { code: "WITHDRAWAL_IDEMPOTENCY_CONFLICT" },
    );
    await createRiskWithdrawalSession(values("commerce-b"), { withdrawalAmount: 200 }, "same-key");
    assert.equal(await WithdrawalTransaction.countDocuments({}), 0);
});

test("Revisión crea alerta explicada; motivo y huella son obligatorios, lectura no aprueba", async () => {
    await saveRiskPolicy("commerce-a", { version: 0, settings: activePolicy() }, "admin");
    await seedDeposit();
    const created = await createRiskWithdrawalSession(
        values(),
        { withdrawalAmount: 100000 },
        "review-key",
    );
    assert.equal(created.session.status, "pending");
    assert.equal(created.transaction, null);
    await mongoose.connection.transaction((db) => evaluateBeforeAccountApproval(created.session, "721180100045293748", db));
    created.transaction = await WithdrawalTransaction.findOne({ sessionId: created.session.sessionId });
    assert.equal(created.transaction.status, "review");
    const alerts = await listRiskAlerts("commerce-a", { page: 1 });
    assert.equal(alerts.total, 1);
    assert.equal(alerts.rows[0].evaluation.score, 40);
    assert.equal((await listRiskAlerts("commerce-b", { page: 1 })).total, 0);
    await assert.rejects(
        decideWithdrawalRisk(
            "commerce-a",
            created.session.sessionId,
            {
                decision: "approved",
                reason: "corto",
                fingerprint: created.transaction.risk.fingerprint,
            },
            "operator",
        ),
    );
    await assert.rejects(
        decideWithdrawalRisk(
            "commerce-a",
            created.session.sessionId,
            {
                decision: "approved",
                reason: "Evidencia revisada por operador",
                fingerprint: "old",
            },
            "operator",
        ),
        { code: "RISK_EVALUATION_CHANGED" },
    );
    const decided = await decideWithdrawalRisk(
        "commerce-a",
        created.session.sessionId,
        {
            decision: "approved",
            reason: "Evidencia revisada por operador",
            fingerprint: created.transaction.risk.fingerprint,
        },
        "operator",
    );
    assert.equal(decided.status, "pending");
    assert.equal(
        (
            await WithdrawalSession.findOne({
                sessionId: created.session.sessionId,
            })
        ).status,
        "pending",
    );
    assert.equal((await listRiskAlerts("commerce-a", { page: 1 })).rows[0].state, "resolved");
});

test("Pago rechazado antes de autorización; pago repetido no duplica y devolución conserva historial", async () => {
    const created = await createRiskWithdrawalSession(
        values(),
        { withdrawalAmount: 100 },
        "payment-key",
    );
    const payment = {
        websiteUsernameId: "user-a",
        status: "paid",
        reference: "payment-001",
        occurredAt: new Date().toISOString(),
        withdrawalAmount: 100,
        currency: "MXN",
    };
    await assert.rejects(
        notifyWithdrawalPayment("commerce-a", created.session.sessionId, payment),
        { code: "WITHDRAWAL_NOT_FOUND" },
    );
    await mongoose.connection.transaction(async (session) => {
        assert.equal(
            await evaluateBeforeAccountApproval(created.session, "123456789012345678", session),
            true,
        );
        await markWithdrawalAuthorized(created.session, "123456789012345678", session);
    });
    payment.occurredAt = new Date().toISOString();
    const paid = await notifyWithdrawalPayment("commerce-a", created.session.sessionId, payment);
    assert.equal(paid.transaction.status, "paid");
    assert.equal(
        (await notifyWithdrawalPayment("commerce-a", created.session.sessionId, payment)).reused,
        true,
    );
    payment.withdrawalAmount = 200;
    await assert.rejects(
        notifyWithdrawalPayment("commerce-a", created.session.sessionId, payment),
        { code: "WITHDRAWAL_AMOUNT_CONFLICT" },
    );
    payment.withdrawalAmount = 100;
    payment.status = "returned";
    payment.occurredAt = new Date().toISOString();
    const returned = await notifyWithdrawalPayment(
        "commerce-a",
        created.session.sessionId,
        payment,
    );
    assert.equal(returned.transaction.payment.events.length, 2);
    await WithdrawalSession.deleteMany({});
    assert.equal((await listRiskWithdrawals("commerce-a", { page: 1 })).total, 1);
    assert.equal((await listRiskWithdrawals("commerce-b", { page: 1 })).total, 0);
});

test("Error al persistir alerta revierte sesión e historial en el doble transaccional", async () => {
    await saveRiskPolicy("commerce-a", { version: 0, settings: activePolicy() }, "admin");
    await seedDeposit();
    const draft = await createRiskWithdrawalSession(values(), { withdrawalAmount: 100000 }, "rollback");
    memory.failNext(RiskAlert, "updateOne");
    await assert.rejects(mongoose.connection.transaction((db) => evaluateBeforeAccountApproval(draft.session, "721180100045293748", db)));
    assert.equal(await WithdrawalTransaction.countDocuments({}), 0);
    assert.equal((await WithdrawalSession.findOne({ sessionId: draft.session.sessionId })).withdrawalTransactionId, null);
});

test("Abrir 300 y confirmar 500 crea un único movimiento y una sola evaluación", async () => {
    await saveRiskPolicy("commerce-a", { version: 0, settings: activePolicy() }, "admin");
    const first = await createRiskWithdrawalSession(values(), { withdrawalAmount: 300 }, "abandoned");
    const next = await createRiskWithdrawalSession(values(), { withdrawalAmount: 500 }, "confirmed");
    const old = await WithdrawalSession.findOne({ sessionId: first.session.sessionId });
    assert.equal(old.status, "canceled");
    assert.ok(old.portalClosedAt);
    assert.equal(old.withdrawalAmount, null);
    assert.equal(await WithdrawalTransaction.countDocuments({}), 0);
    await mongoose.connection.transaction((db) => evaluateBeforeAccountApproval(next.session, "721180100045293748", db));
    const row = await WithdrawalTransaction.findOne({sessionId: next.session.sessionId});
    assert.equal(row.amountCents, 50000);
    assert.equal(row.risk.metrics.recentRequests, 1);
    assert.equal(row.risk.metrics.pendingCents, 0);
    assert.equal(row.riskHistory.length, 1);
    assert.equal(await WithdrawalTransaction.countDocuments({}), 1);
});

test("Una política nueva obliga a revisar antes de autorizar; un rechazo automático no admite aprobación manual", async () => {
    const created = await createRiskWithdrawalSession(
        values(),
        { withdrawalAmount: 1000 },
        "changed-policy",
    );
    const policy = activePolicy();
    policy.ranges[0].action = "reject";
    await saveRiskPolicy("commerce-a", { version: 0, settings: policy }, "admin");
    await assert.rejects(
        saveRiskPolicy("commerce-a", { version: 0, settings: policy }, "other-admin"),
        { code: "RISK_POLICY_CHANGED" },
    );
    await mongoose.connection.transaction(async (session) => {
        assert.equal(await evaluateBeforeAccountApproval(created.session, "", session), false);
    });
    const transaction = await WithdrawalTransaction.findOne({
        sessionId: created.session.sessionId,
    });
    assert.equal(transaction.status, "rejected");
    assert.equal(transaction.riskHistory.length, 1);
    await assert.rejects(
        decideWithdrawalRisk(
            "commerce-a",
            created.session.sessionId,
            {
                decision: "approved",
                reason: "Intento de anular rechazo automático",
                fingerprint: transaction.risk.fingerprint,
            },
            "admin",
        ),
        { code: "RISK_REVIEW_NOT_AVAILABLE" },
    );
});

test("La notificación financiera rechaza consultas inyectadas y fechas sin zona horaria", async () => {
    const data = {
        websiteUsernameId: { $ne: null },
        status: "paid",
        reference: "test-ref",
        occurredAt: new Date().toISOString(),
    };
    await assert.rejects(notifyWithdrawalPayment("commerce-a", "session", data), {
        code: "WEBSITE_USERNAME_ID_REQUIRED",
    });
    data.websiteUsernameId = "user-a";
    data.occurredAt = "2026-11-04";
    await assert.rejects(notifyWithdrawalPayment("commerce-a", "session", data), {
        code: "INVALID_PAYMENT_DATE",
    });
});

test("Un POST de 300 que llega después de su reemplazo de 500 no puede desplazar el nuevo portal", async () => {
    const replacement = await createRiskWithdrawalSession(values(), { withdrawalAmount: 500, previousIntentKey: "late-300" }, "new-500");
    await assert.rejects(createRiskWithdrawalSession(values(), { withdrawalAmount: 300 }, "late-300"), {code: "SESSION_CLOSED"});
    const active = await WithdrawalSession.findOne({ sessionId: replacement.session.sessionId });
    assert.equal(active.status, "pending");
    assert.equal(active.withdrawalAmount, 500);
    assert.equal(await WithdrawalTransaction.countDocuments({}), 0);
});

test("El TTL del portal no cancela la revisión; la aprobación recupera la misma operación con acceso nuevo", async () => {
    await saveRiskPolicy("commerce-a", { version: 0, settings: activePolicy() }, "admin");
    await seedDeposit();
    const result = await createRiskWithdrawalSession(values(), { withdrawalAmount: 100000 }, "review-closed");
    const id = result.session.sessionId;
    await mongoose.connection.transaction(db => evaluateBeforeAccountApproval(result.session, "721180100045293748", db));
    const row = await WithdrawalTransaction.findOne({sessionId: id});
    await WithdrawalSession.deleteMany({sessionId: id});
    await WithdrawalTransaction.updateOne({sessionId:id}, {$set:{expiresAt:new Date(0)}});
    await assert.rejects(createRiskWithdrawalSession(values(), {withdrawalAmount:500}, "different"), {code:"WITHDRAWAL_UNDER_REVIEW"});
    await decideWithdrawalRisk("commerce-a", id, {decision:"approved", reason:"Evidencia bancaria revisada por el comercio", fingerprint:row.risk.fingerprint}, "operator");
    const reopened = await createRiskWithdrawalSession(values(), {withdrawalAmount:100000, previousIntentKey:"review-closed"}, "reopen");
    const replay = await createRiskWithdrawalSession(values(), {withdrawalAmount:100000, previousIntentKey:"review-closed"}, "reopen");
    assert.equal(reopened.session.sessionId, id);
    assert.equal(replay.session.portalKey, reopened.session.portalKey);
    assert.notEqual(reopened.session.portalKey, id);
    assert.equal(await WithdrawalTransaction.countDocuments({}), 1);
});
