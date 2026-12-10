/** Pruebas de sesiones compuestas de identidad, política comercial efectiva, riesgo independiente y cobertura/capacidades exactas. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import MerchantProductPolicy from "../src/models/MerchantProductPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import IdentityVerificationSession from "../src/models/IdentityVerificationSession.js";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import ProcessEvent from "../src/models/ProcessEvent.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { sealEvidence, evidenceKey } from "../src/services/pldEvidence.service.js";
import { saveMerchantProductPolicy, buildDefaultMerchantProductPolicy } from "../src/services/merchantProductPolicy.service.js";
import { buildSessionCompositionOverview } from "../src/services/sessionCatalog.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import {
    createIdentityVerificationSession,
    executeIdentitySessionStep,
    getIdentityVerificationSession,
    closeIdentityVerificationSession
} from "../src/services/identityVerificationSession.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";

const EVIDENCE_KEY = "a".repeat(64);
const ADMIN_ACTOR = { userId: "ent-admin-1", username: "ent.admin", role: "admin" };

test("1. Sesión compuesta de identidad orquesta pasos, idempotencia, expiración, notificación única y jamás crea expediente PLD", async () => {
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY, VERIFICAMEX_API_KEY: "synthetic-only", NODE_ENV: "test" };
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const clientId = "merchant-id-sess";
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
    services.curp_renapo = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };

    try {
        await StandaloneIdentityServicePolicy.create({
            clientId,
            version: 1,
            services,
            changeId: randomUUID(),
            payloadHash: "h1",
            actor: ADMIN_ACTOR,
            reason: "Habilitar OCR y CURP para sesión compuesta",
            changedAt: new Date()
        });

        const created = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "id-sess-key-001",
            body: {
                websiteUsernameId: "user-comp-1",
                externalReference: "ref-ext-99",
                requiredServices: ["ine_ocr_front", "curp_renapo"],
                expiresInMinutes: 30
            }
        }, { env });

        assert.equal(created.reused, false);
        assert.equal(created.session.status, "open");
        assert.equal(created.session.createsPldExpedient, false);
        assert.equal(created.session.policyVersion, 1);
        assert.equal(created.session.externalReference, "ref-ext-99");
        assert.equal(created.session.steps.length, 2);

        // Idempotencia con mismos parámetros devuelve misma sesión; con otros parámetros -> 409.
        const replay = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "id-sess-key-001",
            body: {
                websiteUsernameId: "user-comp-1",
                externalReference: "ref-ext-99",
                requiredServices: ["ine_ocr_front", "curp_renapo"],
                expiresInMinutes: 30
            }
        }, { env });
        assert.equal(replay.reused, true);
        assert.equal(replay.session.sessionId, created.session.sessionId);

        await assert.rejects(
            () => createIdentityVerificationSession({
                clientId,
                idempotencyKey: "id-sess-key-001",
                body: { websiteUsernameId: "other-user", requiredServices: ["ine_ocr_front"] }
            }, { env }),
            err => err.status === 409 && err.code === "IDEMPOTENCY_CONFLICT"
        );

        // Aislamiento entre comercios: otro comercio recibe 404.
        await assert.rejects(
            () => getIdentityVerificationSession({ clientId: "other-merchant", sessionId: created.session.sessionId }),
            err => err.status === 404 && err.code === "IDENTITY_SESSION_NOT_FOUND"
        );

        // Ejecutar paso 1 -> in_progress; paso 2 -> completed + notificación única + 0 expedientes PLD.
        const fakeRun = async ({ serviceId }) => ({
            operationId: randomUUID(),
            serviceId,
            status: "completed",
            provider: "verificamex",
            fallbackUsed: false,
            result: serviceId === "curp_renapo" ? { checked: true, valid: true } : { nombres: "ANA" }
        });

        const step1 = await executeIdentitySessionStep({
            clientId,
            sessionId: created.session.sessionId,
            serviceId: "ine_ocr_front",
            body: {}
        }, { env, runStandalone: fakeRun });
        assert.equal(step1.session.status, "in_progress");
        assert.equal(step1.session.notificationEmittedAt, null);

        const step2 = await executeIdentitySessionStep({
            clientId,
            sessionId: created.session.sessionId,
            serviceId: "curp_renapo",
            body: {}
        }, { env, runStandalone: fakeRun });
        assert.equal(step2.session.status, "completed");
        assert.ok(step2.session.notificationEmittedAt);
        assert.equal(step2.session.evidences.length, 2);

        const pldCases = await PldCase.find({ clientId }).lean();
        const pldSessions = await PldIdentitySession.find({ clientId }).lean();
        assert.equal(pldCases.length, 0, "La sesión compuesta de identidad NO debe crear expedientes PLD");
        assert.equal(pldSessions.length, 0);

        const events = await ProcessEvent.find({ clientId, sessionId: created.session.sessionId }).lean();
        assert.equal(events.length, 1);
        assert.equal(events[0].code, "IDENTITY_SESSION_COMPLETED");

        // Reutilización de pasos vigentes cuando coincide comercio, usuario, policyVersion y resultado cifrado verificable.
        const prevOpId = randomUUID();
        const prevCtx = JSON.stringify([clientId, "user-comp-1", prevOpId, "ine_ocr_front"]);
        const prevSealed = sealEvidence(
            Buffer.from(JSON.stringify({ nombres: "ANA", curp: "GALA900515MDFRRL09" })),
            prevCtx,
            evidenceKey(EVIDENCE_KEY)
        ).toString("base64");
        await StandaloneIdentityOperation.create({
            clientId,
            websiteUsernameId: "user-comp-1",
            serviceId: "ine_ocr_front",
            idempotencyKey: "prev-ocr-op-1",
            operationId: prevOpId,
            status: "completed",
            payloadHash: "abc",
            policyVersion: 1,
            provider: "verificamex",
            encryptedResult: prevSealed,
            consentAt: new Date(),
            completedAt: new Date()
        });
        const reusedSession = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "id-sess-reuse-002",
            body: {
                websiteUsernameId: "user-comp-1",
                requiredServices: ["ine_ocr_front"],
                reuseValidSteps: true
            }
        }, { env });
        assert.equal(reusedSession.session.status, "completed");
        assert.ok(reusedSession.session.steps[0].reusedFromOperationId);

        // Expiración y cierre explícito.
        const expSess = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "id-sess-exp-003",
            body: { websiteUsernameId: "user-exp", requiredServices: ["ine_ocr_front"] }
        }, { env });
        await IdentityVerificationSession.updateOne(
            { sessionId: expSess.session.sessionId },
            { $set: { expiresAt: new Date(Date.now() - 1000) } }
        );
        const expRead = await getIdentityVerificationSession({ clientId, sessionId: expSess.session.sessionId });
        assert.equal(expRead.status, "expired");

        const closeSess = await createIdentityVerificationSession({
            clientId,
            idempotencyKey: "id-sess-close-004",
            body: { websiteUsernameId: "user-close", requiredServices: ["ine_ocr_front"] }
        }, { env });
        const closed = await closeIdentityVerificationSession({ clientId, sessionId: closeSess.session.sessionId });
        assert.equal(closed.status, "closed");
    } finally {
        memory.restore();
    }
});

test("2. Política comercial efectiva en servidor: comercio que sólo contrata OCR no puede abrir retiro ni PLD, pero sí identidad independiente", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "true",
        PLD_EVIDENCE_KEY: EVIDENCE_KEY,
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

    const clientId = "merchant-ocr-only";
    const apiKey = "api-key-ocr-only";

    try {
        await seedMerchant(clientId, apiKey);
        const standaloneServices = defaultStandaloneIdentityServices();
        standaloneServices.ine_ocr_front = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
        await StandaloneIdentityServicePolicy.create({
            clientId,
            version: 1,
            services: standaloneServices,
            changeId: randomUUID(),
            payloadHash: "h-ocr",
            actor: ADMIN_ACTOR,
            reason: "Activar únicamente OCR frontal para el comercio",
            changedAt: new Date()
        });

        const basePolicy = buildDefaultMerchantProductPolicy({ standaloneServices, pldActive: false });
        // Descontratar retiro, cuenta bancaria, PLD y riesgo; dejar contratado únicamente OCR frontal + sesión de identidad + cálculo RFC.
        for (const key of Object.keys(basePolicy.services)) {
            basePolicy.services[key] = { contracted: false, enabled: false };
        }
        basePolicy.services.ine_ocr_front = { contracted: true, enabled: true };
        basePolicy.services.name_matching = { contracted: true, enabled: true };
        basePolicy.services.ine_document_math = { contracted: true, enabled: true };
        basePolicy.services.risk_evaluation = { contracted: true, enabled: true };
        basePolicy.sessions = {
            account_verification: { contracted: false, enabled: false },
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            withdrawal: { contracted: false, enabled: false }
        };

        // Validación de incompatibilidad: habilitar sin contratar -> 400.
        await assert.rejects(
            () => saveMerchantProductPolicy(clientId, {
                expectedVersion: 0,
                changeId: randomUUID(),
                reason: "Intento inválido de habilitar sin contratar",
                services: { ...basePolicy.services, bank_validation: { contracted: false, enabled: true } },
                sessions: basePolicy.sessions
            }, ADMIN_ACTOR),
            err => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY"
        );

        await saveMerchantProductPolicy(clientId, {
            expectedVersion: 0,
            changeId: randomUUID(),
            reason: "Contrato comercial exclusivo de OCR frontal, sesión de identidad y evaluación de riesgo",
            services: basePolicy.services,
            sessions: basePolicy.sessions
        }, ADMIN_ACTOR);

        const reqHeaders = (idemp) => ({
            "Content-Type": "application/json",
            "X-Client-Id": clientId,
            "X-API-Key": apiKey,
            ...(idemp ? { "Idempotency-Key": idemp } : {})
        });

        // Retiro bloqueado (403 SESSION_NOT_CONTRACTED)
        const wdRes = await fetch(`${base}/api/v1/withdrawals/session`, {
            method: "POST",
            headers: reqHeaders("wd-blocked-1"),
            body: JSON.stringify({ websiteUsernameId: "u1", customerName: "ANA GARCIA", withdrawalAmount: 100, currency: "MXN" })
        });
        assert.equal(wdRes.status, 403);
        assert.equal((await wdRes.json()).code, "SESSION_NOT_CONTRACTED");

        // Verificación bancaria bloqueada (403 SESSION_NOT_CONTRACTED)
        const accRes = await fetch(`${base}/api/v1/accounts/verification-session`, {
            method: "POST",
            headers: reqHeaders(),
            body: JSON.stringify({ websiteUsernameId: "u1", customerName: "ANA GARCIA" })
        });
        assert.equal(accRes.status, 403);
        assert.equal((await accRes.json()).code, "SESSION_NOT_CONTRACTED");

        // Cálculo RFC bloqueado (403 SERVICE_NOT_CONTRACTED)
        const rfcRes = await fetch(`${base}/api/v1/rfc/calculate`, {
            method: "POST",
            headers: reqHeaders(),
            body: JSON.stringify({ websiteUsernameId: "u1", customerName: "ANA GARCIA", nombres: "ANA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-01-01" })
        });
        assert.equal(rfcRes.status, 403);
        assert.equal((await rfcRes.json()).code, "SERVICE_NOT_CONTRACTED");

        // Sesión compuesta de identidad SÍ funciona sin retiro ni PLD (201).
        const idSessRes = await fetch(`${base}/api/v1/identity-sessions`, {
            method: "POST",
            headers: reqHeaders("id-sess-http-1"),
            body: JSON.stringify({ websiteUsernameId: "u1", requiredServices: ["ine_ocr_front"] })
        });
        assert.equal(idSessRes.status, 201);
        const idSessJson = await idSessRes.json();
        assert.equal(idSessJson.data.createsPldExpedient, false);
        assert.deepEqual(idSessJson.data.requiredServices, ["ine_ocr_front"]);

        // Evaluación de riesgo independiente productiva (/api/v1/risk-evaluations, NO demo-lab)
        const riskDefaults = defaultRiskPolicy();
        await MerchantRiskPolicy.create({
            clientId,
            updatedBy: "test-admin",
            settings: {
                ...riskDefaults,
                enabled: true,
                rules: {
                    ...riskDefaults.rules,
                    amountRatio: { enabled: true, action: "review" }
                }
            }
        });
        const riskRes = await fetch(`${base}/api/v1/risk-evaluations`, {
            method: "POST",
            headers: reqHeaders("risk-eval-key-1"),
            body: JSON.stringify({
                websiteUsernameId: "u1",
                metrics: { withdrawalAmount: 500, deposits: 1000 }
            })
        });
        assert.equal(riskRes.status, 200, JSON.stringify(await riskRes.clone().json()));
        const riskJson = await riskRes.json();
        assert.equal(riskJson.code, "RISK_EVALUATION_COMPLETED");
        assert.ok(["allow", "notify", "review", "reject"].includes(riskJson.data.action));

        // Capabilities refleja contratación real, endpoint /api/v1/identity-sessions, /api/v1/risk-evaluations e internal_capability.
        const capRes = await fetch(`${base}/api/v1/capabilities`, { headers: { "X-Client-Id": clientId, "X-API-Key": apiKey } });
        assert.equal(capRes.status, 200);
        const capJson = await capRes.json();
        assert.equal(capJson.capabilitiesStatus, "available");
        assert.equal(capJson.sessions.find(s => s.id === "withdrawal").contracted, false);
        assert.equal(capJson.sessions.find(s => s.id === "identity_verification").endpoint, "/api/v1/identity-sessions");
        assert.equal(capJson.services.find(s => s.id === "risk_evaluation").endpoint, "/api/v1/risk-evaluations");
        assert.equal(capJson.services.find(s => s.id === "evidence_storage").kind, "internal_capability");

        // Error al leer capacidades devuelve 503 CAPABILITIES_UNAVAILABLE + unknown (jamás catálogo aparentemente completo).
        const origFindOne = BankValidationPolicy.findOne;
        BankValidationPolicy.findOne = () => { throw new Error("SimulatedDbError"); };
        try {
            const brokenCap = await fetch(`${base}/api/v1/capabilities`, { headers: { "X-Client-Id": clientId, "X-API-Key": apiKey } });
            assert.equal(brokenCap.status, 503);
            const brokenJson = await brokenCap.json();
            assert.equal(brokenJson.code, "CAPABILITIES_UNAVAILABLE");
            assert.equal(brokenJson.capabilitiesStatus, "unknown");
            assert.equal(brokenJson.services, null);
            assert.equal(brokenJson.sessions, null);
        } finally {
            BankValidationPolicy.findOne = origFindOne;
        }
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [k, v] of Object.entries(previous)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});

test("3. Cobertura exacta: PLD requerido e incompleto marca sesión de retiro como incomplete (no warning)", () => {
    const overview = buildSessionCompositionOverview({
        clientId: "merchant-pld-incomplete",
        bankPolicy: defaultBankProviderPolicy(),
        pldPolicy: { pldEnabled: true },
        riskSettings: { ...defaultRiskPolicy(), pldEnabled: true },
        standalone: { policy: { clientId: "merchant-pld-incomplete", version: 0, services: defaultStandaloneIdentityServices() }, configured: {} },
        // Verificamex sin API key -> PLD incompleto, banco configurado vía STP/env simulado
        env: {
            PLD_IDENTITY_ENABLED: "true",
            VERIFICAMEX_API_KEY: "",
            STP_EMPRESA: "test",
            STP_PRIVATE_KEY: "test",
            STP_CLABE: "646180000000000000",
            STP_BASE_URL: "https://example.test"
        }
    });
    const wdSession = overview.sessions.find(s => s.id === "withdrawal");
    const pldSession = overview.sessions.find(s => s.id === "pld_expedient");
    assert.equal(pldSession.coverageStatus, "incomplete");
    assert.equal(wdSession.coverageStatus, "incomplete");
});
