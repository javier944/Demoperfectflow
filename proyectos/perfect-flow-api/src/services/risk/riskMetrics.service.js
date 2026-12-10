import { sharedDepositSignal, registrationSignalFields, registrationSignalDateField } from "./sharedDepositSignals.service.js";
import { createHash } from "node:crypto";
import AccountVerification from "../../models/AccountVerification.js";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import DepositTransaction from "../../models/DepositTransaction.js";
import WithdrawalTransaction from "../../models/WithdrawalTransaction.js";
import { getDateTimeParts } from "../../utils/dateTime.js";
import { moneyToCents } from "./riskPolicy.js";

/** Suma importes enteros sin perder precisión. Nunca limita silenciosamente un acumulado monetario. */
const addCents = (total, value) => {
    const next = total + value;
    if (!Number.isSafeInteger(next)) {
        const error = new Error("El acumulado supera el límite de cálculo exacto.");
        error.status = 422;
        error.code = "RISK_TOTAL_TOO_LARGE";
        throw error;
    }
    return next;
};

/**
 * Obtiene métricas únicamente del comercio y usuario autenticados.
 * Los depósitos son declaraciones registradas por el comercio; no representan un saldo bancario certificado.
 * La operación actual se excluye de los acumulados y se suma una sola vez en el cálculo.
  */
export const loadRiskMetrics = async (transaction, policy, now, mongoSession, profileMode = false) => {
    const start = new Date(now.getTime() - policy.periodDays * 86400000);
    const startLocal = getDateTimeParts(start);
    const endLocal = getDateTimeParts(now);
    const depositFilter = {
        clientId: transaction.clientId,
        websiteUsernameId: transaction.websiteUsernameId,
        createdDate: {
            $gte: startLocal.date,
            $lte: endLocal.date
        }
    };
    const deposits = await DepositTransaction.find(depositFilter).select("transactionId amount currency clabe evidenceTrust paymentProcessor createdDate createdTime recordedAt +clientIp").limit(10001).session(mongoSession).lean();
    const withdrawals = await WithdrawalTransaction.find({
        clientId: transaction.clientId,
        websiteUsernameId: transaction.websiteUsernameId,
        sessionId: {
            $ne: transaction.sessionId || null
        },
        $or: [{
            createdAt: {
                $gte: start,
                $lte: now
            }
        }, {
            status: "approved"
        }, {
            status: "review"
        }, {
            status: "pending",
            "review.decision": "approved"
        }, {
            status: "pending",
            expiresAt: {
                $gt: now
            }
        }, {
            "payment.occurredAt": {
                $gte: start,
                $lte: now
            }
        }]
    }).select("+clientIp").limit(10001).session(mongoSession).lean();
    if (deposits.length > 10000 || withdrawals.length > 10000) {
        const error = new Error("El historial requiere un periodo menor antes de evaluar; no se aprobará usando datos truncados.");
        error.status = 503;
        error.code = "RISK_HISTORY_LIMIT";
        throw error;
    }
    const metrics = {
        amountCents: transaction.amountCents,
        currency: transaction.currency,
        depositCents: 0,
        depositsCount: 0,
        pendingCents: 0,
        paidCents: 0,
        approvedCents: 0,
        historicalApprovedCount: 0,
        accountHasApprovedWithdrawal: null,
        accountApprovedMaxCents: null,
        lastActivityAt: null,
        unknownWithdrawals: 0,
        recentRequests: profileMode && (!transaction.sessionId || new Date(transaction.createdAt) < new Date(now.getTime() - policy.velocityMinutes * 60000)) ? 0 : 1,
        profileMode,
        sharedPlayers: 0,
        clabesCount: 0,
        historicalPaidCount: 0,
        historicalMedianCents: null,
        periodStart: start,
        periodEnd: now,
        depositBasis: "merchant_reported",
        depositSources: {
            sandbox: 0,
            merchant: 0,
            provider: 0
        },
        recentDepositsCount: 0,
        recentDepositCents: 0,
        minutesSinceDeposit: null,
        trustedRfcAvailable: false,
        sharedRfcProfiles: 0,
        sharedIpAvailable: false,
        sharedIpProfiles: 0,
        accountHasPaidWithdrawal: null,
        relatedDepositId: null,
        isFirstDeposit: null,
        depositHistoryCount: 0,
        depositContext: "no_related_deposit"
    };
    const clabes = new Set();
    if (profileMode) {
        const owner = await WithdrawalProfile.findOne({
            clientId: transaction.clientId,
            websiteUsernameId: transaction.websiteUsernameId
        }).select("accounts").session(mongoSession).lean();
        for (const account of owner?.accounts || []) if (account.clabe) clabes.add(account.clabe);
    }
    if (transaction.clabe) clabes.add(transaction.clabe);
    const approvedAmounts = [];
    for (const deposit of deposits) {
        if (deposit.createdDate === startLocal.date && deposit.createdTime < startLocal.time) continue;
        if (deposit.createdDate === endLocal.date && deposit.createdTime > endLocal.time) continue;
        if (profileMode && deposit.clabe) clabes.add(deposit.clabe);
        // La regla de CLABE se evalúa sobre la cuenta elegida, no sobre cualquier cuenta antigua.
        const recordedAt = deposit.recordedAt || deposit._id?.getTimestamp?.();
        if (recordedAt && deposit.currency === policy.currency) {
            const ageMinutes = (now.getTime() - new Date(recordedAt).getTime()) / 60000;
            if (ageMinutes >= 0 && ageMinutes <= policy.depositWindowMinutes) {
                metrics.recentDepositsCount += 1;
                metrics.recentDepositCents = addCents(metrics.recentDepositCents, moneyToCents(deposit.amount, "amount del depósito"));
            }
        }
        if (recordedAt && (!metrics.lastActivityAt || new Date(recordedAt) > metrics.lastActivityAt)) metrics.lastActivityAt = new Date(recordedAt);
        if (deposit.currency !== policy.currency) continue;
        metrics.depositCents = addCents(metrics.depositCents, moneyToCents(deposit.amount, "amount del depósito"));
        const source = deposit.paymentProcessor === "test" ? "sandbox" : deposit.evidenceTrust === "provider_metadata" ? "provider" : "merchant";
        metrics.depositSources[source]++;
        metrics.depositsCount += 1;
    }
    const recentStart = new Date(now.getTime() - policy.velocityMinutes * 60000);
    for (const withdrawal of withdrawals) {
        if (new Date(withdrawal.createdAt) >= recentStart) metrics.recentRequests += 1;
        if (withdrawal.amountCents == null) {
            metrics.unknownWithdrawals += 1;
            continue;
        }
        if (withdrawal.currency !== policy.currency) continue;
        if (!Number.isSafeInteger(withdrawal.amountCents)) {
            const error = new Error("Hay un importe histórico inconsistente.");
            error.status = 409;
            error.code = "INVALID_WITHDRAWAL_HISTORY";
            throw error;
        }
        if (withdrawal.status === "review" || withdrawal.status === "pending" && (withdrawal.review?.decision === "approved" || new Date(withdrawal.expiresAt) > now)) {
            metrics.pendingCents = addCents(metrics.pendingCents, withdrawal.amountCents);
        }
        const authorizedAt = new Date(withdrawal.approvedAt || withdrawal.createdAt);
        if (["approved", "paid"].includes(withdrawal.status) && authorizedAt >= start && authorizedAt <= now) {
            metrics.approvedCents = addCents(metrics.approvedCents, withdrawal.amountCents);
            approvedAmounts.push(withdrawal.amountCents);
            if (withdrawal.status === "paid") metrics.paidCents = addCents(metrics.paidCents, withdrawal.amountCents);
        }
        const activityAt = new Date(withdrawal.updatedAt || withdrawal.createdAt);
        if (Number.isFinite(activityAt.getTime()) && (!metrics.lastActivityAt || activityAt > metrics.lastActivityAt)) metrics.lastActivityAt = activityAt;
    }
    metrics.historicalApprovedCount = approvedAmounts.length;
    // El nombre histórico se conserva por compatibilidad; las reglas nuevas usan historicalApprovedCount.
    metrics.historicalPaidCount = withdrawals.filter(item => item.status === "paid" && item.currency === policy.currency && new Date(item.approvedAt || item.createdAt) >= start).length;
    approvedAmounts.sort((a, b) => a - b);
    if (approvedAmounts.length) {
        const middle = Math.floor(approvedAmounts.length / 2);
        metrics.historicalMedianCents = approvedAmounts.length % 2 ? approvedAmounts[middle] : approvedAmounts[middle - 1] / 2 + approvedAmounts[middle] / 2;
    }
    metrics.clabesCount = clabes.size;
    if (clabes.size) {
        const accounts = [];
        for (const clabe of clabes) accounts.push(clabe);
        const groups = await DepositTransaction.aggregate([{
            $match: {
                clientId: transaction.clientId,
                clabe: {
                    $in: accounts
                },
                createdDate: {
                    $gte: startLocal.date,
                    $lte: endLocal.date
                },
                $and: [{
                    $or: [{
                        createdDate: {
                            $gt: startLocal.date
                        }
                    }, {
                        createdDate: startLocal.date,
                        createdTime: {
                            $gte: startLocal.time
                        }
                    }]
                }, {
                    $or: [{
                        createdDate: {
                            $lt: endLocal.date
                        }
                    }, {
                        createdDate: endLocal.date,
                        createdTime: {
                            $lte: endLocal.time
                        }
                    }]
                }]
            }
        }, {
            $group: {
                _id: "$clabe",
                players: {
                    $addToSet: "$websiteUsernameId"
                }
            }
        }]).session(mongoSession);
        const byAccount = new Map(accounts.map(account => [account, new Set([transaction.websiteUsernameId])]));
        for (const group of groups) for (const id of group.players) byAccount.get(group._id)?.add(id);
        const profiles = await WithdrawalProfile.find({
            clientId: transaction.clientId,
            "accounts.clabe": {
                $in: accounts
            }
        }).select("websiteUsernameId accounts.clabe").session(mongoSession).lean();
        for (const profile of profiles) for (const account of profile.accounts || []) {
            byAccount.get(account.clabe)?.add(profile.websiteUsernameId);
        }
        for (const users of byAccount.values()) metrics.sharedPlayers = Math.max(metrics.sharedPlayers, users.size);
        metrics.sharedClabeFingerprint = createHash("sha256").update(JSON.stringify([...byAccount.entries()].map(([key, values]) => [key, [...values].sort()]).sort())).digest("hex");
    }
    const identity = {
        clientId: transaction.clientId,
        websiteUsernameId: transaction.websiteUsernameId
    };
    const profile = await WithdrawalProfile.findOne(identity).select("fiscalIdentity firstDepositTransactionId +registrationIp +registrationEvidenceAt").session(mongoSession).lean();
    metrics.depositHistoryCount = await DepositTransaction.countDocuments(identity).session(mongoSession);
    const latestDeposit = await DepositTransaction.findOne(identity).sort({
        createdDate: -1,
        createdTime: -1,
        _id: -1
    }).session(mongoSession).lean();
    if (latestDeposit) {
        metrics.relatedDepositId = latestDeposit.transactionId;
        if (typeof latestDeposit.isFirstDeposit === "boolean") {
            metrics.isFirstDeposit = latestDeposit.isFirstDeposit;
        } else if (profile?.firstDepositTransactionId) {
            metrics.isFirstDeposit = latestDeposit.transactionId === profile.firstDepositTransactionId;
        } else if (metrics.depositHistoryCount === 1) {
            metrics.isFirstDeposit = true;
        }
        metrics.depositContext = metrics.isFirstDeposit === true ? "first_recorded" : metrics.isFirstDeposit === false ? "recurrent" : "history_unavailable";
        const recordedAt = latestDeposit.recordedAt || latestDeposit._id?.getTimestamp?.();
        if (recordedAt && latestDeposit.currency === policy.currency) {
            const minutes = (now.getTime() - new Date(recordedAt).getTime()) / 60000;
            if (minutes >= 0) metrics.minutesSinceDeposit = minutes;
        }
    }
    if (transaction.clabe) {
        const priorApproval = await WithdrawalTransaction.findOne({
            clientId: transaction.clientId, websiteUsernameId: transaction.websiteUsernameId,
            sessionId: { $ne: transaction.sessionId || null }, clabe: transaction.clabe,
            currency: transaction.currency || policy.currency,
            $or: [{ status: { $in: ["approved", "paid"] } }, { "review.decision": "approved", status: "pending" }]
        }).sort({ amountCents: -1 }).select("amountCents status").session(mongoSession).lean();
        metrics.accountHasApprovedWithdrawal = Boolean(priorApproval);
        metrics.accountApprovedMaxCents = priorApproval?.amountCents ?? 0;
        metrics.accountHasPaidWithdrawal = Boolean(await WithdrawalTransaction.exists({
            clientId: transaction.clientId, websiteUsernameId: transaction.websiteUsernameId,
            clabe: transaction.clabe, status: "paid"
        }).session(mongoSession));
    }
    const bankEvidence = await AccountVerification.findOne({
        clientId: transaction.clientId,
        websiteUsernameId: transaction.websiteUsernameId,
        status: "verified",
        bankEvidenceConfirmed: true,
        bankProvider: { $in: ["stp", "verificamex"] }
    }).sort({
        updatedAt: -1,
        _id: -1
    }).select("taxId bankProvider").session(mongoSession).lean();
    const suppliedRfc = (["kyc_provider", "sat_provider"].includes(profile?.fiscalIdentity?.rfcSource) ? profile.fiscalIdentity.suppliedRfc : null) || bankEvidence?.taxId || latestDeposit?.rfc;
    metrics.rfcSource = ["kyc_provider", "sat_provider"].includes(profile?.fiscalIdentity?.rfcSource) ? profile.fiscalIdentity.rfcSource : bankEvidence?.taxId ? bankEvidence.bankProvider === "verificamex" ? "verificamex" : "stp_cep" : latestDeposit?.rfc ? "merchant_reported" : null;
    const rfc = typeof suppliedRfc === "string" ? suppliedRfc.trim().toUpperCase() : "";
    const validRfc = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc) && !["XAXX010101000", "XEXX010101000"].includes(rfc);
    if (validRfc) {
        metrics.trustedRfcAvailable = true;
        metrics.rfcFingerprint = createHash("sha256").update(rfc).digest("hex");
        const matches = new Set();
        const profiles = await WithdrawalProfile.find({
            clientId: transaction.clientId,
            websiteUsernameId: {
                $ne: transaction.websiteUsernameId
            },
            "fiscalIdentity.rfcSource": { $in: ["kyc_provider", "sat_provider"] },
            "fiscalIdentity.suppliedRfc": rfc
        }).select("websiteUsernameId").session(mongoSession).lean();
        const verifications = await AccountVerification.find({
            clientId: transaction.clientId,
            websiteUsernameId: {
                $ne: transaction.websiteUsernameId
            },
            taxId: rfc,
            status: "verified",
            bankEvidenceConfirmed: true,
            bankProvider: { $in: ["stp", "verificamex"] }
        }).select("websiteUsernameId").session(mongoSession).lean();
        const reported = await DepositTransaction.find({
            clientId: transaction.clientId,
            websiteUsernameId: {
                $ne: transaction.websiteUsernameId
            },
            rfc
        }).select("websiteUsernameId").session(mongoSession).lean();
        for (const item of reported) matches.add(item.websiteUsernameId);
        for (const item of profiles) matches.add(item.websiteUsernameId);
        for (const item of verifications) matches.add(item.websiteUsernameId);
        metrics.sharedRfcProfiles = matches.size;
        metrics.relatedProfiles = Array.from(matches);
        metrics.sharedRfcFingerprint = createHash("sha256").update(JSON.stringify([rfc, [...matches].sort()])).digest("hex");
    }

    const related = new Set(metrics.relatedProfiles || []);
    for (const [ruleId, field] of [["sharedIp", "clientIp"]]) {
        if (!policy.rules?.[ruleId]?.enabled) continue;
        const withdrawalValues = [
            ...(transaction?.[field] ? [transaction[field]] : []),
            ...withdrawals
                .filter(item => item?.[field] && (!item.createdAt || (item.createdAt >= start && item.createdAt <= now)))
                .map(item => item[field])
        ];
        const signal = await sharedDepositSignal({
            clientId: transaction.clientId,
            websiteUsernameId: transaction.websiteUsernameId,
            field,
            values: [
                ...deposits.filter(deposit => !deposit.recordedAt || (deposit.recordedAt >= start && deposit.recordedAt <= now)).map(deposit => deposit[field]),
                ...withdrawalValues,
                ...(profile?.[registrationSignalDateField(field)] >= start && profile[registrationSignalDateField(field)] <= now ? [profile[registrationSignalFields[field]]] : [])
            ],
            start,
            end: now,
            mongoSession
        });
        metrics[ruleId + "Available"] = signal.available;
        metrics[ruleId + "Profiles"] = signal.count;
        metrics[ruleId + "Fingerprint"] = signal.fingerprint;
        for (const id of signal.profiles) related.add(id);
    }
    if (related.size) metrics.relatedProfiles = Array.from(related).sort();
    // Validar también la suma final antes de que el cálculo obtenga la exposición.
    if (metrics.amountCents !== null) addCents(addCents(metrics.amountCents, metrics.pendingCents), metrics.approvedCents);
    if (profileMode && metrics.amountCents === null) addCents(metrics.pendingCents, metrics.approvedCents);
    return metrics;
};
