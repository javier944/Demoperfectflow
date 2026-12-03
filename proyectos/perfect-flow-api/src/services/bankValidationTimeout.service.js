import { inTransaction } from "../utils/mongoTransaction.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import BillingEvent from "../models/BillingEvent.js";
import ProcessEvent from "../models/ProcessEvent.js";

import { BANK_VALIDATION_LIMIT_MS, BANK_TIMEOUT_CODE, BANK_TIMEOUT_CODES, bankValidationOverdue } from "../config/bankValidationDeadline.js";
export { BANK_VALIDATION_LIMIT_MS, BANK_TIMEOUT_CODE, PROVIDER_ERROR_CODE, NON_BILLABLE_BANK_ERRORS } from "../config/bankValidationDeadline.js";

const timeoutMessage = "La validación bancaria no obtuvo un resultado definitivo en cinco minutos.";

/**
 * Excluye el intento de la factura del comercio y libera su reserva. El proveedor
 * puede seguir conciliándose mediante el UUID original; nunca reenvía un POST.
 * Un evento ya incluido en un cierre se conserva para ajuste contable auditado.
 */
export const excludeFailedAttemptFromClientBilling = async (verification, session = null) => {
    let attempt = null;
    if (verification.providerBillingAttemptId) {
        const query = ProviderBillingAttempt.findOne({ id: verification.providerBillingAttemptId, clientId: verification.clientId });
        if (session) query.session(session);
        attempt = await query;
    }
    if (!attempt) {
        const query = ProviderBillingAttempt.findOne({ verificationId: verification._id, clientId: verification.clientId });
        if (session) query.session(session);
        attempt = await query;
    }
    if (!attempt && verification.trackingCode && verification.clabe) {
        const query = ProviderBillingAttempt.findOne({
            clientId: verification.clientId, websiteUsernameId: verification.websiteUsernameId,
            clabe: verification.clabe, bankProvider: verification.bankProvider,
            source: verification.source, trackingCode: verification.trackingCode
        });
        if (session) query.session(session);
        attempt = await query;
    }
    if (!attempt) return { attempt: null, closedCharges: 0 };
    const closedCharges = await excludeAttemptFromClientBilling(attempt, verification.errorCode, session);
    return { attempt, closedCharges };
};

async function excludeAttemptFromClientBilling(attempt, errorCode, session, failure = {}) {
    const scope = { clientId: attempt.clientId };
    await ProviderBillingAttempt.updateOne({ ...scope, _id: attempt._id }, {
        $set: {
            billingState: "not_billable", activeClaim: false,
            ...(BANK_TIMEOUT_CODES.includes(errorCode) ? { errorCode } : {}),
            ...failure
        }
    }, session ? { session } : {});
    await BillingEvent.updateMany({
        ...scope, providerAttemptId: attempt.id,
        status: "billable", billedDate: null, commercialStatementId: null
    }, { $set: { status: "not_billable" } }, session ? { session } : {});
    const query = BillingEvent.countDocuments({
        ...scope, providerAttemptId: attempt.id,
        $or: [{ billedDate: { $ne: null } }, { commercialStatementId: { $ne: null } }]
    });
    if (session) query.session(session);
    return query;
}

async function recordTimeoutIncidents(verification, { attempt, closedCharges }, now, session) {
    // Si la recuperación encontró un intento que ya había vencido sin verificación,
    // el incidente del intento representa también la verificación recuperada.
    if (verification && BANK_TIMEOUT_CODES.includes(attempt?.errorCode)) return;
    const reference = verification ? String(verification._id) : `attempt:${attempt.id}`;
    const eventId = `bank-timeout:${reference}`;
    const owner = verification || attempt;
    const details = {
        occurredAt: now,
        clientId: owner.clientId,
        websiteUsernameId: owner.websiteUsernameId,
        operationId: attempt?.id || reference,
        provider: owner.bankProvider,
        severity: "error"
    };
    await ProcessEvent.updateOne({ eventId }, { $setOnInsert: {
        eventId, ...details,
        requestId: verification?.errorRequestId || attempt?.requestId || null,
        process: "bank_validation", phase: "incident", status: "error",
        code: BANK_TIMEOUT_CODE,
        message: "Se agotaron cinco minutos sin resultado definitivo. Cliente liberado; conciliación del intento original pendiente.",
        durationMs: BANK_VALIDATION_LIMIT_MS, httpStatus: null
    } }, { upsert: true, session });
    if (!closedCharges) return;
    const adjustmentId = `bank-billing-adjustment:${reference}`;
    await ProcessEvent.updateOne({ eventId: adjustmentId }, { $setOnInsert: {
        eventId: adjustmentId, ...details,
        process: "bank_billing", phase: "adjustment_required", status: "error",
        code: "BANK_BILLING_ADJUSTMENT_REQUIRED",
        message: "El proveedor consumió una solicitud vencida que ya figura en un cierre: requiere ajuste comercial auditado."
    } }, { upsert: true, session });
}

/**
 * Vence un intento solo si continúa pendiente. La transacción impide que el
 * resultado del cliente, su reserva y su clasificación comercial diverjan.
 */
export const expireBankValidation = async (verificationId, now = new Date(), { transactionSession, provider, providerAttemptId } = {}) => {
    const cutoff = new Date(now.getTime() - BANK_VALIDATION_LIMIT_MS);
    const providers = provider ? [provider, null] : ["stp", "verificamex"];
    const expire = async session => {
        const verification = await AccountVerification.findOneAndUpdate({
            _id: verificationId,
            createdAt: { $lte: cutoff },
            bankProvider: { $in: providers },
            status: { $in: ["pending", "initiating"] }
        }, {
            $set: {
                status: "error", errorCode: BANK_TIMEOUT_CODE,
                ...(provider ? { bankProvider: provider } : {}),
                ...(providerAttemptId ? { providerBillingAttemptId: providerAttemptId } : {}),
                errorMessage: timeoutMessage,
                reconciliationRequired: true, clabeClaim: false,
                errorDate: getDateTimeParts(now).date, errorTime: getDateTimeParts(now).time
            }
        }, { new: true, session });
        if (!verification) return null;
        const billing = await excludeFailedAttemptFromClientBilling(verification, session);
        await AccountVerificationSession.updateMany({
            clientId: verification.clientId, websiteUsernameId: verification.websiteUsernameId,
            $or: [
                { linkedVerificationId: verification._id },
                { trackingCode: verification.trackingCode || "__no_tracking__" },
                { providerBillingAttemptId: verification.providerBillingAttemptId || "__no_attempt__" }
            ]
        }, { $set: {
            status: "error", lastErrorCode: BANK_TIMEOUT_CODE,
            lastErrorMessage: verification.errorMessage, reconciliationRequired: true,
            lastErrorDate: verification.errorDate, lastErrorTime: verification.errorTime
        } }, { session });
        await recordTimeoutIncidents(verification, billing, now, session);
        return verification;
    };
    return transactionSession ? expire(transactionSession) : inTransaction(expire);
};

export async function expireBankValidationIfOverdue(verification) {
    if (!verification || !bankValidationOverdue(verification)) return verification;
    return await expireBankValidation(verification._id) || await AccountVerification.findById(verification._id) || verification;
}

const overdueAttemptFilter = now => ({
    createdAt: { $lte: new Date(now.getTime() - BANK_VALIDATION_LIMIT_MS) },
    bankProvider: { $in: ["stp", "verificamex"] },
    source: { $in: ["manual", "withdrawal", "external_validation"] },
    billingState: { $in: ["pending", "uncertain"] },
    providerEvidenceAppliedAt: null
});

async function expireOrphanedBankAttempt(id, now) {
    return inTransaction(async session => {
        const attempt = await ProviderBillingAttempt.findOne({ _id: id, ...overdueAttemptFilter(now) }).session(session);
        if (!attempt) return false;

        const owner = { clientId: attempt.clientId, websiteUsernameId: attempt.websiteUsernameId, clabe: attempt.clabe };
        const sessionLinks = [{ providerBillingAttemptId: attempt.id }];
        if (attempt.source === "manual" && attempt.operationReference) {
            sessionLinks.push({ sessionId: attempt.operationReference, providerBillingAttemptId: null });
        }
        const manualSession = attempt.source === "manual"
            ? await AccountVerificationSession.findOne({ ...owner, $or: sessionLinks }).session(session)
            : null;
        const verificationLinks = [{ providerBillingAttemptId: attempt.id }];
        if (attempt.verificationId) verificationLinks.push({ _id: attempt.verificationId });
        if (manualSession?.linkedVerificationId) verificationLinks.push({ _id: manualSession.linkedVerificationId });
        const trackingCode = attempt.trackingCode || manualSession?.trackingCode;
        if (trackingCode) verificationLinks.push({ trackingCode });
        const operationReference = attempt.operationReference || attempt.transactionId;
        if (attempt.source === "external_validation" && operationReference) {
            verificationLinks.push({ source: attempt.source, transactionId: operationReference });
        }
        if (attempt.source === "withdrawal" && attempt.operationReference) {
            verificationLinks.push({ source: attempt.source, withdrawalSessionId: attempt.operationReference });
        }
        if (await AccountVerification.exists({ ...owner, $or: verificationLinks }).session(session)) return false;

        const parts = getDateTimeParts(now);
        const closedCharges = await excludeAttemptFromClientBilling(attempt, BANK_TIMEOUT_CODE, session, {
            errorMessage: timeoutMessage, errorDate: parts.date, errorTime: parts.time
        });
        if (manualSession) await AccountVerificationSession.updateMany({ ...owner, $or: sessionLinks }, { $set: {
            status: "error", lastErrorCode: BANK_TIMEOUT_CODE, lastErrorMessage: timeoutMessage,
            providerBillingAttemptId: attempt.id, reconciliationRequired: false,
            lastErrorDate: parts.date, lastErrorTime: parts.time
        } }, { session });
        await recordTimeoutIncidents(null, { attempt, closedCharges }, now, session);
        return true;
    });
}

/** Examina registros vencidos también si el cliente cerró el navegador. */
export const expireOverdueBankValidations = async (now = new Date()) => {
    const rows = await AccountVerification.find({
        createdAt: { $lte: new Date(now.getTime() - BANK_VALIDATION_LIMIT_MS) },
        bankProvider: { $in: ["stp", "verificamex"] },
        status: { $in: ["pending", "initiating"] }
    }).select("_id").sort({ createdAt: 1 }).limit(100).lean();
    let expired = 0;
    for (const row of rows) if (await expireBankValidation(row._id, now)) expired++;
    const attempts = await ProviderBillingAttempt.find(overdueAttemptFilter(now))
        .select("_id").sort({ createdAt: 1, _id: 1 }).limit(100).lean();
    for (const attempt of attempts) if (await expireOrphanedBankAttempt(attempt._id, now)) expired++;
    return expired;
};

/** Una instancia caída no abandona los timeouts: otra continuará el barrido. */
export const startBankValidationTimeoutWorker = () => {
    let busy = false;
    const tick = async () => {
        if (busy) return;
        busy = true;
        try { await expireOverdueBankValidations(); }
        catch (error) { console.error("BANK_TIMEOUT_WORKER_ERROR", { code: error.code || error.name }); }
        finally { busy = false; }
    };
    const timer = setInterval(tick, 5000);
    timer.unref?.();
    void tick();
    return () => clearInterval(timer);
};
