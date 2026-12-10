import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import { hasRfcConfirmation, pendingPldSelectionMatches } from "../src/controllers/withdrawalPortal.controller.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import BillingEvent from "../src/models/BillingEvent.js";
import AccountVerification from "../src/models/AccountVerification.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

const owner = { clientId: "single-withdrawal-portal", websiteUsernameId: "test-player" };
const name = "ANA MARIA GARCIA LOPEZ";
const clabe = "721180100045293748";
const rfc = "GALA900515ABC";

test("PLD: identificación y expediente antes de confirmar RFC, mismo borrador hasta autorizar y controles finales", async () => {
    const settings = {
        PLD_IDENTITY_ENABLED: "true", PLD_EVIDENCE_KEY: "a".repeat(64),
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: "f".repeat(64), NODE_ENV: "test",
        PERFECT_FLOW_ENABLE_POLLING: "false",
    };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    const oldPublicUrl = process.env.PERFECT_FLOW_PUBLIC_URL;
    Object.assign(process.env, settings);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    const apiKey = "single-withdrawal-api-test";
    const request = async (url, body, key) => {
        const headers = { "Content-Type": "application/json", "X-Client-Id": owner.clientId, "X-API-Key": apiKey, ...(key ? { "Idempotency-Key": key } : {}) };
        const response = await fetch(base + url, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(withProfileContactFixture(url, body)) } : {}) });
        return { status: response.status, data: await response.json() };
    };
    const payload = { websiteUsernameId: owner.websiteUsernameId, customerName: name, withdrawalAmount: 100, currency: "MXN" };
    const countManagement = () => BillingEvent.countDocuments({ ...owner, eventType: "withdrawal_management" });
    try {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        assert.equal((await request("/api/v1/withdrawals/session", payload)).data.code, "KYC_REQUIRED");
        const kyc = await request("/api/v1/rfc/profile", {
            ...payload, phone: "+12025550123", email: "player@example.test", nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ",
            fechaNacimiento: "1990-05-15", webSiteKycStatus: "verified",
            kycProvider: "verified-provider-fixture", kycReferenceId: "fixture-kyc"
        });
        assert.equal(kyc.status, 200, JSON.stringify(kyc.data));
        const bank = { ...payload, beneficiaryName: name, transactionId: "test-bank-deposit",
            paymentProcessor: "configured-processor", amount: 1000, clabe, confirmedData: true };
        assert.equal((await request("/api/v1/deposits", bank)).status, 201);
        const account = await request("/api/v1/accounts/verified", bank);
        assert.equal(account.status, 201, JSON.stringify(account.data));

        const started = await request("/api/v1/withdrawals/session", payload, "withdrawal-one");
        assert.equal(started.status, 201, JSON.stringify(started.data));
        const { sessionId } = started.data;
        const portalKey = started.data.portalKey || sessionId;
        const portal = "/withdrawal-api/" + portalKey;
        assert.equal(started.data.canWithdraw, false);
        assert.equal((await request("/api/v1/withdrawals/session", payload, "withdrawal-one")).data.sessionId, sessionId);
        assert.equal((await request(portal + "/state")).data.scenario, "select_account");
        assert.equal((await request("/api/v1/withdrawals/session/" + sessionId)).status, 200);
        assert.equal(await WithdrawalSession.countDocuments(owner), 1);
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 0);
        assert.equal(await countManagement(), 0);

        const wrong = await request(portal + "/select-account", { clabe: "002010000000000001" });
        assert.equal(wrong.status, 422);
        // No se permite confirmar RFC antes de verificar identidad PLD.
        const earlyConfirm = await request(portal + "/confirm-identity", { clabe, rfc, confirmed: true });
        assert.equal(earlyConfirm.status, 409, JSON.stringify(earlyConfirm.data));
        assert.equal(earlyConfirm.data.code, "IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC");
        const pending = await request(portal + "/select-account", { clabe });
        assert.equal(pending.status, 403, JSON.stringify(pending.data));
        assert.equal(pending.data.scenario, "pld_required");
        assert.equal(pending.data.clabe, clabe);
        assert.equal(pending.data.customerName, name);
        assert.equal(pending.data.canWithdraw, false);
        assert.deepEqual(pending.data.data.pending, ["identity", "profile", "declarations"]);
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 0);
        assert.equal(await countManagement(), 0);
        const saved = await WithdrawalSession.findOne({ sessionId });
        assert.equal(saved.pendingPldAccount.clabe, clabe);
        assert.ok(saved.pendingPldAccount.verificationId);
        const requestedAt = saved.pendingPldAccount.requestedAt;
        const attemptId = randomUUID();
        await WithdrawalSession.updateOne({ sessionId }, { $set: { "pendingPldAccount.identitySessionId": attemptId } });

        const resumed = await request(portal + "/state");
        assert.equal(resumed.status, 200);
        assert.equal(resumed.data.scenario, "pld_required");
        assert.equal(resumed.data.data.ready, false);
        assert.equal((await request(portal + "/select-account", { clabe })).status, 403);
        const repeated = await WithdrawalSession.findOne({ sessionId });
        assert.equal(repeated.pendingPldAccount.identitySessionId, attemptId);
        assert.deepEqual(repeated.pendingPldAccount.requestedAt, requestedAt);

        // Una cuenta/evidencia que cambia no reanuda la etapa de PLD con la seleccion anterior.
        await WithdrawalSession.updateOne({ sessionId }, { $set: { "pendingPldAccount.verificationId": "fixture-stale" } });
        const stale = await request(portal + "/state");
        assert.equal(stale.data.scenario, "select_account");
        assert.equal((await WithdrawalSession.findOne({ sessionId })).pendingPldAccount, null);
        assert.equal((await request(portal + "/select-account", { clabe })).data.scenario, "pld_required");
        await WithdrawalSession.updateOne({ sessionId }, { $set: { "pendingPldAccount.identitySessionId": attemptId } });

        // El expediente se actualiza dentro del mismo flujo, con referencia legal y fiscal coincidentes.
        const identity = { ...owner, sessionId: attemptId, providerId: randomUUID() };
        const encrypted = encryptJson({ legalName: name, expiryYear: new Date().getUTCFullYear() + 1, address: "CALLE DE PRUEBA 123", curp: "GALA900515MDFRPN09" }, evidenceContext(identity, "identity"));
        await PldIdentitySession.create({ ...identity, status: "verified", customerName: name, identity: encrypted, evidenceStatus: "complete",
            idempotencyKey: "fixture-identity-completed", consent: "fixture-consent" });
        await WithdrawalProfile.updateOne(owner, { $set: {
            webSiteKycStatus: "verified", kycProvider: "verificamex_v3", kycReferenceId: identity.providerId
        } });
        const scope = { ...owner, sessionId: "case" };
        await PldCase.create({ ...owner, identitySessionId: attemptId,
            
            declarations: encryptJson({ fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true, signatureReference: "fixture-ref", privacyNoticeVersion: "fixture-v1" }, evidenceContext(scope, "declarations")) });
        const domicile = await request(portal + "/pld/domicile", { matchesIne: true });
        assert.equal(domicile.status, 200, JSON.stringify(domicile.data));
        const profileSaved = await request(portal + "/pld/profile", { occupation: "ingeniera" });
        assert.equal(profileSaved.status, 200, JSON.stringify(profileSaved.data));
        const ready = await request(portal + "/state");
        assert.equal(ready.status, 200, JSON.stringify(ready.data));
        assert.equal(ready.data.scenario, "pld_required");
        assert.equal(ready.data.data.ready, true);
        assert.equal(ready.data.canWithdraw, false);
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 0);
        assert.equal(await countManagement(), 0);

        // Tras completar identidad y expediente PLD, ahora corresponde confirmar el RFC calculado vigente.
        const confirmation = await request(portal + "/select-account", { clabe });
        assert.equal(confirmation.status, 428, JSON.stringify(confirmation.data));
        assert.equal(confirmation.data.code, "KYC_IDENTITY_CONFIRMATION_REQUIRED");
        const confirm = await request(portal + "/confirm-identity", { clabe, rfc: confirmation.data.rfc, confirmed: true });
        assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
        const approved = await request(portal + "/select-account", { clabe });
        assert.equal(approved.status, 200, JSON.stringify(approved.data));
        assert.equal(approved.data.scenario, "approved");
        assert.equal(approved.data.account.clabe, clabe);
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 1);
        assert.equal(await countManagement(), 1);
        assert.equal((await WithdrawalSession.findOne({ sessionId })).pendingPldAccount, null);
        assert.equal((await request(portal + "/select-account", { clabe })).status, 200);
        assert.equal(await countManagement(), 1);
        assert.equal(await FiscalRfcValidation.countDocuments(owner), 0);
        const second = await request("/api/v1/withdrawals/session", payload, "withdrawal-two");
        assert.equal(second.status, 201);
        const secondPortal = "/withdrawal-api/" + (second.data.portalKey || second.data.sessionId);
        const secondApproved = await request(secondPortal + "/select-account", { clabe });
        assert.equal(secondApproved.status, 200, JSON.stringify(secondApproved.data));
        assert.equal(secondApproved.data.scenario, "approved");
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 2);
        assert.equal(await FiscalRfcValidation.countDocuments(owner), 0);
        assert.equal(await countManagement(), 1);
        await PldIdentitySession.updateOne(identity, { $set: { identity: encryptJson({ legalName: name, expiryYear: 2000 }, evidenceContext(identity, "identity")) } });
        assert.equal((await request("/api/v1/withdrawals/session/" + sessionId)).status, 403);
        assert.equal((await request(portal + "/state")).status, 403);
        assert.equal((await request(portal + "/select-account", { clabe })).status, 403);
        assert.equal(await countManagement(), 1);
        assert.equal((await request("/api/v1/withdrawals/session", payload, "withdrawal-one")).status, 403);

        // Las reglas del comercio siguen vigentes al iniciar otro borrador y al seleccionar la cuenta.
        await MerchantRiskPolicy.create({ clientId: owner.clientId, settings: { ...defaultRiskPolicy(), pldEnabled: false }, version: 1, updatedBy: "fixture" });
        const disabled = await request("/api/v1/withdrawals/session", payload, "withdrawal-disabled");
        assert.equal(disabled.status, 201);
        const disabledPortal = "/withdrawal-api/" + (disabled.data.portalKey || disabled.data.sessionId);
        assert.equal((await request(disabledPortal + "/select-account", { clabe })).status, 200);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        if (oldPublicUrl === undefined) delete process.env.PERFECT_FLOW_PUBLIC_URL; else process.env.PERFECT_FLOW_PUBLIC_URL = oldPublicUrl;
    }
});

test("La confirmacion fiscal no vence a los 5 minutos dentro del PLD de la misma cuenta, pero no se reutiliza fuera de esa evidencia", () => {
    const profile = { webSiteKycStatus: "verified", kycReferenceId: "fixture-kyc",
        fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ",
            fechaNacimiento: "1990-05-15", rfc } };
    const verificationId = "fixture-verification";
    const evidence = { verificationId, requiresIdentityConfirmation: true };
    const hash = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
    const identityFingerprint = hash([name, profile.fiscalIdentity.fechaNacimiento]);
    const confirmationFingerprint = hash([identityFingerprint, clabe, verificationId, rfc]);
    const now = Date.now();
    const session = {
        expiresAt: new Date(now + 8 * 60_000),
        identityConfirmation: { clabe, verificationId, verifiedAt: new Date(now - 7 * 60_000), fingerprint: confirmationFingerprint },
        pendingPldAccount: { clabe, verificationId, requestedAt: new Date(now - 6 * 60_000), identityFingerprint, confirmationFingerprint }
    };
    assert.equal(pendingPldSelectionMatches(session, profile, { eligible: true, evidence }), true);
    assert.equal(hasRfcConfirmation(session, profile, evidence, clabe), true);
    assert.equal(hasRfcConfirmation({ ...session, expiresAt: new Date(now - 1) }, profile, evidence, clabe), false);
    assert.equal(hasRfcConfirmation({ ...session, pendingPldAccount: null }, profile, evidence, clabe), false);
    assert.equal(hasRfcConfirmation(session, profile, { ...evidence, verificationId: "other" }, clabe), false);
    assert.equal(hasRfcConfirmation(session, { ...profile, fiscalIdentity: { ...profile.fiscalIdentity, rfc: "GALA900515DEF" } }, evidence, clabe), false);
    assert.equal(hasRfcConfirmation(session, { ...profile, fiscalIdentity: { ...profile.fiscalIdentity, nombres: "OTRA" } }, evidence, clabe), false);
    assert.equal(hasRfcConfirmation({ ...session, pendingPldAccount: { ...session.pendingPldAccount, requestedAt: new Date(now - 60_000) } }, profile, evidence, clabe), false);
});
