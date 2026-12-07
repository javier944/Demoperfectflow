import { withProfileContactFixture } from "./helpers/profileFixtures.js";
/** HTTP real y persistencia controlada: contratos publicados sin proveedor externo ni datos reales. */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import { demoProjectFile } from "./helpers/projectPaths.js";
const { guide } = await import(demoProjectFile("landingPerfectFlow/frontend/src/guide-data.js"));
const clientId = "contract",
    apiKey = "contract-test-key";
process.env.NODE_ENV = "test";
process.env.STP_ENABLED = "false";
const customer = {
    websiteUsernameId: "user-1",
    customerName: "ANA MARIA GARCIA LOPEZ",
};
const fiscal = Object.assign({}, customer, {
    nombres: "ANA MARIA",
    apellidoPaterno: "GARCIA",
    apellidoMaterno: "LOPEZ",
    fechaNacimiento: "1990-05-15",
    webSiteKycStatus: "verified",
    kycProvider: "kyc-comercio",
    kycReferenceId: "KYC-REGISTRY-1001",
    rfc: "GALA900515ABC",
});
const deposit = Object.assign({}, customer, {
    transactionId: "deposit-test",
    paymentProcessor: "merchant-payments",
    amount: 100,
    currency: "MXN",
    beneficiaryName: customer.customerName,
    clabe: "721180100045293748",
    email: null,
    rfc: "GALA900515ABC",
    confirmedData: false,
});
let memory, server, base;
before(async () => {
    const app = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant(clientId, apiKey);
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});
const request = async (path, body, method = "POST") => {
    const options = {
        method,
        headers: {
            "Content-Type": "application/json",
            "X-Client-Id": clientId,
            "X-API-Key": apiKey,
        },
    };
    if (body !== undefined) options.body = JSON.stringify(withProfileContactFixture(path, body));
    const response = await fetch(base + path, options);
    const data = await response.json();
    assert.equal(data.success, response.status < 400);
    assert.equal(data.requestId, response.headers.get("x-request-id"));
    assert.equal(data.source, "perfect-flow");
    assert.equal(typeof data.message, "string");
    return { status: response.status, data };
};
test("Perfil sin pago: crear, recuperar y conservar un único usuario", async () => {
    const endpoint = guide.endpoints.find((item) => item.id === "perfil");
    assert.equal(endpoint.path, "/api/v1/accounts/profile");
    const first = await request(endpoint.path, customer),
        second = await request(endpoint.path, customer);
    assert.equal(first.status, 201, JSON.stringify(first));
    assert.equal(second.status, 200);
    assert.equal(
        await mongoose.models.WithdrawalProfile.countDocuments({
            clientId,
            websiteUsernameId: customer.websiteUsernameId,
        }),
        1,
    );
});
test("Un depósito crea perfil pero no acredita KYC ni cuenta", async () => {
    const response = await request("/api/v1/deposits", deposit);
    assert.equal(response.status, 201);
    assert.equal(response.data.bankAccountStatus, "not_verified");
    const validate = await request("/api/v1/accounts/validation", deposit);
    assert.equal(validate.status, 503);
    assert.equal(validate.data.code, "STP_PRODUCTION_UNSUPPORTED");
    assert.equal(validate.data.canWithdraw, false);
    assert.equal(validate.data.billable, false);
    // Sin KYC se alcanza el proveedor. Su falta de configuración no autoriza una cuenta.
});
for (const envMode of ["development", "test", "production"]) {
    test("PerfectFlow impide registrar identidad simulada aun con banderas antiguas en " + envMode, async () => {
        const prevMode = process.env.NODE_ENV;
        const prevSimulationIds = process.env.DEMO_KYC_SIMULATION_USER_IDS;
        process.env.NODE_ENV = envMode;
        process.env.DEMO_KYC_SIMULATION_USER_IDS = customer.websiteUsernameId;
        try {
            for (const body of [
                { ...fiscal, kycProvider: "demo_simulation" },
                { ...fiscal, kycProvider: "Sandbox" },
                { ...fiscal, kycReferenceId: "kyc-test-1001" },
            ]) {
                const response = await request("/api/v1/rfc/profile", body);
                assert.equal(response.status, 403);
                assert.equal(response.data.code, "DEMO_KYC_DISABLED");
                assert.equal(await mongoose.models.WithdrawalProfile.countDocuments({ clientId }), 0);
                assert.equal(await mongoose.models.BillingEvent.countDocuments({ clientId }), 0);
            }
        } finally {
            if (prevMode === undefined) delete process.env.NODE_ENV;
            else process.env.NODE_ENV = prevMode;
            if (prevSimulationIds === undefined) delete process.env.DEMO_KYC_SIMULATION_USER_IDS;
            else process.env.DEMO_KYC_SIMULATION_USER_IDS = prevSimulationIds;
        }
    });
}
test("KYC aprobado y STP sin integración real: error explícito sin orden ni cargo bancario", async () => {
    assert.equal((await request("/api/v1/rfc/profile", fiscal)).status, 200);
    await request("/api/v1/deposits", deposit);
    const response = await request("/api/v1/accounts/validation", deposit);
    assert.equal(response.status, 503, JSON.stringify(response));
    assert.equal(response.data.code, "STP_PRODUCTION_UNSUPPORTED");
    assert.equal(await mongoose.models.StpPennyTest.countDocuments({}), 0);
    assert.equal(
        await mongoose.models.BillingEvent.countDocuments({
            eventType: "bank_account_verification",
        }),
        0,
    );
});
test("Perfil de otro método: KYC aprobado permite sesión bancaria sin inventar depósito", async () => {
    await request("/api/v1/accounts/profile", customer);
    await request("/api/v1/rfc/profile", fiscal);
    const response = await request("/api/v1/accounts/verification-session", customer);
    assert.equal(response.status, 201, JSON.stringify(response));
    assert.ok(response.data.sessionId);
    assert.equal(response.data.identityPending, false);
    assert.equal(response.data.canWithdraw, false);
    assert.equal(await mongoose.models.DepositTransaction.countDocuments({}), 0);
});
test("La verificación manual dirige a una sesión bancaria incluso con KYC pendiente", async () => {
    const manual = guide.endpoints.find((item) => item.id === "cuenta-manual");
    const result = await request(manual.path, customer);
    assert.equal(result.status, manual.httpStatus);
    assert.deepEqual(result.data, { ...manual.response, requestId: result.data.requestId });

    const example = guide.bankSessionExamples.find((item) => item.id === "cuenta-sesion-creada");
    const opened = await request(result.data.path, customer);
    assert.equal(opened.status, example.httpStatus);
    assert.deepEqual(opened.data, {
        ...example.response,
        sessionId: opened.data.sessionId,
        verificationUrl: base + "/account-verification/" + opened.data.sessionId,
        expiresAt: opened.data.expiresAt,
        requestId: opened.data.requestId,
    });
    assert.equal(await mongoose.models.DepositTransaction.countDocuments({}), 0);

    const close = guide.endpoints.find((item) => item.id === "cerrar-bancaria");
    const closePath = close.path.replace(":sessionId", opened.data.sessionId);
    for (let attempt = 0; attempt < 2; attempt++) {
        const result = await request(closePath, { websiteUsernameId: customer.websiteUsernameId });
        assert.equal(result.status, close.httpStatus);
        assert.deepEqual(result.data, { ...close.response, requestId: result.data.requestId });
    }
});
test("El estado publicado distingue timeout, conciliación y posibilidad de otro intento", async () => {
    const example = guide.bankSessionExamples.find((item) => item.id === "validacion-tiempo-agotado");
    const endpoint = guide.endpoints.find((item) => item.id === example.endpointId);
    const pending = await mongoose.models.AccountVerification.create({
        clientId,
        websiteUsernameId: customer.websiteUsernameId,
        clabe: deposit.clabe,
        expectedBeneficiaryName: customer.customerName,
        transactionId: deposit.transactionId,
        trackingCode: "tracking-timeout-test",
        source: "external_validation",
        status: "pending",
        bankProvider: "verificamex",
        providerPolicy: { version: 0, primaryProvider: "verificamex" },
        providerBillingAttemptId: "attempt-timeout-test",
        createdAt: new Date(Date.now() - 11 * 60_000),
    });
    const trackingPath = endpoint.path.replace(":trackingCode", pending.trackingCode);
    const otherCustomer = await request(trackingPath + "?websiteUsernameId=otro-cliente", undefined, "GET");
    assert.equal(otherCustomer.status, 404);
    assert.equal(otherCustomer.data.code, "VERIFICATION_NOT_FOUND");
    const result = await request(trackingPath + "?websiteUsernameId=" + customer.websiteUsernameId, undefined, "GET");
    assert.equal(result.status, example.httpStatus);
    assert.deepEqual(result.data, {
        ...example.response,
        trackingCode: pending.trackingCode,
        transactionId: deposit.transactionId,
        validationStartedAt: pending.createdAt.toISOString(),
        accountVerificationId: String(pending._id),
        providerBillingAttemptId: pending.providerBillingAttemptId,
        errorDate: result.data.errorDate,
        errorTime: result.data.errorTime,
        requestId: result.data.requestId,
    });
});
test("Una validación histórica STP no acredita titularidad, no se factura y conserva conciliación", async () => {
    const old = await mongoose.models.AccountVerification.create({
        clientId, websiteUsernameId: customer.websiteUsernameId,
        clabe: deposit.clabe, expectedBeneficiaryName: customer.customerName,
        transactionId: deposit.transactionId, trackingCode: "tracking-existing-stp",
        source: "external_validation", status: "verified", bankProvider: "stp",
        bankEvidenceConfirmed: true, reconciliationRequired: true,
    });
    const path = "/api/v1/accounts/validation/" + old.trackingCode + "?websiteUsernameId=" + customer.websiteUsernameId;
    const result = await request(path, undefined, "GET");
    assert.equal(result.status, 200);
    assert.equal(result.data.historicalNonProduction, true);
    assert.equal(result.data.historicalStatus, "verified");
    assert.equal(result.data.status, "review");
    assert.equal(result.data.bankProvider, "stp");
    assert.equal(result.data.canWithdraw, false);
    assert.equal(result.data.bankEvidenceConfirmed, false);
    assert.equal(result.data.billable, false);
    assert.equal(result.data.reconciliationRequired, true);
    assert.equal(await mongoose.models.BillingEvent.countDocuments({}), 0);
});
test("La sesión de seguimiento abre la validación del cliente sin repetir la operación bancaria", async () => {
    const { AccountVerification, AccountVerificationSession, ProviderBillingAttempt } = mongoose.models;
    const trackingCode = "tracking-session-test";
    const verification = await AccountVerification.create({
        clientId,
        websiteUsernameId: customer.websiteUsernameId,
        clabe: deposit.clabe,
        expectedBeneficiaryName: customer.customerName,
        transactionId: "deposit-linked-test",
        trackingCode,
        source: "external_validation",
        status: "pending",
    });
    await AccountVerification.create({
        clientId: "other-merchant",
        websiteUsernameId: customer.websiteUsernameId,
        clabe: deposit.clabe,
        expectedBeneficiaryName: customer.customerName,
        transactionId: "other-merchant-deposit",
        trackingCode: "tracking-other-merchant",
        source: "external_validation",
        status: "pending",
    });

    const path = "/api/v1/accounts/verification-session";
    const otherCustomer = await request(path, { ...customer, websiteUsernameId: "other-user", trackingCode });
    assert.equal(otherCustomer.status, 404);
    assert.equal(otherCustomer.data.code, "VERIFICATION_NOT_FOUND");
    const otherMerchant = await request(path, { ...customer, trackingCode: "tracking-other-merchant" });
    assert.equal(otherMerchant.status, 404);
    assert.equal(await AccountVerificationSession.countDocuments({}), 0);

    const created = await request(path, { ...customer, trackingCode });
    assert.equal(created.status, 201);
    assert.equal(created.data.readOnly, true);
    assert.equal(created.data.trackingCode, trackingCode);
    assert.equal(created.data.status, "pending");
    const portalPath = "/account-verification-api/" + created.data.sessionId;
    const initial = await request(portalPath + "/state", undefined, "GET");
    assert.equal(initial.data.scenario, "linked_validation");
    assert.equal(initial.data.status, "pending");
    assert.equal(initial.data.clabeLast4, deposit.clabe.slice(-4));

    const repeated = await request(portalPath + "/verify-clabe", { clabe: deposit.clabe });
    assert.equal(repeated.status, 409);
    assert.equal(repeated.data.code, "SESSION_READ_ONLY");

    await AccountVerification.updateOne({ _id: verification._id }, { $set: { status: "review" } });
    const updated = await request(portalPath + "/state", undefined, "GET");
    assert.equal(updated.data.status, "review");
    const merchant = await request(path + "/" + created.data.sessionId, undefined, "GET");
    assert.equal(merchant.data.status, "review");
    assert.equal(merchant.data.trackingCode, trackingCode);
    const tracking = await request("/api/v1/accounts/validation/" + trackingCode, undefined, "GET");
    assert.equal(tracking.data.accountVerificationId, String(verification._id));
    assert.equal(tracking.data.status, "review");

    assert.equal(await ProviderBillingAttempt.countDocuments({}), 0);
    assert.equal(await AccountVerification.countDocuments({ clientId }), 1);
    assert.equal((await AccountVerification.findById(verification._id)).source, "external_validation");
});
test("El cajero recupera solo la validación vinculada al depósito más reciente del cliente", async () => {
    const { AccountVerification, DepositTransaction, ProviderBillingAttempt } = mongoose.models;
    const verification = await AccountVerification.create({
        clientId,
        websiteUsernameId: customer.websiteUsernameId,
        clabe: deposit.clabe,
        expectedBeneficiaryName: customer.customerName,
        transactionId: deposit.transactionId,
        trackingCode: "tracking-current-cashier",
        source: "external_validation",
        status: "review",
    });
    const createDeposit = values => DepositTransaction.create({
        ...deposit,
        clientId,
        createdDate: "2026-11-01",
        createdTime: "09:00:00",
        updatedDate: "2026-11-01",
        updatedTime: "09:00:00",
        ...values,
    });
    const path = "/api/v1/accounts/verification-session";
    const openRecent = () => request(path, { ...customer, useRecentValidation: true });

    // Un registro legado conserva el mismo transactionId aunque carezca del vínculo persistido.
    await createDeposit({ recordedAt: new Date("2026-11-01T14:00:00Z") });
    assert.equal((await openRecent()).data.trackingCode, verification.trackingCode);

    await createDeposit({
        transactionId: "deposit-reusing-validation",
        bankVerificationId: verification._id,
        recordedAt: new Date("2026-11-01T15:00:00Z"),
    });
    await createDeposit({
        clientId: "other-merchant",
        transactionId: "newer-other-merchant-deposit",
        recordedAt: new Date("2026-11-01T16:00:00Z"),
    });
    await createDeposit({
        websiteUsernameId: "other-customer",
        transactionId: "newer-other-customer-deposit",
        recordedAt: new Date("2026-11-01T16:00:00Z"),
    });
    const linked = await openRecent();
    assert.equal(linked.status, 201);
    assert.equal(linked.data.readOnly, true);
    assert.equal(linked.data.trackingCode, verification.trackingCode);
    assert.equal(linked.data.status, "review");
    const portal = await request("/account-verification-api/" + linked.data.sessionId + "/state", undefined, "GET");
    assert.equal(portal.data.scenario, "linked_validation");
    assert.equal(portal.data.clabeLast4, deposit.clabe.slice(-4));

    await createDeposit({
        transactionId: "deposit-without-validation",
        recordedAt: new Date("2026-11-01T17:00:00Z"),
    });
    const standard = await openRecent();
    assert.equal(standard.status, 201);
    assert.equal(standard.data.readOnly, undefined);
    assert.equal(standard.data.trackingCode, undefined);
    const specified = await request(path, { ...customer, useRecentValidation: true, trackingCode: verification.trackingCode });
    assert.equal(specified.data.trackingCode, verification.trackingCode);
    assert.equal(await ProviderBillingAttempt.countDocuments({}), 0);
    assert.equal(await AccountVerification.countDocuments({}), 1);
});
test("El catálogo de métodos de retiro coincide con las capacidades HTTP", async () => {
    const endpoint = guide.endpoints.find((item) => item.id === "capacidades");
    const result = await request(endpoint.path, undefined, endpoint.method);
    assert.equal(result.status, endpoint.httpStatus);
    const { capabilitiesStatus, commercialPolicyVersion, services, sessions, ...legacy } = result.data;
    assert.deepEqual(legacy, { ...endpoint.response, requestId: result.data.requestId });
    assert.equal(capabilitiesStatus, "available");
    assert.equal(typeof commercialPolicyVersion, "number");
    assert.ok(Array.isArray(services) && services.length >= 10);
    assert.ok(Array.isArray(sessions) && sessions.length === 4);
});
test("Evidencia certera compatible se reutiliza sin consultar el STP no disponible", async () => {
    await authorizeProcessor(clientId, "merchant-payments");
    await request("/api/v1/rfc/profile", fiscal);
    const certain = Object.assign({}, deposit, { confirmedData: true });
    await request("/api/v1/deposits", certain);
    const verified = await request("/api/v1/accounts/verified", certain);
    assert.ok(verified.status < 300, JSON.stringify(verified));
    const next = Object.assign({}, deposit, {
        transactionId: "second-deposit",
    });
    await request("/api/v1/deposits", next);
    const response = await request("/api/v1/accounts/validation", next);
    assert.equal(response.status, 200, JSON.stringify(response));
    assert.equal(response.data.reused, true);
    assert.equal(response.data.billable, false);
    assert.equal(await mongoose.models.StpPennyTest.countDocuments({}), 0);
});
test("ID anterior y nuevo contradictorios se rechazan antes de crear perfil", async () => {
    const result = await request(
        "/api/v1/accounts/profile",
        Object.assign({}, customer, { webSiteId: "different-user" }),
    );
    assert.equal(result.status, 400);
    assert.equal(await mongoose.models.WithdrawalProfile.countDocuments({}), 0);
});
