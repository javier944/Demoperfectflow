import { createHash } from "node:crypto";
import { riskRuleCatalog, riskSessionMessage } from "./riskRuleCatalog.js";
import { riskRangeForScore } from "./riskPolicy.js";
import { ruleOperator } from "./riskOperators.js";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** Una modificación relevante invalida el alcance. Otra regla modificada no borra esta autorización. */
export const riskRuleSignature = (policy, code) => {
    const rule = riskRuleCatalog().find(item => item.code === code);
    if (!rule) return null;
    return hash([policy.engine, code, policy.currency, policy.periodDays,
        policy.rules?.[rule.id]?.action || null, policy.rules?.[rule.id]?.combination || "and",
        rule.fields.map(field => {
            const operator = ruleOperator(policy, rule.id, field.key);
            const values = [field.key, policy[field.key] ?? null, operator];
            if (operator === "BETWEEN") values.push(policy.rules?.[rule.id]?.upperBounds?.[field.key] ?? null);
            return values;
        }),
        policy.engine === "score" ? policy.ranges : null]);
};
export const riskIdentitySignature = subject => hash([subject.clientId, subject.websiteUsernameId, String(subject.customerName || "").trim().toUpperCase(), subject.clabe || null, subject.currency]);

/** Conserva evidencia original; solo neutraliza la condición autorizada y dentro del alcance observado. */
export const applyRiskAuthorizations = (evaluation, policy, subject, authorizations = [], now = new Date()) => {
    const result = { ...evaluation, rules: (evaluation.rules || []).map(rule => ({ ...rule })), rawScore: evaluation.rawScore ?? evaluation.score, rawAction: evaluation.rawAction || evaluation.action, effectiveScore: evaluation.score, authorizationIds: [] };
    if (!policy.enabled || !Number.isSafeInteger(subject.amountCents) || !subject.clabe) return result;
    const definitions = riskRuleCatalog();
    for (const rule of result.rules) {
        if (rule.state !== "triggered") continue;
        const candidates = authorizations.filter(item => item.active !== false && !item.revokedAt && (!item.expiresAt || new Date(item.expiresAt) > now)
            && item.clientId === subject.clientId && item.websiteUsernameId === subject.websiteUsernameId
            && item.clabe === subject.clabe && item.currency === subject.currency
            && subject.amountCents > 0 && subject.amountCents <= item.maxAmountCents
            && item.ruleCode === rule.code && item.ruleSignature === riskRuleSignature(policy, rule.code)
            && item.identitySignature === riskIdentitySignature(subject));
        const metrics = evaluation.metrics || {};
        const authorization = candidates.sort((a, b) => new Date(b.approvedAt) - new Date(a.approvedAt)).find(item => {
            const limit = item.metricLimits || {};
            if (limit.rfcFingerprint && limit.rfcFingerprint !== metrics.rfcFingerprint) return false;
            if (rule.code === "shared_clabe" && limit.sharedClabeFingerprint && limit.sharedClabeFingerprint !== metrics.sharedClabeFingerprint) return false;
            if (rule.code === "shared_rfc" && limit.sharedRfcFingerprint && limit.sharedRfcFingerprint !== metrics.sharedRfcFingerprint) return false;
            if (rule.code === "shared_device" && (!limit.sharedDeviceFingerprint || limit.sharedDeviceFingerprint !== metrics.sharedDeviceFingerprint)) return false;
            if (rule.code === "shared_ip" && (!limit.sharedIpFingerprint || limit.sharedIpFingerprint !== metrics.sharedIpFingerprint)) return false;
            if (rule.code === "shared_mac" && (!limit.sharedMacFingerprint || limit.sharedMacFingerprint !== metrics.sharedMacFingerprint)) return false;
            // Una aprobación de identidad o velocidad no cubre nuevas personas ni mayor actividad.
            const upper = rule.code === "amount_ratio" ? [[evaluation.exposureCents, limit.exposureCents], [evaluation.ratio, limit.ratio]]
                : rule.code === "shared_clabe" ? [[metrics.sharedPlayers, limit.sharedPlayers]]
                : rule.code === "shared_rfc" ? [[metrics.sharedRfcProfiles, limit.sharedRfcProfiles]]
                : rule.code === "shared_device" ? [[metrics.sharedDeviceProfiles, limit.sharedDeviceProfiles]]
                : rule.code === "shared_ip" ? [[metrics.sharedIpProfiles, limit.sharedIpProfiles]]
                : rule.code === "shared_mac" ? [[metrics.sharedMacProfiles, limit.sharedMacProfiles]]
                : rule.code === "request_velocity" ? [[metrics.recentRequests, limit.recentRequests]]
                : rule.code === "deposit_velocity" ? [[metrics.recentDepositsCount, limit.recentDepositsCount], [metrics.recentDepositCents, limit.recentDepositCents]] : [];
            if (upper.some(([value, max]) => !Number.isFinite(value) || !Number.isFinite(max) || value > max)) return false;
            if (rule.code === "quick_withdrawal" && (!Number.isFinite(metrics.minutesSinceDeposit) || !Number.isFinite(limit.minutesSinceDeposit) || metrics.minutesSinceDeposit < limit.minutesSinceDeposit)) return false;
            return true;
        });
        if (!authorization) continue;
        rule.rawState = rule.state;
        rule.rawPoints = rule.points;
        rule.rawAction = rule.action;
        rule.state = "authorized";
        rule.points = 0;
        rule.action = "allow";
        rule.authorizationId = authorization.id;
        rule.authorization = { id: authorization.id, sourceSessionId: authorization.sourceSessionId, operator: authorization.operator, userId: authorization.userId || null, role: authorization.role || null, approvedAt: authorization.approvedAt, maxAmountCents: authorization.maxAmountCents, reason: authorization.reason };
        rule.explanation += ` Condición autorizada anteriormente por ${authorization.operator}; límite por operación: ${authorization.maxAmountCents / 100} ${authorization.currency}. Las demás reglas siguen activas.`;
        result.authorizationIds.push(authorization.id);
    }
    if (!result.authorizationIds.length) return result;
    const rank = { allow: 0, notify: 1, review: 2, reject: 3 };
    if (policy.engine === "rules") {
        const groups = { amount: 0, identity: 0, activity: 0 };
        result.action = "allow";
        for (const rule of result.rules) {
            const definition = definitions.find(item => item.code === rule.code);
            if (definition) groups[definition.group] = Math.max(groups[definition.group], rule.points || 0);
            if (rank[rule.action] > rank[result.action]) result.action = rule.action;
        }
        result.score = Math.min(100, groups.amount + groups.identity + groups.activity);
    } else {
        result.score = Math.min(100, result.rules.reduce((total, rule) => total + (rule.points || 0), 0));
        result.range = riskRangeForScore(result.score, policy.ranges);
        result.action = result.range.action;
    }
    result.effectiveScore = result.score;
    result.customerMessage = riskSessionMessage(result.action);
    return result;
};
