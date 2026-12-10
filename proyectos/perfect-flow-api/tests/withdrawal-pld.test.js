import { test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { recordPldBilling } from "../src/services/pldOperationalEvents.service.js";
import { getWithdrawalPldStatus, withdrawalPldThreshold } from "../src/services/withdrawalPld.service.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";

const owner = { clientId: "pld-test", websiteUsernameId: "player-1" };
const name = "ANA MARIA GARCIA LOPEZ";
const rfc = "GALA900515ABC";
const identitySession = { ...owner, sessionId: "71000000-0000-4000-8000-000000000001", providerId: "71000000-0000-4000-8000-000000000002" };

test("PLD real: el borrador abre con KYC y el expediente vigente se reutiliza", async () => {
    process.env.PLD_IDENTITY_ENABLED = "true";
    process.env.PLD_EVIDENCE_KEY = "a".repeat(64);
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = "f".repeat(64);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    const key = "fixture-pld-api-key";
    const headers = { "Content-Type": "application/json", "X-Client-Id": owner.clientId, "X-API-Key": key };
    const request = async (path, body) => {
        const response = await fetch(base + path, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, data: await response.json() };
    };
    const payload = { websiteUsernameId: owner.websiteUsernameId, customerName: name, withdrawalAmount: 100, currency: "MXN", webSiteKycStatus: "verified", gameIp: "198.51.100.20" };
    try {
        await seedMerchant(owner.clientId, key);
        let result = await request("/api/v1/withdrawals/session", payload);
        assert.equal(result.status, 403);
        assert.equal(result.data.code, "KYC_REQUIRED");
        assert.equal(await WithdrawalSession.countDocuments(owner), 0);
        const encodeIdentity = expiryYear => encryptJson({ legalName: name, expiryYear, address: "Calle de prueba 123" }, evidenceContext(identitySession, "identity"));
        await PldIdentitySession.create({ ...identitySession, status: "verified", customerName: name, evidenceStatus: "complete",
            identity: encodeIdentity(new Date().getUTCFullYear() + 1), idempotencyKey: "fixture", consent: "fixture-consent" });
        const fiscal = await FiscalRfcValidation.create({ ...owner, sessionId: identitySession.sessionId, kycReferenceId: identitySession.providerId,
            rfc, status: "verified" });
        await WithdrawalProfile.updateOne(owner, { $set: { customerName: name, webSiteKycStatus: "verified", kycProvider: "verificamex_v3", kycReferenceId: identitySession.providerId, phone: "+12025550123", email: "player@example.test", occupation: "INGENIERA", countryOfBirth: "MEXICO",
            fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15", rfc, satValidationId: String(fiscal._id) } } });
        await PldCase.create({ ...owner, identitySessionId: identitySession.sessionId });
        result = await request("/api/v1/withdrawals/session", payload);
        assert.equal(result.status, 201);
        assert.equal(result.data.canWithdraw, false);
        assert.deepEqual((await getWithdrawalPldStatus(owner.clientId, owner.websiteUsernameId)).pending, ["domicile", "profile", "declarations"]);
        await PldCase.updateOne(owner, { $set: { profile: encryptJson({ occupation: "INGENIERA", phone: "+12025550123", email: "player@example.test", countryOfBirth: "MEXICO", nationality: "MEXICANA", identitySessionId: identitySession.sessionId, domicileEvidence: "confirmed_ine", addressConfirmed: true, address: { source: "verified_ine", raw: "Calle de prueba 123", identitySessionId: identitySession.sessionId } }, evidenceContext({ ...owner, sessionId: "case" }, "profile")),
            declarations: encryptJson({ fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true, signatureReference: "fixture-ref", privacyNoticeVersion: "fixture-v1" }, evidenceContext({ ...owner, sessionId: "case" }, "declarations")) } });
        const status = await request("/api/v1/pld/status/" + owner.websiteUsernameId);
        assert.equal(status.data.data.withdrawalPld.ready, true);
        result = await request("/api/v1/withdrawals/session", payload);
        assert.equal(result.status, 201, JSON.stringify(result.data));
        const next = await request("/api/v1/withdrawals/session", payload);
        assert.equal(next.status, 201);
        assert.equal(await PldIdentitySession.countDocuments(owner), 1);
        // Un expediente que caduco no permite reutilizar sesiones previamente creadas.
        await PldIdentitySession.updateOne(identitySession, { $set: { identity: encodeIdentity(2000) } });
        assert.equal((await getWithdrawalPldStatus(owner.clientId, owner.websiteUsernameId)).ready, false);
        const pending = await request("/api/v1/withdrawals/session/" + next.data.sessionId);
        assert.equal(pending.status, 200);
        assert.equal(pending.data.canWithdraw, false);
        assert.equal((await request("/api/v1/withdrawals/session", payload)).status, 201);
        assert.equal((await getWithdrawalPldStatus("other-merchant", owner.websiteUsernameId)).ready, false);
        const bridge = "a".repeat(64);
        await BackofficeBridgeCredential.create({ clientId: owner.clientId, secretHash: createHash("sha256").update(bridge).digest("hex"), active: true });
        const backofficeHeaders = { "Content-Type": "application/json", "X-Backoffice-Secret": bridge, "X-Backoffice-Client-Id": owner.clientId };
        const backofficePath = base + "/internal/backoffice/risk/policy";
        const saved = await fetch(backofficePath, { method: "PUT", headers: backofficeHeaders, body: JSON.stringify({ clientId: owner.clientId,
            operator: "fixture-admin", version: 0, settings: { ...defaultRiskPolicy(), pldWithdrawalNumber: 4, pldAccumulatedAmount: 5000 } }) });
        assert.equal(saved.status, 200, JSON.stringify(await saved.clone().json()));
        const settings = (await saved.json()).data.settings;
        assert.equal(settings.pldWithdrawalNumber, 4);
        assert.equal(settings.pldAccumulatedAmount, 5000);
        const retrieved = await fetch(backofficePath + "?clientId=" + owner.clientId, { headers: backofficeHeaders });
        assert.equal(retrieved.status, 200);
        assert.equal((await retrieved.json()).data.settings.pldWithdrawalNumber, 4);
        // The settings are applied even if the score is disabled. The previous attempts did not pay or authorize.
        assert.equal((await request("/api/v1/withdrawals/session", payload)).status, 201);
        assert.equal((await request("/api/v1/withdrawals/session", { ...payload, withdrawalAmount: 5000 })).status, 201);
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 5000, currency: "MXN" }), true);
        // La politica se puede desactivar desde Backoffice, sin borrar evidencia ni omitir el KYC general.
        const disable = await fetch(backofficePath, { method: "PUT", headers: backofficeHeaders, body: JSON.stringify({ clientId: owner.clientId,
            operator: "fixture-admin", version: 1, settings: { ...settings, pldEnabled: false } }) });
        assert.equal(disable.status, 200);
        assert.equal((await getWithdrawalPldStatus(owner.clientId, owner.websiteUsernameId)).required, false);
        assert.equal((await request("/api/v1/withdrawals/session", { ...payload, withdrawalAmount: 5000 })).status, 201);
        const withoutKyc = await request("/api/v1/withdrawals/session", { ...payload, websiteUsernameId: "without-kyc" });
        assert.equal(withoutKyc.status, 403);
        assert.equal(withoutKyc.data.code, "KYC_REQUIRED");
        const identity = await request("/api/v1/kyc/session", { ...payload, biometricConsent: true, consentVersion: "pld-identity-2026-11-27" });
        // Falta Idempotency-Key en este helper: la API valida primero el contrato de identidad.
        assert.equal(identity.status, 400);
        const blockedIdentity = await fetch(base + "/api/v1/kyc/session", { method: "POST", headers: { ...headers, "Idempotency-Key": "fixture-disabled" },
            body: JSON.stringify({ ...payload, biometricConsent: true, consentVersion: "pld-identity-2026-11-27" }) });
        assert.equal(blockedIdentity.status, 403);
        assert.equal((await blockedIdentity.json()).code, "PLD_IDENTITY_DISABLED");
        const enable = await fetch(backofficePath, { method: "PUT", headers: backofficeHeaders, body: JSON.stringify({ clientId: owner.clientId,
            operator: "fixture-admin", version: 2, settings: { ...settings, pldEnabled: true, pldWithdrawalNumber: 1 } }) });
        assert.equal(enable.status, 200);
        assert.equal((await request("/api/v1/withdrawals/session", payload)).status, 201);
        assert.equal((await getWithdrawalPldStatus(owner.clientId, owner.websiteUsernameId)).ready, false);
        assert.equal(await PldCase.countDocuments(owner), 1);
        assert.equal(await PldIdentitySession.countDocuments(owner), 1);
        // El reporte se limita al comercio, presenta el consumo y nunca devuelve campos privados.
        await recordPldBilling(identitySession, "FINISHED");
        const reportPath = base + "/internal/backoffice/pld/identity-sessions";
        const report = await fetch(reportPath + "?clientId=" + owner.clientId + "&status=verified", { headers: backofficeHeaders });
        assert.equal(report.status, 200);
        const reportData = (await report.json()).data;
        assert.equal(reportData.total, 1);
        assert.equal(reportData.rows[0].billingStatus, "billable");
        assert.equal(reportData.rows[0].quantity, 1);
        assert.equal(reportData.rows[0].identity, undefined);
        assert.equal(reportData.rows[0].consent, undefined);
        assert.equal((await fetch(reportPath + "?clientId=other-merchant", { headers: backofficeHeaders })).status, 403);
        assert.equal((await fetch(reportPath + "?clientId=" + owner.clientId + "&status=unknown", { headers: backofficeHeaders })).status, 400);

    } finally { await new Promise(resolve => server.close(resolve)); memory.restore(); delete process.env.PLD_IDENTITY_ENABLED; delete process.env.PLD_EVIDENCE_KEY; delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET; }
});

test("configuracion PLD: numero, total acumulado, moneda y ambito del comercio", async () => {
    const memory = installMemoryDatabase([MerchantRiskPolicy, WithdrawalTransaction]);
    try {
        const settings = validateRiskPolicy({ ...defaultRiskPolicy(), pldWithdrawalNumber: 3, pldAccumulatedAmount: 500 });
        assert.throws(() => validateRiskPolicy({ ...settings, pldEnabled: "false" }), { code: "INVALID_PLD_POLICY" });
        assert.throws(() => validateRiskPolicy({ ...settings, pldWithdrawalNumber: 0 }), { code: "INVALID_PLD_POLICY" });
        assert.throws(() => validateRiskPolicy({ ...settings, pldAccumulatedAmount: 3.001 }), { code: "INVALID_PLD_POLICY" });
        await MerchantRiskPolicy.create({ clientId: owner.clientId, settings, version: 1, updatedBy: "fixture" });
        const create = (data) => WithdrawalTransaction.create({ ...owner, customerName: name, idempotencyKey: data.sessionId, requestHash: data.sessionId, expiresAt: new Date(), risk: { status: "disabled", action: "allow" }, ...data });
        await create({ sessionId: "paid", status: "paid", amountCents: 30000, currency: "MXN" });
        await create({ sessionId: "ignored", status: "canceled", amountCents: 990000, currency: "MXN" });
        await create({ sessionId: "other", clientId: "other-merchant", status: "paid", amountCents: 990000, currency: "MXN" });
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 199.99, currency: "MXN" }), false);
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 200, currency: "MXN" }), true);
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 1, currency: "USD" }), true);
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, {}), true);
        await create({ sessionId: "approved", status: "approved", amountCents: 1, currency: "MXN" });
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 1, currency: "MXN" }), true);
        assert.equal(await withdrawalPldThreshold(owner.clientId, owner.websiteUsernameId, { withdrawalAmount: 1, currency: "MXN", sessionId: "approved" }), false);
        assert.equal(await withdrawalPldThreshold("unconfigured", owner.websiteUsernameId, { withdrawalAmount: 1 }), true);
    } finally { memory.restore(); }
});

