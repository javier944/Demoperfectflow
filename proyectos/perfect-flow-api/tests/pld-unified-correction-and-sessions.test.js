/** Pruebas de unificación de corrección en PLD integral, concurrencia fiscal, orden OCR->RFC y catálogo de sesiones compuestas. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import AccountVerification from "../src/models/AccountVerification.js";
import IdentityCorrection from "../src/models/IdentityCorrection.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { startIdentity, refreshIdentity, reconcileIdentityEvidence, consentVersion } from "../src/services/pldIdentity.service.js";
import { signBackofficeOperatorAssertion, OPERATOR_ASSERTION_HEADER } from "../src/utils/backofficeOperatorAssertion.js";
import { buildSessionCompositionOverview } from "../src/services/sessionCatalog.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { hasRfcConfirmation } from "../src/controllers/withdrawalPortal.controller.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

const CLABE = "721180100045293748";
const EVIDENCE_KEY = "a".repeat(64);
const OPERATOR_SECRET = "e".repeat(64);
const BACKOFFICE_SECRET = "b".repeat(64);

const archiveStub = async (row, file) => ({
    providerFileId: file.id,
    type: file.file_type,
    mimeType: file.mime_type,
    size: file.size,
    digest: "aa".repeat(32),
    storageId: `fixture-${file.id}`
});

const vmexProviderFiles = [
    { id: "front", file_type: "INE_FRONT", mime_type: "image/jpeg", size: 10 },
    { id: "back", file_type: "INE_BACK", mime_type: "image/jpeg", size: 10 },
    { id: "video", file_type: "VIDEO", mime_type: "video/webm", size: 10 }
];

test("1. PLD integral (Verificamex) unifica corrección menor con corroboración bancaria: actualiza perfil, recalcula RFC y finaliza PLD", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "synthetic-only",
        VERIFICAMEX_WEBHOOK_URL: "",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const owner = { clientId: "pld-corr-auto", websiteUsernameId: "player-isas" };
    const providerId = "71000000-0000-4000-8000-000000000101";
    let intentId;
    const send = async (url, options) => {
        if (options?.method === "POST") {
            intentId = JSON.parse(options.body).optionals.perfectFlowSessionId;
            return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + providerId + "?t=fixture" });
        }
        return Response.json({
            data: {
                object: "VerificationSession",
                id: providerId,
                status: "FINISHED",
                result: 100,
                coincidence: 97,
                validations: ["INE", "CURP", "LIVENESS_DETECTION"],
                optionals: { perfectFlowSessionId: intentId },
                ocr: {
                    ocr_frontal: {
                        nombres: "JAVIER ANTONIO",
                        primer_apellido: "BENITEZ",
                        segundo_apellido: "ISLAS",
                        fecha_nacimiento: "15/05/1990",
                        vigencia: "2032",
                        domicilio: "CALLE PRUEBA 10"
                    }
                },
                curp_data: {
                    curp: "BEIJ900515HDFNLS09",
                    nombres: "JAVIER ANTONIO",
                    primer_apellido: "BENITEZ",
                    segundo_apellido: "ISLAS",
                    fecha_nacimiento: "1990-05-15"
                },
                document_data: { curp: "BEIJ900515HDFNLS09", cic: "123456789", id_ciudadano: "987654321" },
                files: { data: vmexProviderFiles }
            }
        });
    };
    try {
        const oldRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15" }).rfc;
        const newRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-05-15" }).rfc;
        await WithdrawalProfile.create({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            webSiteKycStatus: "verified",
            kycProvider: "sumsub",
            kycReferenceId: "kyc-isas-pld",
            fiscalIdentity: {
                nombres: "JAVIER ANTONIO",
                apellidoPaterno: "BENITEZ",
                apellidoMaterno: "ISAS",
                fechaNacimiento: "1990-05-15",
                rfc: oldRfc,
                rfcSource: "calculated",
                status: "confirmed",
                confirmationSource: "customer_self_attestation",
                confirmedDate: "2026-12-06"
            }
        });
        await AccountVerification.create({
            ...owner,
            clabe: CLABE,
            source: "external_validation",
            bankProvider: "verificamex",
            bankEvidenceConfirmed: true,
            trackingCode: "trk-isas-1",
            expectedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISAS",
            verifiedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            status: "verified"
        });
        const openSession = await WithdrawalSession.create({
            ...owner,
            sessionId: randomUUID(),
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            status: "pending",
            expiresAt: new Date(Date.now() + 600_000),
            identityConfirmation: { clabe: CLABE, verificationId: "0".repeat(24), verifiedAt: new Date(), identityVersion: 0 }
        });

        const started = await startIdentity({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            idempotencyKey: "pld-corr-auto-key",
            body: { biometricConsent: true, consentVersion },
            requestId: "req-pld-auto"
        }, send);
        const refreshed = await refreshIdentity(started.row, { send, force: true });
        assert.equal(refreshed.status, "verifying");
        const completed = await reconcileIdentityEvidence(refreshed, { send, archive: archiveStub, force: true });
        assert.equal(completed.status, "verified");
        assert.equal(completed.correctionStatus, "applied");
        assert.ok(completed.correctionId);

        const updatedProfile = await WithdrawalProfile.findOne(owner).select("+curpEncrypted").lean();
        assert.equal(updatedProfile.customerName, "JAVIER ANTONIO BENITEZ ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.rfc, newRfc);
        assert.equal(updatedProfile.fiscalIdentity.status, "generated");
        assert.equal(updatedProfile.identityVersion, 1);
        assert.equal(updatedProfile.kycReferenceId, providerId);
        assert.ok(updatedProfile.curpEncrypted);

        const correction = await IdentityCorrection.findOne({ clientId: owner.clientId, correctionId: completed.correctionId }).lean();
        assert.equal(correction.source, "pld_integral");
        assert.equal(correction.pldIdentitySessionId, started.row.sessionId);
        assert.equal(correction.status, "applied");
        assert.equal(correction.rfcChanged, true);

        const pldCase = await PldCase.findOne(owner).lean();
        assert.equal(pldCase.identitySessionId, started.row.sessionId);

        // La confirmación anterior de RFC en la sesión abierta quedó invalidada.
        const reloadedSession = await WithdrawalSession.findOne({ sessionId: openSession.sessionId }).lean();
        assert.equal(reloadedSession.identityConfirmation?.verifiedAt ?? null, null);
    } finally {
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("2. PLD integral sin corroboración bancaria deja pending_review y Backoffice con aserción firmada aprueba o rechaza atómicamente", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "synthetic-only",
        VERIFICAMEX_WEBHOOK_URL: "",
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: BACKOFFICE_SECRET,
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: OPERATOR_SECRET,
        PERFECT_FLOW_ENABLE_POLLING: "false",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;

    const owner = { clientId: "pld-corr-manual", websiteUsernameId: "player-manual-pld" };
    const bridgeKey = "d".repeat(64);
    const providerId = "71000000-0000-4000-8000-000000000202";
    let intentId;
    const send = async (url, options) => {
        if (options?.method === "POST") {
            intentId = JSON.parse(options.body).optionals.perfectFlowSessionId;
            return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + providerId + "?t=fixture" });
        }
        return Response.json({
            data: {
                object: "VerificationSession",
                id: providerId,
                status: "FINISHED",
                result: 100,
                coincidence: 96,
                validations: ["INE", "CURP", "LIVENESS_DETECTION"],
                optionals: { perfectFlowSessionId: intentId },
                ocr: {
                    ocr_frontal: {
                        nombres: "JAVIER ANTONIO",
                        primer_apellido: "BENITEZ",
                        segundo_apellido: "ISLAS",
                        fecha_nacimiento: "15/05/1990",
                        vigencia: "2032",
                        domicilio: "CALLE PRUEBA 20"
                    }
                },
                curp_data: {
                    curp: "BEIJ900515HDFNLS09",
                    nombres: "JAVIER ANTONIO",
                    primer_apellido: "BENITEZ",
                    segundo_apellido: "ISLAS",
                    fecha_nacimiento: "1990-05-15"
                },
                document_data: { curp: "BEIJ900515HDFNLS09", cic: "123456789", id_ciudadano: "987654321" },
                files: { data: vmexProviderFiles }
            }
        });
    };
    try {
        await BackofficeBridgeCredential.create({
            clientId: owner.clientId,
            secretHash: createHash("sha256").update(bridgeKey).digest("hex"),
            active: true,
            version: 1
        });
        const oldRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15" }).rfc;
        await WithdrawalProfile.create({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            webSiteKycStatus: "verified",
            kycProvider: "sumsub",
            kycReferenceId: "kyc-manual-pld",
            fiscalIdentity: {
                nombres: "JAVIER ANTONIO",
                apellidoPaterno: "BENITEZ",
                apellidoMaterno: "ISAS",
                fechaNacimiento: "1990-05-15",
                rfc: oldRfc,
                rfcSource: "calculated",
                status: "generated"
            }
        });
        // Sin cuenta bancaria -> no se auto-aplica; queda pending_review para operador Backoffice.
        const started = await startIdentity({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            idempotencyKey: "pld-corr-manual-key",
            body: { biometricConsent: true, consentVersion },
            requestId: "req-pld-manual"
        }, send);
        const refreshed = await refreshIdentity(started.row, { send, force: true });
        const reviewed = await reconcileIdentityEvidence(refreshed, { send, archive: archiveStub, force: true });
        assert.equal(reviewed.status, "review");
        assert.equal(reviewed.reason, "IDENTITY_CORRECTION_PENDING_REVIEW");
        assert.equal(reviewed.correctionStatus, "pending_review");
        assert.ok(reviewed.correctionId);

        const detailRes = await fetch(`${base}/internal/backoffice/identity-corrections/${reviewed.correctionId}?clientId=${owner.clientId}`, {
            headers: { "X-Backoffice-Secret": bridgeKey, "X-Backoffice-Client-Id": owner.clientId }
        });
        assert.equal(detailRes.status, 200);
        const detail = (await detailRes.json()).data;
        assert.equal(detail.source, "pld_integral");
        assert.equal(detail.status, "pending_review");

        const assertion = signBackofficeOperatorAssertion({
            clientId: owner.clientId,
            operatorId: "compliance-op-1",
            operatorRole: "compliance",
            action: "identity_correction_decision",
            targetId: reviewed.correctionId
        }, OPERATOR_SECRET);

        const approveRes = await fetch(`${base}/internal/backoffice/identity-corrections/${reviewed.correctionId}/decision`, {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json",
                "X-Backoffice-Secret": bridgeKey,
                "X-Backoffice-Client-Id": owner.clientId,
                [OPERATOR_ASSERTION_HEADER]: assertion
            },
            body: JSON.stringify({
                clientId: owner.clientId,
                decision: "approve",
                operatorId: "compliance-op-1",
                operatorRole: "compliance",
                reason: "Confirmado con INE oficial y RENAPO del expediente PLD.",
                expectedProfileVersion: detail.currentProfileVersion,
                expectedProfileFingerprint: detail.currentProfileFingerprint
            })
        });
        assert.equal(approveRes.status, 200);
        const approvedData = (await approveRes.json()).data;
        assert.equal(approvedData.correction.status, "applied");
        assert.equal(approvedData.checkStatus, "verified");

        const pldAfter = await PldIdentitySession.findOne({ sessionId: started.row.sessionId }).lean();
        assert.equal(pldAfter.status, "verified");
        assert.equal(pldAfter.correctionStatus, "applied");
        const pldCase = await PldCase.findOne(owner).lean();
        assert.equal(pldCase.identitySessionId, started.row.sessionId);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("3. Concurrencia fiscal: respuesta SAT tardía tras incremento de identityVersion es rechazada con 409 RFC_IDENTITY_CHANGED", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "false",
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "synthetic-only",
        PERFECT_FLOW_ENABLE_POLLING: "false",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const originalFetch = globalThis.fetch;
    const owner = { clientId: "fiscal-race-1", websiteUsernameId: "player-race" };
    const apiKey = "api-key-race-1";

    globalThis.fetch = async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "api.verificamex.com") {
            // Simular corrección concurrente del perfil mientras la consulta SAT está en vuelo.
            await WithdrawalProfile.updateOne(owner, {
                $set: {
                    customerName: "ANA MARIA GARCIA LOPEZ",
                    lastIdentityCorrectedAt: new Date()
                },
                $inc: { identityVersion: 1 }
            });
            const reqRfc = decodeURIComponent(url.pathname.split("/").pop());
            return Response.json({
                rfc: { valor: reqRfc, es_valido: true, razon_social: "ANA MARIA GARCIA LOPEZ" }
            });
        }
        return originalFetch(input, options);
    };

    try {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        const apiPost = async (path, body, key) => {
            const r = await originalFetch(base + path, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Client-Id": owner.clientId,
                    "X-API-Key": apiKey,
                    ...(key ? { "Idempotency-Key": key } : {})
                },
                body: JSON.stringify(withProfileContactFixture(path, body))
            });
            return { status: r.status, data: await r.json() };
        };
        await apiPost("/api/v1/rfc/profile", {
            ...owner,
            customerName: "ANA MARIA GARCIA LOPEZ",
            phone: "+12025550123",
            email: "race@example.test",
            nombres: "ANA MARIA",
            apellidoPaterno: "GARCIA",
            apellidoMaterno: "LOPEZ",
            fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified",
            kycProvider: "sumsub",
            kycReferenceId: "kyc-race-1"
        });
        const bank = {
            ...owner, customerName: "ANA MARIA GARCIA LOPEZ", beneficiaryName: "ANA MARIA GARCIA LOPEZ",
            transactionId: "dep-race-1", paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await apiPost("/api/v1/deposits", bank);
        await apiPost("/api/v1/accounts/verified", bank);
        const opened = await apiPost("/api/v1/withdrawals/session", {
            ...owner, customerName: "ANA MARIA GARCIA LOPEZ", withdrawalAmount: 100, currency: "MXN"
        }, "wd-race-1");
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        const satRes = await apiPost(portal + "/validate-rfc", { clabe: CLABE, rfc: "GALA900515SAT" });
        assert.equal(satRes.status, 409, JSON.stringify(satRes.data));
        assert.equal(satRes.data.code, "RFC_IDENTITY_CHANGED");

        // El perfil NO adoptó el RFC tardío sobre identityVersion = 1.
        const profile = await WithdrawalProfile.findOne(owner).lean();
        assert.equal(profile.identityVersion, 1);
        assert.equal(profile.fiscalIdentity.rfcSource, "calculated");
        assert.equal(profile.fiscalIdentity.satValidationId ?? null, null);

        // Confirmación de versión anterior también es rechazada por hasRfcConfirmation.
        const staleSession = {
            expiresAt: new Date(Date.now() + 60_000),
            identityConfirmation: { clabe: CLABE, verificationId: "v1", verifiedAt: new Date(Date.now() - 5000), identityVersion: 0 }
        };
        assert.equal(hasRfcConfirmation(staleSession, profile, { verificationId: "v1", requiresIdentityConfirmation: true }, CLABE), false);
    } finally {
        globalThis.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("4. Catálogo de servicios independientes y sesiones compuestas: desactivar PLD no desactiva servicios contratados y firma electrónica figura pendiente", () => {
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    const overview = buildSessionCompositionOverview({
        clientId: "merchant-only-ocr",
        bankPolicy: defaultBankProviderPolicy(),
        pldPolicy: { pldEnabled: false },
        riskSettings: { ...defaultRiskPolicy(), pldEnabled: false },
        standalone: {
            policy: { clientId: "merchant-only-ocr", version: 2, services },
            configured: { ine_ocr_front: { aws: false, verificamex: true } }
        },
        env: { PLD_IDENTITY_ENABLED: "false", VERIFICAMEX_API_KEY: "configured-processor", IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY }
    });

    const bankSession = overview.sessions.find(s => s.id === "account_verification");
    const idSession = overview.sessions.find(s => s.id === "identity_verification");
    const pldSession = overview.sessions.find(s => s.id === "pld_expedient");
    const signature = overview.individualServices.find(s => s.id === "electronic_signature");
    const ocrFront = overview.individualServices.find(s => s.id === "ine_ocr_front");

    assert.equal(bankSession.requiresDeposit, false);
    assert.equal(bankSession.requiresWithdrawal, false);
    assert.equal(bankSession.createsPldExpedient, false);

    assert.equal(pldSession.enabled, false);
    assert.equal(pldSession.coverageStatus, "disabled");

    // PLD desactivado NO desactiva OCR independiente contratado.
    assert.equal(idSession.enabled, true);
    assert.equal(idSession.createsPldExpedient, false);
    assert.equal(idSession.independentFromPld, true);
    assert.deepEqual(idSession.requiredServices, ["ine_ocr_front"]);
    assert.equal(ocrFront.enabled, true);
    assert.equal(ocrFront.configured, true);

    // Firma electrónica explícitamente pendiente, nunca simulada.
    assert.equal(signature.integrated, false);
    assert.equal(signature.enabled, false);
    assert.equal(signature.observedStatus, "pending_integration");
});

test("5. Corroboración oficial parcial (sólo OCR + CURP sin campos oficiales RENAPO) jamás se auto-aplica y queda pending_review", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "synthetic-only",
        VERIFICAMEX_WEBHOOK_URL: "",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const owner = { clientId: "pld-partial-official", websiteUsernameId: "player-partial" };
    const providerId = "71000000-0000-4000-8000-000000000505";
    let intentId;
    const send = async (url, options) => {
        if (options?.method === "POST") {
            intentId = JSON.parse(options.body).optionals.perfectFlowSessionId;
            return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + providerId + "?t=fixture" });
        }
        // Respuesta parcial: sin curp_data/renapo independiente; sólo OCR frontal y CURP.
        return Response.json({
            data: {
                object: "VerificationSession",
                id: providerId,
                status: "FINISHED",
                result: 100,
                coincidence: 97,
                validations: ["INE", "CURP", "LIVENESS_DETECTION"],
                optionals: { perfectFlowSessionId: intentId },
                ocr: {
                    ocr_frontal: {
                        nombres: "JAVIER ANTONIO",
                        primer_apellido: "BENITEZ",
                        segundo_apellido: "ISLAS",
                        fecha_nacimiento: "15/05/1990",
                        vigencia: "2032"
                    }
                },
                document_data: { curp: "BEIJ900515HDFNLS09", cic: "123456789", id_ciudadano: "987654321" },
                files: { data: vmexProviderFiles }
            }
        });
    };
    try {
        const oldRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15" }).rfc;
        await WithdrawalProfile.create({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            webSiteKycStatus: "verified",
            kycProvider: "sumsub",
            kycReferenceId: "kyc-partial",
            fiscalIdentity: {
                nombres: "JAVIER ANTONIO",
                apellidoPaterno: "BENITEZ",
                apellidoMaterno: "ISAS",
                fechaNacimiento: "1990-05-15",
                rfc: oldRfc,
                rfcSource: "calculated",
                status: "generated"
            }
        });
        await AccountVerification.create({
            ...owner,
            clabe: CLABE,
            source: "external_validation",
            bankProvider: "verificamex",
            bankEvidenceConfirmed: true,
            trackingCode: "trk-partial-1",
            expectedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISAS",
            verifiedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            status: "verified"
        });
        const started = await startIdentity({
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISAS",
            idempotencyKey: "pld-partial-key",
            body: { biometricConsent: true, consentVersion },
            requestId: "req-partial"
        }, send);
        const refreshed = await refreshIdentity(started.row, { send, force: true });
        const reviewed = await reconcileIdentityEvidence(refreshed, { send, archive: archiveStub, force: true });
        assert.equal(reviewed.status, "review");
        assert.equal(reviewed.reason, "OFFICIAL_CORROBORATION_INCOMPLETE");
        assert.equal(reviewed.correctionStatus, "pending_review");

        const unchangedProfile = await WithdrawalProfile.findOne(owner).lean();
        assert.equal(unchangedProfile.customerName, "JAVIER ANTONIO BENITEZ ISAS");
        assert.equal(unchangedProfile.identityVersion || 0, 0);
    } finally {
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("6. Continuidad de la misma sesión de retiro tras corrección PLD + concurrencia fiscal en validatePldRfc + transición concurrente PLD", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "synthetic-only",
        VERIFICAMEX_WEBHOOK_URL: "",
        PERFECT_FLOW_ENABLE_POLLING: "false",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const { applyProfileCorrectionAtomic } = await import("../src/services/identityCorrection.service.js");
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    const originalFetch = globalThis.fetch;

    const owner = { clientId: "pld-continuity-1", websiteUsernameId: "player-cont" };
    const apiKey = "api-key-cont-1";
    const providerId = "71000000-0000-4000-8000-000000000606";
    let intentId;
    let simulateSatRace = false;

    globalThis.fetch = async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "api.verificamex.com") {
            if (url.pathname.includes("rfc")) {
                if (simulateSatRace) {
                    await WithdrawalProfile.updateOne(owner, { $inc: { identityVersion: 1 }, $set: { lastIdentityCorrectedAt: new Date() } });
                }
                const parsedBody = options?.body ? JSON.parse(options.body) : {};
                const reqRfc = parsedBody.rfc || decodeURIComponent(url.pathname.split("/").pop());
                return Response.json({ rfc: { valor: reqRfc, es_valido: true, razon_social: "JAVIER ANTONIO BENITEZ ISLAS" } });
            }
            if (options?.method === "POST") {
                intentId = JSON.parse(options.body).optionals.perfectFlowSessionId;
                return Response.json({ uuid: providerId, status: "OPEN", verification_url: "https://validacionidentidad.com/verify/" + providerId + "?t=fixture" });
            }
            return Response.json({
                data: {
                    object: "VerificationSession",
                    id: providerId,
                    status: "FINISHED",
                    result: 100,
                    coincidence: 97,
                    validations: ["INE", "CURP", "LIVENESS_DETECTION"],
                    optionals: { perfectFlowSessionId: intentId },
                    ocr: {
                        ocr_frontal: {
                            nombres: "JAVIER ANTONIO",
                            primer_apellido: "BENITEZ",
                            segundo_apellido: "ISLAS",
                            fecha_nacimiento: "15/05/1990",
                            vigencia: "2032",
                            domicilio: "CALLE PRUEBA 60"
                        }
                    },
                    curp_data: {
                        curp: "BEIJ900515HDFNLS09",
                        nombres: "JAVIER ANTONIO",
                        primer_apellido: "BENITEZ",
                        segundo_apellido: "ISLAS",
                        fecha_nacimiento: "1990-05-15"
                    },
                    document_data: { curp: "BEIJ900515HDFNLS09", cic: "123456789", id_ciudadano: "987654321" },
                    files: { data: vmexProviderFiles }
                }
            });
        }
        return originalFetch(input, options);
    };

    try {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        await MerchantRiskPolicy.create({
            clientId: owner.clientId,
            updatedBy: "test-fixture",
            settings: { ...defaultRiskPolicy(), pldEnabled: true, pldWithdrawalNumber: 1, pldAccumulatedAmount: 100 }
        });

        const apiPost = async (path, body, key) => {
            const r = await originalFetch(base + path, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Client-Id": owner.clientId,
                    "X-API-Key": apiKey,
                    ...(key ? { "Idempotency-Key": key } : {})
                },
                body: JSON.stringify(withProfileContactFixture(path, body))
            });
            return { status: r.status, data: await r.json() };
        };

        await apiPost("/api/v1/rfc/profile", {
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISLAS",
            phone: "+12025550199",
            email: "cont@example.test",
            nombres: "JAVIER ANTONIO",
            apellidoPaterno: "BENITEZ",
            apellidoMaterno: "ISLAS",
            fechaNacimiento: "1990-05-16",
            webSiteKycStatus: "verified",
            kycProvider: "sumsub",
            kycReferenceId: "kyc-cont-1"
        });
        const bank = {
            ...owner,
            customerName: "JAVIER ANTONIO BENITEZ ISLAS",
            beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            transactionId: "dep-cont-1",
            paymentProcessor: "configured-processor",
            amount: 1000,
            clabe: CLABE,
            confirmedData: true
        };
        await apiPost("/api/v1/deposits", bank);
        await apiPost("/api/v1/accounts/verified", bank);
        await AccountVerification.updateOne({ ...owner, clabe: CLABE }, { $set: { bankEvidenceConfirmed: true } });

        const opened = await apiPost("/api/v1/withdrawals/session", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISLAS", withdrawalAmount: 500, currency: "MXN"
        }, "wd-cont-1");
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);

        // 1. Seleccionar cuenta exige PLD primero (403 PLD_WITHDRAWAL_REQUIRED) y guarda pendingPldAccount.
        const sel1 = await apiPost(portal + "/select-account", { clabe: CLABE });
        assert.equal(sel1.status, 403);
        assert.equal(sel1.data.code, "PLD_WITHDRAWAL_REQUIRED");

        // 2. Inicia identidad PLD dentro de la misma sesión de retiro.
        const startPld = await apiPost(portal + "/pld/session", { biometricConsent: true, consentVersion }, "pld-cont-idemp-1");
        assert.ok([200, 201].includes(startPld.status), JSON.stringify(startPld.data));
        const pldId = startPld.data.data.sessionId;

        // 3. Proveedor finaliza con discrepancia de fecha de nacimiento -> queda pending_review (no se auto-aplica cambio de fecha).
        const pldRow = await PldIdentitySession.findOne({ sessionId: pldId }).lean();
        const refreshed = await refreshIdentity(pldRow, { send: globalThis.fetch, force: true });
        const reviewed = await reconcileIdentityEvidence(refreshed, { send: globalThis.fetch, archive: archiveStub, force: true });
        assert.equal(reviewed.status, "review");
        assert.ok(reviewed.correctionId);

        // 3b. Operador autorizado de Backoffice aprueba la corrección -> actualiza perfil, finaliza PLD y marca requiresRevalidation = true.
        const { getIdentityCorrectionDetail, resolveIdentityCorrection } = await import("../src/services/identityCorrection.service.js");
        const detail = await getIdentityCorrectionDetail({ clientId: owner.clientId, correctionId: reviewed.correctionId });
        const approved = await resolveIdentityCorrection({
            clientId: owner.clientId,
            correctionId: reviewed.correctionId,
            decision: "approve",
            operatorId: "op-cont-1",
            operatorRole: "admin",
            operatorAttributionMode: "signed_assertion",
            reason: "Fecha corroborada con INE oficial y RENAPO en expediente PLD.",
            expectedProfileVersion: detail.currentProfileVersion,
            expectedProfileFingerprint: detail.currentProfileFingerprint
        });
        assert.equal(approved.correction.status, "applied");
        assert.equal(approved.checkStatus, "verified");

        // 4. Polling de identidad en la MISMA sesión devuelve verified + requiresAccountRevalidation sin perder la sesión.
        const pollRes = await originalFetch(base + portal + "/pld/session/" + pldId);
        assert.equal(pollRes.status, 200);
        const pollJson = await pollRes.json();
        assert.equal(pollJson.data.verified, true);
        assert.equal(pollJson.data.requiresAccountRevalidation, true);

        // 5. Llamar a /pld/expedient antes de revalidar exige revalidación explícita (409 PLD_PORTAL_REVALIDATION_REQUIRED).
        const expBefore = await originalFetch(base + portal + "/pld/expedient");
        assert.equal(expBefore.status, 409);
        const expBeforeJson = await expBefore.json();
        assert.equal(expBeforeJson.code, "PLD_PORTAL_REVALIDATION_REQUIRED");

        // 6. Reinvocar /select-account en la MISMA sesión revalida cuenta y expediente SIN repetir OCR y SIN autorizar retiro.
        const sel2 = await apiPost(portal + "/select-account", { clabe: CLABE });
        assert.equal(sel2.status, 403);
        assert.equal(sel2.data.code, "PLD_WITHDRAWAL_REQUIRED");
        assert.ok(!sel2.data.data.pending.includes("identity"), "NO debe repetir OCR/identidad tras revalidar");

        const expAfter = await originalFetch(base + portal + "/pld/expedient");
        assert.equal(expAfter.status, 200);

        // 7. Concurrencia fiscal en validatePldRfc (ruta /pld/rfc): marcar RFC pendiente de corrección y simular cambio de identityVersion en vuelo -> 409 RFC_IDENTITY_CHANGED.
        await WithdrawalSession.updateOne(
            { sessionId: opened.data.sessionId },
            { $set: { "identityConfirmation.rfcCorrectionRequestedAt": new Date() } }
        );
        simulateSatRace = true;
        const pldRfcRace = await apiPost(portal + "/pld/rfc", { rfc: "BEIJ900515SAT" });
        assert.equal(pldRfcRace.status, 409, JSON.stringify(pldRfcRace.data));
        assert.equal(pldRfcRace.data.code, "RFC_IDENTITY_CHANGED");
        const profAfterRace = await WithdrawalProfile.findOne(owner).lean();
        assert.equal(profAfterRace.fiscalIdentity.rfcSource, "calculated");

        // 8. Transición concurrente PLD: intentar aplicar otra propuesta sobre la misma sesión PLD ya verificada -> 409 PLD_SESSION_CONCURRENT_CHANGE.
        const existingCorr = await IdentityCorrection.findOne({ clientId: owner.clientId }).lean();
        assert.equal(existingCorr.status, "applied");
        await assert.rejects(
            () => applyProfileCorrectionAtomic({
                clientId: owner.clientId,
                correctionId: existingCorr.correctionId,
                authorizationType: "official_corroborated",
                env: process.env
            }),
            err => err.status === 409 && ["IDENTITY_CORRECTION_ALREADY_RESOLVED", "PLD_SESSION_CONCURRENT_CHANGE"].includes(err.code)
        );
    } finally {
        globalThis.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});
