import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";


import { decryptJson } from "../src/services/pldEvidence.service.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import AccountVerification from "../src/models/AccountVerification.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import PldDocument from "../src/models/PldDocument.js";
import PldCase from "../src/models/PldCase.js";
import PldAudit from "../src/models/PldAudit.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { consentVersion } from "../src/services/pldIdentity.service.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { declarationFingerprint } from "../src/services/pldDeclarations.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

test("El portal PLD fija titular y cuenta, exige etapa vigente y sólo consulta la identidad vinculada", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true", PLD_EVIDENCE_KEY: "ab".repeat(32),
        AWS_LIVENESS_CAPTURE_ENABLED: "false",
        VERIFICAMEX_API_KEY: "fixture-provider-token", VERIFICAMEX_WEBHOOK_URL: "",
        PERFECT_FLOW_INFRASTRUCTURE_SECRET: "fixture-infrastructure".repeat(3)
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const realFetch = globalThis.fetch;
    let providerCreates = 0;
    let fiscalQueries = 0;
    globalThis.fetch = async (url, options = {}) => {
        const endpoint = new URL(url);
        if (endpoint.origin === base) return realFetch(url, options);
        assert.equal(endpoint.origin, "https://api.verificamex.com");
                if (endpoint.pathname.startsWith("/identity/v1/miscellaneous/sat/rfc-data/")) {
            fiscalQueries++;
            if (fiscalQueries === 1) return Response.json({ message: "fixture provider temporary failure" }, { status: 500 });
            assert.equal(options.method, "GET");
            return Response.json({ rfc: { valor: decodeURIComponent(endpoint.pathname.split("/").pop()), es_valido: true, razon_social: "ANA MARIA GARCIA LOPEZ" } });
        }
        assert.equal(endpoint.pathname, "/identity/v3/identity/sessions");
        assert.equal(options.method, "POST");
        providerCreates++;
        const providerId = "71000000-0000-4000-8000-000000000030";
        return Response.json({ uuid: providerId, status: "OPEN", verification_url:
            "https://validacionidentidad.com/verify/abcdef12-3456-7890-abcd-ef1234567890?t=fixture" }, { status: 201 });
    };
    const request = async (portalKey, action, body, idempotencyKey) => {
        const result = await realFetch(base + "/withdrawal-api/" + portalKey + "/pld/" + action, {
            method: body === undefined ? "GET" : "POST",
            headers: { "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        return { status: result.status, body: await result.json() };
    };
    const owner = { clientId: "merchant-portal", websiteUsernameId: "fixture-player" };
    const names = { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" };
    const customerName = "ANA MARIA GARCIA LOPEZ";
    const rfc = generarRfc(names).rfc;
    const clabe = "721180100045293748";
    try {
        const verification = await AccountVerification.create({ ...owner, source: "external_validation", clabe,
            expectedBeneficiaryName: customerName, reportedBeneficiaryName: customerName, verifiedBeneficiaryName: customerName,
            status: "verified", bankProvider: "verificamex", bankEvidenceConfirmed: true, bankDataMatchesClabe: true,
            trackingCode: "fixture-bank", taxId: rfc });
        await WithdrawalProfile.create({ ...owner, customerName, phone: "+525512345678", email: "fixture@example.test", webSiteKycStatus: "verified", kycProvider: "fixture",
            kycReferenceId: "fixture-kyc", fiscalIdentity: { ...names, rfc, rfcSource: "kyc_provider", suppliedRfc: rfc, status: "confirmed" },
            accounts: [{ clabe, beneficiaryName: customerName, taxId: rfc, verificationStatus: "verified", canWithdraw: true,
                accountVerificationId: String(verification._id) }] });
        const pending = {
            clabe, verificationId: String(verification._id), requestedAt: new Date(),
            identityFingerprint: createHash("sha256").update(JSON.stringify([customerName, names.fechaNacimiento])).digest("hex")
        };
        const makePortal = (fields = {}) => WithdrawalSession.create({
            ...owner, customerName, sessionId: randomUUID(), portalKey: randomUUID(), expiresAt: new Date(Date.now() + 600000),
            status: "pending", pendingPldAccount: pending, withdrawalAmount: 100, currency: "MXN", ...fields
        });
        const portal = await makePortal();
        const another = await makePortal();
        const missingStage = await makePortal({ pendingPldAccount: null });
        const expired = await makePortal({ expiresAt: new Date(Date.now() - 1000) });
        const closed = await makePortal({ portalClosedAt: new Date() });
        const changed = await makePortal({ pendingPldAccount: { ...pending, verificationId: randomUUID() } });
        const approved = await makePortal({ status: "approved" });
        assert.equal((await request(randomUUID(), "consent")).status, 404);
        assert.equal((await request(portal.sessionId, "consent")).status, 404);
        assert.equal((await request(missingStage.portalKey, "consent")).status, 409);
        assert.equal((await request(expired.portalKey, "consent")).status, 410);
        assert.equal((await request(closed.portalKey, "consent")).status, 410);
        assert.equal((await request(changed.portalKey, "consent")).status, 409);
        assert.equal((await request(approved.portalKey, "consent")).status, 409);
        const consent = await request(portal.portalKey, "consent");
        assert.equal(consent.status, 200, JSON.stringify(consent.body));
        assert.equal(consent.body.data.version, consentVersion);
        assert.equal((await request(portal.portalKey, "profile", {})).status, 409);
        assert.equal((await request(portal.portalKey, "documents", {})).status, 404);
        assert.equal((await request(portal.portalKey, "expedient?websiteUsernameId=otro")).status, 400);
        const body = { biometricConsent: true, consentVersion };
        assert.equal((await request(portal.portalKey, "session", { ...body, clientId: "other-merchant", customerName: "OTRO" }, "fixture-intent")).status, 400);
        assert.equal(providerCreates, 0);
        const started = await request(portal.portalKey, "session", body, "fixture-intent");
        assert.equal(started.status, 201, JSON.stringify(started.body));
        assert.equal(providerCreates, 1);
        const id = started.body.data.sessionId;
        const stored = await PldIdentitySession.findOne({ sessionId: id }).lean();
        assert.equal(stored.clientId, owner.clientId);
        assert.equal(stored.websiteUsernameId, owner.websiteUsernameId);
        assert.equal(stored.customerName, customerName);
        const linked = await WithdrawalSession.findOne({ _id: portal._id }).lean();
        assert.equal(linked.pendingPldAccount.identitySessionId, id);
        assert.equal((await request(portal.portalKey, "session/" + randomUUID())).status, 404);
        assert.equal((await request(another.portalKey, "session/" + id)).status, 404);
        assert.equal((await request(portal.portalKey, "session/" + id)).status, 200);
        // Las credenciales AWS nunca se entregan para otro retiro ni se activan por solicitud del navegador.
        assert.equal((await request(another.portalKey, "session/" + id + "/aws-credentials", {})).status, 404);
        assert.equal((await request(portal.portalKey, "session/" + id + "/aws-credentials", { awsSessionId: "fixture" })).status, 400);
        await PldIdentitySession.updateOne({ _id: stored._id }, { $set: {
            providerMode: "aws_verificamex_hybrid", awsWithdrawalSessionId: portal.sessionId,
            awsPreparationExpiresAt: new Date(Date.now() + 60000), awsLivenessRegion: "us-east-1"
        } });
        const guardedCapture = await request(portal.portalKey, "session/" + id + "/aws-credentials", {});
        assert.equal(guardedCapture.status, 503);
        assert.equal(guardedCapture.body.code, "AWS_LIVENESS_CAPTURE_UNAVAILABLE");
        assert.equal(guardedCapture.body.data, null);
        assert.equal((await request(portal.portalKey, "session/" + id + "/aws-complete",
            { frontImage: {}, backImage: {}, awsSessionId: "fixture" })).status, 400);
        // El parser ampliado únicamente se aplica a esta ruta autenticada, no al resto de la API.
        const image = { mimeType: "image/jpeg", base64: "A".repeat(130000) };
        const guardedComplete = await request(portal.portalKey, "session/" + id + "/aws-complete",
            { frontImage: image, backImage: image });
        assert.equal(guardedComplete.status, 503);
        assert.equal(guardedComplete.body.code, "AWS_LIVENESS_CAPTURE_UNAVAILABLE");
        await PldIdentitySession.updateOne({ _id: stored._id }, { $set: { providerMode: "verificamex_v3" },
            $unset: { awsWithdrawalSessionId: 1, awsPreparationExpiresAt: 1, awsLivenessRegion: 1 } });
        const replay = await request(portal.portalKey, "session", body, "fixture-intent");
        assert.equal(replay.status, 200);
        assert.equal(replay.body.data.sessionId, id);
        assert.equal(providerCreates, 1);
        assert.equal(await PldAudit.countDocuments({
            ...owner, sessionId: id, withdrawalSessionId: portal.sessionId, action: "withdrawal_identity_linked"
        }), 1);
        const summary = await request(portal.portalKey, "expedient");
        assert.equal(summary.status, 200);
        assert.equal(summary.body.data.customerName, customerName);
        assert.equal(summary.body.data.identitySession.sessionId, id);
        assert.equal(summary.body.data.withdrawalPld.pending.includes("identity"), true);
        const other = await request(another.portalKey, "expedient");
        assert.equal(other.status, 200);
        assert.equal(other.body.data.identitySession, null);
        assert.equal(other.body.data.identity?.verificationUrl, undefined);
        await PldDocument.create({ ...owner, sessionId: "documents", documentId: "c".repeat(64), category: "address_proof",
            status: "pending_review", reference: { providerFileId: "d".repeat(64), type: "address_proof", mimeType: "application/pdf",
                size: 10, digest: "e".repeat(64), storageId: "f".repeat(64) } });
        const documents = (await request(portal.portalKey, "expedient")).body.data.documents;
        assert.deepEqual(documents, [{ type: "address_proof", status: "pending_review" }]);
        // Simula únicamente el resultado ya persistido por el proveedor. Los formularios
        // posteriores no vuelven a consultar ni crean una captura diferente.
        const identity = { ...names, legalName: customerName, expiryYear: 2099, curp: "GALA900515MDFRPN09", address: "Calle de prueba 123" };
        await PldIdentitySession.updateOne({ _id: stored._id }, { $set: {
            status: "verified", identity: encryptJson(identity, evidenceContext(stored, "identity")), evidenceStatus: "complete"
        }, $unset: { activeKey: 1 } });
        await PldCase.updateOne(owner, { $set: { identitySessionId: id } });
        await WithdrawalProfile.updateOne(owner, { $set: { kycReferenceId: stored.providerId } });
        const verified = await request(portal.portalKey, "session/" + id);
        assert.equal(verified.status, 200);
        assert.equal(verified.body.data.verified, true);
        assert.equal(verified.body.data.verificationUrl, undefined);
        assert.equal((await request(portal.portalKey, "session", body, "fixture-late")).status, 409);
        const addressStep = await request(portal.portalKey, "expedient");
        assert.equal(addressStep.body.data.domicile.ineAddress, "CALLE DE PRUEBA 123");
        assert.ok(addressStep.body.data.withdrawalPld.pending.includes("domicile"));
        assert.equal((await request(portal.portalKey, "domicile", { clientId: "another", matchesIne: true })).status, 400);
        assert.equal((await request(portal.portalKey, "domicile", { matchesIne: false })).status, 400);
        const confirmedDomicile = await request(portal.portalKey, "domicile", { matchesIne: true });
        assert.equal(confirmedDomicile.status, 200, JSON.stringify(confirmedDomicile.body));
        assert.equal(confirmedDomicile.body.data.status, "confirmed_ine");
        const preData = await request(portal.portalKey, "expedient");
        assert.equal(preData.body.data.rfcOnFile, true);
        assert.equal(preData.body.data.declarationConsent.privacyNoticeVersion, null);
        assert.equal(preData.body.data.withdrawalPld.ready, false);
        assert.equal(preData.body.data.withdrawalPld.pending.includes("rfc"), false);
        assert.equal(preData.body.data.fiscal.verified, false);
        const deferred = await request(portal.portalKey, "rfc", {});
        assert.equal(deferred.status, 409);
        assert.equal(deferred.body.code, "RFC_SAT_NOT_REQUIRED");
        assert.equal(fiscalQueries, 0);
        await WithdrawalSession.updateOne({ _id: portal._id }, { $set: { "identityConfirmation.rfcCorrectionRequestedAt": new Date() } });
        assert.ok((await request(portal.portalKey, "expedient")).body.data.withdrawalPld.pending.includes("rfc"));
        const unavailableFiscal = await request(portal.portalKey, "rfc", {});
        assert.equal(unavailableFiscal.status, 503);
        assert.equal(unavailableFiscal.body.code, "RFC_PROVIDER_DEFERRED");
        const current = await request(portal.portalKey, "expedient");
        assert.equal(current.body.data.fiscal.verified, false);
        assert.equal(current.body.data.fiscal.pendingNextWithdrawal, true);
        assert.equal(current.body.data.withdrawalPld.fiscalDeferred, true);
        assert.equal(current.body.data.withdrawalPld.pending.includes("rfc"), false);
        assert.equal((await request(portal.portalKey, "rfc", {})).status, 409);
        assert.equal(fiscalQueries, 1);
        const nextWithdrawal = await makePortal();
        const nextState = await request(nextWithdrawal.portalKey, "expedient");
        assert.ok(nextState.body.data.withdrawalPld.pending.includes("rfc"));
        assert.equal(nextState.body.data.rfcOnFile, true);
        const fiscal = await request(nextWithdrawal.portalKey, "rfc", {});
        assert.equal(fiscal.status, 200, JSON.stringify(fiscal.body));
        assert.equal(fiscal.body.data.satVerified, true);
        assert.equal(fiscalQueries, 2);
        const repeatedFiscal = await request(nextWithdrawal.portalKey, "rfc", {});
        assert.equal(repeatedFiscal.status, 200);
        assert.equal(repeatedFiscal.body.data.reused, true);
        assert.equal((await request(nextWithdrawal.portalKey, "rfc", { rfc: "GALA900515ZZZ" })).status, 409);
        assert.equal(fiscalQueries, 2);
        const bridge = "ab".repeat(32);
        await BackofficeBridgeCredential.create({ clientId: owner.clientId, secretHash: createHash("sha256").update(bridge).digest("hex"), active: true });
        const backoffice = async (action, payload, secret = bridge, clientId = owner.clientId) => {
            const result = await realFetch(base + "/internal/backoffice/pld/expedients/" + owner.websiteUsernameId + "/" + action + "?clientId=" + encodeURIComponent(clientId), {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Backoffice-Secret": secret, "X-Backoffice-Client-Id": owner.clientId },
                body: JSON.stringify({ operator: "fixture-operator", clientId, ...payload })
            });
            return { status: result.status, body: await result.json() };
        };
        const profileData = {
            countryOfBirth: "México", nationality: "Mexicana", occupation: "Prueba", phone: "+525512345678", email: "fixture@example.test",
            address: { street: "Prueba", exteriorNumber: "1", neighborhood: "Prueba", postalCode: "00000",
                municipality: "Prueba", state: "Prueba", country: "México" }, addressConfirmed: true
        };
        assert.equal((await request(portal.portalKey, "profile", { occupation: "Prueba", phone: "+525511111111" })).status, 400);
        assert.equal((await backoffice("profile", profileData, process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET)).status, 403);
        assert.equal((await backoffice("profile", profileData, bridge, "otra-empresa")).status, 403);
        const portalProfile = await request(portal.portalKey, "profile", { occupation: "Prueba" });
        assert.equal(portalProfile.status, 200, JSON.stringify(portalProfile.body));
        const savedProfile = await backoffice("profile", profileData);
        assert.equal(savedProfile.status, 200, JSON.stringify(savedProfile.body));
        assert.equal(savedProfile.body.data.profileRecorded, true);
        assert.equal(await PldAudit.countDocuments({ ...owner, action: "profile_recorded", operator: "fixture-operator" }), 1);

        const declarations = { fundsOwnAndOnOwnBehalf: false, knowsBeneficialOwner: true, beneficialOwnerInfoAvailable: false, dataAccurate: true, privacyNoticeAccepted: true };
        assert.equal((await request(portal.portalKey, "declarations", { ...declarations, declarationConsentVersion: "invented" })).status, 409);
        assert.equal((await backoffice("declarations", { ...declarations, privacyNoticeVersion: "fixture", signatureReference: "fixture" })).status, 400);
        const readyForDeclaration = await request(portal.portalKey, "expedient");
        assert.equal(readyForDeclaration.body.data.declarationConsent.privacyNoticeUrl, undefined);
        assert.equal(readyForDeclaration.body.data.declarationConsent.privacyNoticeVersion, null);
        assert.equal(readyForDeclaration.body.data.declarationConsent.privacyNoticeAcceptanceSource, "customer_confirmed_at_merchant");
        assert.deepEqual(readyForDeclaration.body.data.withdrawalPld.pending, ["declarations"]);
        const version = readyForDeclaration.body.data.declarationConsent.version;
        assert.equal((await request(portal.portalKey, "declarations", { ...declarations, declarationConsentVersion: version, signatureReference: "fabricated" })).status, 400);
        const savedDeclarations = await request(portal.portalKey, "declarations", { ...declarations, declarationConsentVersion: version });
        assert.equal(savedDeclarations.status, 200, JSON.stringify(savedDeclarations.body));
        assert.equal(savedDeclarations.body.data.declarationsRecorded, true);
        assert.equal(savedDeclarations.body.data.websiteUsernameId, undefined);
        assert.equal(savedDeclarations.body.data.documents[0].storageId, undefined);
        assert.equal(savedDeclarations.body.data.withdrawalPld.ready, false);
        assert.equal(savedDeclarations.body.data.withdrawalPld.declarationsStatus, "review_pending");
        const dossier = await PldCase.findOne(owner).select("+declarations").lean();
        const saved = decryptJson(dossier.declarations, evidenceContext({ ...owner, sessionId: "case" }, "declarations"));
        assert.equal(saved.privacyNoticeVersion, null);
        assert.equal(saved.privacyNoticeAcceptanceSource, "customer_confirmed_at_merchant");
        assert.ok(saved.confirmedAt);
        assert.equal(saved.acceptedAt, undefined);
        assert.equal(saved.privacyNoticeUrl, undefined);
        assert.match(saved.signatureReference, /^[a-f0-9-]{36}$/);
        assert.equal(saved.withdrawalSessionId, portal.sessionId);
        assert.equal(saved.source, "withdrawal_portal");
        assert.equal(saved.fundsOwnAndOnOwnBehalf, false);
        const review = { declarationFingerprint: declarationFingerprint(saved), status: "accepted", reason: "Revisión fixture", evidenceReference: "fixture-evidence" };
        assert.equal((await backoffice("declarations/review", review, process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET)).status, 403);
        assert.equal((await backoffice("declarations/review", review, bridge, "otra-empresa")).status, 403);
        assert.equal((await backoffice("declarations/review", { ...review, declarationFingerprint: "stale" })).status, 409);
        assert.equal((await backoffice("declarations/review", { ...review, evidenceReference: "" })).status, 400);
        assert.equal((await backoffice("declarations/review", { ...review, status: "rejected" })).status, 200);
        const rejected = await request(portal.portalKey, "expedient");
        assert.equal(rejected.body.data.withdrawalPld.declarationsStatus, "review_rejected");
        assert.equal(rejected.body.data.withdrawalPld.ready, false);
        const corrected = await request(portal.portalKey, "declarations", { ...declarations, fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, declarationConsentVersion: version });
        assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
        assert.equal(corrected.body.data.withdrawalPld.declarationsStatus, "review_pending");
        const latest = await PldCase.findOne(owner).select("+declarations").lean();
        const latestStatement = decryptJson(latest.declarations, evidenceContext({ ...owner, sessionId: "case" }, "declarations"));
        assert.equal(latestStatement.reviewRequired, true);
        assert.equal((await backoffice("declarations/review", review)).status, 409);
        const accepted = await backoffice("declarations/review", { ...review, declarationFingerprint: declarationFingerprint(latestStatement) });
        assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
        assert.equal((await request(portal.portalKey, "expedient")).body.data.withdrawalPld.ready, true);
        assert.equal(await PldAudit.countDocuments({ ...owner, action: "declarations_reviewed" }), 2);

        // Los archivos adicionales se gestionan por un Backoffice autenticado, no por el retiro.
        const malformedLargeDocument = { category: "fiscal_certificate", mimeType: "application/pdf", contentBase64: "A".repeat(160000) };
        assert.equal((await request(portal.portalKey, "documents", {})).status, 404);
        const malformed = await backoffice("documents", malformedLargeDocument);
        assert.equal(malformed.status, 400);
        assert.equal(malformed.body.code, "PLD_DOCUMENT_INVALID");
        const documentSpoof = await backoffice("documents", malformedLargeDocument, bridge, "otra-empresa");
        assert.equal(documentSpoof.status, 403);
        assert.equal((await backoffice("profile", { countryOfBirth: "A".repeat(160000) })).status, 413);
        process.env.PLD_IDENTITY_ENABLED = "false";
        const disabled = await request(portal.portalKey, "expedient");
        assert.deepEqual(disabled.body.data.withdrawalPld, { required: false, ready: true, pending: [] });
        assert.equal(disabled.body.data.identitySession, undefined);
        assert.equal((await request(portal.portalKey, "session", body, "fixture-disabled")).status, 409);
        assert.equal(providerCreates, 1);
    } finally {
        globalThis.fetch = realFetch;
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});
