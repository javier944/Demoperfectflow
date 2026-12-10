/** Pruebas de regresión QA Ciclo 2 (Etapa C2-3 API): #17, #24, #28, #33, #35, #36, #37, #39, #40. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import IdentityCorrection from "../src/models/IdentityCorrection.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import StandaloneLivenessSession from "../src/models/StandaloneLivenessSession.js";
import IdentityVerificationSession from "../src/models/IdentityVerificationSession.js";
import app from "../src/app.js";
import MerchantProductPolicy from "../src/models/MerchantProductPolicy.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { saveMerchantProductPolicy, buildDefaultMerchantProductPolicy } from "../src/services/merchantProductPolicy.service.js";
import {
    createIdentityVerificationSession,
    executeIdentitySessionStep,
    getIdentityVerificationSession,
    retryIdentitySessionNotification,
    syncPackageCommercialBilling
} from "../src/services/identityVerificationSession.service.js";
import { getIdentityCorrectionEvidence, applyProfileCorrectionAtomic, computeProfileIdentityFingerprint } from "../src/services/identityCorrection.service.js";
import { completeAwsIdentity } from "../src/services/pldAwsIdentity.service.js";
import { sealEvidence, evidenceKey, encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

const EVIDENCE_KEY = "c".repeat(64);
const ADMIN_ACTOR = { userId: "ent-admin-c2s3", username: "ent.admin", role: "admin" };
const VALID_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x33), Buffer.from([0xff, 0xd9])]);

test("#33 (API) — Activación de aserción de operador rechaza versiones obsoletas (409 OPERATOR_ASSERTION_STALE_VERSION)", async () => {
    const env = {
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: "infra-secret-synth-0123456789abcdef",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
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

    try {
        const clientId = "merchant-ver-33";
        await BackofficeBridgeCredential.create({
            clientId,
            secretHash: "1".repeat(64),
            active: true,
            operatorAssertionConfigured: false,
            operatorAssertionVersion: 0
        });
        const headers = {
            "Content-Type": "application/json",
            "X-Backoffice-Secret": env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET
        };

        // Activar v2 primero (simula v2 llegando antes que un reintento rezagado de v1).
        const resV2 = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}/operator-assertion`, {
            method: "PUT", headers,
            body: JSON.stringify({ operatorAssertionSecret: "2".repeat(64), operatorAssertionVersion: 2 })
        });
        assert.equal(resV2.status, 200);
        const bodyV2 = await resV2.json();
        assert.equal(bodyV2.data.operatorAssertionVersion, 2);

        // Reintento tardío de v1 DEBE rechazarse con 409 OPERATOR_ASSERTION_STALE_VERSION sin sobrescribir v2.
        const resV1 = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}/operator-assertion`, {
            method: "PUT", headers,
            body: JSON.stringify({ operatorAssertionSecret: "3".repeat(64), operatorAssertionVersion: 1 })
        });
        assert.equal(resV1.status, 409);
        const bodyV1 = await resV1.json();
        assert.equal(bodyV1.code, "OPERATOR_ASSERTION_STALE_VERSION");

        const stored = await BackofficeBridgeCredential.findOne({ clientId }).lean();
        assert.equal(stored.operatorAssertionVersion, 2);
    } finally {
        server.close();
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("#24 y #17 — Evidencia explícita sin imagen archivada en corrección OCR independiente y rechazo de lease PLD expirado", async () => {
    const env = { PLD_EVIDENCE_KEY: EVIDENCE_KEY, IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-ev-24";
    const userId = "user-ev-24";

    try {
        const checkId = randomUUID();
        await WithdrawalIdentityCheck.create({
            clientId, websiteUsernameId: userId, checkId, sessionId: randomUUID(), clabe: "012180001234567895",
            policyFingerprint: "pf-24", subjectFingerprint: "sf-24",
            status: "review", services: ["ine_ocr_front"], completed: ["ine_ocr_front"]
        });
        const correctionId = randomUUID();
        const payload = {
            before: { customerName: "ANA LOPEZ", nombres: "ANA", apellidoPaterno: "LOPEZ", apellidoMaterno: "GARCIA", fechaNacimiento: "1990-05-15", curp: "LOGA900515MDFRRL09", rfc: "LOGA900515741" },
            proposed: { legalName: "ANA MARIA LOPEZ GARCIA", nombres: "ANA MARIA", apellidoPaterno: "LOPEZ", apellidoMaterno: "GARCIA", fechaNacimiento: "1990-05-15", curp: "LOGA900515MDFRRL09", calculatedRfc: "LOGA900515741" }
        };
        const sealed = sealEvidence(
            Buffer.from(JSON.stringify(payload)),
            JSON.stringify([clientId, userId, correctionId, "identity_correction"]),
            evidenceKey(EVIDENCE_KEY)
        ).toString("base64");
        await IdentityCorrection.create({
            clientId, websiteUsernameId: userId, correctionId, checkId,
            sessionId: randomUUID(), profileFingerprintBefore: "fp-before-24",
            source: "withdrawal_identity", status: "pending_review",
            severity: "minor_name",
            evidenceRefs: { ine_ocr_front: randomUUID(), backEvidenceValid: true },
            encryptedPayload: sealed
        });

        const ev = await getIdentityCorrectionEvidence({ clientId, correctionId, env });
        assert.equal(ev.originalImageArchived, false);
        assert.equal(ev.linkedFiles.length, 0);
        assert.match(ev.evidenceArchiveNote, /descarta la imagen original|no existe archivo fotográfico/i);

        // #17: Lease PLD expirado es rechazado dentro de la transacción de auto-aplicación.
        const pldSessionId = randomUUID();
        const expiredLease = new Date(Date.now() - 5000);
        await PldIdentitySession.create({
            clientId, websiteUsernameId: userId, sessionId: pldSessionId,
            idempotencyKey: "pld-exp-lease-1", consent: { acceptedAt: new Date(), noticeVersion: "v1" },
            providerId: "aws-pld-exp", providerMode: "aws_verificamex_hybrid", status: "verifying",
            customerName: "ANA TEST", processingUntil: expiredLease, evidenceStatus: "complete"
        });
        const profile17 = await WithdrawalProfile.create({
            clientId, websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA",
            webSiteKycStatus: "verified", kycReferenceId: "kyc-17", kycProvider: "sumsub", identityVersion: 0,
            fiscalIdentity: {
                nombres: "ANA", apellidoPaterno: "LOPEZ", apellidoMaterno: "GARCIA",
                fechaNacimiento: "1990-05-15", rfc: "LOGA900515741", rfcSource: "calculated"
            }
        });
        const corrPldId = randomUUID();
        const sealedPld = sealEvidence(
            Buffer.from(JSON.stringify(payload)),
            JSON.stringify([clientId, userId, corrPldId, "identity_correction"]),
            evidenceKey(EVIDENCE_KEY)
        ).toString("base64");
        await IdentityCorrection.create({
            clientId, websiteUsernameId: userId, correctionId: corrPldId,
            checkId: "pld:" + pldSessionId,
            sessionId: randomUUID(), profileFingerprintBefore: computeProfileIdentityFingerprint(profile17, ""),
            pldIdentitySessionId: pldSessionId, source: "pld_integral", status: "pending_review",
            severity: "minor_name",
            evidenceRefs: { ine_ocr_front: "ok", officialIneValid: true, officialCurpValid: true },
            encryptedPayload: sealedPld
        });
        await assert.rejects(
            () => applyProfileCorrectionAtomic({
                clientId, correctionId: corrPldId, authorizationType: "official_corroborated",
                expectedPldLeaseUntil: expiredLease, env
            }),
            err => err.status === 409 && err.code === "PLD_SESSION_LEASE_CHANGED"
        );
    } finally {
        memory.restore();
    }
});

test("#28 — pldAwsIdentity conserva la traza real de Bedrock (primario y rescate) en PldIdentitySession.providerSteps, nunca etiqueta Bedrock como Textract", async () => {
    const env = {
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        AWS_IDENTITY_ENABLED: "true",
        AWS_ACCESS_KEY_ID: "configured-processor",
        AWS_SECRET_ACCESS_KEY: "configured-processor",
        AWS_REGION: "us-east-1",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_INE_OCR_ENGINE: "bedrock",
        AWS_BEDROCK_OCR_APPROVED: "true",
        AWS_BEDROCK_OCR_MODEL_ID: "us.amazon.nova-pro-v1:0",
        AWS_BEDROCK_REGION: "us-east-1",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const memory = installMemoryDatabase(Object.values(mongoose.models));

    try {
        const clientId = "merchant-ocr-28";
        const userId = "user-ocr-28";
        const sessionId = randomUUID();
        const createdPld = await PldIdentitySession.create({
            clientId, websiteUsernameId: userId, sessionId,
            idempotencyKey: "pld-aws-28-key",
            consent: { acceptedAt: new Date(), noticeVersion: "v1" },
            providerId: "aws-liveness-28",
            providerMode: "aws_only",
            status: "open",
            customerName: "ANA LOPEZ GARCIA",
            awsLivenessSessionId: "11111111-2222-4333-8444-555555555555",
            awsLivenessRegion: "us-east-1"
        });

        const bedrockClient = {
            send: async cmd => {
                const text = cmd?.input?.messages?.[0]?.content?.find(c => c.text)?.text || "";
                const isBack = /reverso|mrz/i.test(text);
                const json = isBack
                    ? { mrz_line_1: "IDMEX1234567890<<1234567890123", mrz_line_2: "9005152M3012315MEX<<<<<<<<<<<4" }
                    : { nombres: "ANA", primer_apellido: "LOPEZ", segundo_apellido: "GARCIA", fecha_nacimiento: "15/05/1990", curp: "LOGA900515MDFRRL09", vigencia: "2030" };
                return {
                    output: { message: { content: [{ text: JSON.stringify(json) }] } },
                    usage: { inputTokens: 1200, outputTokens: 180, totalTokens: 1380 }
                };
            },
            destroy() {}
        };
        const rekognitionClient = {
            send: async cmd => {
                const name = cmd.constructor.name;
                if (name === "GetFaceLivenessSessionResultsCommand") {
                    return { Status: "SUCCEEDED", Confidence: 96, ReferenceImage: { Bytes: VALID_JPEG }, AuditImages: [{ Bytes: VALID_JPEG }] };
                }
                return { FaceMatches: [{ Similarity: 98.5 }] };
            },
            destroy() {}
        };

        const savedRow = await completeAwsIdentity(
            createdPld.toObject ? createdPld.toObject() : createdPld,
            {
                frontImage: { mimeType: "image/jpeg", base64: VALID_JPEG.toString("base64") },
                backImage: { mimeType: "image/jpeg", base64: VALID_JPEG.toString("base64") }
            },
            {
                aws: { bedrockClient, rekognitionClient, livenessClient: rekognitionClient, env },
                storeEvidenceBytes: async (_row, meta) => ({ storageId: "st-" + meta.id, type: meta.file_type, mimeType: meta.mime_type, size: meta.size })
            }
        );
        const ocrSteps = (savedRow?.providerSteps || []).filter(s => ["ine_ocr_front", "ine_ocr_back"].includes(s.step));
        assert.ok(ocrSteps.length >= 1, "Debe registrar pasos OCR reales");
        assert.ok(ocrSteps.every(s => s.engine === "bedrock"), `Todos los pasos OCR deben quedar con engine=bedrock, recibido: ${JSON.stringify(ocrSteps)}`);
        assert.ok(ocrSteps.every(s => s.modelId === "us.amazon.nova-pro-v1:0"));
        assert.ok(ocrSteps.every(s => s.usage?.inputTokens === 1200 && s.usage?.outputTokens === 180));
    } finally {
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("#35, #37, #39 y #40 — Lease concurrente webhook, paso condicional no evaluado, cambio de perfil bloquea reuso y paquete sólo factura al concluir", async () => {
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PERFECT_FLOW_WEBHOOK_SIGNING_SECRET: "d".repeat(64),
        VERIFICAMEX_API_KEY: "configured-processor",
        NODE_ENV: "test"
    };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-c2s3";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.face_liveness = { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hs3", actor: ADMIN_ACTOR,
            reason: "Activar OCR, CURP y liveness para pruebas C2-3", changedAt: new Date()
        });
        const def = buildDefaultMerchantProductPolicy({ standaloneServices: services, pldActive: false });
        await saveMerchantProductPolicy(clientId, {
            expectedVersion: 0, changeId: randomUUID(), reason: "Activar modalidad package en sesión compuesta",
            services: def.services,
            sessions: { ...def.sessions, identity_verification: { contracted: true, enabled: true } },
            sessionBillingModes: { identity_verification: "package" },
            webhookPolicy: { allowedOrigins: ["https://merchant.example.com"] }
        }, ADMIN_ACTOR);

        // #37: Paso condicional pendiente de evaluación NO puede ejecutarse fuera de orden (409 IDENTITY_SESSION_CONDITION_PENDING).
        const condSess = await createIdentityVerificationSession({
            clientId, idempotencyKey: "cond-order-001",
            body: {
                websiteUsernameId: "user-cond-1",
                requiredServices: ["ine_ocr_front"],
                conditionalServices: ["curp_renapo"],
                conditionalRules: [{ serviceId: "curp_renapo", when: { step: "ine_ocr_front", status: "completed" } }],
                webhookUrl: "https://merchant.example.com/webhooks/id"
            }
        }, { env });
        await assert.rejects(
            () => executeIdentitySessionStep({ clientId, sessionId: condSess.session.sessionId, serviceId: "curp_renapo", body: {} }, { env }),
            err => err.status === 409 && err.code === "IDENTITY_SESSION_CONDITION_PENDING"
        );

        // #40: Tras ejecutar sólo 1 de 2 pasos (sesión sigue in_progress), NO debe existir ningún BillingEvent billable prematuro.
        const step1 = await executeIdentitySessionStep({
            clientId, sessionId: condSess.session.sessionId, serviceId: "ine_ocr_front",
            body: { consent: true, image: { mimeType: "image/jpeg", base64: VALID_JPEG.toString("base64") } }
        }, {
            env,
            standaloneDeps: { execute: async () => ({ fullName: "ANA TEST", curp: "GALA900515MDFRRL09" }) }
        });
        assert.equal(step1.session.status, "in_progress");
        const eventsWhileOpen = await BillingEvent.find({ clientId }).lean();
        assert.equal(eventsWhileOpen.length, 0, "NO debe facturar paquete mientras la sesión sigue in_progress");

        // Simular fallo en primer envío de webhook + fallo transitorio de billing, luego comprobar reconciliación idempotente en GET y lease exclusivo en 2 reintentos concurrentes (#35 + #40).
        let webhookSent = 0;
        let failFirstWebhook = true;
        const slowWebhook = async () => {
            webhookSent += 1;
            await new Promise(r => setTimeout(r, 35));
            if (failFirstWebhook) {
                failFirstWebhook = false;
                throw new Error("WEBHOOK_DOWN");
            }
            return { delivered: true };
        };

        let billingCalls = 0;
        const failingBillingOnce = {
            findOne: (...args) => BillingEvent.findOne(...args),
            updateOne: async (...args) => {
                billingCalls += 1;
                if (billingCalls === 1) throw new Error("TRANSIENT_BILLING_ERR");
                return BillingEvent.updateOne(...args);
            }
        };

        const step2 = await executeIdentitySessionStep({
            clientId, sessionId: condSess.session.sessionId, serviceId: "curp_renapo",
            body: { consent: true, curp: "GALA900515MDFRRL09" }
        }, {
            env,
            billingStore: failingBillingOnce,
            deliverWebhook: slowWebhook,
            standaloneDeps: { execute: async () => ({ checked: true, valid: true, curp: "GALA900515MDFRRL09" }) }
        });
        assert.equal(step2.session.status, "completed");
        assert.equal(step2.session.notificationStatus, "failed");
        assert.equal((await BillingEvent.find({ clientId }).lean()).length, 0, "Fallo transitorio dejó pendiente la sincronización comercial");

        // Consulta GET reconcilia idempotentemente el evento de paquete (#40).
        await getIdentityVerificationSession({ clientId, sessionId: condSess.session.sessionId }, { env });
        const reconciledEvents = await BillingEvent.find({ clientId }).lean();
        assert.equal(reconciledEvents.length, 1);
        assert.equal(reconciledEvents[0].eventType, "identity_verification_session");
        assert.equal(reconciledEvents[0].providerExecution.steps.length, 2);

        // #35: Dos reintentos simultáneos -> sólo 1 adquiere el lease exclusivo y dispara webhook (webhookSent pasa de 1 a 2, nunca a 3).
        await Promise.all([
            retryIdentitySessionNotification({ clientId, sessionId: condSess.session.sessionId }, { env, deliverWebhook: slowWebhook }),
            retryIdentitySessionNotification({ clientId, sessionId: condSess.session.sessionId }, { env, deliverWebhook: slowWebhook })
        ]);
        assert.equal(webhookSent, 2, "El lease exclusivo debe impedir envíos simultáneos duplicados");

        // #39: Si cambió el perfil del usuario (identityVersion incrementó), NO se reutiliza evidencia previa.
        await WithdrawalProfile.create({
            clientId, websiteUsernameId: "user-cond-1", customerName: "ANA TEST CORREGIDA",
            webSiteKycStatus: "verified", identityVersion: 2, lastIdentityCorrectedAt: new Date(Date.now() + 1000)
        });
        const afterChange = await createIdentityVerificationSession({
            clientId, idempotencyKey: "reuse-after-change-002",
            body: { websiteUsernameId: "user-cond-1", requiredServices: ["ine_ocr_front"], reuseValidSteps: true }
        }, { env });
        assert.equal(afterChange.session.steps[0].status, "pending");
        assert.equal(afterChange.session.steps[0].reuseSkippedReason, "PRIOR_EVIDENCE_IDENTITY_CHANGED");

        // #40 liveness cancelado antes de contactar proveedor -> 0 pasos técnicos fabricados y 0 eventos billable.
        const liveSess = await createIdentityVerificationSession({
            clientId, idempotencyKey: "live-cancel-003",
            body: { websiteUsernameId: "user-live-cancel", requiredServices: ["face_liveness"] }
        }, { env });
        const cancelledLiveId = randomUUID();
        const fakeLive = {
            create: async () => ({ sessionId: cancelledLiveId, status: "prepared", provider: "aws", verified: false, expiresAt: new Date(Date.now() + 60000) }),
            status: async () => ({ sessionId: cancelledLiveId, status: "cancelled", provider: "aws", verified: false, evidenceCount: 0 })
        };
        await executeIdentitySessionStep({ clientId, sessionId: liveSess.session.sessionId, serviceId: "face_liveness", body: {} }, { env, livenessService: fakeLive });
        const afterCancel = await getIdentityVerificationSession({ clientId, sessionId: liveSess.session.sessionId }, { env, livenessService: fakeLive });
        assert.equal(afterCancel.status, "review");
        const eventsAfterCancel = await BillingEvent.find({ clientId, referenceId: liveSess.session.sessionId }).lean();
        assert.equal(eventsAfterCancel.length, 0, "Cancelación previa de liveness no debe fabricar intento técnico ni cargo comercial");

        // #34 caso adverso: snapshot rezagado (v2 con 2 pasos) que llega DESPUÉS de v3 (3 pasos) NUNCA sobrescribe v3.
        const advSessId = randomUUID();
        const tNow = new Date();
        const stepA = { provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: tNow };
        const stepB = { provider: "aws", service: "ine_ocr_back", status: "accepted", quantity: 1, occurredAt: tNow };
        const stepC = { provider: "verificamex", service: "curp_renapo", status: "accepted", quantity: 1, occurredAt: tNow };
        const snapV3 = {
            sessionId: advSessId, sessionVersion: 3, clientId, websiteUsernameId: "user-adv-34",
            billingMode: "package", billingReference: `identity_verification_session:${advSessId}`,
            policyVersion: 1, status: "completed",
            steps: [{ technicalSteps: [stepA] }, { technicalSteps: [stepB] }, { technicalSteps: [stepC] }]
        };
        const snapV2Late = {
            sessionId: advSessId, sessionVersion: 2, clientId, websiteUsernameId: "user-adv-34",
            billingMode: "package", billingReference: `identity_verification_session:${advSessId}`,
            policyVersion: 1, status: "completed",
            steps: [{ technicalSteps: [stepA] }, { technicalSteps: [stepB] }]
        };
        await syncPackageCommercialBilling(snapV3);
        await syncPackageCommercialBilling(snapV2Late);
        const advEvent = await BillingEvent.findOne({ clientId, billingKey: `identity_verification_session:${advSessId}` }).lean();
        assert.equal(advEvent.providerExecution.sessionVersion, 3);
        assert.equal(advEvent.providerExecution.steps.length, 3, "Snapshot anterior v2 NO debe sobrescribir los 3 pasos de v3");
    } finally {
        memory.restore();
    }
});

test("#36 — GET /state tras recarga cuando identidad independiente ya está ready=true avanza al pendiente PLD (RFC) sin reabrir identidad", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        VERIFICAMEX_API_KEY: "configured-processor",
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

    const clientId = "merchant-ready-36";
    const apiKey = "api-key-ready-36";
    const userId = "user-ready-36";
    const clabe = "012180001234567895";

    try {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        const standaloneServices = defaultStandaloneIdentityServices();
        standaloneServices.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services: standaloneServices, changeId: randomUUID(), payloadHash: "hr36", actor: ADMIN_ACTOR,
            reason: "Activar OCR independiente junto con PLD", changedAt: new Date()
        });
        await MerchantRiskPolicy.create({
            clientId, version: 1, updatedBy: "test-admin",
            settings: {
                ...defaultRiskPolicy(), pldEnabled: true, pldWithdrawalNumber: 1,
                withdrawalIdentityEnabled: true, withdrawalIdentityServices: { ine_ocr_front: true }
            }
        });
        const headers = { "Content-Type": "application/json", "X-Client-Id": clientId, "X-API-Key": apiKey };
        const pldIdSessionId = randomUUID();
        const identityRow = {
            clientId, websiteUsernameId: userId, sessionId: pldIdSessionId,
            idempotencyKey: "pld-36-key", consent: { acceptedAt: new Date(), noticeVersion: "v1" },
            providerId: "prov-pld-36", providerMode: "verificamex_v3", status: "verified",
            customerName: "ANA LOPEZ GARCIA", verifiedAt: new Date()
        };
        const sealedIdentity = encryptJson(
            { legalName: "ANA LOPEZ GARCIA", expiryYear: new Date().getUTCFullYear() + 2, curp: "LOGA900515MDFRRL09" },
            evidenceContext(identityRow, "identity")
        );
        await PldIdentitySession.create({ ...identityRow, identity: sealedIdentity });
        await PldCase.create({ clientId, websiteUsernameId: userId, identitySessionId: pldIdSessionId });

        await fetch(`${base}/api/v1/rfc/profile`, {
            method: "POST", headers,
            body: JSON.stringify({
                websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA",
                phone: "+12025550126", email: "ready36@example.test", registrationIp: "198.51.100.10",
                nombres: "ANA", apellidoPaterno: "LOPEZ", apellidoMaterno: "GARCIA",
                fechaNacimiento: "1990-05-15", webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "prov-pld-36"
            })
        });
        const bank = {
            websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA", transactionId: "tx-36",
            paymentProcessor: "configured-processor", amount: 1000, beneficiaryName: "ANA LOPEZ GARCIA",
            clabe, confirmedData: true, rfc: "LOGA900515741", gameIp: "198.51.100.20"
        };
        await fetch(`${base}/api/v1/deposits`, { method: "POST", headers, body: JSON.stringify(bank) });
        await fetch(`${base}/api/v1/accounts/verified`, { method: "POST", headers, body: JSON.stringify(bank) });
        await FiscalRfcValidation.create({
            clientId, websiteUsernameId: userId, sessionId: "prev-36", kycReferenceId: "prov-pld-36",
            rfc: "LOGA900515741", status: "unavailable", provider: "verificamex_sat", checkedAt: new Date()
        });

        const sessRes = await fetch(`${base}/api/v1/withdrawals/session`, {
            method: "POST", headers: { ...headers, "Idempotency-Key": "wd-36-1" },
            body: JSON.stringify({ websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA", withdrawalAmount: 500, currency: "MXN", gameIp: "198.51.100.20" })
        });
        const sessBody = await sessRes.json();
        const portalKey = sessBody.portalKey || sessBody.sessionId;

        // Paso 1: antes de completar identidad independiente -> identity_check_required.
        const beforeRes = await fetch(`${base}/withdrawal-api/${portalKey}/select-account`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clabe })
        });
        assert.equal((await beforeRes.json()).scenario, "identity_check_required");

        // Ejecutar POST /identity-check/document para crear la verificación ligada a la sesión y marcarla verified (ready=true).
        const docRes = await fetch(`${base}/withdrawal-api/${portalKey}/identity-check/document`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                consent: true,
                side: "front",
                image: { mimeType: "image/jpeg", base64: VALID_JPEG.toString("base64") }
            })
        });
        assert.equal(docRes.status, 200);
        const frontOpId = randomUUID();
        await StandaloneIdentityOperation.create({
            clientId, websiteUsernameId: userId, serviceId: "ine_ocr_front",
            idempotencyKey: "wd-ic-36-op", operationId: frontOpId, status: "completed",
            payloadHash: "p36", policyVersion: 1, provider: "verificamex",
            encryptedResult: "sealed-synth-ok",
            consentAt: new Date(), completedAt: new Date()
        });
        await WithdrawalIdentityCheck.updateOne(
            { clientId, websiteUsernameId: userId },
            {
                $set: {
                    status: "verified",
                    completed: ["ine_ocr_front"],
                    expiryYear: new Date().getUTCFullYear() + 3,
                    operationRefs: { ine_ocr_front: frontOpId },
                    verifiedAt: new Date()
                }
            }
        );
        // Al recargar GET /state -> DEBE avanzar a pld_required (pendiente RFC/expediente), NUNCA reabrir identity_check_required.
        const afterReload = await fetch(`${base}/withdrawal-api/${portalKey}/state`);
        const afterBody = await afterReload.json();
        assert.equal(afterBody.scenario, "pld_required", `Esperado pld_required tras completar identidad independiente, recibido ${afterBody.scenario}`);
        assert.ok(afterBody.data?.pending?.includes("rfc"));
    } finally {
        server.close();
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("#41, #42, #44, #45 y #46 — Webhook autorizado + firma independiente, versión puente/operador, vigencia liveness en reuso, CSP portal y paso hijo fallido en paquete", async () => {
    const WEBHOOK_SECRET = "f".repeat(64);
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
        PERFECT_FLOW_WEBHOOK_SIGNING_SECRET: WEBHOOK_SECRET,
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: "e".repeat(64),
        PERFECT_FLOW_PORTAL_EMBED_ORIGINS: "http://127.0.0.1:4100",
        VERIFICAMEX_API_KEY: "configured-processor",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        NODE_ENV: "test"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    Object.assign(process.env, env);
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-c6-all";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.face_liveness = { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 };

    const server = await new Promise(resolve => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hc6", actor: ADMIN_ACTOR,
            reason: "Activar OCR, CURP y liveness para pruebas Cut 6", changedAt: new Date()
        });
        const def = buildDefaultMerchantProductPolicy({ standaloneServices: services, pldActive: false });
        await saveMerchantProductPolicy(clientId, {
            expectedVersion: 0, changeId: randomUUID(), reason: "Configurar paquete y origen webhook autorizado",
            services: def.services,
            sessions: { ...def.sessions, identity_verification: { contracted: true, enabled: true } },
            sessionBillingModes: { identity_verification: "package" },
            webhookPolicy: { allowedOrigins: ["https://hooks.authorized.test"] }
        }, ADMIN_ACTOR);

        // #41a: Destino webhook fuera de orígenes autorizados del comercio -> 403 WEBHOOK_DESTINATION_NOT_AUTHORIZED.
        await assert.rejects(
            () => createIdentityVerificationSession({
                clientId, idempotencyKey: "wh-unauth-1",
                body: { websiteUsernameId: "u41", requiredServices: ["curp_renapo"], webhookUrl: "https://evil.example.org/hook" }
            }, { env }),
            err => err.status === 403 && err.code === "WEBHOOK_DESTINATION_NOT_AUTHORIZED"
        );

        // #41b: Secreto de firma ausente o igual a clave de cifrado de evidencias -> 503 WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED.
        await assert.rejects(
            () => createIdentityVerificationSession({
                clientId, idempotencyKey: "wh-nosecret-1",
                body: { websiteUsernameId: "u41", requiredServices: ["curp_renapo"], webhookUrl: "https://hooks.authorized.test/cb" }
            }, { env: { ...env, PERFECT_FLOW_WEBHOOK_SIGNING_SECRET: EVIDENCE_KEY } }),
            err => err.status === 503 && err.code === "WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED"
        );

        // #41c: Destino autorizado + secreto independiente genera firma HMAC con secreto independiente (nunca clave de evidencia).
        let capturedWebhook = null;
        const okWh = await createIdentityVerificationSession({
            clientId, idempotencyKey: "wh-ok-001",
            body: { websiteUsernameId: "u41", requiredServices: ["curp_renapo"], webhookUrl: "https://hooks.authorized.test/cb" }
        }, { env });
        await executeIdentitySessionStep({
            clientId, sessionId: okWh.session.sessionId, serviceId: "curp_renapo",
            body: { consent: true, curp: "GALA900515MDFRRL09" }
        }, {
            env,
            standaloneDeps: { execute: async () => ({ valid: true, checked: true, curp: "GALA900515MDFRRL09" }) },
            deliverWebhook: async params => { capturedWebhook = params; return { delivered: true, status: 200 }; }
        });
        assert.ok(capturedWebhook);
        assert.equal(capturedWebhook.signingSecret, WEBHOOK_SECRET);
        assert.ok(capturedWebhook.signature.startsWith("sha256="));

        // #42: Ruta completa PUT /bridge-credentials/:clientId participa en la transición monotónica de operatorAssertionVersion.
        const infraHeaders = { "Content-Type": "application/json", "X-Backoffice-Secret": env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET };
        const bridgeSecret = "1".repeat(64);
        const opV2 = "2".repeat(64);
        const opV1 = "3".repeat(64);
        const initBridge = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}`, {
            method: "PUT", headers: infraHeaders,
            body: JSON.stringify({ secret: bridgeSecret, operatorAssertionSecret: opV2, operatorAssertionVersion: 2 })
        });
        assert.equal(initBridge.status, 200);
        const initBridgeBody = await initBridge.json();
        assert.equal(initBridgeBody.data.operatorAssertionVersion, 2);

        const staleBridge = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}`, {
            method: "PUT", headers: infraHeaders,
            body: JSON.stringify({ secret: bridgeSecret, operatorAssertionSecret: opV1, operatorAssertionVersion: 1 })
        });
        assert.equal(staleBridge.status, 409);
        assert.equal((await staleBridge.json()).code, "OPERATOR_ASSERTION_STALE_VERSION");

        // #49: Misma versión (v2) con secreto DISTINTO debe rechazarse (409 OPERATOR_ASSERTION_VERSION_CONFLICT); con mismo secreto es reintento idempotente (200).
        const sameVerDiffSecret = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}`, {
            method: "PUT", headers: infraHeaders,
            body: JSON.stringify({ secret: bridgeSecret, operatorAssertionSecret: "4".repeat(64), operatorAssertionVersion: 2 })
        });
        assert.equal(sameVerDiffSecret.status, 409);
        assert.equal((await sameVerDiffSecret.json()).code, "OPERATOR_ASSERTION_VERSION_CONFLICT");

        const sameVerDiffIsolated = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}/operator-assertion`, {
            method: "PUT", headers: infraHeaders,
            body: JSON.stringify({ operatorAssertionSecret: "4".repeat(64), operatorAssertionVersion: 2 })
        });
        assert.equal(sameVerDiffIsolated.status, 409);
        assert.equal((await sameVerDiffIsolated.json()).code, "OPERATOR_ASSERTION_VERSION_CONFLICT");

        const sameVerIdempotent = await fetch(`${base}/internal/backoffice/bridge-credentials/${clientId}/operator-assertion`, {
            method: "PUT", headers: infraHeaders,
            body: JSON.stringify({ operatorAssertionSecret: opV2, operatorAssertionVersion: 2 })
        });
        assert.equal(sameVerIdempotent.status, 200);

        // #44: Corrección de identidad DURANTE una prueba de vida invalida reuso aunque resultObservedAt sea posterior a lastIdentityCorrectedAt.
        const now = Date.now();
        await WithdrawalProfile.create({
            clientId, websiteUsernameId: "u44", customerName: "ANA CORREGIDA",
            identityVersion: 3, lastIdentityCorrectedAt: new Date(now - 2000)
        });
        await StandaloneLivenessSession.create({
            clientId, websiteUsernameId: "u44", sessionId: randomUUID(), idempotencyKey: "live-44-stale",
            requestHash: "rh44", policyVersion: 1, timeoutSeconds: 20, provider: "aws", status: "verified",
            tokenHash: "a".repeat(64), sealedToken: "sealed", expiresAt: new Date(now + 600000),
            profileIdentityVersion: 2,
            profileSnapshotAt: new Date(now - 5000),
            resultObservedAt: new Date(now - 500),
            evidenceCount: 2
        });
        const liveReuse = await createIdentityVerificationSession({
            clientId, idempotencyKey: "live-44-reuse",
            body: { websiteUsernameId: "u44", requiredServices: ["face_liveness"], reuseValidSteps: true }
        }, { env });
        assert.equal(liveReuse.session.steps[0].status, "pending");
        assert.equal(liveReuse.session.steps[0].reuseSkippedReason, "PRIOR_EVIDENCE_IDENTITY_CHANGED");

        // #44b: Si falla la lectura del perfil, no reutilizar evidencia previa.
        const liveProfileErr = await createIdentityVerificationSession({
            clientId, idempotencyKey: "live-44-err",
            body: { websiteUsernameId: "u44", requiredServices: ["face_liveness"], reuseValidSteps: true }
        }, { env, profileStore: { findOne: () => { throw new Error("DB_READ_FAIL"); } } });
        assert.equal(liveProfileErr.session.steps[0].status, "pending");
        assert.equal(liveProfileErr.session.steps[0].reuseSkippedReason, "PROFILE_VERIFICATION_UNAVAILABLE");

        // #45: HTML de /identity-session/:id sirve estilos, imágenes e iframe embebible (NO CSP restrictivo del worker OCR).
        const htmlRes = await fetch(`${base}/identity-session/${randomUUID()}`);
        assert.equal(htmlRes.status, 200);
        const csp = htmlRes.headers.get("content-security-policy") || "";
        assert.ok(!csp.includes("default-src 'none'"), `CSP no debe bloquear estilos/imágenes: ${csp}`);
        assert.ok(csp.includes("style-src 'self'"), `CSP debe permitir style-src 'self': ${csp}`);
        assert.ok(csp.includes("frame-ancestors http://127.0.0.1:4100"), `CSP debe permitir frame-ancestors autorizado: ${csp}`);
        assert.ok(csp.includes("frame-src 'self'"), `CSP debe permitir liveness embebido del mismo origen: ${csp}`);

        // #46: En paquete compuesto, si OCR aprueba y CURP falla con IDENTITY_SERVICE_UNAVAILABLE, el evento de paquete conserva ambos pasos (incluido el paso fallido/incierto).
        const pkgSess = await createIdentityVerificationSession({
            clientId, idempotencyKey: "pkg-46-fail",
            body: { websiteUsernameId: "u46", requiredServices: ["ine_ocr_front", "curp_renapo"] }
        }, { env });
        await executeIdentitySessionStep({
            clientId, sessionId: pkgSess.session.sessionId, serviceId: "ine_ocr_front",
            body: { consent: true, image: { mimeType: "image/jpeg", base64: VALID_JPEG.toString("base64") } }
        }, {
            env,
            standaloneDeps: { execute: async () => ({ fullName: "ANA TEST", curp: "GALA900515MDFRRL09" }) }
        });
        await assert.rejects(
            () => executeIdentitySessionStep({
                clientId, sessionId: pkgSess.session.sessionId, serviceId: "curp_renapo",
                body: { consent: true, curp: "GALA900515MDFRRL09" }
            }, {
                env,
                standaloneDeps: {
                    execute: async () => {
                        throw Object.assign(new Error("PROVIDER_TIMEOUT"), { code: "TIMEOUT", requestNotSentConfirmed: false });
                    }
                }
            }),
            err => err.code === "IDENTITY_SERVICE_UNAVAILABLE"
        );
        const pkgBilling = await BillingEvent.findOne({ clientId, referenceId: pkgSess.session.sessionId }).lean();
        assert.ok(pkgBilling, "Debe existir evento de paquete al llegar a estado terminal review");
        const stepServices = (pkgBilling.providerExecution?.steps || []).map(s => s.service);
        assert.ok(stepServices.includes("ine_ocr_front"), "Debe incluir OCR aceptado");
        assert.ok(stepServices.includes("curp_renapo"), `Debe incluir paso CURP fallido/incierto: ${JSON.stringify(pkgBilling.providerExecution?.steps)}`);
        const curpStep = pkgBilling.providerExecution.steps.find(s => s.service === "curp_renapo");
        assert.notEqual(curpStep.status, "accepted");
    } finally {
        server.close();
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});
