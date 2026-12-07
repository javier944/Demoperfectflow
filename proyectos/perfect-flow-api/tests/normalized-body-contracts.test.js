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
import Deposit from "../src/models/DepositTransaction.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import Billing from "../src/models/BillingEvent.js";
import { mayAttestMerchantDeposit } from "../src/utils/depositEvidence.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    DEMO_TRUST_NORMALIZED_DEPOSITS: process.env.DEMO_TRUST_NORMALIZED_DEPOSITS,
    DEMO_TRUSTED_PAYMENT_PROCESSORS: process.env.DEMO_TRUSTED_PAYMENT_PROCESSORS,
};
process.env.PERFECT_FLOW_API_KEY = "test-normalized-body";
process.env.PERFECT_FLOW_CLIENT_ID = "test-client";
process.env.NODE_ENV = "test";
const headers = {
    "Content-Type": "application/json",
    "X-API-Key": "test-normalized-body",
    "X-Client-Id": "test-client",
};
const customer = {
    websiteUsernameId: "merchant-user-1001",
    customerName: "ANA MARIA GARCIA LOPEZ",
};
const deposit = Object.assign({}, customer, {
    transactionId: "deposit-registry-001",
    paymentProcessor: "procesador_ejemplo",
    amount: 1000,
    currency: "MXN",
    beneficiaryName: customer.customerName,
    clabe: "002010000000000001",
    email: null,
    rfc: null,
    confirmedData: false,
});
const kyc = Object.assign({}, customer, {
    nombres: "ANA MARIA",
    apellidoPaterno: "GARCIA",
    apellidoMaterno: "LOPEZ",
    fechaNacimiento: "1990-05-15",
    webSiteKycStatus: "verified",
    kycProvider: "proveedor_kyc",
    kycReferenceId: "KYC-REGISTRY-1001",
    rfc: null,
});
const models = [
    ProviderBillingAttempt,
    AccountValidationRetry,
    MerchantApiCredential,
    ProcessorAuthorization,
    Deposit,
    Profile,
    Verification,
    WithdrawalSession,
    BankSession,
    Billing,
];
let memory, server, request;
before(async () => {
    memory = installMemoryDatabase(models);
    const { default: app } = await import("../src/app.js");
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    request = async (path, body, method = "POST") => {
        const response = await fetch(
            base + path,
            Object.assign(
                {},
                {
                    method,
                    headers,
                },
                body === undefined
                    ? {}
                    : {
                          body: JSON.stringify(withProfileContactFixture(path, body)),
                      },
            ),
        );
        return {
            status: response.status,
            data: await response.json(),
        };
    };
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
    for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant("test-client", "test-normalized-body");
    process.env.DEMO_TRUST_NORMALIZED_DEPOSITS = "false";
    process.env.DEMO_TRUSTED_PAYMENT_PROCESSORS = "procesador_ejemplo";
});
test("Depósito plano con email y rfc null se registra sin autorización bancaria", async () => {
    const result = await request("/api/v1/deposits", deposit);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.evidenceTrust, "unverified");
    assert.equal(result.data.bankAccountStatus, "not_verified");
    const saved = await Deposit.findOne({
        transactionId: deposit.transactionId,
    });
    assert.equal(saved.email, null);
    assert.equal(saved.rfc, null);
    assert.equal(saved.paymentData, null);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("Depósito plano no se factura ni se duplica al reintentar", async () => {
    assert.equal((await request("/api/v1/deposits", deposit)).status, 201);
    const repeat = await request("/api/v1/deposits", deposit);
    assert.equal(repeat.status, 200);
    assert.equal(repeat.data.alreadyRegistered, true);
    assert.equal(await Deposit.countDocuments({}), 1);
    const swapped = await request(
        "/api/v1/deposits",
        Object.assign({}, deposit, {
            rfc: "GALA900515AB1",
        }),
    );
    assert.equal(swapped.status, 409);
    assert.equal(swapped.data.code, "DEPOSIT_IDEMPOTENCY_CONFLICT");
});
test("KYC con RFC null genera uno local sin presentarlo como validación oficial", async () => {
    const result = await request("/api/v1/rfc/profile", kyc);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const profile = await Profile.findOne({
        clientId: "test-client",
        websiteUsernameId: "merchant-user-1001",
    });
    assert.match(profile.fiscalIdentity.rfc, /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/);
    assert.equal(profile.fiscalIdentity.rfcSource, "calculated");
    assert.equal(result.data.satVerified, false);
});
test("KYC conserva el RFC recibido, sin sustituir su homoclave por la calculada", async () => {
    const generated = await request(
        "/api/v1/rfc/profile",
        Object.assign({}, kyc, {
            rfc: "GALA900515ABC",
        }),
    );
    assert.equal(generated.status, 200, JSON.stringify(generated.data));
    const profile = await Profile.findOne({
        clientId: "test-client",
        websiteUsernameId: "merchant-user-1001",
    });
    assert.equal(profile.fiscalIdentity.rfc, "GALA900515ABC");
    assert.equal(profile.fiscalIdentity.suppliedRfc, "GALA900515ABC");
    assert.equal(profile.fiscalIdentity.rfcSource, "kyc_provider");
});
test("KYC rechaza RFC incompatible sin aprobar el perfil ni generar evento", async () => {
    const result = await request(
        "/api/v1/rfc/profile",
        Object.assign({}, kyc, {
            rfc: "BEIJ870827PZ4",
        }),
    );
    assert.equal(result.status, 422, JSON.stringify(result.data));
    assert.equal(result.data.code, "KYC_RFC_CONFLICT");
    assert.equal(
        await Profile.countDocuments({
            webSiteKycStatus: "verified",
        }),
        0,
    );
    assert.equal(await Billing.countDocuments({}), 0);
});
test("El texto plano del comercio no autoriza retiros por defecto", async () => {
    await request("/api/v1/deposits", deposit);
    await request("/api/v1/rfc/profile", kyc);
    const result = await request("/api/v1/withdrawals/session", customer);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.accounts.length, 0);
    assert.equal(await Verification.countDocuments({}), 0);
});
test("Con permiso persistido el body normalizado se reevalúa al retirar sin facturar", async () => {
    await authorizeProcessor("test-client", "procesador_ejemplo");
    const saved = await request(
        "/api/v1/deposits",
        Object.assign({}, deposit, {
            confirmedData: true,
        }),
    );
    assert.equal(saved.status, 201);
    assert.equal(saved.data.evidenceTrust, "merchant_attested");
    await request("/api/v1/rfc/profile", kyc);
    const started = await request("/api/v1/withdrawals/session", customer);
    assert.equal(started.status, 201, JSON.stringify(started.data));
    assert.equal(started.data.accounts.length, 1);
    assert.equal(started.data.accounts[0].clabe, deposit.clabe);
    const verification = await Verification.findOne({
        transactionId: deposit.transactionId,
    });
    assert.equal(verification.status, "verified");
    assert.equal(verification.nameMatchScore, 100);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("La opción de demo nunca permite confiar en cuerpos planos en producción", () => {
    assert.equal(
        mayAttestMerchantDeposit("procesador_ejemplo", {
            NODE_ENV: "production",
            DEMO_TRUST_NORMALIZED_DEPOSITS: "true",
            DEMO_TRUSTED_PAYMENT_PROCESSORS: "procesador_ejemplo",
        }),
        false,
    );
});
test("No se puede importar como certero un depósito marcado sin certeza", async () => {
    await request("/api/v1/deposits", deposit);
    const result = await request(
        "/api/v1/accounts/verified",
        Object.assign({}, deposit, {
            confirmedData: true,
        }),
    );
    assert.equal(result.status, 403);
    assert.equal(await Verification.countDocuments({}), 0);
});
test("Se impide procesar una validación externa sobre datos previamente confirmados", async () => {
    await authorizeProcessor("test-client", "procesador_ejemplo");
    await request(
        "/api/v1/deposits",
        Object.assign({}, deposit, {
            confirmedData: true,
        }),
    );
    const result = await request(
        "/api/v1/accounts/validation",
        Object.assign({}, deposit, {
            confirmedData: false,
        }),
    );
    assert.equal(result.status, 409);
    assert.equal(result.data.code, "DEPOSIT_DATA_CONFLICT");
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("El depósito exige confirmedData booleano en el contrato plano", async () => {
    const { confirmedData, ...body } = deposit;
    const result = await request("/api/v1/deposits", body);
    assert.equal(result.status, 400);
    assert.equal(result.data.code, "CONFIRMED_DATA_REQUIRED");
});
test("El comercio sin autorización no puede certificar datos bancarios", async () => {
    const result = await request(
        "/api/v1/deposits",
        Object.assign({}, deposit, {
            confirmedData: true,
        }),
    );
    assert.equal(result.status, 403);
    assert.equal(result.data.code, "CONFIRMED_DATA_NOT_AUTHORIZED");
    assert.equal(await Deposit.countDocuments({}), 0);
});
test("Una cuenta certera y compatible se registra sin cobrar una consulta externa", async () => {
    await authorizeProcessor("test-client", "procesador_ejemplo");
    const confirmed = Object.assign({}, deposit, {
        confirmedData: true,
    });
    assert.equal((await request("/api/v1/rfc/profile", kyc)).status, 200);
    assert.equal((await request("/api/v1/deposits", confirmed)).status, 201);
    const first = await request("/api/v1/accounts/verified", confirmed);
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.status, "verified");
    // La certeza bancaria no confirma el RFC calculado: aún falta la declaración fiscal.
    assert.equal(first.data.canWithdraw, false);
    assert.equal(first.data.requiresIdentityConfirmation, true);
    assert.equal(first.data.billable, false);
    const retry = await request("/api/v1/accounts/verified", confirmed);
    assert.equal(retry.status, 200);
    assert.equal(retry.data.alreadyVerified, true);
    assert.equal(await Verification.countDocuments({}), 1);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("Depósito certificado antes del KYC se reevalúa al iniciar el retiro", async () => {
    await authorizeProcessor("test-client", "procesador_ejemplo");
    const confirmed = Object.assign({}, deposit, {
        confirmedData: true,
    });
    assert.equal((await request("/api/v1/deposits", confirmed)).status, 201);
    const early = await request("/api/v1/accounts/verified", confirmed);
    assert.equal(early.status, 202, JSON.stringify(early.data));
    assert.equal(early.data.status, "pending_kyc");
    assert.equal((await request("/api/v1/rfc/profile", kyc)).status, 200);
    const withdrawal = await request("/api/v1/withdrawals/session", customer);
    assert.equal(withdrawal.status, 201, JSON.stringify(withdrawal.data));
    assert.equal(withdrawal.data.accounts.length, 1);
    assert.equal(await Verification.countDocuments({}), 1);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("Sin configuración bancaria no se reserva una verificación ni se exige conciliación", async () => {
    await request("/api/v1/rfc/profile", kyc);
    assert.equal((await request("/api/v1/deposits", deposit)).status, 201);
    const result = await request("/api/v1/accounts/validation", deposit);
    assert.equal(result.status, 503, JSON.stringify(result.data));
    assert.equal(result.data.code, "STP_PRODUCTION_UNSUPPORTED");
    assert.equal(result.data.reconciliationRequired, false);
    assert.equal(await Verification.countDocuments({}), 0);
    assert.equal(
        await Billing.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
