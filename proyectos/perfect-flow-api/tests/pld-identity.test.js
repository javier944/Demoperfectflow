import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, createHmac } from "node:crypto";
import { evaluateIdentity, identityCreationBody, parseIdentityCreation } from "../src/services/pldIdentity.service.js";
import { sealEvidence, openEvidence, evidenceContext, downloadProviderFile, encryptJson } from "../src/services/pldEvidence.service.js";
import { verifySignedVerificamexEvent, verifyVerificamexWebhook } from "../src/services/verificamexWebhook.service.js";

const name = "ANA MARIA GARCIA LOPEZ";
const now = new Date("2026-11-27T00:00:00Z");
const fixture = () => ({
    status: "FINISHED", result: 100, errors: null, validations: ["INE", "CURP", "LIVENESS_DETECTION"], coincidence: 95,
    document_data: { curp: "GALA900101MDFRPN01", cic: "fixture-only" },
    ocr: { ocr_frontal: { nombres: "ANA MARIA", primer_apellido: "GARCIA", segundo_apellido: "LOPEZ", fecha_nacimiento: "01/01/1990", vigencia: "2030" } }
});
test("V3 incluye prueba de vida, INE, RENAPO y no recopila ubicación ni afiliación", () => {
    const body = identityCreationBody("fixture-session", "");
    assert.deepEqual(body.validations, ["INE", "CURP", "LIVENESS_DETECTION"]);
    assert.equal(body.political_affiliation, false);
    assert.equal(body.capture_user_location, false);
    assert.equal(body.with_webhook_files, false);
    assert.equal(body.optionals.perfectFlowSessionId, "fixture-session");
    assert.equal(body.custom_branding.primary_color, "#AD1C66");
    assert.equal(body.custom_branding.secondary_color, "#202938");
    assert.equal(body.custom_branding.logo, "data:image/png;base64," +
        readFileSync(new URL("../public/shared/perfect-flow-wordmark.png", import.meta.url)).toString("base64"));

});
test("sólo el resultado final de proveedor con identidad coincidente permite avanzar", () => {
    const ready = evaluateIdentity(fixture(), name, now);
    assert.equal(ready.identity.nationality, "MEXICANA");
    assert.equal(ready.identity.documentIssuer, "INSTITUTO NACIONAL ELECTORAL");
    assert.equal(ready.identity.documentType, "CREDENCIAL PARA VOTAR");
    assert.equal(ready.identity.countryOfBirth, "MÉXICO");
    assert.equal(ready.identity.countryOfBirthSource, "validated_curp");
    assert.equal(evaluateIdentity({ ...fixture(), document_data: { ...fixture().document_data, curp: "GALA900101MNERPN01" } }, name, now).identity.countryOfBirth, undefined);
    assert.equal(ready.status, "verified");
    assert.equal(ready.identity.fechaNacimiento, "1990-01-01");
    assert.equal(evaluateIdentity({ ...fixture(), status: "VERIFYING" }, name, now).status, "verifying");
    assert.equal(evaluateIdentity({ ...fixture(), result: 0 }, name, now).status, "review");
    assert.equal(evaluateIdentity({ ...fixture(), validations: ["INE", "CURP"] }, name, now).status, "review");
    assert.equal(evaluateIdentity({ ...fixture(), coincidence: 89 }, name, now).status, "review");
    assert.equal(evaluateIdentity(fixture(), "OTRA PERSONA", now).status, "review");
    const expired = fixture(); expired.ocr.ocr_frontal.vigencia = "2025";
    assert.equal(evaluateIdentity(expired, name, now).status, "review");
});
test("cifrado autenticado de evidencia enlaza comercio, jugador, sesión y archivo", () => {
    const key = randomBytes(32);
    const ctx = evidenceContext({ clientId: "1", websiteUsernameId: "A", sessionId: "X" }, "file");
    const data = Buffer.from("synthetic PDF content");
    const ciphertext = sealEvidence(data, ctx, key);
    assert.deepEqual(openEvidence(ciphertext, ctx, key), data);
    assert.throws(() => openEvidence(ciphertext, ctx.replace('"1"', '"2"'), key));
    const changed = Buffer.from(ciphertext); changed[changed.length - 1] ^= 1;
    assert.throws(() => openEvidence(changed, ctx, key));
});
test("descarga evidencia solamente del almacenamiento autorizado y valida contenido", async () => {
    const bytes = Buffer.from("%PDF-test");
    const file = { id: "id1", mime_type: "application/pdf", size: bytes.length, url: "https://storage.googleapis.com/fixture" };
    let requests = 0;
    const send = async () => { requests++; return new Response(bytes); };
    assert.deepEqual(await downloadProviderFile(file, send), bytes);
    await assert.rejects(downloadProviderFile({ ...file, url: "https://example.test/fixture" }, send));
    assert.equal(requests, 1);
    await assert.rejects(downloadProviderFile({ ...file, size: bytes.length - 1 }, send));
});
test("firma del webhook permite enrutar identidad V3 sin confundirla con Penny Test", () => {
    const key = randomBytes(32), secret = "whsec_" + key.toString("base64"), now = Date.now();
    const body = Buffer.from(JSON.stringify({ data: { object: "VerificationSession", id: "71000000-0000-4000-8000-000000000001", status: "FINISHED" } }));
    const id = "event-1", timestamp = String(Math.floor(now / 1000));
    const sig = createHmac("sha256", key).update(id + "." + timestamp + ".").update(body).digest("base64");
    const headers = { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": "v1," + sig };
    assert.equal(verifySignedVerificamexEvent(body, headers, secret, now).event.data.object, "VerificationSession");
    assert.throws(() => verifyVerificamexWebhook(body, headers, secret, now));
    assert.throws(() => verifySignedVerificamexEvent(Buffer.from("{}"), headers, secret, now));
});
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import BillingEvent from "../src/models/BillingEvent.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { listRiskAlerts, attendRiskAlert } from "../src/services/risk/riskAdministration.service.js";
import { recordPldBilling, recordPldAlert, alertSharedPldIdentity } from "../src/services/pldOperationalEvents.service.js";
import PldCase from "../src/models/PldCase.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import PldAudit from "../src/models/PldAudit.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { startIdentity, refreshIdentity, reconcileIdentityEvidence, caseSummary, consentVersion, presentIdentitySession } from "../src/services/pldIdentity.service.js";
import { startPldIdentityReconciliation } from "../src/services/pldReconciliation.service.js";

test("flujo del expediente V3: intención idempotente, evidencia obligatoria y vínculo KYC por comercio", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const env = { PLD_EVIDENCE_KEY: "ab".repeat(32), VERIFICAMEX_API_KEY: "synthetic-only", VERIFICAMEX_WEBHOOK_URL: "" };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    let providerId = "71000000-0000-4000-8000-000000000001";
    let intent, creates = 0, retrieves = 0;
    const captureId = "abcdef12-3456-7890-abcd-ef1234567890";
    const files = [{ id: "front", file_type: "INE_FRONT", mime_type: "image/jpeg", size: 100 }, { id: "back", file_type: "INE_BACK", mime_type: "image/jpeg", size: 100 }, { id: "video", file_type: "VIDEO", mime_type: "video/webm", size: 100 }];
    const send = async (url, options) => {
        if (options.method === "POST") {
            creates++;
            assert.match(url, /\/v3\/identity\/sessions$/);
            intent = JSON.parse(options.body).optionals.perfectFlowSessionId;
            return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + captureId + "?t=fixture" }, { status: 201 });
        }
        retrieves++;
        assert.equal(new URL(url).pathname, "/identity/v2/identity/sessions/" + providerId);
        return Response.json({ data: { ...fixture(), object: "VerificationSession", id: providerId, optionals: { perfectFlowSessionId: intent }, files } });
    };
    const owner = { clientId: "tenant1", websiteUsernameId: "player1", customerName: name, requestId: "fixture", idempotencyKey: "one-intent-1", body: { biometricConsent: true, consentVersion } };
    try {
        const started = await startIdentity(owner, send);
        assert.equal(started.row.status, "open");
        assert.equal(started.row.providerId, providerId);
        assert.equal(presentIdentitySession(started.row).verificationUrl, "https://validacionidentidad.com/verify/" + captureId + "?t=fixture");
        assert.equal((await startIdentity(owner, send)).row.sessionId, started.row.sessionId);
        assert.equal((await startIdentity({ ...owner, idempotencyKey: "second-intent-2" }, send)).row.sessionId, started.row.sessionId);
        assert.equal(creates, 1);
        assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, eventType: "pld_identity_verification" }), 0);
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: "tenant1", websiteUsernameId: "player1", webSiteKycStatus: "verified" }), 0);
        const enqueued = await refreshIdentity(started.row, { force: true, send });
        assert.equal(enqueued.status, "verifying");
        assert.equal(enqueued.providerValidated, true);
        assert.equal(enqueued.evidenceStatus, "pending");
        assert.equal(enqueued.files.length, 0);
        assert.equal(presentIdentitySession(enqueued).verified, false);
        assert.equal(presentIdentitySession(enqueued).providerValidated, true);
        assert.ok(enqueued.evidenceNextCheckAt <= new Date());
        assert.equal((await refreshIdentity(started.row, { force: true, localOnly: true, send: () => assert.fail("el portal sólo consulta MongoDB") })).status, "open");
        for (let i = 0; i < 5; i++) assert.equal((await refreshIdentity(enqueued, { force: true, send: () => assert.fail("estado final no consulta proveedor") })).status, "verifying");
        assert.equal(retrieves, 1);
        const partial = await reconcileIdentityEvidence(enqueued, { force: true, send, archive: async (_row, file) => {
            if (file.id !== "front") throw Error("fixture unavailable");
            return { providerFileId: file.id, type: file.file_type, mimeType: file.mime_type, size: file.size, digest: "aa", storageId: "fixture-" + file.id };
        } });
        assert.equal(partial.status, "verifying");
        assert.equal(partial.evidenceStatus, "pending");
        assert.equal(partial.files.length, 1);
        assert.equal(partial.evidenceAttempts, 1);
        assert.ok(partial.evidenceNextCheckAt > new Date());
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: "tenant1", websiteUsernameId: "player1", webSiteKycStatus: "verified" }), 0);
        let activeDownloads = 0, maxDownloads = 0, statusPolls = 0;
        const archive = async (row, file) => {
            assert.notEqual(file.id, "front", "las referencias archivadas no se descargan de nuevo");
            activeDownloads++; maxDownloads = Math.max(maxDownloads, activeDownloads);
            await new Promise(resolve => setImmediate(resolve));
            activeDownloads--;
            return { providerFileId: file.id, type: file.file_type, mimeType: file.mime_type, size: file.size, digest: "aa", storageId: "fixture-" + file.id };
        };
        // Simula que el worker de otro proceso arranca mientras está pendiente la recuperación.
        await PldIdentitySession.updateOne({ _id: partial._id }, { $set: { evidenceNextCheckAt: new Date(Date.now() - 1), processingUntil: new Date(Date.now() - 1) } });
        let resolveWorker, rejectWorker;
        const workerDone = new Promise((resolve, reject) => { resolveWorker = resolve; rejectWorker = reject; });
        const stop = startPldIdentityReconciliation({ refresh: async () => { statusPolls++; }, reconcile: async row => {
            try { resolveWorker(await reconcileIdentityEvidence(row, { send, archive })); } catch (error) { rejectWorker(error); }
        } });
        const timeout = setTimeout(() => rejectWorker(Error("El worker no recuperó la cola persistida")), 2000);
        let completed;
        try { completed = await workerDone; } finally { clearTimeout(timeout); stop(); }
        assert.equal(statusPolls, 0);
        assert.equal(maxDownloads, 2);
        assert.equal(completed.status, "verified");
        assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, eventType: "pld_identity_verification" }), 1);
        assert.equal(completed.files.length, 3);
        assert.equal(completed.evidenceStatus, "complete");
        assert.equal(retrieves, 3);
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: "tenant1", websiteUsernameId: "player1", webSiteKycStatus: "verified" }), 1);
        assert.equal(await PldCase.countDocuments({ clientId: "tenant1", websiteUsernameId: "player1" }), 1);
        assert.equal((await caseSummary("tenant1", "player1")).identity.verified, true);
        assert.equal((await caseSummary("tenant2", "player1")).identity, null);
        assert.equal((await caseSummary("tenant1", "player1")).status, "incomplete");
        assert.equal(await PldIdentitySession.countDocuments({ clientId: "tenant1", websiteUsernameId: "player1" }), 1);
        assert.equal((await startIdentity({ ...owner, idempotencyKey: "renewed-key-1" }, send)).row.sessionId, started.row.sessionId);
        assert.equal(creates, 1);
        // SAT anterior a la renovación del INE: conserva evidencia original, sin nueva consulta fiscal.
        const scope = { clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId };
        const oldProfile = await WithdrawalProfile.findOne(scope);
        const actualRfc = oldProfile.fiscalIdentity.rfc.slice(0, 10) + "ABC";
        const previousProvider = providerId;
        const fiscal = await FiscalRfcValidation.create({ ...scope, sessionId: "fiscal-original", kycReferenceId: previousProvider,
            rfc: actualRfc, status: "verified", provider: "verificamex_sat", checkedAt: new Date(), satValid: true, nameMatch: true,
            birthDateMatch: true, registeredName: name });
        await WithdrawalProfile.updateOne(scope, { $set: {
            "fiscalIdentity.rfc": actualRfc, "fiscalIdentity.suppliedRfc": actualRfc, "fiscalIdentity.rfcSource": "sat_provider",
            "fiscalIdentity.status": "confirmed", "fiscalIdentity.satValidationId": String(fiscal._id),
            "fiscalIdentity.satVerifiedAt": fiscal.checkedAt
        } });
        assert.equal((await caseSummary(owner.clientId, owner.websiteUsernameId)).fiscal.verified, true);
        providerId = "71000000-0000-4000-8000-000000000002";
        const renewed = await startIdentity({ ...owner, idempotencyKey: "renewed-key-2", body: { ...owner.body, reverify: true } }, send);
        const queuedRenewal = await refreshIdentity(renewed.row, { force: true, send });
        const rechecked = await reconcileIdentityEvidence(queuedRenewal, { force: true, send, archive: async (row, file) => ({
            providerFileId: file.id, type: file.file_type, mimeType: file.mime_type, size: file.size, digest: "aa", storageId: "fixture-renewed-" + file.id
        }) });
        assert.equal(rechecked.status, "verified");
        assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, eventType: "pld_identity_verification" }), 2);
        assert.equal((await WithdrawalProfile.findOne({ clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId })).kycReferenceId, providerId);
        const updated = await WithdrawalProfile.findOne(scope);
        assert.equal(updated.fiscalIdentity.rfcSource, "sat_provider");
        assert.equal(updated.fiscalIdentity.rfc, actualRfc);
        assert.equal(updated.fiscalIdentity.satValidationId, String(fiscal._id));
        assert.equal(updated.fiscalIdentity.satKycReferenceId, previousProvider);
        assert.equal((await FiscalRfcValidation.findOne({ _id: fiscal._id })).kycReferenceId, previousProvider);
        assert.equal(await FiscalRfcValidation.countDocuments(scope), 1);
        assert.equal(await PldAudit.countDocuments({ ...scope, sessionId: renewed.row.sessionId, action: "fiscal_evidence_reused" }), 1);
        assert.equal((await caseSummary(owner.clientId, owner.websiteUsernameId)).fiscal.verified, true);
        assert.equal(await PldIdentitySession.countDocuments({ clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId }), 2);
    } finally {
        memory.restore();
        for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
});
import { observedPldActivity } from "../src/services/pldMonitoring.service.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
test("monitoreo PLD no confunde depósitos con pagos ni cruza comerciantes", async () => {
    const previous = [DepositTransaction.find, WithdrawalTransaction.find, WithdrawalProfile.findOne, PldIdentitySession.findOne];
    const date = new Date("2026-11-20T10:00:00Z"), calls = [];
    const query = data => ({ select() { return this; }, limit() { return this; }, sort() { return this; }, lean: async () => data });
    try {
        DepositTransaction.find = filter => { calls.push(filter); return query([{ amount: 1000, currency: "MXN" }, { amount: 10, currency: "USD" }]); };
        WithdrawalTransaction.find = filter => { calls.push(filter); return query([
            { status: "paid", amountCents: 50000, currency: "MXN", payment: { occurredAt: date } },
            { status: "returned", amountCents: 20000, currency: "MXN", payment: { events: [{ status: "paid", occurredAt: date }] } }
        ]); };
        WithdrawalProfile.findOne = filter => { calls.push(filter); return query({ accounts: [{}, {}] }); };
        PldIdentitySession.findOne = filter => { calls.push(filter); return query(null); };
        const report = await observedPldActivity("merchant", "player", new Date("2026-11-27T00:00:00Z"));
        assert.equal(report.totals.MXN.depositCents, 100000);
        assert.equal(report.totals.MXN.withdrawalCents, 70000);
        assert.equal(report.totals.MXN.returned, 1);
        assert.equal(report.totals.USD.depositCents, 1000);
        assert.equal(report.regulatoryCalculation, "NOT_EVALUATED");
        assert.ok(calls.every(filter => filter.clientId === "merchant" && filter.websiteUsernameId === "player"));
    } finally { [DepositTransaction.find, WithdrawalTransaction.find, WithdrawalProfile.findOne, PldIdentitySession.findOne] = previous; }
});
import PldDocument from "../src/models/PldDocument.js";
import { uploadPldDocument, reviewPldDocument } from "../src/controllers/pldDocument.controller.js";
test("documentos PLD rechazan contenido incompatible y sólo permiten revisar el propio comercio", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const old = process.env.PLD_EVIDENCE_KEY;
    process.env.PLD_EVIDENCE_KEY = "ab".repeat(32);
    const res = () => ({ status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
    try {
        const invalid = res();
        await uploadPldDocument({ perfectFlowClientId: "merchant", perfectFlowCustomer: { websiteUsernameId: "player" },
            body: { category: "address_proof", mimeType: "application/pdf", contentBase64: Buffer.from("not-a-pdf").toString("base64") } }, invalid);
        assert.equal(invalid.statusCode, 400);
        const documentId = "c".repeat(64);
        await PldDocument.create({ clientId: "merchant", websiteUsernameId: "player", sessionId: "documents", documentId, category: "address_proof",
            reference: { providerFileId: documentId, type: "address_proof", mimeType: "application/pdf", size: 100, digest: "aa", storageId: "fixture" } });
        const review = { params: { websiteUsernameId: "player", documentId }, body: { status: "accepted", reason: "fixture reviewed", operator: "tester" } };
        const forbidden = res();
        await reviewPldDocument({ ...review, backofficeClientId: "other" }, forbidden);
        assert.equal(forbidden.statusCode, 409);
        const approved = res();
        await reviewPldDocument({ ...review, backofficeClientId: "merchant" }, approved);
        assert.equal(approved.statusCode, 200);
        assert.equal((await PldDocument.findOne({ clientId: "merchant", documentId })).status, "accepted");
    } finally {
        memory.restore();
        if (old === undefined) delete process.env.PLD_EVIDENCE_KEY; else process.env.PLD_EVIDENCE_KEY = old;
    }
});

test("Consumos PLD y alertas: pendientes, errores, resultados finales, repeticion y coincidencias aisladas", async () => {
    const memory = installMemoryDatabase([PldIdentitySession, BillingEvent, RiskAlert]);
    try {
        const owner = { clientId: "tenant1", websiteUsernameId: "player1", sessionId: "s1", providerId: "provider1", customerName: name };
        for (const status of ["OPEN", "VERIFYING", "UNAVAILABLE"]) await recordPldBilling(owner, status);
        assert.equal(await BillingEvent.countDocuments({}), 0);
        await recordPldBilling(owner, "FINISHED");
        await recordPldBilling(owner, "FINISHED");
        await recordPldBilling({ ...owner, sessionId: "s2", providerId: "provider2" }, "FAILED");
        await recordPldBilling({ ...owner, sessionId: "s3", providerId: null }, "FINISHED");
        assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, eventType: "pld_identity_verification" }), 2);
        for (const type of ["pld_identity_review", "pld_identity_failed", "pld_identity_unavailable"]) {
            await recordPldAlert(owner, type); await recordPldAlert(owner, type);
        }
        assert.equal(await RiskAlert.countDocuments({ clientId: owner.clientId, operationType: "identity" }), 3);
        for (const [clientId, websiteUsernameId, sessionId] of [["tenant1", "player2", "other-1"], ["tenant2", "player3", "other-2"]]) {
            await PldIdentitySession.create({ clientId, websiteUsernameId, sessionId, idempotencyKey: sessionId, customerName: name,
                status: "verified", consent: "fixture", curpDigest: "fixture-digest" });
        }
        await alertSharedPldIdentity(owner, "fixture-digest");
        await alertSharedPldIdentity(owner, "fixture-digest");
        const shared = await RiskAlert.findOne({ clientId: "tenant1", noticeType: "pld_shared_identity" }).lean();
        assert.deepEqual(shared.relatedProfiles, ["player2"]);
        assert.equal(shared.curpDigest, undefined);
        assert.equal(await RiskAlert.countDocuments({ clientId: "tenant1", noticeType: "pld_shared_identity" }), 1);
        const alerts = await listRiskAlerts("tenant1", { type: "identity" });
        assert.equal(alerts.total, 4);
        assert.ok(alerts.rows.every(row => row.operationType === "identity" && row.withdrawalStatus === null));
        assert.equal((await listRiskAlerts("tenant2", { type: "identity" })).total, 0);
        const attended = await attendRiskAlert("tenant1", String(shared._id), "fixture-admin", "fixture-user", "Identidad revisada por el operador");
        assert.equal(attended.state, "resolved");
        assert.equal((await PldIdentitySession.findOne({ sessionId: "other-1" })).status, "verified");
    } finally { memory.restore(); }
});

test("Sesiones de proveedor: fallo confirmado, revision, espera y error de comunicacion no duplican consumo", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const env = { PLD_EVIDENCE_KEY: "ab".repeat(32), VERIFICAMEX_API_KEY: "synthetic-only", VERIFICAMEX_WEBHOOK_URL: "" };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    try {
        for (const [index, status, expected] of [[1, "FAILED", "failed"], [2, "FINISHED", "review"], [3, "VERIFYING", "verifying"]]) {
            const providerId = "71000000-0000-4000-8000-00000000000" + index;
            const owner = { clientId: "tenant1", websiteUsernameId: "terminal-" + index, customerName: name, requestId: "fixture", idempotencyKey: "intent-terminal-" + index, body: { biometricConsent: true, consentVersion } };
            let sessionId;
            const send = async (url, options) => {
                if (options.method === "POST") {
                    sessionId = JSON.parse(options.body).optionals.perfectFlowSessionId;
                    return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://kyc.verificamex.com/verify/" + providerId + "?t=fixture" });
                }
                return Response.json({ data: { ...fixture(), status, result: 0, object: "VerificationSession", id: providerId, optionals: { perfectFlowSessionId: sessionId } } });
            };
            const started = await startIdentity(owner, send);
            const row = await refreshIdentity(started.row, { force: true, send });
            assert.equal(row.status, expected);
            await refreshIdentity(row, { force: true, send });
            assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId }), status === "VERIFYING" ? 0 : 1);
            assert.equal(await RiskAlert.countDocuments({ clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId }), status === "VERIFYING" ? 0 : 1);
        }
        const unavailable = { clientId: "tenant1", websiteUsernameId: "unavailable", customerName: name, requestId: "fixture", idempotencyKey: "unavailable-intent", body: { biometricConsent: true, consentVersion } };
        await assert.rejects(startIdentity(unavailable, async () => new Response("", { status: 503 })), { code: "PLD_PROVIDER_UNAVAILABLE" });
        assert.equal((await PldIdentitySession.findOne({ clientId: unavailable.clientId, websiteUsernameId: unavailable.websiteUsernameId })).status, "unavailable");
        assert.equal(await BillingEvent.countDocuments({ clientId: unavailable.clientId, websiteUsernameId: unavailable.websiteUsernameId }), 0);
        assert.equal(await RiskAlert.countDocuments({ clientId: unavailable.clientId, websiteUsernameId: unavailable.websiteUsernameId, noticeType: "pld_identity_unavailable" }), 1);
    } finally { memory.restore(); for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

test("creation accepts documented flat and wrapped responses and rejects external URLs", () => {
    const id = "12345678-1234-1234-1234-123456789abc";
    const url = "https://validacionidentidad.com/verify/" + id + "?t=fixture";
    assert.deepEqual(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: url }), { providerId: id, verificationUrl: url });
    assert.deepEqual(parseIdentityCreation({ data: { id, status: "OPEN", verification_url: url } }), { providerId: id, verificationUrl: url });
    assert.equal(parseIdentityCreation({ data: { id, status: "OPEN", form_url: "https://app.verificamex.com/verification/" + id } }), null);
    assert.equal(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: url.split("?")[0] }), null);
    const captureId = "abcdef12-3456-7890-abcd-ef1234567890";
    const distinctCaptureUrl = url.replace(id, captureId);
    assert.deepEqual(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: distinctCaptureUrl }), { providerId: id, verificationUrl: distinctCaptureUrl });
    assert.equal(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: url.replace(id, "invalid-capture-id") }), null);
    assert.equal(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: url.replace("validacionidentidad.com", "validacionidentidad.com.example.com") }), null);
    assert.equal(parseIdentityCreation({ uuid: id, status: "OPEN", verification_url: "https://example.com" }), null);
});

test("old unsigned link is never shown and new intent gets the signed V3 link", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const env = { PLD_EVIDENCE_KEY: "ab".repeat(32), VERIFICAMEX_API_KEY: "synthetic-only", VERIFICAMEX_WEBHOOK_URL: "" };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const owner = { clientId: "tenant1", websiteUsernameId: "legacy-player", customerName: name, requestId: "fixture", idempotencyKey: "legacy-intent-1", body: { biometricConsent: true, consentVersion } };
    let creates = 0;
    const send = async (url, options) => {
        assert.equal(options.method, "POST");
        const id = "71000000-0000-4000-8000-00000000000" + (++creates);
        return Response.json({ uuid: id, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + id + "?t=fixture" }, { status: 201 });
    };
    try {
        const old = (await startIdentity(owner, send)).row;
        const legacyUrl = "https://app.verificamex.com/verification/" + old.providerId;
        await PldIdentitySession.updateOne({ _id: old._id }, { $set: { verificationUrl: encryptJson(legacyUrl, evidenceContext(old, "verificationUrl")) } });
        const legacy = await PldIdentitySession.findById(old._id).select("+verificationUrl").lean();
        assert.equal(presentIdentitySession(legacy).verificationUrl, undefined);
        const retry = await startIdentity({ ...owner, idempotencyKey: "legacy-intent-2" }, send);
        assert.equal(retry.row.status, "open");
        assert.equal(creates, 2);
        assert.match(presentIdentitySession(retry.row).verificationUrl, /^https:\/\/validacionidentidad\.com\/verify\/.*\?t=fixture$/);
        assert.equal((await PldIdentitySession.findById(old._id)).status, "unavailable");
        assert.equal((await startIdentity({ ...owner, idempotencyKey: "legacy-intent-2" }, send)).row.sessionId, retry.row.sessionId);
        assert.equal(creates, 2);
    } finally { memory.restore(); for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});

import { getPldCase } from "../src/controllers/pld.controller.js";

test("Evidence from a finished but mismatched identity stays attached to the attempt and reconciles without approval or duplicate billing", async () => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const env = { PLD_EVIDENCE_KEY: "ab".repeat(32), VERIFICAMEX_API_KEY: "synthetic-only", VERIFICAMEX_WEBHOOK_URL: "" };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    const providerId = "71000000-0000-4000-8000-000000000012";
    const owner = { clientId: "tenant1", websiteUsernameId: "review-player", customerName: "PERSONA DIFERENTE", requestId: "fixture", idempotencyKey: "review-evidence-intent", body: { biometricConsent: true, consentVersion } };
    const providerFiles = [
        { id: "face", file_type: "FACE", mime_type: "image/jpeg", size: 10 },
        { id: "front", file_type: "INE_FRONT", mime_type: "image/jpeg", size: 10 },
        { id: "back", file_type: "INE_BACK", mime_type: "image/jpeg", size: 10 },
        { id: "report", file_type: "PDF_VERIFICATION_REPORT", mime_type: "application/pdf", size: 10 },
        { id: "video-ine", file_type: "VIDEO", mime_type: "video/webm", size: 10 },
        { id: "video-selfie", file_type: "VIDEO", mime_type: "video/webm", size: 10 }
    ];
    let intent, creates = 0, retrievals = 0;
    const send = async (url, options) => {
        if (options.method === "POST") {
            creates++;
            intent = JSON.parse(options.body).optionals.perfectFlowSessionId;
            return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + providerId + "?t=fixture" });
        }
        retrievals++;
        assert.equal(new URL(url).pathname, "/identity/v2/identity/sessions/" + providerId);
        return Response.json({ data: { ...fixture(), object: "VerificationSession", id: providerId, optionals: { perfectFlowSessionId: intent }, files: { data: providerFiles } } });
    };
    const downloaded = [];
    let failVideo = true;
    const archive = async (row, file) => {
        downloaded.push(file.id);
        if (failVideo && file.id === "video-selfie") throw Error("fixture unavailable");
        return { providerFileId: file.id, type: file.file_type, mimeType: file.mime_type, size: file.size, digest: "aa", storageId: file.id.padEnd(64, "0") };
    };
    const response = () => ({ status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
    try {
        const opened = (await startIdentity(owner, send)).row;
        const queued = await refreshIdentity(opened, { send, force: true });
        assert.equal(queued.status, "review");
        assert.equal(queued.files.length, 0);
        const pending = await reconcileIdentityEvidence(queued, { send, archive, force: true });
        assert.equal(pending.status, "review");
        assert.equal(pending.reason, "IDENTITY_DATA_MISMATCH");
        assert.equal(pending.evidenceStatus, "pending");
        assert.equal(pending.files.length, 5);
        failVideo = false;
        const stored = await reconcileIdentityEvidence(pending, { send, archive, force: true });
        assert.equal(stored.status, "review");
        assert.equal(stored.reason, "IDENTITY_DATA_MISMATCH");
        assert.equal(stored.evidenceStatus, "complete");
        assert.equal(stored.files.length, 6);
        assert.equal(stored.files.filter(file => file.mimeType === "video/webm").length, 2);
        assert.equal(downloaded.filter(id => id === "video-selfie").length, 2);
        assert.equal(downloaded.filter(id => id === "front").length, 1);
        assert.equal(creates, 1);
        assert.equal(retrievals, 3);
        assert.equal(await BillingEvent.countDocuments({ clientId: owner.clientId, eventType: "pld_identity_verification" }), 1);
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId, webSiteKycStatus: "verified" }), 0);
        await reconcileIdentityEvidence(stored, { send, archive, force: true });
        assert.equal(retrievals, 3);
        const req = { backofficeClientId: owner.clientId, backofficeAuthScope: "merchant", params: { websiteUsernameId: owner.websiteUsernameId }, query: { operator: "tester", identitySessionId: stored.sessionId }, requestId: "fixture" };
        const own = response();
        await getPldCase(req, own);
        assert.equal(own.statusCode, 200);
        assert.equal(own.body.data.identityAttempts[0].files.length, 6);
        assert.equal(own.body.data.identityAttempts[0].status, "review");
        assert.equal(own.body.data.identityAttempts[0].files[0].providerFileId, undefined);
        const exported = response();
        await getPldCase({ ...req, query: { operator: "tester", export: "1" } }, exported);
        assert.equal(exported.statusCode, 200);
        assert.equal(exported.body.data.identityAttempts[0].files.length, 6);
        assert.ok(exported.body.data.auditHistory.some(row => row.action === "case_export"));
        const restricted = response();
        await getPldCase({ ...req, backofficeAuthScope: "infrastructure", query: { operator: "tester", export: "1" } }, restricted);
        assert.equal(restricted.body.data.auditHistory, undefined);
        assert.equal(restricted.body.data.fiscalData, undefined);
        const other = response();
        await getPldCase({ ...req, backofficeClientId: "tenant2" }, other);
        assert.equal(other.statusCode, 404);
        const enterprise = response();
        await getPldCase({ ...req, backofficeAuthScope: "infrastructure" }, enterprise);
        assert.equal(enterprise.statusCode, 200);
        assert.equal(enterprise.body.data.identityAttempts, undefined);
    } finally { memory.restore(); for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
});
