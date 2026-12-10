/** Orquestación de sesiones compuestas de identidad (reutiliza servicios individuales y liveness, sin crear expediente PLD). */
import { randomBytes, randomUUID, createHash, createHmac, timingSafeEqual } from "node:crypto";
import IdentityVerificationSession from "../models/IdentityVerificationSession.js";
import StandaloneIdentityOperation from "../models/StandaloneIdentityOperation.js";
import StandaloneLivenessSession from "../models/StandaloneLivenessSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import BillingEvent from "../models/BillingEvent.js";
import ProcessEvent from "../models/ProcessEvent.js";
import { readStandaloneIdentityPolicy, standaloneEvidenceKeyValue } from "./standaloneIdentityPolicy.service.js";
import { runStandaloneIdentityOperation, STANDALONE_IDENTITY_BILLING_EVENTS, INTERNAL_PERFECTFLOW_STANDALONE_SERVICES } from "./standaloneIdentityOperation.service.js";
import { StandaloneLivenessService } from "./standaloneLiveness.service.js";
import { assertCommercialCapabilityEnabled, readSessionBillingMode, readMerchantWebhookPolicy, readKycSessionComposition } from "./merchantProductPolicy.service.js";
import { sealEvidence, openEvidence, evidenceKey } from "./pldEvidence.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";

export const COMPOSITE_STEP_SERVICE_IDS = Object.freeze([
    ...Object.keys(STANDALONE_IDENTITY_BILLING_EVENTS),
    "face_liveness"
]);

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
const UUID_RE = /^[a-f0-9-]{36}$/i;
const DEFAULT_REUSE_MAX_AGE_MINUTES = 1440;
const PORTAL_SECRETS = "+portalTokenHash +portalSealedToken";

const sessionError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

const computeHash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sha256Hex = value => createHash("sha256").update(String(value)).digest("hex");
const portalContext = (row) => JSON.stringify([row.clientId, row.websiteUsernameId, row.sessionId, "identity_session_portal"]);
const standaloneOpContext = row => JSON.stringify([row.clientId, row.websiteUsernameId, row.operationId, row.serviceId]);

const getEvidenceKeySafe = (env = process.env) => {
    try {
        return evidenceKey(standaloneEvidenceKeyValue(env));
    } catch {
        return null;
    }
};

const normalizeCurpDigest = (value, key) => {
    const clean = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{18}$/.test(clean)) return null;
    return key ? createHmac("sha256", key).update(`curp:${clean}`).digest("hex") : sha256Hex(`curp:${clean}`);
};

const extractSubjectDigest = (serviceId, opResult, key) => {
    const res = opResult?.result || {};
    if (serviceId === "ine_ocr_front") {
        return normalizeCurpDigest(res.curp || res.extracted?.curp, key);
    }
    if (serviceId === "curp_renapo") {
        return normalizeCurpDigest(res.curp || res.citizen?.curp || res.inputCurp, key);
    }
    return null;
};

const sameHexHash = (expectedHex, rawToken) => {
    if (!/^[a-f0-9]{64}$/.test(expectedHex || "") || typeof rawToken !== "string" || !/^[a-f0-9]{64}$/.test(rawToken)) {
        return false;
    }
    return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(sha256Hex(rawToken), "hex"));
};

const resolvePortalUrl = (row, baseUrl, rawToken = null, env = process.env) => {
    if (!baseUrl || !["open", "in_progress"].includes(row.status)) return null;
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) return null;
    let secret = rawToken;
    if (!secret && row.portalSealedToken) {
        const key = getEvidenceKeySafe(env);
        if (key) {
            try {
                secret = openEvidence(Buffer.from(row.portalSealedToken, "base64"), portalContext(row), key).toString("utf8");
            } catch {
                secret = null;
            }
        }
    }
    if (!secret) return null;
    return `${String(baseUrl).replace(/\/+$/, "")}/identity-session/${row.sessionId}#token=${secret}`;
};

const presentSession = (row, { baseUrl = null, rawToken = null, env = process.env, publicPortal = false, livenessPortalUrls = null } = {}) => {
    const steps = (row.steps || []).map(step => ({
        serviceId: step.serviceId,
        required: step.required !== false,
        conditionState: step.conditionState || (step.required === false ? "applicable" : "required"),
        status: step.status,
        operationId: step.operationId || null,
        livenessSessionId: step.livenessSessionId || null,
        ...(step.serviceId === "face_liveness" && livenessPortalUrls?.[step.livenessSessionId]
            ? { livenessPortalUrl: livenessPortalUrls[step.livenessSessionId] }
            : {}),
        reusedFromOperationId: step.reusedFromOperationId || null,
        ...(step.reuseSkippedReason ? { reuseSkippedReason: step.reuseSkippedReason } : {}),
        ...(publicPortal ? {} : { provider: step.provider || null }),
        fallbackUsed: step.fallbackUsed === true,
        evidenceRef: step.evidenceRef || null,
        resultSummary: step.resultSummary || null,
        completedAtUtc: step.completedAtUtc || null
    }));
    const nextPendingStep = steps.find(s =>
        ["pending", "in_progress"].includes(s.status) &&
        (s.required || s.conditionState === "applicable")
    ) || steps.find(s => ["pending", "in_progress"].includes(s.status)) || null;
    const portalUrl = publicPortal ? null : resolvePortalUrl(row, baseUrl, rawToken, env);
    return {
        sessionId: row.sessionId,
        sessionVersion: Number(row.sessionVersion || 1),
        clientId: row.clientId,
        websiteUsernameId: row.websiteUsernameId,
        externalReference: row.externalReference || null,
        policyVersion: row.policyVersion,
        policyHash: row.policyHash,
        billingMode: row.billingMode || "per_service",
        billingReference: row.billingReference || `identity_verification_session:${row.sessionId}`,
        createsPldExpedient: false,
        status: row.status,
        requiredServices: row.requiredServices || [],
        conditionalServices: row.conditionalServices || [],
        steps,
        nextStep: nextPendingStep ? { serviceId: nextPendingStep.serviceId, status: nextPendingStep.status } : null,
        evidences: (row.evidences || []).map(ev => publicPortal ? {
            serviceId: ev.serviceId,
            operationId: ev.operationId || null,
            reused: ev.reused === true,
            status: ev.status || "completed",
            recordedAtUtc: ev.recordedAtUtc
        } : ev),
        outcomeSummary: row.outcomeSummary || null,
        notificationStatus: row.notificationStatus || (row.notificationEmittedAt ? "delivered" : "not_ready"),
        notificationAttempts: Number(row.notificationAttempts || 0),
        webhookDeliveryStatus: row.webhookDeliveryStatus || (row.webhookUrl ? "pending" : "not_configured"),
        notificationEmittedAt: row.notificationEmittedAt ? new Date(row.notificationEmittedAt).toISOString() : null,
        ...(portalUrl ? { portalUrl } : {}),
        createdAtUtc: row.createdAtUtc,
        completedAtUtc: row.completedAtUtc || null,
        expiresAtUtc: row.expiresAtUtc
    };
};

const isBlockedWebhookHost = hostname => {
    const h = String(hostname || "").toLowerCase();
    if (!h) return true;
    if (["localhost", "0.0.0.0", "::1", "[::1]"].includes(h) || h.endsWith(".local") || h.endsWith(".internal")) return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    return false;
};

const parseAllowedWebhookOriginsFromEnv = (clientId, env = process.env) => {
    const origins = new Set();
    const safeEnvClient = String(clientId || "").replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
    const perMerchant = env?.[`PERFECT_FLOW_WEBHOOK_ALLOWED_ORIGINS_${safeEnvClient}`];
    const globalList = env?.PERFECT_FLOW_WEBHOOK_ALLOWED_ORIGINS;
    for (const raw of [perMerchant, globalList].filter(Boolean)) {
        for (const item of String(raw).split(",")) {
            const trimmed = item.trim();
            if (!trimmed) continue;
            try {
                const parsed = new URL(trimmed);
                if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !isBlockedWebhookHost(parsed.hostname)) {
                    origins.add(parsed.origin);
                }
            } catch { /* ignore invalid entries */ }
        }
    }
    return origins;
};

const resolveAuthorizedWebhookOrigins = async (clientId, deps = {}) => {
    const env = deps.env || process.env;
    const allowed = parseAllowedWebhookOriginsFromEnv(clientId, env);
    if (Array.isArray(deps.allowedWebhookOrigins)) {
        for (const item of deps.allowedWebhookOrigins) {
            try {
                const parsed = new URL(String(item).trim());
                if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !isBlockedWebhookHost(parsed.hostname)) {
                    allowed.add(parsed.origin);
                }
            } catch { /* ignore invalid entries */ }
        }
    }
    try {
        const policy = await (deps.readWebhookPolicy || readMerchantWebhookPolicy)(clientId, deps.productPolicyStore);
        for (const origin of policy?.allowedOrigins || []) {
            allowed.add(origin);
        }
    } catch { /* fail closed below if empty */ }
    return allowed;
};

/** Resuelve el secreto dedicado para firma HMAC de webhooks; nunca reutiliza la clave de cifrado de evidencias. */
const resolveWebhookSigningSecret = (clientId, deps = {}) => {
    const env = deps.env || process.env;
    const evidenceSecrets = new Set([
        env.IDENTITY_SERVICE_EVIDENCE_KEY?.trim(),
        env.PLD_EVIDENCE_KEY?.trim(),
        env.PERFECT_FLOW_INFRASTRUCTURE_SECRET?.trim()
    ].filter(Boolean));
    const safeEnvClient = String(clientId || "").replace(/[^A-Za-z0-9]/g, "_").toUpperCase();
    const candidate = String(
        deps.webhookSigningSecret ||
        env[`PERFECT_FLOW_WEBHOOK_SIGNING_SECRET_${safeEnvClient}`] ||
        env.PERFECT_FLOW_WEBHOOK_SIGNING_SECRET ||
        ""
    ).trim();
    if (!candidate || candidate.length < 32 || evidenceSecrets.has(candidate)) {
        return null;
    }
    return candidate;
};

const assertWebhookDestinationAuthorized = async (clientId, webhookUrl, deps = {}) => {
    if (!webhookUrl) return;
    const parsed = new URL(webhookUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedWebhookHost(parsed.hostname)) {
        throw sessionError(400, "INVALID_WEBHOOK_URL", "webhookUrl debe utilizar protocolo HTTPS público sin credenciales embebidas.");
    }
    const allowedOrigins = await resolveAuthorizedWebhookOrigins(clientId, deps);
    if (!allowedOrigins.has(parsed.origin)) {
        throw sessionError(
            403,
            "WEBHOOK_DESTINATION_NOT_AUTHORIZED",
            "El destino webhook no pertenece a los orígenes autorizados para este comercio."
        );
    }
    if (!resolveWebhookSigningSecret(clientId, deps)) {
        throw sessionError(
            503,
            "WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED",
            "No hay un secreto independiente configurado para firmar notificaciones webhook de este comercio."
        );
    }
};

const normalizeConditionalRules = (rules, allowedServices, conditionalServices) => {
    if (rules === undefined || rules === null) return [];
    if (!Array.isArray(rules)) {
        throw sessionError(400, "INVALID_CONDITIONAL_RULES", "conditionalRules debe ser un arreglo.");
    }
    const normalized = [];
    for (const rule of rules) {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
            throw sessionError(400, "INVALID_CONDITIONAL_RULES", "Cada regla condicional debe ser un objeto válido.");
        }
        const serviceId = String(rule.serviceId || "").trim();
        if (!conditionalServices.includes(serviceId)) {
            throw sessionError(400, "INVALID_CONDITIONAL_RULES", `La regla condicional referencia un servicio fuera de conditionalServices: ${serviceId}.`);
        }
        const when = rule.when;
        if (!when || typeof when !== "object" || Array.isArray(when)) {
            throw sessionError(400, "INVALID_CONDITIONAL_RULES", `Define una condición when válida para ${serviceId}.`);
        }
        const triggerStep = String(when.step || "").trim();
        if (!allowedServices.includes(triggerStep) || triggerStep === serviceId) {
            throw sessionError(400, "INVALID_CONDITIONAL_RULES", `El paso disparador ${triggerStep} de la regla condicional no pertenece a la sesión.`);
        }
        const triggerStatus = typeof when.status === "string" && when.status.trim() ? when.status.trim() : null;
        const field = typeof when.field === "string" && when.field.trim() ? when.field.trim() : null;
        const equals = Object.hasOwn(when, "equals") ? when.equals : undefined;
        normalized.push({
            serviceId,
            when: {
                step: triggerStep,
                ...(triggerStatus ? { status: triggerStatus } : {}),
                ...(field ? { field } : {}),
                ...(equals !== undefined ? { equals } : {})
            }
        });
    }
    return normalized;
};

export const summarizeStepResult = (serviceId, opResult) => {
    if (!opResult || typeof opResult !== "object") return { executed: false, inconclusive: true };
    const res = opResult.result || {};
    if (serviceId === "ine_nominal") {
        return { valid: res.valid === true, checked: res.checked !== false, status: res.status || null };
    }
    if (serviceId === "curp_renapo") {
        return { valid: res.valid === true, checked: res.checked !== false };
    }
    if (serviceId === "face_comparison") {
        return { passed: res.passed === true || res.match === true };
    }
    if (serviceId === "name_matching") {
        return { match: res.match === true, decision: res.decision || null, score: Number(res.score || 0), reason: res.reason || null };
    }
    if (serviceId === "ine_document_math") {
        return { valid: res.valid === true, curpCheckDigit: res.curpCheckDigit ?? null, mrzCheckDigits: res.mrzCheckDigits ?? null, cruceFrenteReverso: res.cruceFrenteReverso ?? null };
    }
    if (serviceId === "fiscal_rfc_validation") {
        return { valid: res.valid === true };
    }
    if (serviceId === "face_liveness") {
        return { verified: res.verified === true, status: res.status || null, evidenceCount: Number(res.evidenceCount || 0) };
    }
    if (serviceId === "ine_ocr_front") {
        const hasFields = Boolean(res.curp || res.fullName || res.legalName || res.name || res.nombres || res.electorKey || res.claveElector || res.extracted === true);
        return { extracted: hasFields, hasCurp: Boolean(res.curp), serviceId };
    }
    if (serviceId === "ine_ocr_back") {
        const hasFields = Boolean(res.cic || res.ocr || res.identificadorCiudadano || res.mrz || res.extracted === true);
        return { extracted: hasFields, hasCic: Boolean(res.cic), serviceId };
    }
    return { extracted: Boolean(Object.keys(res).length), serviceId };
};

export const evaluateStepOutcomeStatus = (serviceId, opResult) => {
    const res = opResult?.result;
    if (!res || typeof res !== "object") return "review";
    if (serviceId === "ine_nominal") {
        if (res.valid === false) return "rejected";
        if (res.valid === true && res.checked !== false) return "completed";
        return "review";
    }
    if (serviceId === "curp_renapo") {
        if (res.valid === false) return "rejected";
        if (res.valid === true && res.checked !== false) return "completed";
        return "review";
    }
    if (serviceId === "face_comparison") {
        const matched = res.passed === true || res.match === true;
        const failed = res.passed === false || res.match === false;
        if (failed && !matched) return "rejected";
        if (matched) return "completed";
        return "review";
    }
    if (serviceId === "name_matching") {
        if (res.match === true) return "completed";
        if (res.decision === "review") return "review";
        return "rejected";
    }
    if (serviceId === "ine_document_math") {
        if (res.valid === true) return "completed";
        return "review";
    }
    if (serviceId === "fiscal_rfc_validation") {
        if (res.valid === true) return "completed";
        return "review";
    }
    if (serviceId === "face_liveness") {
        if (res.status === "verified" && res.verified === true) return "completed";
        if (res.status === "rejected") return "rejected";
        if (["review", "reconciliation"].includes(res.status)) return "review";
        if (["expired", "cancelled"].includes(res.status)) return "unavailable";
        return "in_progress";
    }
    if (serviceId === "ine_ocr_front" || serviceId === "ine_ocr_back") {
        if (res.valid === false || res.passed === false) return "rejected";
        if (res.inconclusive === true || res.incomplete === true) return "review";
        const summary = summarizeStepResult(serviceId, opResult);
        return summary.extracted ? "completed" : "review";
    }
    return "review";
};

const applyConditionalRules = (steps, conditionalRules = []) => {
    if (!conditionalRules.length) return steps;
    const byId = new Map(steps.map(s => [s.serviceId, s]));
    return steps.map(step => {
        const rule = conditionalRules.find(r => r.serviceId === step.serviceId);
        if (!rule) return step;
        if (["completed", "review", "rejected", "unavailable"].includes(step.status)) {
            return { ...step, conditionState: "applicable", required: true };
        }
        const trigger = byId.get(rule.when.step);
        if (!trigger || ["pending", "in_progress"].includes(trigger.status)) {
            return { ...step, conditionState: "pending_evaluation", required: false };
        }
        const statusMatches = rule.when.status ? trigger.status === rule.when.status : trigger.status === "completed";
        let fieldMatches = true;
        if (rule.when.field) {
            const actual = trigger.resultSummary?.[rule.when.field];
            fieldMatches = Object.hasOwn(rule.when, "equals") ? actual === rule.when.equals : Boolean(actual);
        }
        if (statusMatches && fieldMatches) {
            return {
                ...step,
                conditionState: "applicable",
                required: true,
                status: step.status === "not_applicable" ? "pending" : step.status
            };
        }
        return {
            ...step,
            conditionState: "not_applicable",
            required: false,
            status: "not_applicable"
        };
    });
};

const evaluateSubjectCorroboration = steps => {
    const ocrFront = steps.find(s => s.serviceId === "ine_ocr_front" && s.status === "completed");
    const curpStep = steps.find(s => s.serviceId === "curp_renapo" && s.status === "completed");
    if (ocrFront?.subjectDigest && curpStep?.subjectDigest) {
        if (ocrFront.subjectDigest !== curpStep.subjectDigest) {
            return {
                status: "mismatch",
                note: "Los identificadores extraídos en OCR y la consulta oficial CURP no corresponden al mismo titular."
            };
        }
        return {
            status: "corroborated",
            note: "Identificador CURP consistente entre OCR frontal y consulta oficial CURP (las fotografías independientes de comparación facial no prueban por sí solas vínculo con el documento si no provienen de la misma evidencia)."
        };
    }
    return {
        status: "not_evaluated_independent_inputs",
        note: "Los pasos completados validaron entradas individuales; no acreditan por sí solos coincidencia del mismo titular sin corroboración cruzada."
    };
};

const computeAggregateStatus = (steps, corroboration = null) => {
    const effectiveRequired = steps.filter(s =>
        s.required !== false ||
        s.conditionState === "applicable" ||
        s.conditionState === "pending_evaluation"
    );
    // Si una regla condicional activó un paso (incluso tras resultado negativo) y sigue pendiente,
    // no cerrar prematuramente la sesión antes de resolverlo.
    const hasPendingTriggeredConditional = steps.some(s =>
        s.conditionState === "applicable" && ["pending", "in_progress"].includes(s.status)
    );
    if (hasPendingTriggeredConditional) return "in_progress";
    if (effectiveRequired.some(s => s.status === "rejected")) return "rejected";
    if (effectiveRequired.some(s => s.status === "review" || s.status === "unavailable")) return "review";
    if (corroboration?.status === "mismatch") return "review";
    const stillPendingEvaluation = effectiveRequired.some(s => s.conditionState === "pending_evaluation");
    const activeRequired = effectiveRequired.filter(s => s.status !== "not_applicable");
    if (!stillPendingEvaluation && activeRequired.length > 0 && activeRequired.every(s => s.status === "completed")) {
        return "completed";
    }
    if (steps.some(s => !["pending", "not_applicable"].includes(s.status))) return "in_progress";
    return "open";
};

const buildOutcomeSummary = (nextStatus, steps, corroboration) => ({
    status: nextStatus,
    completedSteps: steps.filter(s => s.status === "completed").map(s => s.serviceId),
    failedOrReviewSteps: steps.filter(s => ["review", "rejected", "unavailable"].includes(s.status)).map(s => s.serviceId),
    notApplicableSteps: steps.filter(s => s.status === "not_applicable").map(s => s.serviceId),
    reusedSteps: steps.filter(s => Boolean(s.reusedFromOperationId)).length,
    subjectCorroboration: corroboration.status,
    corroborationNote: corroboration.note
});

/**
 * Registra o actualiza un único evento comercial de paquete SOLO cuando la sesión alcanza un veredicto
 * terminal facturable (completed | review | rejected) con al menos un intento técnico real enviado al proveedor.
 * Nunca factura sesiones todavía abiertas, en progreso, expiradas o canceladas sin envío real.
 */
export const syncPackageCommercialBilling = async (sessionRow, deps = {}) => {
    if (sessionRow.billingMode !== "package") return;
    if (!["completed", "review", "rejected"].includes(sessionRow.status)) return;

    const technicalSteps = [];
    const seenStepKeys = new Set();
    for (const step of sessionRow.steps || []) {
        if (step.reusedFromOperationId) continue;
        if (Array.isArray(step.technicalSteps) && step.technicalSteps.length > 0) {
            for (const st of step.technicalSteps) {
                const enriched = {
                    ...st,
                    ...(st.operationId || step.operationId || step.livenessSessionId
                        ? { operationId: st.operationId || step.operationId || step.livenessSessionId }
                        : {})
                };
                const dedupKey = [
                    enriched.operationId || "",
                    enriched.provider || "",
                    enriched.service || "",
                    enriched.engine || "",
                    enriched.attemptRole || "",
                    enriched.occurredAt ? new Date(enriched.occurredAt).toISOString() : ""
                ].join("|");
                if (seenStepKeys.has(dedupKey)) continue;
                seenStepKeys.add(dedupKey);
                technicalSteps.push(enriched);
            }
        }
    }
    const realProviderAttempts = technicalSteps.filter(s => ["accepted", "failed", "uncertain"].includes(s.status));
    if (realProviderAttempts.length === 0) return;

    const billingStore = deps.billingStore || BillingEvent;
    const sessionStore = deps.sessionStore || IdentityVerificationSession;
    const billingKey = `identity_verification_session:${sessionRow.sessionId}`;
    const anyFallback = technicalSteps.some(s => s.attemptRole === "fallback" || s.attemptRole === "rescue") ||
        (sessionRow.steps || []).some(s => !s.reusedFromOperationId && s.fallbackUsed === true);
    const sessionVersion = Number(sessionRow.sessionVersion || 1);
    const providerExecution = {
        providerMode: "composed_package",
        sessionReference: sessionRow.billingReference || billingKey,
        sessionVersion,
        policyVersion: sessionRow.policyVersion,
        fallbackUsed: anyFallback,
        steps: technicalSteps
    };
    const { date, time } = getDateTimeParts();
    const filter = { clientId: sessionRow.clientId, billingKey };
    const existing = await billingStore.findOne(filter).lean();
    if (!existing) {
        try {
            await billingStore.updateOne(filter, {
                $setOnInsert: {
                    clientId: sessionRow.clientId,
                    websiteUsernameId: sessionRow.websiteUsernameId,
                    eventType: "identity_verification_session",
                    referenceType: "identity_verification_session",
                    referenceId: sessionRow.sessionId,
                    billingKey,
                    quantity: 1,
                    status: "billable",
                    verificationSource: "composed_identity_session",
                    providerStatus: "FINISHED",
                    providerExecution,
                    date,
                    time,
                    createdDate: date,
                    createdTime: time
                }
            }, { upsert: true });
        } catch (error) {
            if (error?.code !== 11000) throw error;
        }
    } else {
        // Actualización monotónica: un snapshot rezagado nunca sobrescribe una versión más reciente.
        const existingVersion = Number(existing.providerExecution?.sessionVersion || 0);
        if (sessionVersion > existingVersion) {
            await billingStore.updateOne(
                {
                    ...filter,
                    $or: [
                        { "providerExecution.sessionVersion": { $lt: sessionVersion } },
                        { "providerExecution.sessionVersion": { $exists: false } }
                    ]
                },
                { $set: { providerStatus: "FINISHED", providerExecution } }
            );
        }
    }
    try {
        await sessionStore.updateOne(
            { clientId: sessionRow.clientId, sessionId: sessionRow.sessionId, billingSyncedVersion: { $lt: sessionVersion } },
            { $set: { billingSyncedVersion: sessionVersion } }
        );
    } catch { /* noop */ }
};

const defaultWebhookDispatcher = async ({ url, payload, eventId, clientId, signingSecret, allowedOrigins }) => {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedWebhookHost(parsed.hostname)) {
        throw sessionError(400, "WEBHOOK_HOST_BLOCKED", "Destino webhook fuera del alcance permitido.");
    }
    if (!allowedOrigins || !allowedOrigins.has(parsed.origin)) {
        throw sessionError(403, "WEBHOOK_DESTINATION_NOT_AUTHORIZED", "El destino webhook no está autorizado para este comercio.");
    }
    if (!signingSecret || signingSecret.length < 32) {
        throw sessionError(503, "WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED", "Falta un secreto de firma independiente para webhooks.");
    }
    const rawBody = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", signingSecret).update(`${eventId}.${timestamp}.${rawBody}`).digest("hex");
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            const response = await fetch(parsed.toString(), {
                method: "POST",
                redirect: "error",
                headers: {
                    "Content-Type": "application/json",
                    "X-PerfectFlow-Event-Id": eventId,
                    "X-PerfectFlow-Client-Id": clientId,
                    "X-PerfectFlow-Timestamp": timestamp,
                    "X-PerfectFlow-Signature": `sha256=${signature}`
                },
                body: rawBody,
                signal: controller.signal
            });
            clearTimeout(timer);
            if (response.ok) return { delivered: true, status: response.status, attempts: attempt };
            lastError = new Error(`WEBHOOK_HTTP_${response.status}`);
        } catch (err) {
            lastError = err;
        }
    }
    throw lastError || new Error("WEBHOOK_DELIVERY_FAILED");
};

/** Notificación terminal confiable con lease exclusivo: dos reintentos simultáneos jamás envían doble webhook. */
export const emitTerminalNotificationOnce = async (row, deps = {}) => {
    if (!["completed", "review", "rejected", "closed"].includes(row.status)) return row;
    if (row.notificationStatus === "delivered" && row.notificationEmittedAt) return row;

    const store = deps.sessionStore || IdentityVerificationSession;
    const eventStore = deps.eventStore || ProcessEvent;
    const eventId = row.notificationEventId || `idsess_term_${row.sessionId}`;
    const now = new Date();
    const leaseMs = Number.isInteger(deps.notificationLeaseMs) ? deps.notificationLeaseMs : 30000;
    const leaseUntil = new Date(now.getTime() + leaseMs);
    const claimToken = randomUUID();

    const claimed = await store.findOneAndUpdate(
        {
            sessionId: row.sessionId,
            clientId: row.clientId,
            notificationStatus: { $ne: "delivered" },
            $or: [
                { notificationLeaseUntil: null },
                { notificationLeaseUntil: { $exists: false } },
                { notificationLeaseUntil: { $lte: now } }
            ]
        },
        {
            $set: {
                notificationEventId: eventId,
                notificationStatus: "pending",
                notificationLeaseUntil: leaseUntil,
                notificationClaimToken: claimToken,
                webhookDeliveryStatus: row.webhookUrl ? "pending" : "not_configured"
            },
            $inc: { notificationAttempts: 1 }
        },
        { new: true }
    ).lean();
    if (!claimed) {
        return await store.findOne({ sessionId: row.sessionId, clientId: row.clientId }).lean() || row;
    }

    const eventPayload = {
        eventId,
        occurredAt: now,
        clientId: claimed.clientId,
        websiteUsernameId: claimed.websiteUsernameId,
        sessionId: claimed.sessionId,
        process: "identity_verification_session",
        phase: "session_finalized",
        status: claimed.status,
        code: `IDENTITY_SESSION_${String(claimed.status || "completed").toUpperCase()}`,
        message: `Sesión compuesta de identidad finalizada en estado ${claimed.status}.`,
        severity: claimed.status === "rejected" ? "error" : "info"
    };

    try {
        if (typeof eventStore.updateOne === "function") {
            await eventStore.updateOne({ eventId }, { $setOnInsert: eventPayload }, { upsert: true });
        } else {
            try {
                await eventStore.create(eventPayload);
            } catch (err) {
                if (err?.code !== 11000) throw err;
            }
        }
    } catch (error) {
        const failed = await store.findOneAndUpdate(
            { sessionId: claimed.sessionId, clientId: claimed.clientId, notificationClaimToken: claimToken },
            {
                $set: {
                    notificationStatus: "failed",
                    notificationLeaseUntil: null,
                    notificationClaimToken: null,
                    notificationLastError: String(error?.code || error?.message || "EVENT_PERSIST_FAILED").slice(0, 160)
                }
            },
            { new: true }
        ).lean();
        return failed || claimed;
    }

    if (claimed.webhookUrl) {
        const dispatch = deps.deliverWebhook || defaultWebhookDispatcher;
        try {
            const allowedOrigins = await resolveAuthorizedWebhookOrigins(claimed.clientId, deps);
            const parsedUrl = new URL(claimed.webhookUrl);
            if (parsedUrl.protocol !== "https:" || parsedUrl.username || parsedUrl.password || isBlockedWebhookHost(parsedUrl.hostname) || !allowedOrigins.has(parsedUrl.origin)) {
                throw sessionError(403, "WEBHOOK_DESTINATION_NOT_AUTHORIZED", "El destino webhook no está autorizado para este comercio.");
            }
            const signingSecret = resolveWebhookSigningSecret(claimed.clientId, deps);
            if (!signingSecret) {
                throw sessionError(503, "WEBHOOK_SIGNING_SECRET_NOT_CONFIGURED", "No hay secreto independiente de firma para webhooks.");
            }
            const webhookPayload = {
                eventId,
                eventType: "identity_verification_session.finalized",
                sessionId: claimed.sessionId,
                externalReference: claimed.externalReference || null,
                websiteUsernameId: claimed.websiteUsernameId,
                status: claimed.status,
                outcomeSummary: claimed.outcomeSummary || null,
                completedAtUtc: claimed.completedAtUtc || now.toISOString()
            };
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = `sha256=${createHmac("sha256", signingSecret).update(`${eventId}.${timestamp}.${JSON.stringify(webhookPayload)}`).digest("hex")}`;
            await dispatch({
                url: claimed.webhookUrl,
                eventId,
                clientId: claimed.clientId,
                env: deps.env || process.env,
                signingSecret,
                allowedOrigins,
                timestamp,
                signature,
                payload: webhookPayload
            });
        } catch (error) {
            const failed = await store.findOneAndUpdate(
                { sessionId: claimed.sessionId, clientId: claimed.clientId, notificationClaimToken: claimToken },
                {
                    $set: {
                        notificationStatus: "failed",
                        webhookDeliveryStatus: "failed",
                        notificationLeaseUntil: null,
                        notificationClaimToken: null,
                        notificationLastError: String(error?.code || error?.message || "WEBHOOK_FAILED").slice(0, 160)
                    }
                },
                { new: true }
            ).lean();
            return failed || claimed;
        }
    }

    const delivered = await store.findOneAndUpdate(
        { sessionId: claimed.sessionId, clientId: claimed.clientId, notificationClaimToken: claimToken },
        {
            $set: {
                notificationStatus: "delivered",
                webhookDeliveryStatus: claimed.webhookUrl ? "delivered" : "not_configured",
                notificationEmittedAt: now,
                notificationLeaseUntil: null,
                notificationClaimToken: null,
                notificationLastError: null
            }
        },
        { new: true }
    ).lean();
    return delivered || claimed;
};

/** Reintenta la notificación terminal fallida de una sesión sin duplicar entregas ya confirmadas. */
export async function retryIdentitySessionNotification({ clientId, sessionId }, deps = {}) {
    if (!clientId || !sessionId || !UUID_RE.test(sessionId)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const store = deps.sessionStore || IdentityVerificationSession;
    const row = await store.findOne({ clientId, sessionId }).lean();
    if (!row) throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    if (!["completed", "review", "rejected", "closed"].includes(row.status)) {
        throw sessionError(409, "IDENTITY_SESSION_NOT_TERMINAL", "La sesión aún no está en estado terminal para notificar.");
    }
    const updated = await emitTerminalNotificationOnce(row, deps);
    return presentSession(updated, { env: deps.env });
}

const getLivenessService = deps => deps.livenessService || new StandaloneLivenessService({
    env: deps.env || process.env,
    productPolicyStore: deps.productPolicyStore,
    ...(deps.livenessDeps || {})
});

/** Sincroniza una actualización de sesión usando versión optimista para soportar ejecuciones simultáneas de pasos sin pérdida de datos. */
const mergeSessionStepAtomic = async (store, { clientId, sessionId }, updater) => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const fresh = await store.findOne({ clientId, sessionId }).lean();
        if (!fresh) throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
        if (!["open", "in_progress"].includes(fresh.status)) {
            return { row: fresh, alreadyClosed: true };
        }
        const patch = updater(fresh);
        if (!patch) return { row: fresh, unchanged: true };
        const currentVersion = Number(fresh.sessionVersion || 1);
        const updated = await store.findOneAndUpdate(
            {
                clientId,
                sessionId,
                sessionVersion: currentVersion,
                status: { $in: ["open", "in_progress"] }
            },
            {
                $set: patch,
                $inc: { sessionVersion: 1 }
            },
            { new: true }
        ).lean();
        if (updated) return { row: updated, alreadyClosed: false };
    }
    throw sessionError(409, "IDENTITY_SESSION_CONCURRENT_CHANGE", "La sesión cambió de estado concurrentemente. Reintenta la consulta.");
};

/** Crea una sesión compuesta de verificación de identidad independiente de PLD. */
export async function createIdentityVerificationSession({
    clientId,
    idempotencyKey,
    body = {},
    requestId = null,
    baseUrl = null
}, deps = {}) {
    if (!clientId || !SAFE_ID.test(clientId)) {
        throw sessionError(400, "INVALID_CLIENT", "Comercio inválido.");
    }
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey)) {
        throw sessionError(400, "IDEMPOTENCY_KEY_REQUIRED", "Envía Idempotency-Key de 8 a 128 caracteres.");
    }
    const websiteUsernameId = typeof body.websiteUsernameId === "string" ? body.websiteUsernameId.trim() : "";
    if (!websiteUsernameId || websiteUsernameId.length > 120) {
        throw sessionError(400, "WEBSITE_USERNAME_ID_REQUIRED", "websiteUsernameId es requerido.");
    }
    const externalReference = typeof body.externalReference === "string" && body.externalReference.trim()
        ? body.externalReference.trim().slice(0, 120)
        : null;
    let webhookUrl = null;
    if (body.webhookUrl !== undefined && body.webhookUrl !== null && body.webhookUrl !== "") {
        if (typeof body.webhookUrl !== "string") {
            throw sessionError(400, "INVALID_WEBHOOK_URL", "webhookUrl debe ser una URL HTTPS válida.");
        }
        try {
            const parsed = new URL(body.webhookUrl.trim());
            if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedWebhookHost(parsed.hostname)) {
                throw new Error();
            }
            webhookUrl = parsed.toString();
        } catch {
            throw sessionError(400, "INVALID_WEBHOOK_URL", "webhookUrl debe utilizar protocolo HTTPS público sin credenciales embebidas.");
        }
        await assertWebhookDestinationAuthorized(clientId, webhookUrl, deps);
    }
    const expiresInMinutes = body.expiresInMinutes === undefined ? 60 : Number(body.expiresInMinutes);
    if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 5 || expiresInMinutes > 1440) {
        throw sessionError(400, "INVALID_EXPIRATION", "expiresInMinutes debe ser un entero entre 5 y 1440.");
    }
    const allowReuse = body.reuseValidSteps === true;
    const reuseMaxAgeMinutes = body.reuseMaxAgeMinutes === undefined ? DEFAULT_REUSE_MAX_AGE_MINUTES : Number(body.reuseMaxAgeMinutes);
    if (!Number.isInteger(reuseMaxAgeMinutes) || reuseMaxAgeMinutes < 5 || reuseMaxAgeMinutes > 43200) {
        throw sessionError(400, "INVALID_REUSE_WINDOW", "reuseMaxAgeMinutes debe ser un entero entre 5 y 43200.");
    }

    const commercialCheck = await assertCommercialCapabilityEnabled(clientId, { sessionId: "identity_verification" }, { store: deps.productPolicyStore });
    const billingMode = await (deps.readBillingMode || readSessionBillingMode)(clientId, "identity_verification", deps.productPolicyStore);

    const env = deps.env || process.env;
    const standalone = await (deps.readStandalone || readStandaloneIdentityPolicy)(clientId, env);
    const configuredComposition = await (deps.readKycComposition || readKycSessionComposition)(clientId, deps.productPolicyStore);
    const enabledServices = COMPOSITE_STEP_SERVICE_IDS.filter(id =>
        INTERNAL_PERFECTFLOW_STANDALONE_SERVICES.includes(id)
            ? Boolean(configuredComposition?.requiredServices?.includes(id))
            : standalone.policy.services?.[id]?.enabled === true
    );
    const defaultRequired = configuredComposition?.requiredServices?.length
        ? configuredComposition.requiredServices.filter(id => enabledServices.includes(id))
        : enabledServices;

    const requestedRequired = Array.isArray(body.requiredServices) && body.requiredServices.length > 0
        ? [...new Set(body.requiredServices.map(s => String(s || "").trim()))]
        : (defaultRequired.length ? defaultRequired : enabledServices);
    const requestedConditional = Array.isArray(body.conditionalServices)
        ? [...new Set(body.conditionalServices.map(s => String(s || "").trim()))].filter(id => !requestedRequired.includes(id))
        : [];

    if (requestedRequired.length === 0) {
        throw sessionError(403, "IDENTITY_SERVICES_NOT_ENABLED", "El comercio no tiene servicios individuales de identidad habilitados para componer una sesión.");
    }

    const allServices = [...requestedRequired, ...requestedConditional];
    for (const serviceId of allServices) {
        if (!COMPOSITE_STEP_SERVICE_IDS.includes(serviceId)) {
            throw sessionError(400, "IDENTITY_SERVICE_UNKNOWN", `Servicio no soportado en sesión compuesta: ${serviceId}.`);
        }
        await assertCommercialCapabilityEnabled(clientId, { serviceId }, { store: deps.productPolicyStore });
        if (!INTERNAL_PERFECTFLOW_STANDALONE_SERVICES.includes(serviceId) && standalone.policy.services?.[serviceId]?.enabled !== true) {
            throw sessionError(403, "SERVICE_NOT_ENABLED", `El servicio ${serviceId} no está habilitado para este comercio.`);
        }
    }

    const conditionalRules = normalizeConditionalRules(body.conditionalRules, allServices, requestedConditional);

    const pinnedServices = Object.fromEntries(allServices.map(id => {
        if (INTERNAL_PERFECTFLOW_STANDALONE_SERVICES.includes(id)) {
            return [id, {
                enabled: true,
                primaryProvider: "perfectflow",
                fallbackProvider: null,
                timeoutSeconds: 10
            }];
        }
        const cfg = standalone.policy.services[id] || {};
        return [id, {
            enabled: cfg.enabled === true,
            primaryProvider: cfg.primaryProvider || null,
            fallbackProvider: cfg.fallbackProvider || null,
            timeoutSeconds: cfg.timeoutSeconds || 15
        }];
    }));

    const policySnapshot = {
        standalonePolicyVersion: standalone.policy.version,
        productPolicyVersion: commercialCheck.version || 0,
        billingMode,
        services: pinnedServices,
        capturedAtUtc: new Date().toISOString()
    };
    const policyHash = computeHash({
        policyVersion: standalone.policy.version,
        productPolicyVersion: commercialCheck.version || 0,
        billingMode,
        services: pinnedServices
    });
    const payloadHash = computeHash({
        websiteUsernameId,
        externalReference,
        requiredServices: requestedRequired,
        conditionalServices: requestedConditional,
        conditionalRules,
        webhookUrl,
        expiresInMinutes,
        reuseValidSteps: allowReuse,
        reuseMaxAgeMinutes,
        billingMode
    });

    const store = deps.sessionStore || IdentityVerificationSession;
    const existing = await store.findOne({ clientId, idempotencyKey }).select(PORTAL_SECRETS).lean();
    if (existing) {
        if (existing.payloadHash !== payloadHash) {
            throw sessionError(409, "IDEMPOTENCY_CONFLICT", "La clave de idempotencia ya fue utilizada con otros parámetros.");
        }
        return { session: presentSession(existing, { baseUrl, env }), reused: true };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + expiresInMinutes * 60 * 1000);
    const reuseCutoffMs = now.getTime() - reuseMaxAgeMinutes * 60 * 1000;
    const opStore = deps.operationStore || StandaloneIdentityOperation;
    const livenessStore = deps.livenessStore || StandaloneLivenessSession;
    const profileStore = deps.profileStore || WithdrawalProfile;
    let currentProfile = null;
    let profileLookupFailed = false;
    if (profileStore?.findOne) {
        try {
            currentProfile = await profileStore.findOne({ clientId, websiteUsernameId }).select("identityVersion lastIdentityCorrectedAt").lean();
        } catch {
            profileLookupFailed = true;
        }
    }
    const currentProfileVersion = currentProfile ? Number(currentProfile.identityVersion || 0) : null;
    const profileCorrectedMs = currentProfile?.lastIdentityCorrectedAt ? new Date(currentProfile.lastIdentityCorrectedAt).getTime() : 0;
    const evidenceCryptoKey = getEvidenceKeySafe(env);
    let steps = [];
    const evidences = [];

    for (const serviceId of allServices) {
        const isRequired = requestedRequired.includes(serviceId);
        const hasRule = conditionalRules.some(r => r.serviceId === serviceId);
        const conditionState = isRequired ? "required" : (hasRule ? "pending_evaluation" : "applicable");

        if (allowReuse && serviceId === "face_liveness" && livenessStore?.findOne) {
            if (profileLookupFailed) {
                steps.push({ serviceId, required: isRequired, conditionState, status: "pending", reuseSkippedReason: "PROFILE_VERIFICATION_UNAVAILABLE" });
                continue;
            }
            const priorLive = await livenessStore.findOne({
                clientId,
                websiteUsernameId,
                policyVersion: standalone.policy.version,
                status: { $in: ["verified", "rejected", "review"] }
            }).sort({ resultObservedAt: -1, _id: -1 }).lean();
            const observedMs = priorLive?.resultObservedAt ? new Date(priorLive.resultObservedAt).getTime() : 0;
            const startedRef = priorLive?.profileSnapshotAt || priorLive?.createdAt || priorLive?.providerAttemptedAt || null;
            const startedMs = startedRef ? new Date(startedRef).getTime() : 0;
            const liveProfileVersion = priorLive?.profileIdentityVersion ?? null;
            const missingProfileBinding = Boolean(currentProfileVersion !== null && liveProfileVersion === null);
            const versionMismatch = Boolean(currentProfileVersion !== null && liveProfileVersion !== null && liveProfileVersion !== currentProfileVersion);
            const correctedAfterStart = Boolean(profileCorrectedMs && (!startedMs || startedMs < profileCorrectedMs));
            const identityInvalidated = missingProfileBinding || versionMismatch || correctedAfterStart;
            if (priorLive && priorLive.status === "verified" && observedMs >= reuseCutoffMs && !identityInvalidated) {
                steps.push({
                    serviceId,
                    required: isRequired,
                    conditionState,
                    status: "completed",
                    livenessSessionId: priorLive.sessionId,
                    reusedFromOperationId: priorLive.sessionId,
                    provider: priorLive.provider || "aws",
                    fallbackUsed: false,
                    evidenceRef: `standalone_liveness:${priorLive.sessionId}`,
                    resultSummary: { verified: true, status: "verified", evidenceCount: Number(priorLive.evidenceCount || 0), reused: true },
                    completedAtUtc: new Date(observedMs).toISOString()
                });
                evidences.push({
                    serviceId,
                    operationId: priorLive.sessionId,
                    provider: priorLive.provider || "aws",
                    reused: true,
                    status: "completed",
                    recordedAtUtc: now.toISOString()
                });
                continue;
            }
            steps.push({
                serviceId,
                required: isRequired,
                conditionState,
                status: "pending",
                ...(priorLive ? {
                    reuseSkippedReason: identityInvalidated
                        ? "PRIOR_EVIDENCE_IDENTITY_CHANGED"
                        : priorLive.status !== "verified"
                            ? `PRIOR_OUTCOME_${String(priorLive.status).toUpperCase()}`
                            : "PRIOR_EVIDENCE_EXPIRED"
                } : {})
            });
            continue;
        }

        if (allowReuse && serviceId !== "face_liveness" && opStore?.findOne) {
            if (profileLookupFailed) {
                steps.push({ serviceId, required: isRequired, conditionState, status: "pending", reuseSkippedReason: "PROFILE_VERIFICATION_UNAVAILABLE" });
                continue;
            }
            const priorQuery = opStore.findOne({
                clientId,
                websiteUsernameId,
                serviceId,
                status: "completed",
                policyVersion: standalone.policy.version
            });
            const priorOp = await (typeof priorQuery.select === "function"
                ? priorQuery.select("+encryptedResult").sort({ completedAt: -1, _id: -1 }).lean()
                : priorQuery.sort({ completedAt: -1, _id: -1 }).lean());
            if (priorOp) {
                const completedMs = priorOp.completedAt ? new Date(priorOp.completedAt).getTime() : 0;
                const opProfileVersion = priorOp.profileIdentityVersion ?? null;
                const identityChanged = Boolean(
                    (currentProfileVersion !== null && currentProfileVersion > 0 && opProfileVersion !== currentProfileVersion) ||
                    (profileCorrectedMs && completedMs < profileCorrectedMs)
                );
                if (identityChanged) {
                    steps.push({
                        serviceId,
                        required: isRequired,
                        conditionState,
                        status: "pending",
                        reuseSkippedReason: "PRIOR_EVIDENCE_IDENTITY_CHANGED"
                    });
                    continue;
                }
                let decrypted = null;
                if (priorOp.encryptedResult && evidenceCryptoKey) {
                    try {
                        decrypted = JSON.parse(openEvidence(Buffer.from(priorOp.encryptedResult, "base64"), standaloneOpContext(priorOp), evidenceCryptoKey).toString("utf8"));
                    } catch {
                        decrypted = null;
                    }
                } else if (priorOp.result && typeof priorOp.result === "object") {
                    decrypted = priorOp.result;
                }
                if (!decrypted || !completedMs || completedMs < reuseCutoffMs) {
                    steps.push({
                        serviceId,
                        required: isRequired,
                        conditionState,
                        status: "pending",
                        reuseSkippedReason: !completedMs || completedMs < reuseCutoffMs ? "PRIOR_EVIDENCE_EXPIRED" : "PRIOR_EVIDENCE_UNVERIFIABLE"
                    });
                    continue;
                }
                const evaluatedOutcome = evaluateStepOutcomeStatus(serviceId, { result: decrypted });
                if (evaluatedOutcome === "completed") {
                    const summary = { ...summarizeStepResult(serviceId, { result: decrypted }), reused: true };
                    steps.push({
                        serviceId,
                        required: isRequired,
                        conditionState,
                        status: "completed",
                        operationId: priorOp.operationId,
                        reusedFromOperationId: priorOp.operationId,
                        provider: priorOp.provider || null,
                        fallbackUsed: priorOp.fallbackUsed === true,
                        evidenceRef: `standalone_operation:${priorOp.operationId}`,
                        resultSummary: summary,
                        subjectDigest: extractSubjectDigest(serviceId, { result: decrypted }, evidenceCryptoKey),
                        completedAtUtc: new Date(completedMs).toISOString()
                    });
                    evidences.push({
                        serviceId,
                        operationId: priorOp.operationId,
                        provider: priorOp.provider || null,
                        reused: true,
                        status: "completed",
                        recordedAtUtc: now.toISOString()
                    });
                    continue;
                }
                // Nunca convertir un rechazo o revisión previos en un paso aprobado.
                steps.push({
                    serviceId,
                    required: isRequired,
                    conditionState,
                    status: "pending",
                    reuseSkippedReason: `PRIOR_OUTCOME_${evaluatedOutcome.toUpperCase()}`
                });
                continue;
            }
        }
        steps.push({ serviceId, required: isRequired, conditionState, status: "pending" });
    }

    steps = applyConditionalRules(steps, conditionalRules);
    const corroboration = evaluateSubjectCorroboration(steps);
    const initialStatus = computeAggregateStatus(steps, corroboration);
    const isInitialTerminal = ["completed", "review", "rejected"].includes(initialStatus);
    const sessionId = randomUUID();
    const billingReference = `identity_verification_session:${sessionId}`;

    const rawPortalToken = randomBytes(32).toString("hex");
    const portalTokenHash = sha256Hex(rawPortalToken);
    const portalSealedToken = evidenceCryptoKey
        ? sealEvidence(Buffer.from(rawPortalToken), portalContext({ clientId, websiteUsernameId, sessionId }), evidenceCryptoKey).toString("base64")
        : null;

    const doc = {
        sessionId,
        sessionVersion: 1,
        clientId,
        websiteUsernameId,
        externalReference,
        idempotencyKey,
        payloadHash,
        policyVersion: standalone.policy.version,
        policyHash,
        policySnapshot,
        billingMode,
        billingReference,
        createsPldExpedient: false,
        requiredServices: requestedRequired,
        conditionalServices: requestedConditional,
        conditionalRules,
        steps,
        status: initialStatus,
        evidences,
        outcomeSummary: isInitialTerminal ? buildOutcomeSummary(initialStatus, steps, corroboration) : null,
        webhookUrl,
        notificationStatus: "not_ready",
        notificationAttempts: 0,
        webhookDeliveryStatus: webhookUrl ? "pending" : "not_configured",
        portalTokenHash,
        portalSealedToken,
        createdAtUtc: now.toISOString(),
        completedAtUtc: isInitialTerminal ? now.toISOString() : null,
        expiresAt,
        expiresAtUtc: expiresAt.toISOString()
    };

    try {
        const created = await store.create(doc);
        const plain = created.toObject ? created.toObject() : created;
        const finalized = isInitialTerminal ? await emitTerminalNotificationOnce(plain, deps) : plain;
        return { session: presentSession(finalized, { baseUrl, rawToken: rawPortalToken, env }), reused: false };
    } catch (error) {
        if (error?.code === 11000) {
            const race = await store.findOne({ clientId, idempotencyKey }).select(PORTAL_SECRETS).lean();
            if (race && race.payloadHash === payloadHash) {
                return { session: presentSession(race, { baseUrl, env }), reused: true };
            }
            throw sessionError(409, "IDEMPOTENCY_CONFLICT", "La clave de idempotencia ya fue utilizada con otros parámetros.");
        }
        throw error;
    }
}

/** Autoriza el acceso del portal de usuario a una sesión compuesta mediante Bearer token (sin exponer secretos). */
export async function authorizeIdentitySessionPortal(sessionId, rawToken, deps = {}) {
    if (!sessionId || !UUID_RE.test(sessionId)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const store = deps.sessionStore || IdentityVerificationSession;
    const row = await store.findOne({ sessionId }).select(PORTAL_SECRETS).lean();
    if (!row || !sameHexHash(row.portalTokenHash, rawToken)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    return row;
}

/** Sincroniza el estado de un paso face_liveness si se encuentra en progreso. */
const syncLivenessStepIfNeeded = async (row, deps = {}) => {
    const liveStep = (row.steps || []).find(s => s.serviceId === "face_liveness" && s.status === "in_progress" && s.livenessSessionId);
    if (!liveStep) return row;
    const store = deps.sessionStore || IdentityVerificationSession;
    const livenessService = getLivenessService(deps);
    let liveState;
    try {
        liveState = await livenessService.status(row.clientId, liveStep.livenessSessionId);
    } catch {
        return row;
    }
    const stepOutcome = evaluateStepOutcomeStatus("face_liveness", { result: liveState });
    if (stepOutcome === "in_progress") return row;

    const nowUtc = new Date().toISOString();
    // Sólo registrar intento técnico de liveness si realmente hubo contacto/respuesta del proveedor (nunca por cancelación/expiración previa).
    const providerAttempted = ["verified", "rejected", "review", "reconciliation"].includes(liveState.status) || Boolean(liveState.providerStatus);
    const technicalSteps = providerAttempted
        ? [{
            operationId: liveStep.livenessSessionId,
            provider: liveState.provider || "aws",
            service: "face_liveness",
            status: liveState.status === "verified" ? "accepted" : (["rejected", "review"].includes(liveState.status) ? "failed" : "uncertain"),
            quantity: 1,
            attemptRole: "primary",
            occurredAt: new Date()
        }]
        : [];
    const { row: updated } = await mergeSessionStepAtomic(store, { clientId: row.clientId, sessionId: row.sessionId }, fresh => {
        const idx = (fresh.steps || []).findIndex(s => s.serviceId === "face_liveness");
        if (idx < 0 || fresh.steps[idx].status === "completed") return null;
        const nextSteps = applyConditionalRules(fresh.steps.map((s, i) => i === idx ? {
            ...s,
            status: stepOutcome,
            provider: liveState.provider || "aws",
            evidenceRef: `standalone_liveness:${liveStep.livenessSessionId}`,
            resultSummary: summarizeStepResult("face_liveness", { result: liveState }),
            technicalSteps,
            completedAtUtc: nowUtc
        } : s), fresh.conditionalRules || []);
        const corroboration = evaluateSubjectCorroboration(nextSteps);
        const nextStatus = computeAggregateStatus(nextSteps, corroboration);
        const isTerminal = ["completed", "review", "rejected"].includes(nextStatus);
        const nextEvidences = [
            ...(fresh.evidences || []).filter(e => e.serviceId !== "face_liveness"),
            {
                serviceId: "face_liveness",
                operationId: liveStep.livenessSessionId,
                provider: liveState.provider || "aws",
                fallbackUsed: false,
                status: stepOutcome,
                recordedAtUtc: nowUtc
            }
        ];
        return {
            steps: nextSteps,
            status: nextStatus,
            evidences: nextEvidences,
            ...(isTerminal ? { outcomeSummary: buildOutcomeSummary(nextStatus, nextSteps, corroboration), completedAtUtc: nowUtc } : {})
        };
    });
    await syncPackageCommercialBilling(updated, deps);
    if (["completed", "review", "rejected"].includes(updated.status)) {
        return emitTerminalNotificationOnce(updated, deps);
    }
    return updated;
};

/** Consulta una sesión compuesta de identidad aplicando expiración, sincronización liveness y aislamiento por comercio. */
export async function getIdentityVerificationSession({ clientId, sessionId, baseUrl = null, publicPortal = false }, deps = {}) {
    if (!clientId || !sessionId || !UUID_RE.test(sessionId)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const store = deps.sessionStore || IdentityVerificationSession;
    let row = await store.findOne({ clientId, sessionId }).select(PORTAL_SECRETS).lean();
    if (!row) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    if (["open", "in_progress"].includes(row.status) && row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
        row = await store.findOneAndUpdate(
            { clientId, sessionId, status: { $in: ["open", "in_progress"] } },
            { $set: { status: "expired", completedAtUtc: new Date().toISOString() }, $inc: { sessionVersion: 1 } },
            { new: true }
        ).lean() || row;
    } else if (["open", "in_progress"].includes(row.status)) {
        row = await syncLivenessStepIfNeeded(row, deps);
    } else if (["completed", "review", "rejected"].includes(row.status) && row.billingMode === "package" &&
        Number(row.billingSyncedVersion || 0) < Number(row.sessionVersion || 1)) {
        // Reconciliación idempotente en consulta si se perdió la sincronización comercial tras guardar el veredicto terminal.
        await syncPackageCommercialBilling(row, deps).catch(() => {});
    }
    let livenessPortalUrls = null;
    const activeLivenessStep = ["open", "in_progress"].includes(row.status)
        ? (row.steps || []).find(s => s.serviceId === "face_liveness" && s.status === "in_progress" && s.livenessSessionId)
        : null;
    if (activeLivenessStep) {
        const livenessService = getLivenessService(deps);
        if (typeof livenessService.portalUrlForSession === "function") {
            const url = await livenessService.portalUrlForSession(row.clientId, activeLivenessStep.livenessSessionId, publicPortal ? "" : (baseUrl || ""));
            if (url) livenessPortalUrls = { [activeLivenessStep.livenessSessionId]: url };
        }
    }
    return presentSession(row, { baseUrl, env: deps.env, publicPortal, livenessPortalUrls });
}

/** Verifica que la política de proveedores vigente no haya cambiado de forma incompatible respecto al snapshot de la sesión. */
const assertPolicySnapshotCompatible = async (row, serviceId, deps = {}) => {
    const pinned = row.policySnapshot?.services?.[serviceId];
    if (!pinned) return null;
    if (INTERNAL_PERFECTFLOW_STANDALONE_SERVICES.includes(serviceId)) {
        await assertCommercialCapabilityEnabled(row.clientId, { serviceId }, { store: deps.productPolicyStore });
        return {
            version: row.policyVersion,
            primaryProvider: "perfectflow",
            fallbackProvider: null,
            timeoutSeconds: pinned.timeoutSeconds || 10
        };
    }
    const env = deps.env || process.env;
    const current = await (deps.readStandalone || readStandaloneIdentityPolicy)(row.clientId, env);
    const liveCfg = current?.policy?.services?.[serviceId];
    if (!liveCfg || liveCfg.enabled !== true ||
        liveCfg.primaryProvider !== pinned.primaryProvider ||
        (liveCfg.fallbackProvider || null) !== (pinned.fallbackProvider || null)) {
        throw sessionError(
            409,
            "IDENTITY_SESSION_POLICY_CHANGED",
            `La política del servicio ${serviceId} cambió respecto a la versión ${row.policyVersion} de esta sesión. Crea una nueva sesión con la política vigente.`,
            { sessionPolicyVersion: row.policyVersion, currentPolicyVersion: current?.policy?.version ?? null }
        );
    }
    return {
        version: row.policyVersion,
        primaryProvider: pinned.primaryProvider,
        fallbackProvider: pinned.fallbackProvider,
        timeoutSeconds: pinned.timeoutSeconds || 15
    };
};

/** Ejecuta un paso individual (o inicia/sincroniza face_liveness) dentro de una sesión compuesta con actualización atómica por versión. */
export async function executeIdentitySessionStep({
    clientId,
    sessionId,
    serviceId,
    body = {},
    baseUrl = null,
    publicPortal = false
}, deps = {}) {
    if (!clientId || !sessionId || !UUID_RE.test(sessionId)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const store = deps.sessionStore || IdentityVerificationSession;
    const row = await store.findOne({ clientId, sessionId }).lean();
    if (!row) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    if (["open", "in_progress"].includes(row.status) && row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
        await store.updateOne(
            { clientId, sessionId, status: { $in: ["open", "in_progress"] } },
            { $set: { status: "expired", completedAtUtc: new Date().toISOString() }, $inc: { sessionVersion: 1 } }
        );
        throw sessionError(410, "IDENTITY_SESSION_EXPIRED", "La sesión de identidad expiró.");
    }
    if (!["open", "in_progress"].includes(row.status)) {
        throw sessionError(409, "IDENTITY_SESSION_CLOSED", `La sesión ya está en estado ${row.status}.`);
    }

    const stepIndex = (row.steps || []).findIndex(s => s.serviceId === serviceId);
    if (stepIndex < 0) {
        throw sessionError(400, "IDENTITY_SESSION_STEP_NOT_ALLOWED", `El servicio ${serviceId} no forma parte de esta sesión.`);
    }
    const currentStep = row.steps[stepIndex];
    if (currentStep.status === "completed") {
        return { session: presentSession(row, { baseUrl, env: deps.env, publicPortal }), step: currentStep, reused: true };
    }
    if (currentStep.status === "not_applicable") {
        throw sessionError(409, "IDENTITY_SESSION_STEP_NOT_APPLICABLE", `El paso condicional ${serviceId} no aplica para esta sesión.`);
    }
    if (currentStep.conditionState === "pending_evaluation") {
        throw sessionError(409, "IDENTITY_SESSION_CONDITION_PENDING", `El paso condicional ${serviceId} requiere completar primero su paso disparador antes de ejecutarse.`);
    }

    await assertCommercialCapabilityEnabled(clientId, { sessionId: "identity_verification", serviceId }, { store: deps.productPolicyStore });
    const pinnedPolicy = await assertPolicySnapshotCompatible(row, serviceId, deps);

    const stepIdempotencyKey = `idsess_${sessionId}_${serviceId}`.slice(0, 120);
    const sessionReference = row.billingReference || `identity_verification_session:${sessionId}`;
    const childBillingMode = row.billingMode === "package" ? "package_step" : "per_service";

    // Camino nativo asíncrono para face_liveness reutilizando StandaloneLivenessService.
    if (serviceId === "face_liveness") {
        const livenessService = getLivenessService(deps);
        if (currentStep.livenessSessionId && body?.sync === true) {
            const synced = await syncLivenessStepIfNeeded(row, deps);
            const syncedStep = (synced.steps || []).find(s => s.serviceId === "face_liveness");
            return {
                session: presentSession(synced, { baseUrl, env: deps.env, publicPortal }),
                step: syncedStep,
                reused: syncedStep?.status === "completed"
            };
        }
        let liveData;
        try {
            liveData = await livenessService.create({
                clientId,
                body: { websiteUsernameId: row.websiteUsernameId },
                idempotencyKey: stepIdempotencyKey,
                baseUrl: publicPortal ? "" : (baseUrl || ""),
                sessionReference,
                billingMode: childBillingMode
            });
        } catch (error) {
            if (
                error?.code === "LIVENESS_SESSION_ACTIVE" &&
                error?.data?.status === "prepared" &&
                UUID_RE.test(error?.data?.sessionId || "") &&
                typeof livenessService.close === "function"
            ) {
                const closed = await livenessService.close(clientId, error.data.sessionId, {
                    websiteUsernameId: row.websiteUsernameId
                });
                if (closed?.closed === true) {
                    liveData = await livenessService.create({
                        clientId,
                        body: { websiteUsernameId: row.websiteUsernameId },
                        idempotencyKey: stepIdempotencyKey,
                        baseUrl: publicPortal ? "" : (baseUrl || ""),
                        sessionReference,
                        billingMode: childBillingMode
                    });
                } else {
                    throw error;
                }
            } else {
                throw error;
            }
        }
        const liveOutcome = evaluateStepOutcomeStatus("face_liveness", { result: liveData });
        const nowUtc = new Date().toISOString();
        const { row: updated } = await mergeSessionStepAtomic(store, { clientId, sessionId }, fresh => {
            const idx = (fresh.steps || []).findIndex(s => s.serviceId === "face_liveness");
            if (idx < 0) return null;
            const existingStep = fresh.steps[idx];
            if (existingStep.status === "completed") return null;
            const nextSteps = applyConditionalRules(fresh.steps.map((s, i) => i === idx ? {
                ...s,
                status: liveOutcome,
                livenessSessionId: liveData.sessionId,
                provider: liveData.provider || "aws",
                evidenceRef: `standalone_liveness:${liveData.sessionId}`,
                resultSummary: summarizeStepResult("face_liveness", { result: liveData }),
                ...(liveOutcome === "completed" ? {
                    technicalSteps: [{ operationId: liveData.sessionId, provider: liveData.provider || "aws", service: "face_liveness", status: "accepted", quantity: 1, attemptRole: "primary", occurredAt: new Date() }],
                    completedAtUtc: nowUtc
                } : {})
            } : s), fresh.conditionalRules || []);
            const corroboration = evaluateSubjectCorroboration(nextSteps);
            const nextStatus = computeAggregateStatus(nextSteps, corroboration);
            const isTerminal = ["completed", "review", "rejected"].includes(nextStatus);
            return {
                steps: nextSteps,
                status: nextStatus,
                ...(isTerminal ? { outcomeSummary: buildOutcomeSummary(nextStatus, nextSteps, corroboration), completedAtUtc: nowUtc } : {})
            };
        });
        await syncPackageCommercialBilling(updated, deps);
        const finalized = ["completed", "review", "rejected"].includes(updated.status)
            ? await emitTerminalNotificationOnce(updated, deps)
            : updated;
        const finalStep = (finalized.steps || []).find(s => s.serviceId === "face_liveness");
        return {
            session: presentSession(finalized, { baseUrl, env: deps.env, publicPortal }),
            step: finalStep,
            liveness: {
                sessionId: liveData.sessionId,
                status: liveData.status,
                portalUrl: liveData.portalUrl || null,
                expiresAt: liveData.expiresAt
            },
            reused: false
        };
    }

    // Reutiliza la implementación única del servicio individual con clave de idempotencia vinculada a esta sesión y paso.
    const runOp = deps.runStandalone || runStandaloneIdentityOperation;
    const env = deps.env || process.env;
    const standaloneDeps = {
        ...(deps.standaloneDeps || {}),
        env,
        ...(pinnedPolicy && !deps.standaloneDeps?.resolve ? { resolve: async () => pinnedPolicy } : {})
    };
    let opResult;
    try {
        opResult = await runOp({
            clientId,
            serviceId,
            idempotencyKey: stepIdempotencyKey,
            sessionReference,
            billingMode: childBillingMode,
            body: {
                ...body,
                websiteUsernameId: row.websiteUsernameId
            }
        }, standaloneDeps);
    } catch (error) {
        if (error?.code === "IDENTITY_SERVICE_UNAVAILABLE") {
            let failedSteps = Array.isArray(error.steps) && error.steps.length > 0 ? error.steps : null;
            let failedOpId = error.operationId || null;
            if (!failedSteps) {
                const opStore = deps.operationStore || StandaloneIdentityOperation;
                if (opStore?.findOne) {
                    try {
                        const failedOp = await opStore.findOne(
                            failedOpId ? { clientId, operationId: failedOpId } : { clientId, idempotencyKey: stepIdempotencyKey }
                        ).lean();
                        if (failedOp) {
                            failedOpId = failedOp.operationId || failedOpId;
                            failedSteps = failedOp.providerSteps || [];
                        }
                    } catch { /* noop */ }
                }
            }
            const preservedTechnicalSteps = (failedSteps || [])
                .filter(st => st && st.status !== "not_sent")
                .map(st => ({
                    ...(failedOpId ? { operationId: failedOpId } : {}),
                    provider: st.provider || pinnedPolicy?.primaryProvider || "aws",
                    service: st.service || serviceId,
                    status: st.status || "uncertain",
                    quantity: st.quantity || 1,
                    occurredAt: st.occurredAt || new Date(),
                    ...(st.engine ? { engine: st.engine } : {}),
                    ...(st.modelId ? { modelId: st.modelId } : {}),
                    ...(st.attemptRole ? { attemptRole: st.attemptRole } : {}),
                    ...(st.usage ? { usage: st.usage } : {})
                }));
            const { row: updated } = await mergeSessionStepAtomic(store, { clientId, sessionId }, fresh => {
                const idx = (fresh.steps || []).findIndex(s => s.serviceId === serviceId);
                if (idx < 0) return null;
                const nextSteps = applyConditionalRules(fresh.steps.map((s, i) => i === idx
                    ? {
                        ...s,
                        status: "unavailable",
                        operationId: failedOpId || s.operationId || null,
                        ...(preservedTechnicalSteps.length > 0 ? { technicalSteps: preservedTechnicalSteps } : {})
                    }
                    : s
                ), fresh.conditionalRules || []);
                const corroboration = evaluateSubjectCorroboration(nextSteps);
                const nextStatus = computeAggregateStatus(nextSteps, corroboration);
                const isTerminal = ["completed", "review", "rejected"].includes(nextStatus);
                return {
                    steps: nextSteps,
                    status: nextStatus,
                    ...(isTerminal ? { outcomeSummary: buildOutcomeSummary(nextStatus, nextSteps, corroboration), completedAtUtc: new Date().toISOString() } : {})
                };
            });
            await syncPackageCommercialBilling(updated, deps).catch(() => {});
            if (["completed", "review", "rejected"].includes(updated.status)) {
                await emitTerminalNotificationOnce(updated, deps);
            }
        }
        throw error;
    }

    const nowUtc = new Date().toISOString();
    const evidenceCryptoKey = getEvidenceKeySafe(env);
    const stepOutcome = evaluateStepOutcomeStatus(serviceId, opResult);
    const technicalSteps = Array.isArray(opResult.steps) && opResult.steps.length > 0
        ? opResult.steps.map(st => ({
            ...(opResult.operationId ? { operationId: opResult.operationId } : {}),
            provider: st.provider || opResult.provider || "aws",
            service: st.service || serviceId,
            status: st.status || "accepted",
            quantity: st.quantity || 1,
            occurredAt: st.occurredAt || new Date(),
            ...(st.engine ? { engine: st.engine } : {}),
            ...(st.modelId ? { modelId: st.modelId } : {}),
            ...(st.attemptRole ? { attemptRole: st.attemptRole } : {}),
            ...(st.usage ? { usage: st.usage } : {})
        }))
        : [{
            ...(opResult.operationId ? { operationId: opResult.operationId } : {}),
            provider: opResult.provider || "aws",
            service: serviceId,
            status: "accepted",
            quantity: 1,
            attemptRole: opResult.fallbackUsed ? "fallback" : "primary",
            occurredAt: new Date()
        }];

    const stepPatch = {
        status: stepOutcome,
        operationId: opResult.operationId,
        provider: opResult.provider || null,
        fallbackUsed: opResult.fallbackUsed === true,
        evidenceRef: `standalone_operation:${opResult.operationId}`,
        resultSummary: summarizeStepResult(serviceId, opResult),
        subjectDigest: extractSubjectDigest(serviceId, opResult, evidenceCryptoKey),
        technicalSteps,
        completedAtUtc: nowUtc
    };

    const { row: updated, alreadyClosed } = await mergeSessionStepAtomic(store, { clientId, sessionId }, fresh => {
        const idx = (fresh.steps || []).findIndex(s => s.serviceId === serviceId);
        if (idx < 0) return null;
        const existingStep = fresh.steps[idx];
        const nextSteps = applyConditionalRules(fresh.steps.map((s, i) => i === idx ? { ...existingStep, ...stepPatch } : s), fresh.conditionalRules || []);
        const corroboration = evaluateSubjectCorroboration(nextSteps);
        const nextStatus = computeAggregateStatus(nextSteps, corroboration);
        const isTerminal = ["completed", "review", "rejected"].includes(nextStatus);
        const nextEvidences = [
            ...(fresh.evidences || []).filter(e => e.serviceId !== serviceId),
            {
                serviceId,
                operationId: opResult.operationId,
                provider: opResult.provider || null,
                fallbackUsed: opResult.fallbackUsed === true,
                status: stepOutcome,
                recordedAtUtc: nowUtc
            }
        ];
        return {
            steps: nextSteps,
            status: nextStatus,
            evidences: nextEvidences,
            ...(isTerminal ? { outcomeSummary: buildOutcomeSummary(nextStatus, nextSteps, corroboration), completedAtUtc: nowUtc } : {})
        };
    });

    if (alreadyClosed) {
        throw sessionError(409, "IDENTITY_SESSION_CLOSED", `La sesión ya está en estado ${updated.status}.`);
    }

    await syncPackageCommercialBilling(updated, deps).catch(() => {});
    const finalized = ["completed", "review", "rejected"].includes(updated.status)
        ? await emitTerminalNotificationOnce(updated, deps)
        : updated;
    const finalStep = (finalized.steps || []).find(s => s.serviceId === serviceId);
    return { session: presentSession(finalized, { baseUrl, env, publicPortal }), step: finalStep, operation: opResult, reused: false };
}

/** Cierra manualmente una sesión compuesta abierta o en progreso conservando trazas y emitiendo notificación terminal. */
export async function closeIdentityVerificationSession({ clientId, sessionId, publicPortal = false }, deps = {}) {
    if (!clientId || !sessionId || !UUID_RE.test(sessionId)) {
        throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const store = deps.sessionStore || IdentityVerificationSession;
    const row = await store.findOne({ clientId, sessionId }).lean();
    if (!row) throw sessionError(404, "IDENTITY_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    if (!["open", "in_progress"].includes(row.status)) {
        return presentSession(row, { env: deps.env, publicPortal });
    }
    const nowUtc = new Date().toISOString();
    const { row: updated } = await mergeSessionStepAtomic(store, { clientId, sessionId }, fresh => {
        const corroboration = evaluateSubjectCorroboration(fresh.steps || []);
        return {
            status: "closed",
            outcomeSummary: buildOutcomeSummary("closed", fresh.steps || [], corroboration),
            completedAtUtc: nowUtc
        };
    });
    const livenessStep = (updated.steps || []).find(s => s.serviceId === "face_liveness" && s.livenessSessionId);
    if (livenessStep?.livenessSessionId) {
        const livenessService = getLivenessService(deps);
        if (typeof livenessService?.close === "function") {
            await livenessService.close(clientId, livenessStep.livenessSessionId, {
                websiteUsernameId: updated.websiteUsernameId
            }).catch(() => {});
        }
    }
    await syncPackageCommercialBilling(updated, deps);
    const finalized = await emitTerminalNotificationOnce(updated, deps);
    return presentSession(finalized, { env: deps.env, publicPortal });
}
