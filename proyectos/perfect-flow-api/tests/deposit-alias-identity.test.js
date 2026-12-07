import { withProfileContactFixture } from "./helpers/profileFixtures.js";
/** Contratos HTTP locales: el alias del comercio no reemplaza ni invalida la identidad KYC. */
import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import app from "../src/app.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Deposit from "../src/models/DepositTransaction.js";
import Verification from "../src/models/AccountVerification.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import Billing from "../src/models/BillingEvent.js";
import { compareNames } from "../src/utils/nameComparison.js";
import { getRequestData, verifyRegisteredDeposit, saveVerifiedAccount } from "../src/services/depositVerification.service.js";

const clientId = "alias-tests";
const alias = "superjugadorenlinea1";
const legalName = "JAVIER ANTONIO BENITEZ ISLAS";
const rfc = "BEIJ870827ABC";
const deposit = {
    websiteUsernameId: "demo-1001", customerName: alias,
    transactionId: "deposito-demo-alias", paymentProcessor: "configured-processor",
    amount: 50000, currency: "MXN", beneficiaryName: legalName,
    clabe: "722969010877618364", email: null, rfc: null, confirmedData: true
};
const kyc = {
    websiteUsernameId: deposit.websiteUsernameId, customerName: alias,
    nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS",
    fechaNacimiento: "1987-08-27", rfc, webSiteKycStatus: "verified",
    kycProvider: "verified-provider-fixture", kycReferenceId: "provider-reference-alias"
};
let memory, server, base;
before(async () => {
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => {
    memory.clear();
    await seedMerchant(clientId, "alias-test-key");
    await authorizeProcessor(clientId, "configured-processor");
});
after(async () => {
    await new Promise(resolve => server.close(resolve));
    memory.restore();
});

async function request(path, body) {
    const response = await fetch(base + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": clientId, "X-API-Key": "alias-test-key" },
        body: JSON.stringify(withProfileContactFixture(path, body))
    });
    return { status: response.status, body: await response.json() };
}

test("KYC aprobado y depósito certero conservan el alias y autorizan al titular legal", async () => {
    assert.equal(compareNames(alias, alias).reason, "unexpected_numbers");
    assert.equal((await request("/api/v1/rfc/profile", kyc)).status, 200);
    assert.equal((await request("/api/v1/deposits", deposit)).status, 201);
    const result = await request("/api/v1/accounts/verified", deposit);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.status, "verified");
    assert.equal(result.body.nameMatchScore, 100);
    assert.equal(result.body.canWithdraw, true);
    assert.equal((await Profile.findOne({ clientId })).customerName, legalName);
    assert.equal((await Deposit.findOne({ clientId })).customerName, alias);
    assert.equal((await Verification.findOne({ clientId })).expectedBeneficiaryName, legalName);
    assert.equal((await request("/api/v1/deposits", deposit)).status, 200);
    assert.equal((await request("/api/v1/accounts/verified", deposit)).status, 200);
    assert.equal(await Deposit.countDocuments({ clientId }), 1);
    assert.equal(await Verification.countDocuments({ clientId }), 1);
    assert.equal(await Billing.countDocuments({ clientId, eventType: "bank_account_verification" }), 0);
});

test("el alias idéntico permite conservar el depósito pendiente de KYC y evaluarlo después", async () => {
    assert.equal((await request("/api/v1/deposits", deposit)).status, 201);
    const pending = await request("/api/v1/accounts/verified", deposit);
    assert.equal(pending.status, 202, JSON.stringify(pending.body));
    assert.equal(pending.body.status, "pending_kyc");
    assert.equal(pending.body.canWithdraw, false);
    assert.equal(await Verification.countDocuments({ clientId }), 0);
    assert.equal((await request("/api/v1/rfc/profile", kyc)).status, 200);
    const result = await request("/api/v1/accounts/verified", deposit);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.canWithdraw, true);
});

test("ISAS / ISLAS: una evaluación de revisión se registra sin rechazar ni autorizar y conserva su referencia", async () => {
    const captured = { ...kyc, apellidoMaterno: "ISAS", rfc: null };
    assert.equal((await request("/api/v1/rfc/profile", captured)).status, 200);
    assert.equal((await request("/api/v1/deposits", deposit)).status, 201);
    const first = await request("/api/v1/accounts/verified", deposit);
    assert.equal(first.status, 202, JSON.stringify(first.body));
    assert.equal(first.body.success, true);
    assert.equal(first.body.code, "ACCOUNT_IDENTITY_REVIEW");
    assert.equal(first.body.status, "review");
    assert.equal(first.body.nameMatchStatus, "review");
    assert.equal(first.body.nameMatchReason, "possible_spelling_difference");
    assert.equal(first.body.canWithdraw, false);
    assert.equal(first.body.billable, false);
    assert.match(first.body.message, /revisi[oó]n/i);
    const replay = await request("/api/v1/accounts/verified", deposit);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.success, true);
    assert.equal(replay.body.code, "ACCOUNT_IDENTITY_REVIEW");
    assert.equal(replay.body.status, "review");
    assert.equal(replay.body.alreadyVerified, false);
    assert.equal(replay.body.alreadyEvaluated, true);
    assert.equal(replay.body.canWithdraw, false);
    assert.equal(replay.body.billable, false);
    assert.equal(replay.body.accountVerificationId, first.body.accountVerificationId);
    assert.equal((await Verification.findOne({ clientId })).status, "review");
    const profile = await Profile.findOne({ clientId });
    assert.equal(profile.fiscalIdentity.apellidoMaterno, "ISAS");
    assert.equal(profile.accounts.length, 0);
    assert.equal(await Verification.countDocuments({ clientId }), 1);
    assert.equal(await Deposit.countDocuments({ clientId }), 1);
    assert.equal(await Billing.countDocuments({ clientId, eventType: "bank_account_verification" }), 0);
});

test("Una errata con RFC externo contradictorio conserva el rechazo real", async () => {
    assert.equal((await request("/api/v1/rfc/profile", { ...kyc, apellidoMaterno: "ISAS" })).status, 200);
    const body = { ...deposit, rfc: "BEIJ870827XYZ" };
    assert.equal((await request("/api/v1/deposits", body)).status, 201);
    const result = await request("/api/v1/accounts/verified", body);
    assert.equal(result.status, 422, JSON.stringify(result.body));
    assert.equal(result.body.status, "rejected");
    assert.equal(result.body.canWithdraw, false);
    assert.equal(result.body.billable, false);
    assert.equal((await Profile.findOne({ clientId })).accounts.length, 0);
});

test("repetir el alias no permite cambiar usuario, referencia, monto o evidencia del depósito", async () => {
    await request("/api/v1/deposits", deposit);
    const stored = await Deposit.findOne({ clientId });
    const input = getRequestData(deposit, { websiteUsernameId: deposit.websiteUsernameId, customerName: legalName });
    assert.equal(verifyRegisteredDeposit(stored, input), null);
    for (const change of [
        { customerName: "superjugadorenlinea2" }, { websiteUsernameId: "otro-cliente" },
        { transactionId: "otra-referencia" }, { paymentProcessor: "otro-procesador" },
        { amount: 60000 }, { currency: "USD" }, { clabe: "014180140430065410" },
        { beneficiaryName: "ROSA MARIA SOTO PEREZ" }, { rfc: "SOPR900101ABC" },
        { email: "otro@example.test" }, { confirmedData: false }
    ]) {
        assert.equal(verifyRegisteredDeposit(stored, { ...input, ...change }).code, "DEPOSIT_DATA_CONFLICT", JSON.stringify(change));
    }
});

for (const conflicting of [
    { beneficiaryName: "ROSA MARIA SOTO PEREZ" },
    { rfc: "SOPR900101ABC" }
]) {
    test("el mismo alias conserva el rechazo de una contradicción real: " + Object.keys(conflicting)[0], async () => {
        await request("/api/v1/rfc/profile", kyc);
        const body = { ...deposit, ...conflicting };
        assert.equal((await request("/api/v1/deposits", body)).status, 201);
        const result = await request("/api/v1/accounts/verified", body);
        assert.equal(result.status, 422, JSON.stringify(result.body));
        assert.equal(result.body.status, "rejected");
        assert.equal(result.body.canWithdraw, false);
        assert.equal((await Profile.findOne({ clientId })).customerName, legalName);
        assert.equal((await Profile.findOne({ clientId })).accounts.length, 0);
    });
}

for (const source of ["manual", "external_validation"]) {
    test("VALIDATE con alias reutiliza la cuenta ya confirmada desde " + source, async () => {
        await request("/api/v1/rfc/profile", kyc);
        const profile = await Profile.findOne({ clientId });
        const verification = await Verification.create({
            clientId, websiteUsernameId: deposit.websiteUsernameId,
            transactionId: "verificacion-previa", source, clabe: deposit.clabe,
            expectedBeneficiaryName: legalName, reportedBeneficiaryName: legalName,
            verifiedBeneficiaryName: legalName, taxId: rfc, status: "verified",
            bankProvider: "verificamex", bankEvidenceConfirmed: true, bankDataMatchesClabe: true,
            trackingCode: "rastreo-previo", nameMatch: true, nameMatchStatus: "match", nameMatchScore: 100
        });
        saveVerifiedAccount(profile, {
            clabe: deposit.clabe, beneficiaryName: legalName, taxId: rfc,
            accountVerificationId: String(verification._id), source,
            verificationMethod: source, trackingCode: verification.trackingCode
        });
        await profile.save();
        await BankSession.create({
            clientId, websiteUsernameId: deposit.websiteUsernameId, customerName: legalName,
            sessionId: "sesion-bancaria-previa", trackingCode: verification.trackingCode,
            clabe: deposit.clabe, status: "verified", expiresAt: new Date(Date.now() + 60000)
        });
        const body = { ...deposit, confirmedData: false };
        assert.equal((await request("/api/v1/deposits", body)).status, 201);
        const result = await request("/api/v1/accounts/validation", body);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.status, "verified");
        assert.equal(result.body.reused, true);
        assert.equal(result.body.canWithdraw, true);
        assert.equal(result.body.accountVerificationId, String(verification._id));
        assert.equal(await Verification.countDocuments({ clientId }), 1);
        assert.equal(await Billing.countDocuments({ clientId, eventType: "bank_account_verification" }), 0);
    });
}
