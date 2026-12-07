import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { createHash } from "node:crypto";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
/** HTTP real sobre Express local y modelos de prueba en memoria. Sin proveedor ni conexión MongoDB externa. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import {
    seedMerchant, authorizeProcessor,
    MerchantApiCredential,
    ProcessorAuthorization,
} from "./helpers/authFixtures.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import BillingEvent from "../src/models/BillingEvent.js";
import AccountVerification from "../src/models/AccountVerification.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";

let memory, server, base, sessionId, fingerprint;
const merchantHeaders = {
    "Content-Type": "application/json",
    "X-Client-Id": "risk-http",
    "X-API-Key": "risk-http-test-key",
};
const internalHeaders = {
    "Content-Type": "application/json",
    "X-Backoffice-Secret": "a".repeat(64),
    "X-Backoffice-Client-Id": "risk-http",
};
const body = {
    websiteUsernameId: "user-http",
    customerName: "ANA MARIA GARCIA LOPEZ",
    withdrawalAmount: 1000,
    currency: "MXN",
};
const request = async (path, method = "GET", data, internal = false) => {
    const options = {
        method,
        headers: internal ? internalHeaders : merchantHeaders,
    };
    if (data !== undefined) options.body = JSON.stringify(withProfileContactFixture(path, data));
    const response = await fetch(base + path, options);
    return { status: response.status, body: await response.json() };
};
before(async () => {
    process.env.NODE_ENV = "test";
    process.env.PERFECT_FLOW_ENABLE_POLLING = "false";
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "f".repeat(64);
    memory = installMemoryDatabase([
        BackofficeBridgeCredential,
        MerchantApiCredential,
        ProcessorAuthorization,
        WithdrawalSession,
        WithdrawalProfile,
        DepositTransaction,
        BillingEvent,
        AccountVerification,
    ]);
    await BackofficeBridgeCredential.create({
        clientId: "risk-http",
        secretHash: createHash("sha256").update("a".repeat(64)).digest("hex"),
        active: true,
    });
    await seedMerchant("risk-http", merchantHeaders["X-API-Key"]);
    const app = (await import("../src/app.js")).default;
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    const identity = await request("/api/v1/rfc/profile", "POST", {
        websiteUsernameId: body.websiteUsernameId,
        customerName: body.customerName,
        nombres: "ANA MARIA",
        apellidoPaterno: "GARCIA",
        apellidoMaterno: "LOPEZ",
        fechaNacimiento: "1990-05-15",
        rfc: "GALA900515ABC",
        webSiteKycStatus: "verified",
        kycProvider: "verified-provider-fixture",
        kycReferenceId: "identity-test",
    });
    assert.equal(identity.status, 200);
});
after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (memory) memory.restore();
});

test("HTTP: el canal público no puede editar configuración interna", async () => {
    assert.equal(
        (await request("/internal/backoffice/risk/policy?clientId=risk-http")).status,
        403,
    );
});

test("HTTP: guardar política, crear sesión review y mostrar análisis únicamente al backend", async () => {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings.engine = "score";
    settings.ranges[0].action = "review";
    const saved = await request(
        "/internal/backoffice/risk/policy",
        "PUT",
        { clientId: "risk-http", operator: "admin-test", version: 0, settings },
        true,
    );
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const response = await request("/api/v1/withdrawals/session", "POST", body);
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.status, "pending");
    assert.equal(response.body.risk, null);
    sessionId = response.body.sessionId;
    await authorizeProcessor("risk-http", "configured-processor");
    const evidence = { websiteUsernameId: body.websiteUsernameId, customerName: body.customerName, beneficiaryName: body.customerName,
        transactionId: "risk-account-first", paymentProcessor: "configured-processor", amount: 1000, currency: "MXN",
        clabe: "721180100045293748", rfc: "GALA900515ABC", confirmedData: true };
    assert.equal((await request("/api/v1/deposits", "POST", evidence)).status, 201);
    assert.equal((await request("/api/v1/accounts/verified", "POST", evidence)).status, 201);
    const confirmation = await request("/withdrawal-api/" + sessionId + "/select-account", "POST", {clabe: evidence.clabe});
    assert.equal(confirmation.body.status, "review", JSON.stringify(confirmation.body));
    const confirmed = await request("/api/v1/withdrawals/session/" + sessionId);
    assert.ok(confirmed.body.risk);
    assert.equal(response.body.canWithdraw, false);
    assert.equal(confirmed.body.risk.score, 0);
    assert.ok(confirmed.body.risk.status);
    sessionId = response.body.sessionId;
    fingerprint = confirmed.body.risk.fingerprint;
    const publicState = await request(`/withdrawal-api/${sessionId}/state`);
    assert.equal(publicState.status, 200);
    assert.equal(publicState.body.status, "review");
    for (const key of ["risk", "withdrawalAmount", "score", "metrics"])
        assert.equal(Object.hasOwn(publicState.body, key), false);
    assert.equal(
        await BillingEvent.countDocuments({
            eventType: "withdrawal_management",
        }),
        0,
    );
});

test("HTTP: rechaza monto inválido y no admite pago mientras la sesión está retenida", async () => {
    const invalid = {
        websiteUsernameId: body.websiteUsernameId,
        customerName: body.customerName,
        withdrawalAmount: "1000",
    };
    const response = await request("/api/v1/withdrawals/session", "POST", invalid);
    assert.equal(response.status, 400);
    assert.equal(response.body.code, "INVALID_WITHDRAWAL_AMOUNT");
    const payment = await request(`/api/v1/withdrawals/session/${sessionId}/payment`, "POST", {
        websiteUsernameId: body.websiteUsernameId,
        status: "paid",
        reference: "test-payment",
        occurredAt: new Date().toISOString(),
    });
    assert.equal(payment.status, 409);
    assert.equal(payment.body.code, "INVALID_PAYMENT_TRANSITION");
});

test("HTTP: notificación explica rango y aprobación manual solo vuelve la sesión a pending", async () => {
    const notifications = await request(
        "/internal/backoffice/risk/alerts?clientId=risk-http&type=withdrawal",
        "GET",
        undefined,
        true,
    );
    assert.equal(notifications.status, 200);
    assert.equal(notifications.body.data.rows.length, 1);
    assert.equal(notifications.body.data.rows[0].evaluation.range.maximum, 19);
    assert.equal(notifications.body.data.rows[0].evaluation.rules.length, 4);
    const decision = await request(
        `/internal/backoffice/risk/withdrawals/${sessionId}/decision`,
        "PATCH",
        {
            clientId: "risk-http",
            operator: "admin-test",
            decision: "approved",
            reason: "Revisada la evidencia del usuario",
            fingerprint,
        },
        true,
    );
    assert.equal(decision.status, 200);
    assert.equal(decision.body.data.status, "pending");
    const session = await request(`/api/v1/withdrawals/session/${sessionId}`);
    assert.equal(session.body.status, "pending");
    assert.equal(session.body.withdrawalAmount, 1000);
    assert.equal(session.body.canWithdraw, false);
});

test("HTTP: simulador usa la API, no crea sesiones ni cobra y conserva el contrato público", async () => {
    const settings = defaultRiskPolicy();
    settings.enabled = true;
    settings.engine = "score";
    const result = await request(
        "/internal/backoffice/risk/policy/preview",
        "POST",
        {
            clientId: "risk-http",
            settings,
            sample: {
                deposits: 101,
                withdrawalAmount: 20000,
                sharedPlayers: 1,
                recentRequests: 1,
            },
        },
        true,
    );
    assert.equal(result.status, 200);
    assert.equal(result.body.source, "perfect-flow");
    assert.ok(result.body.requestId);
    assert.equal(result.body.data.simulation, true);
    assert.equal(result.body.data.evaluation.score, 40);
    const invalid = await request(
        "/internal/backoffice/risk/policy/preview",
        "POST",
        {
            clientId: "risk-http",
            settings,
            sample: {
                deposits: 100,
                withdrawalAmount: -1,
                sharedPlayers: 1,
                recentRequests: 1,
            },
        },
        true,
    );
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, "INVALID_WITHDRAWAL_AMOUNT");
    assert.equal(invalid.body.source, "perfect-flow");
});

test("Cerrar un borrador exige su propietario y hace inaccesible el enlace; repetir el cierre es seguro", async () => {
    const owner = "closure-test";
    const identity = Object.assign({}, body, { websiteUsernameId: owner, customerName: body.customerName,
        nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15",
        rfc: "GALA900515ABC", webSiteKycStatus: "verified", kycProvider: "local", kycReferenceId: "close-proof" });
    assert.equal((await request("/api/v1/rfc/profile", "POST", identity)).status, 200);
    const draft = await request("/api/v1/withdrawals/session", "POST", { websiteUsernameId: owner, customerName: body.customerName, withdrawalAmount: 300 });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const close = "/api/v1/withdrawals/session/" + draft.body.sessionId + "/close";
    assert.equal((await request(close, "POST", { websiteUsernameId: "someone-else" })).status, 404);
    for (let i = 0; i < 2; i++) assert.equal((await request(close, "POST", { websiteUsernameId: owner })).status, 200);
    assert.equal((await request("/withdrawal-api/" + draft.body.sessionId + "/state")).status, 410);
    assert.equal((await request("/withdrawal-api/" + draft.body.sessionId + "/select-account", "POST", { clabe: "721180100045293748" })).status, 410);
    const record = await WithdrawalSession.findOne({ sessionId: draft.body.sessionId });
    assert.equal(record.withdrawalTransactionId, null);
    assert.equal(record.withdrawalAmount, null);
});
