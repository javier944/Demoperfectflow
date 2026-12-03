import { createHash } from "node:crypto";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import CustomerRiskChange from "../../models/CustomerRiskChange.js";
import { inTransaction } from "../../utils/mongoTransaction.js";
import { calculateWithdrawalRisk } from "./riskCalculation.js";
import { loadRiskMetrics } from "./riskMetrics.service.js";
import { prepareRiskLock, acquireRiskLock, getRiskPolicy } from "./withdrawalRisk.service.js";

/** Reconstruye el score desde los movimientos del usuario. Solo la sesión de retiro toma decisiones operativas. */
export async function refreshCustomerRisk(identity) {
    await prepareRiskLock(identity.clientId, identity.websiteUsernameId);
    return inTransaction(async session => {
        await acquireRiskLock(identity.clientId, identity.websiteUsernameId, session);
        const profile = await WithdrawalProfile.findOne(identity).session(session);
        if (!profile) return;
        const now = new Date();
        const policy = await getRiskPolicy(identity.clientId, session);
        let transaction = null;
        let metrics = null;
        if (policy.settings.enabled) {
            // Perfil agregado, no el score de la última solicitud disfrazado de score general.
            const subject = { ...identity, customerName: profile.customerName, amountCents: null, currency: policy.settings.currency };
            metrics = await loadRiskMetrics(subject, policy.settings, now, session, true);
        }
        const evaluation = calculateWithdrawalRisk(policy.settings, metrics || {});
        if (metrics && evaluation.totalRules === 0) {
            evaluation.score = null;
            evaluation.status = "partial";
        }
        if (metrics && !metrics.depositHistoryCount && !metrics.recentRequests && !metrics.clabesCount && !metrics.trustedRfcAvailable && !metrics.sharedDeviceAvailable && !metrics.sharedIpAvailable && !metrics.sharedMacAvailable) {
            evaluation.score = null;
            evaluation.status = "partial";
        }
        evaluation.rawScore = evaluation.score;
        evaluation.effectiveScore = evaluation.score;
        evaluation.rawAction = evaluation.action;
        evaluation.authorizationIds = [];
        evaluation.evaluatedAt = now;
        evaluation.policy = policy.settings;
        evaluation.policyVersion = policy.version;
        evaluation.metrics = metrics;
        const signature = createHash("sha256").update(JSON.stringify([policy.version, evaluation.score, evaluation.status, evaluation.action, evaluation.rules.filter(rule => rule.code !== "shared_mac" || policy.settings.rules?.sharedMac?.enabled).map(rule => [rule.code, rule.state, rule.points]), metrics?.depositCents, metrics?.pendingCents, metrics?.paidCents, metrics?.approvedCents, metrics?.amountCents, metrics?.relatedDepositId, metrics?.sharedPlayers, metrics?.sharedRfcProfiles, metrics?.sharedDeviceProfiles, metrics?.sharedIpProfiles, metrics?.sharedDeviceFingerprint, metrics?.sharedIpFingerprint, profile.webSiteKycStatus, metrics?.depositSources, metrics?.clabesCount, metrics?.unknownWithdrawals, metrics?.depositsCount, metrics?.recentRequests, metrics?.recentDepositsCount, transaction?.sessionId, ...(policy.settings.rules?.sharedMac?.enabled ? [metrics?.sharedMacProfiles, metrics?.sharedMacFingerprint] : [])])).digest("hex");
        if (profile.riskFingerprint !== signature) {
            const previous = profile.customerRiskScore ?? null;
            profile.riskRevision = (profile.riskRevision || 0) + 1;
            await CustomerRiskChange.create([{
                clientId: identity.clientId,
                websiteUsernameId: identity.websiteUsernameId,
                revision: profile.riskRevision,
                previousScore: previous,
                score: evaluation.score,
                delta: Number.isFinite(previous) && Number.isFinite(evaluation.score) ? evaluation.score - previous : null,
                trigger: profile.riskTrigger || "Reevaluación del historial y ventanas de tiempo",
                eventId: profile.riskTriggerId,
                evaluatedAt: now,
                evaluation
            }], {
                session
            });
            profile.riskFingerprint = signature;
        }
        profile.customerRiskScore = evaluation.score;
        profile.customerRiskRawScore = evaluation.rawScore;
        profile.customerRiskEffectiveScore = evaluation.effectiveScore;
        profile.customerRiskEvaluation = evaluation;
        if (metrics?.lastActivityAt) profile.lastActivityAt = metrics.lastActivityAt;
        profile.customerRiskCoverage = evaluation.status;
        profile.riskEvaluatedAt = now;
        profile.riskNextCheck = new Date(now.getTime() + 5 * 60000);
        profile.riskTrigger = null;
        profile.riskTriggerId = null;
        await profile.save({
            session
        });
    });
}

/** Atiende movimientos nuevos y revisa también perfiles inactivos cuando vencen ventanas o cambian reglas. */
export function startCustomerRiskWorker() {
    let running = false;
    let stopped = false;
    async function tick() {
        if (running || stopped) return;
        running = true;
        try {
            const rows = await WithdrawalProfile.find({
                $or: [{
                    riskNextCheck: null
                }, {
                    riskNextCheck: {
                        $lte: new Date()
                    }
                }]
            }).select("clientId websiteUsernameId riskNextCheck").sort({
                riskNextCheck: 1,
                _id: 1
            }).limit(40).lean();
            for (const row of rows) {
                if (stopped) break;
                try {
                    await refreshCustomerRisk({
                        clientId: row.clientId,
                        websiteUsernameId: row.websiteUsernameId
                    });
                } catch (error) {
                    console.error("CUSTOMER_RISK_RETRY", {
                        code: error.code || error.name
                    });
                    await WithdrawalProfile.updateOne({
                        _id: row._id,
                        riskNextCheck: row.riskNextCheck || null
                    }, {
                        $set: {
                            riskNextCheck: new Date(Date.now() + 60000)
                        }
                    });
                }
            }
        } finally {
            running = false;
        }
    }
    const timer = setInterval(() => tick().catch(error => console.error("CUSTOMER_RISK_WORKER", error.name)), 5000);
    timer.unref();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
}
