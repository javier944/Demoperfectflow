import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";
import AccountValidationRetry from "../src/models/AccountValidationRetry.js";
import {
    MerchantApiCredential,
    ProcessorAuthorization,
    seedMerchant,
    authorizeProcessor,
} from "./helpers/authFixtures.js";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Profile from "../src/models/WithdrawalProfile.js";
import Deposit from "../src/models/DepositTransaction.js";
import Verification from "../src/models/AccountVerification.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import Billing from "../src/models/BillingEvent.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
process.env.PERFECT_FLOW_API_KEY = "local-test-key";
process.env.PERFECT_FLOW_CLIENT_ID = "local-test-tenant";
process.env.PERFECT_FLOW_BACKOFFICE_TOKEN = "local-test-operator-token";
process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_ID = "local-test-operator";
const models = [
    ProviderBillingAttempt,
    AccountValidationRetry,
    MerchantApiCredential,
    ProcessorAuthorization,
    Profile,
    Deposit,
    Verification,
    BankSession,
    WithdrawalSession,
    Billing,
];
const KYC = "ANA MARIA GARCIA LOPEZ";
const CLABE = "721180100045293748";
const headers = {
    "Content-Type": "application/json",
    "X-Client-Id": "local-test-tenant",
    "X-API-Key": "local-test-key",
};
let memory;
let server;
let base;
let request;
const fiscal = {
    websiteUsernameId: "1001",
    customerName: KYC,
    webSiteKycStatus: "verified",
    kycProvider: "sumsub",
    kycReferenceId: "sumsub-test-ana-1",
    nombres: "ANA MARIA",
    apellidoPaterno: "GARCIA",
    apellidoMaterno: "LOPEZ",
    fechaNacimiento: "1990-05-15",
};
const deposit = (transactionId, beneficiaryName = KYC, clabe = CLABE) => ({
    websiteUsernameId: "1001",
    customerName: KYC,
    transactionId,
    amount: 1000,
    currency: "MXN",
    paymentProcessor: "conekta",
    beneficiaryName,
    clabe,
    paymentData: {
        id: `evt_${transactionId}`,
        data: {
            object: {
                payment_method: {
                    type: "spei",
                    issuing_account_holder_name: beneficiaryName,
                    issuing_account_number: clabe,
                },
            },
        },
    },
});
before(async () => {
    memory = installMemoryDatabase(models);
    const { default: app } = await import("../src/app.js");
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    request = async (path, method = "GET", body, extra = {}) => {
        const result = await fetch(
            base + path,
            Object.assign(
                {},
                {
                    method,
                    headers: Object.assign({}, headers, extra),
                },
                body
                    ? {
                          body: JSON.stringify(withProfileContactFixture(path, body)),
                      }
                    : {},
            ),
        );
        return {
            status: result.status,
            headers: result.headers,
            body: await result.json(),
        };
    };
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant("local-test-tenant", "local-test-key");
});
test("Perfect Flow origina el contrato de éxito, error y requestId", async () => {
    const invalid = await request("/api/v1/deposits", "POST", {});
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.success, false);
    assert.ok(invalid.body.requestId);
    assert.equal(invalid.body.source, "perfect-flow");
    assert.equal(invalid.body.requestId, invalid.headers.get("X-Request-Id"));
});
test("Conekta rechaza tercero y verifica al titular, conservando la confirmación fiscal pendiente", async () => {
    const kyc = await request("/api/v1/rfc/profile", "POST", fiscal);
    assert.equal(kyc.status, 200, JSON.stringify(kyc.body));
    const third = await request(
        "/api/v1/deposits",
        "POST",
        deposit("dep-third", "ROSA MARIA ISLAS MELCHOR"),
    );
    assert.equal(third.status, 201, JSON.stringify(third.body));
    const blocked = await request("/api/v1/accounts/verified", "POST", {
        websiteUsernameId: "1001",
        customerName: KYC,
        transactionId: "dep-third",
        paymentProcessor: "conekta",
        beneficiaryName: "ROSA MARIA ISLAS MELCHOR",
        clabe: CLABE,
    });
    assert.equal(blocked.status, 422, JSON.stringify(blocked.body));
    assert.equal(blocked.body.nameMatchStatus, "no_match");
    assert.equal(blocked.body.status, "rejected");
    assert.equal(blocked.body.canWithdraw, false);
    assert.equal(blocked.body.billable, false);
    const good = await request("/api/v1/deposits", "POST", deposit("dep-owner"));
    assert.equal(good.status, 201, JSON.stringify(good.body));
    const imported = await request("/api/v1/accounts/verified", "POST", {
        websiteUsernameId: "1001",
        customerName: KYC,
        transactionId: "dep-owner",
        paymentProcessor: "conekta",
        beneficiaryName: KYC,
        clabe: CLABE,
    });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    assert.equal(imported.body.status, "verified");
    assert.equal(imported.body.canWithdraw, false);
    assert.equal(imported.body.requiresIdentityConfirmation, true);
    assert.equal(imported.body.billable, false);
    const retried = await request("/api/v1/accounts/verified", "POST", {
        websiteUsernameId: "1001",
        customerName: KYC,
        transactionId: "dep-owner",
        paymentProcessor: "conekta",
        beneficiaryName: KYC,
        clabe: CLABE,
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.alreadyVerified, true);
});
test("no se puede cambiar en silencio el KYC ni la evidencia de un depósito", async () => {
    await request("/api/v1/rfc/profile", "POST", fiscal);
    const first = await request("/api/v1/deposits", "POST", deposit("dep-fixed"));
    assert.equal(first.status, 201);
    const retried = await request("/api/v1/deposits", "POST", deposit("dep-fixed"));
    assert.equal(retried.status, 200);
    assert.equal(retried.body.alreadyRegistered, true);
    const swapped = await request(
        "/api/v1/deposits",
        "POST",
        deposit("dep-fixed", "ROSA MARIA ISLAS MELCHOR"),
    );
    assert.equal(swapped.status, 409);
    const changed = await request("/api/v1/accounts/verification-session", "POST", {
        websiteUsernameId: "1001",
        customerName: "OTRA PERSONA COMPLETAMENTE",
    });
    assert.equal(changed.status, 201);
    const persisted = await BankSession.findOne({ sessionId: changed.body.sessionId });
    assert.equal(persisted.customerName, KYC);
});
test("sesión bancaria tiene GET autenticado e incluye status y canWithdraw", async () => {
    await request("/api/v1/rfc/profile", "POST", fiscal);
    const created = await request("/api/v1/accounts/verification-session", "POST", {
        websiteUsernameId: "1001",
        customerName: KYC,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const state = await request(`/api/v1/accounts/verification-session/${created.body.sessionId}`);
    assert.equal(state.status, 200, JSON.stringify(state.body));
    assert.equal(state.body.status, "pending");
    assert.equal(state.body.canWithdraw, false);
});
test("RFC usa la misma clave de idempotencia sin facturar dos veces", async () => {
    const body = {
        websiteUsernameId: "1001",
        customerName: KYC,
        nombres: "ANA MARIA",
        apellidoPaterno: "GARCIA",
        apellidoMaterno: "LOPEZ",
        fechaNacimiento: "1990-05-15",
    };
    const key = {
        "Idempotency-Key": "rfc-test-12345",
    };
    const first = await request("/api/v1/rfc/calculate", "POST", body, key);
    const retry = await request("/api/v1/rfc/calculate", "POST", body, key);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(first.body.billing.billable, true);
    assert.equal(retry.body.billing.billable, false);
    assert.equal(retry.body.billing.alreadyRegistered, true);
});
