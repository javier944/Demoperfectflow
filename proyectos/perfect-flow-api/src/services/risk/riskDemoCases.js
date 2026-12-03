import { riskActions, riskRuleCatalog } from "./riskRuleCatalog.js";
import { compareRiskValues, ruleOperator } from "./riskOperators.js";
import { validateRiskPolicy } from "./riskPolicy.js";

const scoreRules = new Set(["amountRatio", "sharedClabe", "requestFrequency", "unusualAmount"]);
const maxSampleMoney = 100000000;

/** Obtiene un dato de entrada cerca del límite que eligió el comercio. */
function sampleAtCondition(policy, ruleId, field, step = 1, minimum = 0) {
    const threshold = policy[field];
    const operator = ruleOperator(policy, ruleId, field);
    if (operator === "<") return Math.max(minimum, threshold - step);
    if (operator === ">" || operator === "≠") return threshold + step;
    return threshold;
}

const amount = value => Math.max(0.01, Math.min(maxSampleMoney, Math.round(value * 100) / 100));

/** Construye ejemplos a partir de las condiciones guardadas. La evaluación corresponde al motor. */
function sampleForRule(policy, ruleId) {
    const example = field => sampleAtCondition(policy, ruleId, field);
    switch (ruleId) {
        case "amountRatio": {
            const ratio = sampleAtCondition(policy, ruleId, "ratioMedium", 1, 0.5);
            const withdrawalAmount = amount(sampleAtCondition(policy, ruleId, "minimumAmount", 0.01, 0.01));
            const withdrawalCents = Math.round(withdrawalAmount * 100);
            const depositsCents = Math.ceil(withdrawalCents / ratio);
            const balancedCents = Math.round(depositsCents * ratio);
            const upperBound = policy.rules[ruleId].upperBounds?.minimumAmount;
            if (balancedCents / depositsCents === ratio && balancedCents <= maxSampleMoney * 100 &&
                compareRiskValues(balancedCents, ruleOperator(policy, ruleId, "minimumAmount"),
                    Math.round(policy.minimumAmount * 100), upperBound == null ? undefined : Math.round(upperBound * 100))) {
                return { withdrawalAmount: balancedCents / 100, deposits: depositsCents / 100, depositsCount: 1 };
            }
            return { withdrawalAmount, deposits: amount(withdrawalAmount / ratio), depositsCount: 1 };
        }
        case "sharedClabe":
            return { sharedPlayers: example("sharedPlayers") };
        case "sharedRfc":
            return { trustedRfcAvailable: true, sharedRfcProfiles: example("sharedRfcMinimum") };
        case "sharedDevice": return { sharedDeviceAvailable: true, sharedDeviceProfiles: example("sharedDeviceMinimum") };
        case "sharedIp": return { sharedIpAvailable: true, sharedIpProfiles: example("sharedIpMinimum") };
        case "sharedMac": return { sharedMacAvailable: true, sharedMacProfiles: example("sharedMacMinimum") };
        case "requestFrequency":
            return { recentRequests: example("velocityCount") };
        case "quickWithdrawal":
            return { minutesSinceDeposit: example("quickWithdrawalMinutes") };
        case "depositFrequency": {
            const depositsCount = example("depositCount");
            const deposits = amount(sampleAtCondition(policy, ruleId, "depositTotalMinimum", 0.01, 0.01));
            return { deposits, depositsCount, recentDepositTotal: deposits, recentDepositsCount: depositsCount };
        }
        case "unusualAmount": {
            const factor = sampleAtCondition(policy, ruleId, "historyMultiplier", 1, 0.5);
            const historicalMedian = 500;
            const ideal = historicalMedian * factor;
            const withdrawalAmount = amount(policy.engine === "score" ? Math.max(policy.minimumAmount, ideal) : ideal);
            return { withdrawalAmount, historicalMedian, historicalApprovedCount: policy.historyMinimum };
        }
        case "newAccountAmount":
            return { withdrawalAmount: amount(sampleAtCondition(policy, ruleId, "newAccountMinimum", 0.01, 0.01)) };
        default:
            return {};
    }
}

/** Vista de lectura para el comercio del demo, con el mismo catálogo que Backoffice. */
export function presentDemoRiskPolicy(record) {
    const policy = validateRiskPolicy(record.settings);
    const legacy = policy.engine === "score";
    const rules = riskRuleCatalog().filter(rule => !legacy || scoreRules.has(rule.id)).map(rule => {
        const configuration = policy.rules[rule.id];
        return {
            id: rule.id,
            code: rule.code,
            label: rule.label,
            description: rule.description,
            requires: rule.requires,
            enabled: legacy ? policy.enabled : configuration.enabled,
            actionLabel: legacy ? "Según el rango del score" : riskActions[configuration.action] ?? null,
            combination: configuration.combination || "and",
            conditions: rule.fields.map(field => ({
                label: field.label,
                value: policy[field.key],
                operator: field.operator ? ruleOperator(policy, rule.id, field.key) : null,
                upper: configuration.upperBounds?.[field.key] ?? null,
            })),
            sample: sampleForRule(policy, rule.id),
        };
    });
    return {
        policyVersion: record.version,
        enabled: policy.enabled,
        engine: policy.engine,
        currency: policy.currency,
        rules,
    };
}
