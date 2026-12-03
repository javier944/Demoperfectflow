/** Comparaciones explícitas y tipadas. Nunca ejecuta texto ni operadores MongoDB. */
export const riskOperators = ["=", "≠", ">", ">=", "<", "<=", "BETWEEN"];
export const normalizeRiskOperator = value => {
    if (typeof value === "string" && value.trim().toUpperCase() === "BETWEEN") return "BETWEEN";
    return { "==": "=", "!=": "≠", "≥": ">=", "≤": "<=" }[value] || value;
};
export const compareRiskValues = (left, operator, right, upperBound) => {
    if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
    switch (normalizeRiskOperator(operator)) {
        case "=": return left === right;
        case "≠": return left !== right;
        case ">": return left > right;
        case ">=": return left >= right;
        case "<": return left < right;
        case "<=": return left <= right;
        case "BETWEEN": return Number.isFinite(upperBound) && right <= upperBound && left >= right && left <= upperBound;
        default: throw Object.assign(new Error("Operador de riesgo no permitido."), { status: 400, code: "INVALID_RISK_OPERATOR" });
    }
};
/** Solo estos umbrales son comparables; periodos y ventanas siguen siendo ventanas. */
export const riskComparisons = {
    amountRatio: { minimumAmount: ">=", ratioMedium: ">=" },
    sharedClabe: { sharedPlayers: ">=" },
    sharedRfc: { sharedRfcMinimum: ">=" },
    sharedDevice: { sharedDeviceMinimum: ">=" },
    sharedIp: { sharedIpMinimum: ">=" },
    sharedMac: { sharedMacMinimum: ">=" },
    requestFrequency: { velocityCount: ">=" },
    quickWithdrawal: { quickWithdrawalMinutes: "<=" },
    depositFrequency: { depositCount: ">=", depositTotalMinimum: ">=" },
    unusualAmount: { historyMultiplier: ">=" },
    newAccountAmount: { newAccountMinimum: ">=" }
};
export const ruleOperator = (policy, ruleId, field) => policy.rules?.[ruleId]?.operators?.[field] || riskComparisons[ruleId]?.[field] || ">=";
/** Los dos extremos se expresan en las unidades públicas del campo. */
export const describeRiskComparison = (policy, ruleId, field, label = field) => {
    const operator = ruleOperator(policy, ruleId, field);
    const lower = policy[field] ?? 1;
    if (operator === "BETWEEN") return `${label} BETWEEN ${lower} Y ${policy.rules?.[ruleId]?.upperBounds?.[field]} (límites incluidos)`;
    return `${label} ${operator} ${lower}`;
};
export const combineRiskConditions = (values, combination = "and") => combination === "or" ? values.some(Boolean) : values.every(Boolean);
