import { randomUUID, createHmac, createHash } from "node:crypto";
import StandaloneIdentityOperation from "../models/StandaloneIdentityOperation.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { identityServiceError, resolveStandaloneIdentityService, standaloneEvidenceKeyValue, validateStandaloneIdentityClient } from "./standaloneIdentityPolicy.service.js";
import { assertCommercialCapabilityEnabled } from "./merchantProductPolicy.service.js";
import { standaloneIdentityInput, executeStandaloneIdentityProvider } from "./standaloneIdentityProvider.service.js";
import { sealEvidence, openEvidence, evidenceKey } from "./pldEvidence.service.js";
import { recordBillingEvent } from "./billingEvents.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";

export const INTERNAL_PERFECTFLOW_STANDALONE_SERVICES = Object.freeze(["name_matching", "ine_document_math"]);

export const STANDALONE_IDENTITY_BILLING_EVENTS = Object.freeze({
    ine_ocr_front: "identity_ocr_front", ine_ocr_back: "identity_ocr_back", face_comparison: "identity_face_comparison",
    ine_nominal: "identity_ine_nominal", curp_renapo: "identity_curp_renapo", fiscal_rfc_validation: "identity_fiscal_rfc_validation",
    name_matching: "name_matching", ine_document_math: "ine_document_math"
});

export const STANDALONE_OCR_PROVIDER_EVENT_TYPES = Object.freeze({
    perfect_flow_ocr: Object.freeze({
        ine_ocr_front: "identity_ocr_front_internal",
        ine_ocr_back: "identity_ocr_back_internal"
    }),
    perfect_flow_liveness: Object.freeze({
        face_comparison: "identity_face_comparison_internal"
    }),
    aws: Object.freeze({
        ine_ocr_front: "identity_ocr_front_aws",
        ine_ocr_back: "identity_ocr_back_aws",
        face_comparison: "identity_face_comparison_aws"
    })
});

function resolveStandaloneBillingEventType({ serviceId, provider, hadInternalAttempt = false, env = process.env }) {
    if (provider === "perfect_flow_ocr" && STANDALONE_OCR_PROVIDER_EVENT_TYPES.perfect_flow_ocr[serviceId]) {
        return STANDALONE_OCR_PROVIDER_EVENT_TYPES.perfect_flow_ocr[serviceId];
    }
    if (provider === "perfect_flow_liveness" && STANDALONE_OCR_PROVIDER_EVENT_TYPES.perfect_flow_liveness[serviceId]) {
        return STANDALONE_OCR_PROVIDER_EVENT_TYPES.perfect_flow_liveness[serviceId];
    }
    if (provider === "aws" && STANDALONE_OCR_PROVIDER_EVENT_TYPES.aws[serviceId] &&
        (hadInternalAttempt || env?.PERFECT_FLOW_SEPARATE_AWS_OCR_EVENT === "true")) {
        return STANDALONE_OCR_PROVIDER_EVENT_TYPES.aws[serviceId];
    }
    return STANDALONE_IDENTITY_BILLING_EVENTS[serviceId];
}

const contextFor = row => JSON.stringify([row.clientId, row.websiteUsernameId, row.operationId, row.serviceId]);
const getKey = env => evidenceKey(standaloneEvidenceKeyValue(env));
const keyConflict = () => identityServiceError(409, "IDENTITY_SERVICE_IDEMPOTENCY_CONFLICT", "La referencia se utilizo con otros datos.");
const operationNotFound = () => identityServiceError(404, "IDENTITY_OPERATION_NOT_FOUND", "Operacion no encontrada.");
const unavailable = row => identityServiceError(503, "IDENTITY_SERVICE_UNAVAILABLE", "No fue posible confirmar el resultado. Consulta la operacion sin repetir el envio.", {
    operationId: row.operationId,
    steps: (row.providerSteps || []).map(({ provider, service, status, quantity, occurredAt, engine, modelId, attemptRole, usage }) => ({
        provider, service, status, quantity, occurredAt,
        ...(engine ? { engine } : {}),
        ...(modelId ? { modelId } : {}),
        ...(attemptRole ? { attemptRole } : {}),
        ...(usage ? { usage } : {})
    }))
});

const view = (row, key) => ({
    operationId: row.operationId, websiteUsernameId: row.websiteUsernameId, serviceId: row.serviceId, status: row.status, provider: row.provider || null,
    policyVersion: row.policyVersion, fallbackUsed: row.fallbackUsed === true,
    sessionReference: row.sessionReference || null,
    billingMode: row.billingMode || "per_service",
    steps: (row.providerSteps || []).map(({ provider, service, status, quantity, occurredAt, engine, modelId, attemptRole, usage }) => ({
        provider, service, status, quantity, occurredAt,
        ...(engine ? { engine } : {}),
        ...(modelId ? { modelId } : {}),
        ...(attemptRole ? { attemptRole } : {}),
        ...(usage ? { usage } : {})
    })),
    result: row.status === "completed" && row.encryptedResult ?
        JSON.parse(openEvidence(Buffer.from(row.encryptedResult, "base64"), contextFor(row), key).toString("utf8")) : null
});
const find = (store, filter) => store.findOne(filter).select("+encryptedResult").lean();
export const digestInput = (key, serviceId, input) => {
    const hash = createHmac("sha256", key);
    hash.update(serviceId);
    for (const [field, value] of Object.entries(input)) {
        hash.update(JSON.stringify(field));
        if (Buffer.isBuffer(value?.bytes)) {
            hash.update(JSON.stringify(value.mimeType));
            hash.update(createHmac("sha256", key).update(value.bytes).digest("hex"));
        } else hash.update(JSON.stringify(value));
    }
    return hash.digest("hex");
};

const replayOperation = (existing, payloadHash, key) => {
    if (existing.payloadHash !== payloadHash) throw keyConflict();
    if (existing.status === "unavailable") throw unavailable(existing);
    return view(existing, key);
};

export const getStandaloneIdentityOperation = async (clientId, operationId, deps = {}) => {
    const env = deps.env || process.env;
    validateStandaloneIdentityClient(clientId, env);
    if (typeof operationId !== "string" || !/^[a-f0-9-]{36}$/i.test(operationId)) throw operationNotFound();
    const result = await find(deps.store || StandaloneIdentityOperation, { clientId, operationId });
    if (!result) throw operationNotFound();
    return view(result, getKey(env));
};

export const runStandaloneIdentityOperation = async ({ clientId, serviceId, idempotencyKey, body, sessionReference = null, billingMode = "per_service" }, deps = {}) => {
    const env = deps.env || process.env;
    validateStandaloneIdentityClient(clientId, env);
    if (!Object.hasOwn(STANDALONE_IDENTITY_BILLING_EVENTS, serviceId)) throw identityServiceError(404, "IDENTITY_SERVICE_UNKNOWN", "Servicio no disponible en esta ruta.");
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey)) throw identityServiceError(400, "IDEMPOTENCY_KEY_REQUIRED", "Envia Idempotency-Key para evitar cargos repetidos.");
    const input = standaloneIdentityInput(serviceId, body);
    const key = getKey(env);
    const payloadHash = digestInput(key, serviceId, input);
    const store = deps.store || StandaloneIdentityOperation;
    const scope = { clientId, serviceId, idempotencyKey };
    let existing = await find(store, scope);
    if (existing) return replayOperation(existing, payloadHash, key);
    const isInternalPerfectFlowService = INTERNAL_PERFECTFLOW_STANDALONE_SERVICES.includes(serviceId);
    let policy;
    if (isInternalPerfectFlowService && !deps.resolve) {
        const commercial = await assertCommercialCapabilityEnabled(clientId, { serviceId }, { store: deps.productPolicyStore });
        policy = {
            clientId,
            serviceId,
            version: commercial?.version || 0,
            primaryProvider: "perfectflow",
            fallbackProvider: null,
            timeoutSeconds: 10
        };
    } else {
        policy = await (deps.resolve || resolveStandaloneIdentityService)(clientId, serviceId, env);
    }
    const execute = deps.execute || executeStandaloneIdentityProvider;
    const transaction = deps.transaction || inTransaction;
    const bill = deps.bill || recordBillingEvent;
    const effectiveBillingMode = billingMode === "package_step" ? "package_step" : "per_service";
    const normalizedSessionRef = typeof sessionReference === "string" && sessionReference.trim() ? sessionReference.trim().slice(0, 140) : null;
    let profileDoc = null;
    try { profileDoc = await WithdrawalProfile.findOne({ clientId, websiteUsernameId: input.websiteUsernameId }).select("identityVersion").lean(); } catch { /* noop */ }
    const profileIdentityVersion = profileDoc ? Number(profileDoc.identityVersion || 0) : null;
    const originalMedia = input.originalImage || input.sourceOriginalImage || null;
    const operationId = randomUUID();
    const row = { ...scope, websiteUsernameId: input.websiteUsernameId, operationId, status: "pending",
        payloadHash, policyVersion: policy.version, provider: null, providerSteps: [], fallbackUsed: false,
        sessionReference: normalizedSessionRef, billingMode: effectiveBillingMode, profileIdentityVersion, consentAt: new Date(),
        ...(originalMedia ? {
            originalImageDigest: createHash("sha256").update(originalMedia.bytes).digest("hex"),
            originalImageMimeType: originalMedia.mimeType
        } : {}) };
    if (originalMedia) {
        row.encryptedOriginalEvidence = sealEvidence(originalMedia.bytes, contextFor(row) + ":original", key).toString("base64");
    }
    try { await store.create(row); }
    catch (error) {
        if (error.code !== 11000) throw error;
        existing = await find(store, scope);
        if (!existing) throw error;
        return replayOperation(existing, payloadHash, key);
    }
    const filter = { clientId, operationId: row.operationId, status: "pending" };
    const providers = [policy.primaryProvider, policy.fallbackProvider].filter(Boolean);
    const hasExtractedOcrFields = fields => {
        if (!fields || typeof fields !== "object") return false;
        const keys = serviceId === "ine_ocr_back"
            ? ["cic", "id_ciudadano"]
            : ["nombres", "primer_apellido", "segundo_apellido", "curp", "fecha_nacimiento", "vigencia"];
        return keys.some(k => typeof fields[k] === "string"
            ? fields[k].trim().length > 0
            : Number.isInteger(Number(fields[k])) && Number(fields[k]) > 0);
    };
    let internalFallbackAudit = null;
    let partialInternalResult = null;
    for (const provider of providers) {
        let effectiveProvider = provider;
        row.provider = provider;
        row.fallbackUsed = row.providerSteps.length > 0;
        const step = { provider, service: serviceId, status: "uncertain", quantity: 1, occurredAt: new Date() };
        row.providerSteps.push(step);
        // Registrar antes de la llamada: ante caida del proceso no se vuelve a enviar ni se presume costo cero.
        const started = await store.updateOne(filter, { $set: { provider, fallbackUsed: row.fallbackUsed, providerSteps: row.providerSteps } });
        if (started.matchedCount !== 1) throw unavailable(row);
        let result;
        try {
            result = await execute({ serviceId, provider, input, timeoutSeconds: policy.timeoutSeconds }, { ...deps.providerDeps, env });
        } catch (error) {
            if (error.requestNotSentConfirmed === true) step.status = "not_sent";
            if (error.engine) step.engine = error.engine;
            if (error.modelId) step.modelId = error.modelId;
            if (error.usage) step.usage = error.usage;
            if (provider === "perfect_flow_ocr" && ["ine_ocr_front", "ine_ocr_back"].includes(serviceId)) {
                step.engine = step.engine || "perfect_flow_ocr";
                step.attemptRole = "primary";
                if (error.internalOcrIncomplete === true && hasExtractedOcrFields(error.partialResult?.fields)) {
                    partialInternalResult = error.partialResult;
                }
            }
            if (provider === "perfect_flow_liveness" && serviceId === "face_comparison") {
                step.engine = step.engine || "perfect_flow_liveness";
                step.attemptRole = "primary";
            }
            if (provider === "aws" && ["ine_ocr_front", "ine_ocr_back", "face_comparison"].includes(serviceId)) {
                step.attemptRole = internalFallbackAudit ? "fallback" : "primary";
            }
            await store.updateOne(filter, { $set: { providerSteps: row.providerSteps } });
            // Los motores propios internos (costo externo $0) pueden escalar a Amazon ante fallo o lectura incompleta;
            // proveedores externos pagos conservan la regla estricta de respaldo solo ante not_sent confirmado.
            const isInternalOwnProvider = provider === "perfect_flow_ocr" || provider === "perfect_flow_liveness";
            const canInternalFallback = isInternalOwnProvider &&
                error.allowAwsFallback === true && providers[providers.indexOf(provider) + 1] === "aws" &&
                provider !== providers[providers.length - 1];
            if (canInternalFallback) {
                if (step.status !== "not_sent") step.status = "failed";
                await store.updateOne(filter, { $set: { providerSteps: row.providerSteps } });
                internalFallbackAudit = {
                    provider,
                    eventType: STANDALONE_OCR_PROVIDER_EVENT_TYPES[provider]?.[serviceId] || STANDALONE_IDENTITY_BILLING_EVENTS[serviceId],
                    step: { ...step }
                };
                continue;
            }
            if (step.status === "not_sent" && provider !== providers[providers.length - 1]) continue;
            // Si el motor propio extrajo campos parciales y no hubo respaldo disponible/exitoso,
            // conservar y devolver la lectura estructurada (sin aprobar automaticamente) en vez de descartarla como 503.
            if (partialInternalResult) {
                result = partialInternalResult;
                effectiveProvider = "perfect_flow_ocr";
                row.provider = "perfect_flow_ocr";
                internalFallbackAudit = null;
                const internalStep = row.providerSteps.find(item => item.provider === "perfect_flow_ocr");
                if (internalStep) internalStep.status = "accepted";
            } else {
                await store.updateOne(filter, { $set: { status: "unavailable", completedAt: new Date() } });
                throw unavailable(row);
            }
        }
        if (effectiveProvider === provider) {
            step.status = "accepted";
            if (provider === "apimarket" && result?.providerReference) step.providerReference = result.providerReference;
        }
        const execSteps = Array.isArray(result?.ocrExecution?.steps)
            ? result.ocrExecution.steps
            : (Array.isArray(result?.faceExecution?.steps) ? result.faceExecution.steps : []);
        if (effectiveProvider === provider && execSteps.length) {
            const primaryExec = execSteps[0];
            if (primaryExec.engine) step.engine = primaryExec.engine;
            if (primaryExec.modelId) step.modelId = primaryExec.modelId;
            if (primaryExec.attemptRole) step.attemptRole = internalFallbackAudit ? "fallback" : primaryExec.attemptRole;
            if (primaryExec.usage) step.usage = primaryExec.usage;
            for (const extra of execSteps.slice(1)) {
                const extraRole = extra.attemptRole || null;
                if (extraRole === "fallback" || extraRole === "rescue") {
                    row.fallbackUsed = true;
                }
                row.providerSteps.push({
                    provider: effectiveProvider,
                    service: serviceId,
                    status: ["accepted", "not_sent", "uncertain"].includes(extra.status) ? extra.status : "uncertain",
                    quantity: 1,
                    occurredAt: extra.occurredAt || new Date(),
                    ...(extra.engine ? { engine: extra.engine } : {}),
                    ...(extra.modelId ? { modelId: extra.modelId } : {}),
                    ...(extraRole ? { attemptRole: extraRole } : {}),
                    ...(extra.usage ? { usage: extra.usage } : {})
                });
            }
        }
        const effectiveEventType = resolveStandaloneBillingEventType({
            serviceId,
            provider: effectiveProvider,
            hadInternalAttempt: Boolean(internalFallbackAudit),
            env
        });
        const encryptedResult = sealEvidence(Buffer.from(JSON.stringify(result)), contextFor(row), key).toString("base64");
        const completedAt = new Date();
        await transaction(async session => {
            const completed = await store.updateOne(filter, { $set: {
                status: "completed", encryptedResult, provider: effectiveProvider, fallbackUsed: row.fallbackUsed, providerSteps: row.providerSteps, completedAt
            } }, { session });
            if (completed.matchedCount !== 1) throw unavailable(row);
            if (effectiveBillingMode !== "package_step") {
                if (internalFallbackAudit) {
                    // Evento separado en Facturacion/Enterprise para trazabilidad del intento interno fallido ($0 externo, no duplica cobro).
                    await bill({
                        clientId,
                        websiteUsernameId: row.websiteUsernameId,
                        eventType: internalFallbackAudit.eventType,
                        referenceType: "standalone_identity_operation",
                        referenceId: row.operationId,
                        billingKey: "standalone_identity_operation:" + row.operationId + ":internal",
                        status: "fallback_triggered",
                        verificationSource: internalFallbackAudit.provider || "perfect_flow_ocr",
                        providerStatus: "FALLBACK_TO_AWS",
                        providerExecution: {
                            providerMode: "standalone",
                            policyVersion: row.policyVersion,
                            fallbackUsed: true,
                            ...(normalizedSessionRef ? { sessionReference: normalizedSessionRef } : {}),
                            steps: [internalFallbackAudit.step]
                        }
                    }, session);
                }
                await bill({
                    clientId, websiteUsernameId: row.websiteUsernameId, eventType: effectiveEventType,
                    referenceType: "standalone_identity_operation", referenceId: row.operationId, billingKey: "standalone_identity_operation:" + row.operationId,
                    verificationSource: effectiveProvider, providerStatus: "FINISHED",
                    providerExecution: {
                        providerMode: "standalone",
                        policyVersion: row.policyVersion,
                        fallbackUsed: row.fallbackUsed,
                        ...(normalizedSessionRef ? { sessionReference: normalizedSessionRef } : {}),
                        steps: row.providerSteps
                    }
                }, session);
            }
        });
        return { ...view({ ...row, status: "completed", encryptedResult }, key), billingEventType: effectiveEventType };
    }
    throw unavailable(row);
};
