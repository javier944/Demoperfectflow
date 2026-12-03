import { createHash } from "node:crypto";
import RiskAuthorization from "../../models/RiskAuthorization.js";
import WithdrawalTransaction from "../../models/WithdrawalTransaction.js";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import { recordMerchantAction } from "../merchantAction.service.js";
import { riskRuleSignature, riskIdentitySignature } from "./riskAuthorizationCalculation.js";

/** Registra solo reglas observadas en la revisión aprobada. Una aprobación bancaria automática no crea excepciones. */
export const saveRiskAuthorizations = async (transaction, actor, mongoSession, evaluation = transaction.risk) => {
    if (!transaction.clabe || !Number.isSafeInteger(transaction.amountCents) || transaction.amountCents <= 0 || !evaluation?.policy) return [];
    const review = transaction.review;
    if (review?.decision !== "approved" || review.fingerprint !== evaluation.fingerprint || !review.operator || !review.decidedAt) return [];
    const ids = [];
    for (const rule of evaluation.rules || []) {
        if (rule.state !== "triggered" || rule.action === "reject") continue;
        const signature = riskRuleSignature(evaluation.policy, rule.code);
        if (!signature) continue;
        const id = createHash("sha256").update(JSON.stringify([transaction.clientId, transaction.sessionId, review.fingerprint, rule.code])).digest("hex");
        const metrics = evaluation.metrics || {};
        const saved = {
            id, clientId: transaction.clientId, websiteUsernameId: transaction.websiteUsernameId,
            sourceSessionId: transaction.sessionId, sourceFingerprint: review.fingerprint,
            ruleCode: rule.code, ruleSignature: signature, identitySignature: riskIdentitySignature(transaction),
            clabe: transaction.clabe, currency: transaction.currency, maxAmountCents: transaction.amountCents,
            policyVersion: evaluation.policyVersion, operator: review.operator, userId: actor?.userId || review.userId || null,
            role: actor?.role || review.role || null, reason: review.reason, approvedAt: review.decidedAt,
            active: true, expiresAt: null,
            metricLimits: { rfcFingerprint: metrics.rfcFingerprint, sharedClabeFingerprint: metrics.sharedClabeFingerprint, sharedRfcFingerprint: metrics.sharedRfcFingerprint, sharedDeviceFingerprint: metrics.sharedDeviceFingerprint, sharedIpFingerprint: metrics.sharedIpFingerprint, sharedMacFingerprint: metrics.sharedMacFingerprint, exposureCents: evaluation.exposureCents, ratio: evaluation.ratio, sharedPlayers: metrics.sharedPlayers, sharedRfcProfiles: metrics.sharedRfcProfiles, sharedDeviceProfiles: metrics.sharedDeviceProfiles, sharedIpProfiles: metrics.sharedIpProfiles, sharedMacProfiles: metrics.sharedMacProfiles, recentRequests: metrics.recentRequests, recentDepositsCount: metrics.recentDepositsCount, recentDepositCents: metrics.recentDepositCents, minutesSinceDeposit: metrics.minutesSinceDeposit }
        };
        await RiskAuthorization.updateOne({ id }, { $setOnInsert: saved }, { upsert: true, session: mongoSession, runValidators: true });
        await recordMerchantAction({ actionId: "risk-authorization:" + id, clientId: transaction.clientId, websiteUsernameId: transaction.websiteUsernameId, sessionId: transaction.sessionId, clabe: transaction.clabe, action: "risk_condition_authorized", operator: review.operator, reason: review.reason, entityType: "risk_authorization", entityId: id, after: saved }, mongoSession);
        ids.push(id);
    }
    return ids;
};

/** Recupera aprobaciones anteriores solo cuando la huella identifica su evaluación real. Sin inferir autorizaciones de paid. */
export const loadRiskAuthorizations = async (subject, mongoSession) => {
    if (!subject.clabe || !Number.isSafeInteger(subject.amountCents)) return [];
    const filter = { clientId: subject.clientId, websiteUsernameId: subject.websiteUsernameId, clabe: subject.clabe, currency: subject.currency };
    const previous = await WithdrawalTransaction.find({ ...filter, "review.decision": "approved", amountCents: { $gte: subject.amountCents } }).limit(1001).session(mongoSession).lean();
    if (previous.length > 1000) throw Object.assign(new Error("El historial de autorizaciones requiere revisión antes de continuar."), { status: 503, code: "AUTHORIZATION_HISTORY_LIMIT" });
    for (const transaction of previous) {
        const evaluation = transaction.risk?.fingerprint === transaction.review.fingerprint ? transaction.risk : (transaction.riskHistory || []).find(item => item.fingerprint === transaction.review.fingerprint);
        if (evaluation) await saveRiskAuthorizations(transaction, null, mongoSession, evaluation);
    }
    return RiskAuthorization.find({ ...filter, active: true, maxAmountCents: { $gte: subject.amountCents } }).session(mongoSession).lean();
};

/** Revoca exclusivamente la condición seleccionada, conserva historia y obliga a reevaluar el perfil. */
export const revokeRiskAuthorization = async (clientId, id, actor, reason, session) => {
    if (typeof reason !== "string" || reason.trim().length < 10 || reason.length > 500) throw Object.assign(new Error("Indica un motivo de 10 a 500 caracteres."), { status: 400, code: "INVALID_REASON" });
    const previous = await RiskAuthorization.findOne({ clientId, id }).session(session);
    if (!previous) throw Object.assign(new Error("Autorización no encontrada."), { status: 404, code: "AUTHORIZATION_NOT_FOUND" });
    if (!previous.active) return previous;
    previous.active = false;
    previous.revokedAt = new Date();
    previous.revokedBy = actor.username;
    previous.revokedReason = reason.trim();
    await previous.save({ session });
    await recordMerchantAction({ actionId: "risk-revoke:" + id, clientId, websiteUsernameId: previous.websiteUsernameId, action: "risk_authorization_revoked", operator: actor.username, reason: reason.trim(), entityType: "risk_authorization", entityId: id, before: { active: true }, after: { active: false, userId: actor.userId, role: actor.role, revokedAt: previous.revokedAt } }, session);
    await WithdrawalProfile.updateOne({ clientId, websiteUsernameId: previous.websiteUsernameId }, { $set: { riskNextCheck: new Date(0), riskTrigger: "risk_authorization_revoked" } }, { session });
    return previous;
};
