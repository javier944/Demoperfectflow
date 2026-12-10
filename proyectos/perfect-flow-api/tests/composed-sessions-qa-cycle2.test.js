/** Pruebas de regresión QA Ciclo 2 (Stage C2-1): #22/#14, #25, #26, #27, #30, #31. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import MerchantProductPolicy from "../src/models/MerchantProductPolicy.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import StandaloneLivenessSession from "../src/models/StandaloneLivenessSession.js";
import IdentityVerificationSession from "../src/models/IdentityVerificationSession.js";
import BillingEvent from "../src/models/BillingEvent.js";
import ProcessEvent from "../src/models/ProcessEvent.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import AccountVerification from "../src/models/AccountVerification.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { saveMerchantProductPolicy, buildDefaultMerchantProductPolicy } from "../src/services/merchantProductPolicy.service.js";
import { StandaloneLivenessService } from "../src/services/standaloneLiveness.service.js";
import {
    createIdentityVerificationSession,
    executeIdentitySessionStep,
    getIdentityVerificationSession,
    closeIdentityVerificationSession,
    retryIdentitySessionNotification
} from "../src/services/identityVerificationSession.service.js";
import { sealEvidence, evidenceKey, encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

const EVIDENCE_KEY = "b".repeat(64);
const ADMIN_ACTOR = { userId: "ent-admin-c2", username: "ent.admin", role: "admin" };

const sealOp = (clientId, userId, opId, serviceId, payload) =>
    sealEvidence(
        Buffer.from(JSON.stringify(payload)),
        JSON.stringify([clientId, userId, opId, serviceId]),
        evidenceKey(EVIDENCE_KEY)
    ).toString("base64");

test("#25 — Reutilización válida únicamente: nunca aprueba un rechazo previo, resultado obsoleto ni resultado ambiguo/incompleto", async () => {
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY, VERIFICAMEX_API_KEY: "configured-processor", NODE_ENV: "test" };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-reuse-c2";
    const userId = "user-reuse-c2";
    const services = defaultStandaloneIdentityServices();
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.ine_nominal = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 2, services, changeId: randomUUID(), payloadHash: "h-r", actor: ADMIN_ACTOR,
            reason: "Habilitar servicios para prueba de reuso estricto", changedAt: new Date()
        });

        // 1) Operación previa RECHAZADA (status=completed pero result.valid=false) -> JAMÁS debe reutilizarse como aprobada.
        const rejectedId = randomUUID();
        await StandaloneIdentityOperation.create({
            clientId, websiteUsernameId: userId, serviceId: "curp_renapo", idempotencyKey: "op-rej-1",
            operationId: rejectedId, status: "completed", payloadHash: "p1", policyVersion: 2, provider: "verificamex",
            encryptedResult: sealOp(clientId, userId, rejectedId, "curp_renapo", { checked: true, valid: false }),
            consentAt: new Date(), completedAt: new Date()
        });

        // 2) Operación previa OBSOLETA (hace 48h con ventana 24h) -> NO debe reutilizarse.
        const staleId = randomUUID();
        await StandaloneIdentityOperation.create({
            clientId, websiteUsernameId: userId, serviceId: "ine_nominal", idempotencyKey: "op-stale-1",
            operationId: staleId, status: "completed", payloadHash: "p2", policyVersion: 2, provider: "verificamex",
            encryptedResult: sealOp(clientId, userId, staleId, "ine_nominal", { checked: true, valid: true }),
            consentAt: new Date(Date.now() - 49 * 3600 * 1000),
            completedAt: new Date(Date.now() - 48 * 3600 * 1000)
        });

        // 3) Operación previa VÁLIDA Y VIGENTE -> SÍ se reutiliza.
        const validId = randomUUID();
        await StandaloneIdentityOperation.create({
            clientId, websiteUsernameId: userId, serviceId: "ine_ocr_front", idempotencyKey: "op-valid-1",
            operationId: validId, status: "completed", payloadHash: "p3", policyVersion: 2, provider: "verificamex",
            encryptedResult: sealOp(clientId, userId, validId, "ine_ocr_front", { fullName: "ANA TEST", curp: "GALA900515MDFRRL09" }),
            consentAt: new Date(), completedAt: new Date()
        });

        const created = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "reuse-strict-001",
            body: {
                websiteUsernameId: userId,
                requiredServices: ["curp_renapo", "ine_nominal", "ine_ocr_front"],
                reuseValidSteps: true,
                reuseMaxAgeMinutes: 1440
            }
        }, { env });

        assert.equal(created.session.status, "in_progress");
        const curpStep = created.session.steps.find(s => s.serviceId === "curp_renapo");
        const ineStep = created.session.steps.find(s => s.serviceId === "ine_nominal");
        const ocrStep = created.session.steps.find(s => s.serviceId === "ine_ocr_front");

        assert.equal(curpStep.status, "pending");
        assert.equal(curpStep.reusedFromOperationId, null);
        assert.equal(curpStep.reuseSkippedReason, "PRIOR_OUTCOME_REJECTED");

        assert.equal(ineStep.status, "pending");
        assert.equal(ineStep.reusedFromOperationId, null);
        assert.equal(ineStep.reuseSkippedReason, "PRIOR_EVIDENCE_EXPIRED");

        assert.equal(ocrStep.status, "completed");
        assert.equal(ocrStep.reusedFromOperationId, validId);

        // 4) Un resultado ambiguo/incompleto al ejecutar paso queda en review (no completed).
        const ambiguousRun = async ({ serviceId }) => ({
            operationId: randomUUID(), serviceId, status: "completed", provider: "verificamex", fallbackUsed: false,
            result: { checked: false }
        });
        const ambRes = await executeIdentitySessionStep({
            clientId, sessionId: created.session.sessionId, serviceId: "curp_renapo", body: {}
        }, { env, runStandalone: ambiguousRun });
        assert.equal(ambRes.step.status, "review");
        assert.equal(ambRes.session.status, "review");
    } finally {
        memory.restore();
    }
});

test("#26 — Concurrencia atómica de pasos simultáneos, liveness asíncrono nativo y notificación terminal confiable con fallo y reintento", async () => {
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PERFECT_FLOW_WEBHOOK_SIGNING_SECRET: "a".repeat(64),
        PERFECT_FLOW_WEBHOOK_ALLOWED_ORIGINS: "https://merchant.example.com",
        VERIFICAMEX_API_KEY: "configured-processor",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        NODE_ENV: "test"
    };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-conc-c2";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.ine_ocr_back = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.face_liveness = { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "h-c", actor: ADMIN_ACTOR,
            reason: "Habilitar OCR frente/reverso y liveness para concurrencia", changedAt: new Date()
        });

        const created = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "conc-live-001",
            baseUrl: "https://api.example.test",
            body: {
                websiteUsernameId: "user-conc-1",
                requiredServices: ["ine_ocr_front", "ine_ocr_back", "face_liveness"],
                webhookUrl: "https://merchant.example.com/webhooks/identity"
            }
        }, { env });
        assert.ok(created.session.portalUrl?.includes(`/identity-session/${created.session.sessionId}#token=`));

        // 1) Dos pasos simultáneos (Promise.all): ambos deben conservarse sin perder ninguno.
        const fakeRun = async ({ serviceId }) => {
            await new Promise(r => setTimeout(r, serviceId === "ine_ocr_front" ? 25 : 10));
            return {
                operationId: randomUUID(), serviceId, status: "completed", provider: "verificamex", fallbackUsed: false,
                result: serviceId === "ine_ocr_front" ? { fullName: "ANA TEST", curp: "GALA900515MDFRRL09" } : { cic: "123456789" }
            };
        };
        await Promise.all([
            executeIdentitySessionStep({ clientId, sessionId: created.session.sessionId, serviceId: "ine_ocr_front", body: {} }, { env, runStandalone: fakeRun }),
            executeIdentitySessionStep({ clientId, sessionId: created.session.sessionId, serviceId: "ine_ocr_back", body: {} }, { env, runStandalone: fakeRun })
        ]);
        const midState = await getIdentityVerificationSession({ clientId, sessionId: created.session.sessionId }, { env });
        assert.equal(midState.steps.find(s => s.serviceId === "ine_ocr_front").status, "completed");
        assert.equal(midState.steps.find(s => s.serviceId === "ine_ocr_back").status, "completed");
        assert.equal(midState.status, "in_progress");

        // 2) Liveness asíncrono nativo: inicia -> in_progress -> al verificarse en AWS se sincroniza y dispara notificación.
        let livenessCurrentStatus = "prepared";
        const livenessSessionId = randomUUID();
        const fakeLivenessService = {
            create: async () => ({
                sessionId: livenessSessionId, status: "prepared", provider: "aws", verified: false,
                portalUrl: `https://api.example.test/identity-liveness/${livenessSessionId}#token=abc`,
                expiresAt: new Date(Date.now() + 600000)
            }),
            status: async () => ({
                sessionId: livenessSessionId, status: livenessCurrentStatus, provider: "aws",
                verified: livenessCurrentStatus === "verified", evidenceCount: livenessCurrentStatus === "verified" ? 2 : 0
            })
        };

        const liveStart = await executeIdentitySessionStep({
            clientId, sessionId: created.session.sessionId, serviceId: "face_liveness", body: {}, baseUrl: "https://api.example.test"
        }, { env, livenessService: fakeLivenessService });
        assert.equal(liveStart.step.status, "in_progress");
        assert.equal(liveStart.liveness.sessionId, livenessSessionId);
        assert.ok(liveStart.liveness.portalUrl);

        // 3) Simular fallo en entrega de webhook al completar liveness -> notificationStatus="failed" y notificationEmittedAt=null (jamás marcado delivered antes de entregar).
        livenessCurrentStatus = "verified";
        let webhookCalls = 0;
        const failingWebhook = async () => { webhookCalls += 1; throw new Error("WEBHOOK_TIMEOUT"); };
        const afterVerify = await getIdentityVerificationSession(
            { clientId, sessionId: created.session.sessionId },
            { env, livenessService: fakeLivenessService, deliverWebhook: failingWebhook }
        );
        assert.equal(afterVerify.status, "completed");
        assert.equal(afterVerify.notificationStatus, "failed");
        assert.equal(afterVerify.webhookDeliveryStatus, "failed");
        assert.equal(afterVerify.notificationEmittedAt, null);
        assert.equal(webhookCalls, 1);

        // 4) Reintento de notificación: ahora webhook responde OK -> delivered y ProcessEvent deduplicado (1 solo evento).
        const okWebhook = async () => { webhookCalls += 1; return { delivered: true }; };
        const retried = await retryIdentitySessionNotification(
            { clientId, sessionId: created.session.sessionId },
            { env, deliverWebhook: okWebhook }
        );
        assert.equal(retried.notificationStatus, "delivered");
        assert.equal(retried.webhookDeliveryStatus, "delivered");
        assert.ok(retried.notificationEmittedAt);
        assert.equal(webhookCalls, 2);

        // Un segundo reintento ya delivered NO vuelve a disparar el webhook.
        const retriedAgain = await retryIdentitySessionNotification(
            { clientId, sessionId: created.session.sessionId },
            { env, deliverWebhook: okWebhook }
        );
        assert.equal(retriedAgain.notificationStatus, "delivered");
        assert.equal(webhookCalls, 2);

        const events = await ProcessEvent.find({ clientId, sessionId: created.session.sessionId }).lean();
        assert.equal(events.length, 1);
    } finally {
        memory.restore();
    }
});

test("#30 — Snapshot de política versionada, idempotencia completa, pasos condicionales obligatorios y corroboración honesta", async () => {
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY, VERIFICAMEX_API_KEY: "configured-processor", NODE_ENV: "test" };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-pol-c2";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hp1", actor: ADMIN_ACTOR,
            reason: "Política v1 para snapshot y condicionales", changedAt: new Date()
        });

        // 1) Idempotencia incluye expiresInMinutes y reuseValidSteps: cambiar expiresInMinutes con misma clave -> 409.
        const sess = await createIdentityVerificationSession({
            clientId, idempotencyKey: "pol-idem-001",
            body: {
                websiteUsernameId: "user-pol-1",
                requiredServices: ["ine_ocr_front"],
                conditionalServices: ["curp_renapo"],
                conditionalRules: [{ serviceId: "curp_renapo", when: { step: "ine_ocr_front", field: "hasCurp", equals: true } }],
                expiresInMinutes: 30
            }
        }, { env });
        await assert.rejects(
            () => createIdentityVerificationSession({
                clientId, idempotencyKey: "pol-idem-001",
                body: {
                    websiteUsernameId: "user-pol-1",
                    requiredServices: ["ine_ocr_front"],
                    conditionalServices: ["curp_renapo"],
                    conditionalRules: [{ serviceId: "curp_renapo", when: { step: "ine_ocr_front", field: "hasCurp", equals: true } }],
                    expiresInMinutes: 60
                }
            }, { env }),
            err => err.status === 409 && err.code === "IDEMPOTENCY_CONFLICT"
        );

        // 2) Al completar OCR con hasCurp=true, el paso condicional curp_renapo se vuelve applicable/obligatorio -> la sesión NO se marca completed sin ejecutarlo.
        const stepOcr = await executeIdentitySessionStep({
            clientId, sessionId: sess.session.sessionId, serviceId: "ine_ocr_front", body: {}
        }, {
            env,
            runStandalone: async () => ({
                operationId: randomUUID(), serviceId: "ine_ocr_front", status: "completed", provider: "verificamex",
                result: { fullName: "ANA TEST", curp: "GALA900515MDFRRL09" }
            })
        });
        assert.equal(stepOcr.session.status, "in_progress");
        const condStep = stepOcr.session.steps.find(s => s.serviceId === "curp_renapo");
        assert.equal(condStep.conditionState, "applicable");
        assert.equal(condStep.required, true);

        // 3) Si CURP devuelta en curp_renapo contradice la del OCR -> corroboración detecta mismatch -> status=review (no completed).
        const stepCurpMismatch = await executeIdentitySessionStep({
            clientId, sessionId: sess.session.sessionId, serviceId: "curp_renapo", body: {}
        }, {
            env,
            runStandalone: async () => ({
                operationId: randomUUID(), serviceId: "curp_renapo", status: "completed", provider: "verificamex",
                result: { checked: true, valid: true, curp: "OTRA900515MDFRRL99" }
            })
        });
        assert.equal(stepCurpMismatch.session.status, "review");
        assert.equal(stepCurpMismatch.session.outcomeSummary.subjectCorroboration, "mismatch");

        // 4) Cambio de política a mitad de sesión -> 409 IDENTITY_SESSION_POLICY_CHANGED.
        const sess2 = await createIdentityVerificationSession({
            clientId, idempotencyKey: "pol-drift-002",
            body: { websiteUsernameId: "user-pol-2", requiredServices: ["ine_ocr_front"] }
        }, { env });
        const servicesV2 = { ...services, ine_ocr_front: { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 } };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 2, services: servicesV2, changeId: randomUUID(), payloadHash: "hp2", actor: ADMIN_ACTOR,
            reason: "Cambio de proveedor OCR a mitad de sesión", changedAt: new Date()
        });
        await assert.rejects(
            () => executeIdentitySessionStep({ clientId, sessionId: sess2.session.sessionId, serviceId: "ine_ocr_front", body: {} }, { env }),
            err => err.status === 409 && err.code === "IDENTITY_SESSION_POLICY_CHANGED"
        );
    } finally {
        memory.restore();
    }
});

test("#31 — Facturación comercial de paquete vs cobro por servicio: paquete cobra 1 sola venta y suma todos los pasos técnicos", async () => {
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY, VERIFICAMEX_API_KEY: "configured-processor", NODE_ENV: "test" };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientPkg = "merchant-pkg-c2";
    const clientInd = "merchant-ind-c2";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        for (const [cid, billingMode] of [[clientPkg, "package"], [clientInd, "per_service"]]) {
            await StandaloneIdentityServicePolicy.create({
                clientId: cid, version: 1, services, changeId: randomUUID(), payloadHash: "hb-" + cid, actor: ADMIN_ACTOR,
                reason: "Habilitar OCR y CURP para facturación de sesión", changedAt: new Date()
            });
            const def = buildDefaultMerchantProductPolicy({ standaloneServices: services, pldActive: false });
            await saveMerchantProductPolicy(cid, {
                expectedVersion: 0,
                changeId: randomUUID(),
                reason: `Configurar modo de cobro ${billingMode} para sesión compuesta`,
                services: def.services,
                sessions: { ...def.sessions, identity_verification: { contracted: true, enabled: true } },
                sessionBillingModes: { identity_verification: billingMode }
            }, ADMIN_ACTOR);
        }

        const providerExec = async ({ serviceId }) => serviceId === "curp_renapo"
            ? { checked: true, valid: true, curp: "GALA900515MDFRRL09" }
            : { fullName: "ANA TEST", curp: "GALA900515MDFRRL09" };

        const validJpegBase64 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0x22), Buffer.from([0xff, 0xd9])]).toString("base64");

        // A) Modo PAQUETE: 2 pasos ejecutados -> EXACTAMENTE 1 evento comercial identity_verification_session con ambos pasos técnicos.
        const pkgSess = await createIdentityVerificationSession({
            clientId: clientPkg, idempotencyKey: "pkg-sess-001",
            body: { websiteUsernameId: "user-pkg-1", requiredServices: ["ine_ocr_front", "curp_renapo"] }
        }, { env });
        assert.equal(pkgSess.session.billingMode, "package");

        await executeIdentitySessionStep({
            clientId: clientPkg, sessionId: pkgSess.session.sessionId, serviceId: "ine_ocr_front",
            body: { consent: true, image: { mimeType: "image/jpeg", base64: validJpegBase64 } }
        }, { env, standaloneDeps: { execute: providerExec } });
        await executeIdentitySessionStep({
            clientId: clientPkg, sessionId: pkgSess.session.sessionId, serviceId: "curp_renapo",
            body: { consent: true, curp: "GALA900515MDFRRL09" }
        }, { env, standaloneDeps: { execute: providerExec } });

        const pkgEvents = await BillingEvent.find({ clientId: clientPkg }).lean();
        assert.equal(pkgEvents.length, 1, "El paquete NO debe duplicar ventas comerciales por paso individual");
        assert.equal(pkgEvents[0].eventType, "identity_verification_session");
        assert.equal(pkgEvents[0].providerExecution.steps.length, 2);
        assert.equal(pkgEvents[0].providerExecution.sessionReference, `identity_verification_session:${pkgSess.session.sessionId}`);

        // Sesión paquete cerrada SIN ejecutar pasos -> 0 eventos comerciales nuevos.
        const emptyPkg = await createIdentityVerificationSession({
            clientId: clientPkg, idempotencyKey: "pkg-empty-002",
            body: { websiteUsernameId: "user-pkg-2", requiredServices: ["ine_ocr_front"] }
        }, { env });
        await closeIdentityVerificationSession({ clientId: clientPkg, sessionId: emptyPkg.session.sessionId }, { env });
        const pkgEventsAfterEmpty = await BillingEvent.find({ clientId: clientPkg }).lean();
        assert.equal(pkgEventsAfterEmpty.length, 1);

        // B) Modo POR SERVICIO: 2 pasos ejecutados -> 2 eventos individuales vinculados por sessionReference, 0 eventos paquete.
        const indSess = await createIdentityVerificationSession({
            clientId: clientInd, idempotencyKey: "ind-sess-001",
            body: { websiteUsernameId: "user-ind-1", requiredServices: ["ine_ocr_front", "curp_renapo"] }
        }, { env });
        assert.equal(indSess.session.billingMode, "per_service");
        await executeIdentitySessionStep({
            clientId: clientInd, sessionId: indSess.session.sessionId, serviceId: "ine_ocr_front",
            body: { consent: true, image: { mimeType: "image/jpeg", base64: validJpegBase64 } }
        }, { env, standaloneDeps: { execute: providerExec } });
        await executeIdentitySessionStep({
            clientId: clientInd, sessionId: indSess.session.sessionId, serviceId: "curp_renapo",
            body: { consent: true, curp: "GALA900515MDFRRL09" }
        }, { env, standaloneDeps: { execute: providerExec } });

        const indEvents = await BillingEvent.find({ clientId: clientInd }).lean();
        assert.equal(indEvents.length, 2);
        assert.deepEqual(indEvents.map(e => e.eventType).sort(), ["identity_curp_renapo", "identity_ocr_front"]);
        assert.ok(indEvents.every(e => e.providerExecution.sessionReference === `identity_verification_session:${indSess.session.sessionId}`));
    } finally {
        memory.restore();
    }
});

test("#27 — Política comercial coherente en liveness independiente, PLD/retiro y seguimiento preservado al deshabilitar", async () => {
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PLD_IDENTITY_ENABLED: "true",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        NODE_ENV: "test"
    };
    const prevPld = process.env.PLD_IDENTITY_ENABLED;
    process.env.PLD_IDENTITY_ENABLED = "true";
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-cap-c2";
    const services = defaultStandaloneIdentityServices();
    services.face_liveness = { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "hc-1", actor: ADMIN_ACTOR,
            reason: "Activar liveness en política técnica", changedAt: new Date()
        });

        // 1) MerchantRiskPolicy exige PLD activo -> intentar deshabilitar pld_expedient con retiro activo debe rechazarse (400 INCOMPATIBLE_PRODUCT_POLICY).
        await MerchantRiskPolicy.create({ clientId, version: 1, updatedBy: "test-admin", settings: { ...defaultRiskPolicy(), pldEnabled: true } });
        const def = buildDefaultMerchantProductPolicy({ standaloneServices: services, pldActive: true });
        await assert.rejects(
            () => saveMerchantProductPolicy(clientId, {
                expectedVersion: 0,
                changeId: randomUUID(),
                reason: "Intento incompatible de apagar pld_expedient con PLD activo",
                services: def.services,
                sessions: { ...def.sessions, pld_expedient: { contracted: true, enabled: false } }
            }, ADMIN_ACTOR),
            err => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY"
        );

        // 2) Crear sesión de liveness mientras face_liveness está habilitado, luego deshabilitarlo -> nueva sesión da 403, pero seguimiento status() de la sesión previa sigue funcionando.
        await saveMerchantProductPolicy(clientId, {
            expectedVersion: 0,
            changeId: randomUUID(),
            reason: "Habilitar liveness para prueba de seguimiento",
            services: def.services,
            sessions: def.sessions
        }, ADMIN_ACTOR);

        const livenessSvc = new StandaloneLivenessService({
            env,
            policy: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 })
        });
        const liveCreated = await livenessSvc.create({
            clientId, body: { websiteUsernameId: "user-live-1" },
            idempotencyKey: "live-key-001", baseUrl: "https://api.example.test"
        });
        assert.equal(liveCreated.status, "prepared");

        // Deshabilitar face_liveness comercialmente.
        await saveMerchantProductPolicy(clientId, {
            expectedVersion: 1,
            changeId: randomUUID(),
            reason: "Deshabilitar face_liveness después de iniciar sesión",
            services: { ...def.services, face_liveness: { contracted: true, enabled: false } },
            sessions: { ...def.sessions, identity_verification: { contracted: true, enabled: false } }
        }, ADMIN_ACTOR);

        await assert.rejects(
            () => livenessSvc.create({
                clientId, body: { websiteUsernameId: "user-live-2" },
                idempotencyKey: "live-key-002", baseUrl: "https://api.example.test"
            }),
            err => err.status === 403 && err.code === "SERVICE_DISABLED"
        );

        // Seguimiento de sesión ya iniciada sigue respondiendo sin error.
        const tracked = await livenessSvc.status(clientId, liveCreated.sessionId);
        assert.equal(tracked.sessionId, liveCreated.sessionId);
        assert.equal(tracked.status, "prepared");
    } finally {
        if (prevPld === undefined) delete process.env.PLD_IDENTITY_ENABLED;
        else process.env.PLD_IDENTITY_ENABLED = prevPld;
        memory.restore();
    }
});

test("#22/#14 — Continuidad coherente tras recarga GET /state y POST /select-account con PLD verificado + RFC pendiente + identidad independiente pendiente", async () => {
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

    const clientId = "merchant-reload-c2";
    const apiKey = "api-key-reload-c2";
    const userId = "user-reload-c2";
    const clabe = "012180001234567895";

    try {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        const standaloneServices = defaultStandaloneIdentityServices();
        standaloneServices.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services: standaloneServices, changeId: randomUUID(), payloadHash: "hr-1", actor: ADMIN_ACTOR,
            reason: "Activar OCR independiente junto con PLD", changedAt: new Date()
        });
        await MerchantRiskPolicy.create({
            clientId, version: 1,
            updatedBy: "test-admin",
            settings: {
                ...defaultRiskPolicy(),
                pldEnabled: true,
                pldWithdrawalNumber: 1,
                withdrawalIdentityEnabled: true,
                withdrawalIdentityServices: { ine_ocr_front: true }
            }
        });

        const headers = { "Content-Type": "application/json", "X-Client-Id": clientId, "X-API-Key": apiKey };
        const pldIdSessionId = randomUUID();
        const identityRow = {
            clientId, websiteUsernameId: userId, sessionId: pldIdSessionId,
            idempotencyKey: "pld-reload-key-1",
            consent: { acceptedAt: new Date(), noticeVersion: "v1" },
            providerId: "prov-pld-1", providerMode: "verificamex_v3", status: "verified",
            customerName: "ANA LOPEZ GARCIA", verifiedAt: new Date()
        };
        const sealedIdentity = encryptJson(
            { legalName: "ANA LOPEZ GARCIA", expiryYear: new Date().getUTCFullYear() + 2, curp: "LOGA900515MDFRRL09" },
            evidenceContext(identityRow, "identity")
        );
        await PldIdentitySession.create({ ...identityRow, identity: sealedIdentity });
        await PldCase.create({ clientId, websiteUsernameId: userId, identitySessionId: pldIdSessionId });

        // Registrar perfil KYC + depósito + cuenta verificada por contrato real HTTP.
        const profRes = await fetch(`${base}/api/v1/rfc/profile`, {
            method: "POST", headers,
            body: JSON.stringify({
                websiteUsernameId: userId,
                customerName: "ANA LOPEZ GARCIA",
                phone: "+12025550124",
                email: "reload@example.test",
                registrationIp: "198.51.100.10",
                nombres: "ANA", apellidoPaterno: "LOPEZ", apellidoMaterno: "GARCIA",
                fechaNacimiento: "1990-05-15",
                webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "prov-pld-1"
            })
        });
        assert.equal(profRes.status, 200);
        const depRes = await fetch(`${base}/api/v1/deposits`, {
            method: "POST", headers,
            body: JSON.stringify({
                websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA",
                transactionId: "tx-reload-1", paymentProcessor: "configured-processor", amount: 1000,
                beneficiaryName: "ANA LOPEZ GARCIA", clabe, confirmedData: true, rfc: "LOGA900515741", gameIp: "198.51.100.20"
            })
        });
        assert.equal(depRes.status, 201);
        const accRes = await fetch(`${base}/api/v1/accounts/verified`, {
            method: "POST", headers,
            body: JSON.stringify({
                websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA",
                transactionId: "tx-reload-1", paymentProcessor: "configured-processor", amount: 1000,
                beneficiaryName: "ANA LOPEZ GARCIA", clabe, confirmedData: true, rfc: "LOGA900515741"
            })
        });
        assert.equal(accRes.status, 201);

        // Simular fallo SAT previo que deja RFC pendiente en PLD.
        await FiscalRfcValidation.create({
            clientId, websiteUsernameId: userId, sessionId: "prev-sess-0",
            kycReferenceId: "prov-pld-1",
            rfc: "LOGA900515741", status: "unavailable", provider: "verificamex_sat",
            checkedAt: new Date(), createdAt: new Date()
        });

        const sessRes = await fetch(`${base}/api/v1/withdrawals/session`, {
            method: "POST",
            headers: { ...headers, "Idempotency-Key": "wd-reload-sess-1" },
            body: JSON.stringify({ websiteUsernameId: userId, customerName: "ANA LOPEZ GARCIA", withdrawalAmount: 500, currency: "MXN", gameIp: "198.51.100.20" })
        });
        assert.equal(sessRes.status, 201);
        const sessBody = await sessRes.json();
        const portalKey = sessBody.portalKey || sessBody.sessionId;

        // 1) POST /select-account -> como PLD ya tiene identidad verificada y falta RFC, debe presentar primero withdrawal_identity (identidad independiente).
        const postRes = await fetch(`${base}/withdrawal-api/${portalKey}/select-account`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ clabe })
        });
        const postBody = await postRes.json();
        assert.equal(postBody.scenario, "identity_check_required", `Esperado identity_check_required en POST, recibido ${postBody.scenario} (${postBody.code})`);

        // 2) Recarga de página: GET /state DEBE devolver EXACTAMENTE el mismo paso (identity_check_required), nunca reabrir PLD antes del control independiente.
        const getRes = await fetch(`${base}/withdrawal-api/${portalKey}/state`);
        const getBody = await getRes.json();
        assert.equal(getBody.scenario, "identity_check_required", `Esperado identity_check_required tras recarga GET /state, recibido ${getBody.scenario} (${getBody.code})`);
    } finally {
        server.close();
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test("Sesión KYC recupera borrador prepared abandonado de liveness y libera su hijo prepared al cerrarse", async () => {
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY, AWS_REKOGNITION_LIVENESS_REGION: "us-east-1", NODE_ENV: "test" };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-kyc-close-live";
    const userId = "user-kyc-close-live";
    const services = defaultStandaloneIdentityServices();
    services.face_liveness = { enabled: true, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "h-kyc-live", actor: ADMIN_ACTOR,
            reason: "Habilitar liveness para prueba de cierre KYC", changedAt: new Date()
        });
        const livenessService = new StandaloneLivenessService({
            env,
            policy: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 })
        });

        // 1) Borrador independiente prepared abandonado.
        const abandoned = await livenessService.create({
            clientId,
            body: { websiteUsernameId: userId },
            idempotencyKey: "abandoned-live-key-01",
            baseUrl: "https://api.example.test"
        });
        assert.equal(abandoned.status, "prepared");

        // 2) La sesión KYC compuesta recupera el paso face_liveness cancelando el borrador prepared anterior.
        const { session: kycSession } = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "kyc-session-recover-01",
            body: { websiteUsernameId: userId, requiredServices: ["face_liveness"], reuseValidSteps: false },
            baseUrl: "https://api.example.test"
        }, { env, livenessService });
        const stepRun = await executeIdentitySessionStep({
            clientId,
            sessionId: kycSession.sessionId,
            serviceId: "face_liveness",
            body: {},
            baseUrl: "https://api.example.test"
        }, { env, livenessService });
        assert.ok(stepRun.liveness?.sessionId);
        assert.notEqual(stepRun.liveness.sessionId, abandoned.sessionId);
        assert.equal((await livenessService.status(clientId, abandoned.sessionId)).status, "cancelled");

        // 3) Al cerrar la sesión KYC antes de iniciar captura, el hijo prepared se cancela y permite abrir una nueva prueba de vida.
        await closeIdentityVerificationSession({ clientId, sessionId: kycSession.sessionId }, { env, livenessService });
        assert.equal((await livenessService.status(clientId, stepRun.liveness.sessionId)).status, "cancelled");
        const fresh = await livenessService.create({
            clientId,
            body: { websiteUsernameId: userId },
            idempotencyKey: "fresh-live-after-kyc-close-01",
            baseUrl: "https://api.example.test"
        });
        assert.equal(fresh.status, "prepared");
    } finally {
        memory.restore();
    }
});
