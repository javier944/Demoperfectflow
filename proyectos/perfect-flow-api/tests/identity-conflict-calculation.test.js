import { profileContactFixture } from "./helpers/profileFixtures.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
import { generarRfc } from "../src/services/rfc.service.js";
import Profile from "../src/models/WithdrawalProfile.js";
import BillingEvent from "../src/models/BillingEvent.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import { saveFiscalIdentity } from "../src/controllers/identity.controller.js";
import Deposit from "../src/models/DepositTransaction.js";
import { getRequestData, verifyRegisteredDeposit } from "../src/services/depositVerification.service.js";

let memory, server, base;
const fiscal = {
    nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ",
    apellidoMaterno: "ISLAS", fechaNacimiento: "1987-08-27"
};
const body = {
    ...profileContactFixture, ...fiscal, websiteUsernameId: "demo-1001", customerName: "jugador en linea",
    rfc: null, webSiteKycStatus: "verified",
    kycProvider: "verified-provider-fixture", kycReferenceId: "provider-reference-1001"
};
before(async () => {
    const app = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    await seedMerchant("1", "test-kyc-key");
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    await new Promise(resolve => server.close(resolve));
    memory.restore();
});
const submit = async values => {
    const response = await fetch(`${base}/api/v1/rfc/profile`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "1", "X-API-Key": "test-kyc-key" },
        body: JSON.stringify({ ...profileContactFixture, ...values })
    });
    return { status: response.status, data: await response.json() };
};

test("KYC reemplaza el nombre inicial y permite reintentos sin doble cargo", async () => {
    await Profile.create({ clientId: "1", websiteUsernameId: "demo-1001", customerName: "jugador en linea" });
    const first = await submit(body);
    assert.equal(first.status, 200, JSON.stringify(first));
    assert.equal(first.data.success, true);
    assert.equal(first.data.customerName, "JAVIER ANTONIO BENITEZ ISLAS");
    assert.equal(first.data.calculatedRfc, generarRfc(fiscal).rfc);
    assert.equal(first.data.nameComparison.decision, "no_match");
    assert.equal(first.data.nameComparison.score, 0);
    assert.equal(first.data.satVerified, false);
    const profile = await Profile.findOne({ clientId: "1", websiteUsernameId: "demo-1001" });
    assert.equal(profile.customerName, first.data.customerName);
    assert.equal(profile.webSiteKycStatus, "verified");
    assert.equal(profile.fiscalIdentity.fechaNacimiento, fiscal.fechaNacimiento);
    const retry = await submit(body);
    assert.equal(retry.status, 200, JSON.stringify(retry));
    assert.equal(retry.data.alreadyVerified, true);
    assert.equal(await BillingEvent.countDocuments({ clientId: "1", billingKey: "rfc-profile:demo-1001" }), 1);
    const changed = await submit({ ...body, nombres: "PEDRO" });
    assert.equal(changed.status, 409);
    assert.equal(changed.data.code, "KYC_IMMUTABLE_IDENTITY");
    assert.equal((await Profile.findOne({ clientId: "1", websiteUsernameId: "demo-1001" })).customerName, first.data.customerName);
});

test("un KYC sin aprobación no crea una identidad oficial", async () => {
    const result = await submit({ ...body, websiteUsernameId: "not-verified", webSiteKycStatus: "pending" });
    assert.equal(result.status, 400);
    assert.equal(await Profile.countDocuments({ websiteUsernameId: "not-verified" }), 0);
});

test("retiro con el nombre inicial usa el KYC guardado sin aprobar una cuenta", async () => {
    const response = await fetch(`${base}/api/v1/withdrawals/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "1", "X-API-Key": "test-kyc-key" },
        body: JSON.stringify({ websiteUsernameId: "demo-1001", customerName: "jugador en linea", gameIp: "198.51.100.20" })
    });
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    const session = await WithdrawalSession.findOne({ sessionId: result.sessionId });
    assert.equal(session.customerName, "JAVIER ANTONIO BENITEZ ISLAS");
    assert.equal(session.clientId, "1");
    assert.equal(session.websiteUsernameId, "demo-1001");
    assert.equal(result.canWithdraw, false);
    assert.equal((await Profile.findOne({ clientId: "1", websiteUsernameId: "demo-1001" })).customerName, session.customerName);
});

test("dos identidades KYC simultáneas no se aprueban para el mismo usuario", async () => {
    const response = () => ({ locals: {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
    const request = fiscalBody => ({ perfectFlowClientId: "1", perfectFlowCustomer: { websiteUsernameId: "simultaneous", customerName: "alias inicial" }, body: fiscalBody, requestId: "test" });
    const first = response(), second = response();
    await Promise.all([
        saveFiscalIdentity(request(body), first),
        saveFiscalIdentity(request({ ...body, nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", kycReferenceId: "another-identity" }), second)
    ]);
    assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 409]);
    const accepted = first.statusCode === 200 ? first.body : second.body;
    const saved = await Profile.findOne({ clientId: "1", websiteUsernameId: "simultaneous" });
    assert.equal(saved.customerName, accepted.customerName);
    assert.equal(await BillingEvent.countDocuments({ clientId: "1", websiteUsernameId: "simultaneous" }), 1);
});

test("actualizar KYC no invalida un depósito registrado con el nombre inicial", async () => {
    const headers = { "Content-Type": "application/json", "X-Client-Id": "1", "X-API-Key": "test-kyc-key" };
    const deposit = { websiteUsernameId: "deposit-before-kyc", customerName: "jugador en linea",
        transactionId: "before-kyc", paymentProcessor: "configured-processor", amount: 100, currency: "MXN",
        beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS", clabe: "014180140430065410", rfc: null, email: null, confirmedData: false, gameIp: "198.51.100.20" };
    const register = () => fetch(base + "/api/v1/deposits", { method: "POST", headers, body: JSON.stringify(deposit) });
    assert.equal((await register()).status, 201);
    assert.equal((await submit({ ...body, websiteUsernameId: deposit.websiteUsernameId })).status, 200);
    const repeated = await register();
    assert.equal(repeated.status, 200);
    assert.equal((await repeated.json()).alreadyRegistered, true);
    const profile = await Profile.findOne({ clientId: "1", websiteUsernameId: deposit.websiteUsernameId });
    assert.equal(profile.customerName, "JAVIER ANTONIO BENITEZ ISLAS");
    assert.equal(profile.accounts.length, 0);
    const stored = await Deposit.findOne({ clientId: "1", transactionId: deposit.transactionId });
    const normalized = getRequestData(deposit, { websiteUsernameId: deposit.websiteUsernameId, customerName: profile.customerName });
    assert.equal(verifyRegisteredDeposit(stored, normalized), null);
    assert.equal(verifyRegisteredDeposit(stored, { ...normalized, amount: 200 }).code, "DEPOSIT_DATA_CONFLICT");
});

test("si Mongo no admite transacciones, KYC responde 503 sin guardar ni facturar", async () => {
    const original = mongoose.startSession;
    mongoose.startSession = async () => ({
        withTransaction: async () => { throw Object.assign(new Error("Transactions unsupported"), { code: 20 }); },
        endSession: async () => {}
    });
    const response = { locals: {}, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    try {
        await saveFiscalIdentity({ perfectFlowClientId: "1", perfectFlowCustomer: { websiteUsernameId: "no-transactions", customerName: "alias inicial" }, body, requestId: "test" }, response);
        assert.equal(response.statusCode, 503);
        assert.equal(response.body.code, "TRANSACTIONS_REQUIRED");
        assert.equal(await Profile.countDocuments({ websiteUsernameId: "no-transactions" }), 0);
        assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: "no-transactions" }), 0);
    } finally { mongoose.startSession = original; }
});
