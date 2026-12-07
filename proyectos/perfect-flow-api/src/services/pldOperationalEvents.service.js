import { createHash } from "node:crypto";
import BillingEvent from "../models/BillingEvent.js";
import RiskAlert from "../models/RiskAlert.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import { getDateTimeParts } from "../utils/dateTime.js";

export const PLD_BILLING_EVENT = "pld_identity_verification";
export const PLD_AWS_BILLING_EVENT = "pld_identity_verification_aws";

export const billingEventTypeForPldSession = row =>
    ["aws_verificamex_hybrid", "aws_only"].includes(row?.providerMode)
        ? PLD_AWS_BILLING_EVENT
        : PLD_BILLING_EVENT;

const executionServices = {
    aws: ["ine_ocr_front", "ine_ocr_back", "face_comparison", "face_liveness"],
    verificamex: ["identity_integral", "ine_nominal", "curp_renapo"]
};

const cleanUsage = usage => {
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) return undefined;
    const inputTokens = Number.isInteger(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null;
    const outputTokens = Number.isInteger(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
    const totalTokens = Number.isInteger(usage.totalTokens) && usage.totalTokens >= 0 ? usage.totalTokens : null;
    if (inputTokens === null && outputTokens === null && totalTokens === null) return undefined;
    return { inputTokens, outputTokens, totalTokens };
};

const cleanExecutionStep = step => {
    if (!executionServices[step?.provider]?.includes(step.service) ||
        !["accepted", "failed", "not_sent", "uncertain"].includes(step.status)) return null;
    const engine = ["textract", "bedrock"].includes(step.engine) ? step.engine : undefined;
    const attemptRole = ["primary", "complement", "fallback", "rescue"].includes(step.attemptRole) ? step.attemptRole : undefined;
    const modelId = typeof step.modelId === "string" && step.modelId.trim() ? step.modelId.trim().slice(0, 128) : undefined;
    const usage = cleanUsage(step.usage);
    return {
        provider: step.provider,
        service: step.service,
        status: step.status,
        quantity: 1,
        occurredAt: step.occurredAt || new Date(),
        ...(engine ? { engine } : {}),
        ...(attemptRole ? { attemptRole } : {}),
        ...(modelId ? { modelId } : {}),
        ...(usage ? { usage } : {})
    };
};

const executionSnapshot = (row, observedSteps) => {
    const steps = observedSteps.map(cleanExecutionStep).filter(Boolean);
    if (!steps.length) return undefined;
    const hasRescueOrFallback = row.fallbackUsed === true || steps.some(s => s.attemptRole === "fallback" || s.attemptRole === "rescue");
    return { providerMode: row.providerMode || "verificamex_v3", fallbackUsed: hasRescueOrFallback,
        policyVersion: Number.isInteger(row.policySnapshot?.version) ? row.policySnapshot.version : null, steps };
};

/** Una sesion confirmada por el proveedor produce un solo consumo; consultar o usar respaldo no duplica cargos. */
export async function recordPldBilling(row, providerStatus, observedSteps = []) {
    if (!["FINISHED", "FAILED"].includes(providerStatus) || !row.providerId) return;
    const existing = await BillingEvent.findOne({
        clientId: row.clientId,
        referenceType: "pld_identity_session",
        referenceId: row.sessionId,
        eventType: { $in: [PLD_BILLING_EVENT, PLD_AWS_BILLING_EVENT] }
    }).lean();
    if (existing) return;
    const eventType = billingEventTypeForPldSession(row);
    const verificationSource = row.providerMode || "verificamex_v3";
    const steps = verificationSource === "verificamex_v3"
        ? [{ provider: "verificamex", service: "identity_integral", status: providerStatus === "FINISHED" ? "accepted" : "failed" }]
        : [...observedSteps];
    // Sólo un respaldo realmente activado por conexión no enviada se refleja como intento sin consumo.
    const initialUnavailable = row.fallbackUsed && Array.isArray(row.providerSteps) && row.providerSteps.find(step =>
        step.status === "unavailable" && ["aws_session_init", "verificamex_session_init"].includes(step.step));
    if (initialUnavailable) steps.unshift({
        provider: initialUnavailable.provider,
        service: initialUnavailable.provider === "aws" ? "face_liveness" : "identity_integral",
        status: "not_sent", occurredAt: initialUnavailable.at
    });
    const providerExecution = executionSnapshot(row, steps);
    const { date, time } = getDateTimeParts();
    // La misma sesión sólo puede producir un evento entre los dos conceptos de identidad.
    // El índice parcial de billingKey también protege una carrera entre modos distintos.
    const billingKey = `pld_identity_session:${row.sessionId}`;
    try {
        await BillingEvent.updateOne({ clientId: row.clientId, billingKey }, {
            $setOnInsert: {
                eventType,
                referenceId: row.sessionId,
                websiteUsernameId: row.websiteUsernameId,
                referenceType: "pld_identity_session",
                quantity: 1,
                status: "billable",
                verificationSource,
                ...(providerExecution ? { providerExecution } : {}),
                providerStatus,
                date,
                time,
                createdDate: date,
                createdTime: time
            }
        }, { upsert: true });
    } catch (error) {
        if (error.code !== 11000 || !await BillingEvent.findOne({ clientId: row.clientId, billingKey }).lean()) throw error;
    }
}

/** La sesión AWS tiene un procesamiento exclusivo. Conserva los intentos reales aun si falla un paso posterior. */
export async function recordPldExecutionStep(row, observed) {
    const step = cleanExecutionStep(observed);
    if (!step) return;
    const scope = { clientId: row.clientId, billingKey: `pld_identity_session:${row.sessionId}`,
        eventType: PLD_AWS_BILLING_EVENT, verificationSource: row.providerMode };
    const existing = await BillingEvent.findOne(scope).lean();
    if (!existing?.providerExecution || existing.providerExecution.steps.some(item =>
        item.provider === step.provider &&
        item.service === step.service &&
        (item.engine || null) === (step.engine || null) &&
        (item.attemptRole || null) === (step.attemptRole || null))) return;

    const nextFallback = existing.providerExecution.fallbackUsed === true || step.attemptRole === "fallback" || step.attemptRole === "rescue";
    await BillingEvent.updateOne(scope, { $set: { providerExecution: {
        ...existing.providerExecution, fallbackUsed: nextFallback, steps: [...existing.providerExecution.steps, step]
    } } });
}

const messages = {
    pld_identity_review: "La identidad necesita revisi\u00f3n: el resultado recibido no permite confirmar todos los datos.",
    pld_identity_failed: "El proveedor no aprob\u00f3 la verificaci\u00f3n de identidad.",
    pld_identity_unavailable: "No fue posible confirmar la verificaci\u00f3n. Consulta el estado antes de repetirla.",
    pld_shared_identity: "Una identidad verificada coincide con otros perfiles del mismo comercio. Revisa las referencias."
};

/** Notificacion de identidad, no una decision bancaria. No contiene CURP, RFC ni documentos. */
export async function recordPldAlert(row, noticeType, relatedProfiles = [], mongoSession) {
    const message = messages[noticeType];
    if (!message) return;
    const fingerprint = createHash("sha256").update(JSON.stringify([row.clientId, row.sessionId, noticeType])).digest("hex");
    await RiskAlert.updateOne({ clientId: row.clientId, sessionId: row.sessionId, fingerprint }, {
        $setOnInsert: { websiteUsernameId: row.websiteUsernameId, customerName: row.customerName, operationType: "identity",
            noticeType, relatedProfiles, evidenceSource: row.providerMode || "verificamex_v3", state: "open", evaluation: {
                status: "complete", action: noticeType === "pld_identity_unavailable" ? "notify" : "review", score: null,
                evaluatedAt: new Date(), customerMessage: message
            } }
    }, { upsert: true, ...(mongoSession ? { session: mongoSession } : {}) });
}

export async function alertSharedPldIdentity(row, curpDigest, mongoSession) {
    const query = PldIdentitySession.distinct("websiteUsernameId", { clientId: row.clientId, websiteUsernameId: { $ne: row.websiteUsernameId }, status: "verified", providerMode: { $ne: "aws_only" }, curpDigest });
    const related = await (mongoSession ? query.session(mongoSession) : query);
    if (related.length) await recordPldAlert(row, "pld_shared_identity", related.slice(0, 100), mongoSession);
}
