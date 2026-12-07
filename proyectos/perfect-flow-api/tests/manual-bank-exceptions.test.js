import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import MerchantAction from "../src/models/MerchantAction.js";
import BankAccountControl from "../src/models/BankAccountControl.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { setVerificationDecision } from "../src/controllers/bankDecision.controller.js";
import { assessAccount } from "../src/services/accountEligibility.service.js";
import { evaluateStoredVerification, reevaluateWithdrawalNames } from "../src/services/withdrawalNameReevaluation.service.js";

let memory;
const clabe = "014180140430065410";
before(() => { memory = installMemoryDatabase(Object.values(mongoose.models)); });
after(() => memory.restore());
beforeEach(() => memory.clear());
async function fixture(overrides = {}) {
    const profile = await Profile.create({
        clientId: "manual-tenant", websiteUsernameId: "user", customerName: "JAVIER ANTONIO BENITEZ ISLAS",
        webSiteKycStatus: "verified", kycProvider: "verified-provider-fixture", kycReferenceId: "kyc-user",
        fiscalIdentity: { nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS",
            fechaNacimiento: "1987-08-27", rfc: "BEIJ870827PMA", suppliedRfc: "BEIJ870827PMA", rfcSource: "kyc_provider" }, accounts: []
    });
    const verification = await Verification.create({
        clientId: profile.clientId, websiteUsernameId: profile.websiteUsernameId,
        customerName: profile.customerName, expectedBeneficiaryName: profile.customerName,
        source: "manual", clabe, bankProvider: "verificamex", bankEvidenceConfirmed: true,
        status: "rejected", verifiedBeneficiaryName: "ROSA MARIA SOTO PEREZ", taxId: "SOPR900101ABC",
        trackingCode: "manual-bank-track", bankDataMatchesClabe: true,
        nameMatchStatus: "no_match", nameMatchReason: "conflicting_name_parts", ...overrides
    });
    return { profile, verification };
}
async function decide(verification, status = "verified", reason = "El comercio autoriza esta excepción documentada") {
    const res = { locals: {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await setVerificationDecision({ perfectFlowClientId: "manual-tenant", backofficeOperatorId: "operator-1",
        params: { verificationId: verification._id }, body: { status, authorizationReason: reason } }, res);
    return res;
}
test("el comercio autoriza nombre y RFC contradictorios, conserva evidencia y su decisión persiste", async () => {
    const { profile, verification } = await fixture();
    const response = await decide(verification);
    assert.equal(response.statusCode, 200, JSON.stringify(response.body));
    assert.equal(response.body.canWithdraw, true);
    const saved = await Verification.findById(verification._id);
    assert.equal(saved.nameMatchStatus, "no_match");
    assert.equal(saved.nameMatchReason, "conflicting_name_parts");
    assert.equal(saved.taxId, "SOPR900101ABC");
    assert.equal(saved.manuallyAuthorized, true);
    assert.equal(saved.authorizedBy, "operator-1");
    assert.equal(saved.decisionHistory.length, 1);
    assert.equal(await MerchantAction.countDocuments({ clientId: profile.clientId }), 1);
    const evaluated = evaluateStoredVerification(profile, saved);
    assert.equal(evaluated.eligible, true);
    assert.equal(evaluated.comparison.decision, "no_match");
    await reevaluateWithdrawalNames({ clientId: profile.clientId, websiteUsernameId: profile.websiteUsernameId });
    const refreshed = await Profile.findById(profile._id);
    const assessment = await assessAccount(refreshed, refreshed.accounts[0]);
    assert.equal(assessment.eligible, true);
    assert.equal(assessment.evidence.matchRfc, false);
    assert.equal(assessment.evidence.requiresIdentityConfirmation, false);
    assert.equal((await Verification.findById(saved._id)).status, "verified");
    await decide(saved, "rejected");
    const rejected = await Profile.findById(profile._id);
    assert.equal((await assessAccount(rejected, rejected.accounts[0])).eligible, false);
});
test("autorizar solo RFC contradictorio también es una decisión manual", async () => {
    const { verification } = await fixture({ verifiedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS" });
    const res = await decide(verification);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.canWithdraw, true);
    assert.equal((await Verification.findById(verification._id)).manuallyAuthorized, true);
});
test("no se infiere autorización de un match negativo ni de una marca sin operador", async () => {
    const { profile, verification } = await fixture();
    assert.equal(evaluateStoredVerification(profile, verification).eligible, false);
    verification.status = "verified";
    verification.manuallyAuthorized = true;
    verification.decisionSource = "backoffice";
    verification.authorizationReason = "Autorización sin operador registrado";
    assert.equal(evaluateStoredVerification(profile, verification).eligible, false);
});
test("el motivo, la evidencia bancaria y los bloqueos explícitos siguen siendo necesarios", async () => {
    const { profile, verification } = await fixture({ bankDataMatchesClabe: false });
    assert.equal((await decide(verification)).statusCode, 422);
    verification.bankDataMatchesClabe = true;
    await verification.save();
    assert.equal((await decide(verification, "verified", "corto")).statusCode, 400);
    await decide(verification);
    await BankAccountControl.create({ _id: "manual-block", clientId: profile.clientId, clabe, blocked: true });
    const saved = await Profile.findById(profile._id);
    assert.equal((await assessAccount(saved, saved.accounts[0])).eligible, false);
});

test("no marca una aprobación manual si falta la evidencia bancaria que exige el retiro", async () => {
    for (const evidence of [
        { bankEvidenceConfirmed: false },
        { bankEvidenceConfirmed: null },
        { bankProvider: "sin_proveedor" }
    ]) {
        memory.clear();
        const { profile, verification } = await fixture(evidence);
        const result = await decide(verification);
        assert.equal(result.statusCode, 422, JSON.stringify(result.body));
        assert.equal(result.body.code, "INSUFFICIENT_BANK_EVIDENCE");
        assert.equal((await Verification.findById(verification._id)).status, "rejected");
        assert.equal((await Profile.findById(profile._id)).accounts.length, 0);
        assert.equal(await MerchantAction.countDocuments({ clientId: profile.clientId }), 0);
    }
});
