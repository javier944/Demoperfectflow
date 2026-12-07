import { normalizePldPrivacyNotice } from "../pldDeclarations.service.js";
import { DEFAULT_IDENTITY_MATCH_MODE, normalizeIdentityMatchMode } from "./identityMatchPolicy.js";
import { defaultWithdrawalIdentityPolicy, normalizeWithdrawalIdentityPolicy } from "./withdrawalIdentityPolicy.js";
import { normalizeRiskOperator, riskOperators, riskComparisons } from "./riskOperators.js";
import { emptyRiskRules, riskRuleCatalog } from "./riskRuleCatalog.js";
/** Devuelve una configuración nueva. El comercio activa el análisis explícitamente en Backoffice. */
export const defaultRiskPolicy = () => {
    return {
        enabled: false,
        engine: "rules",
        rules: emptyRiskRules(),
        quickWithdrawalMinutes: 10,
        depositWindowMinutes: 20,
        depositCount: 6,
        depositTotalMinimum: 1000,
        newAccountMinimum: 10000,
        currency: "MXN",
        periodDays: 30,
        pldEnabled: true,
        pldWithdrawalNumber: 1,
        pldAccumulatedAmount: 0,
        pldPrivacyNoticeVersion: "",
        ...defaultWithdrawalIdentityPolicy(),
        identityMatchMode: DEFAULT_IDENTITY_MATCH_MODE,
        minimumAmount: 1000,
        ratioMedium: 3,
        ratioHigh: 10,
        ratioCritical: 100,
        sharedPlayers: 2,
        sharedRfcMinimum: 1,
        sharedDeviceMinimum: 1,
        sharedIpMinimum: 2,
        sharedMacMinimum: 1,
        velocityMinutes: 15,
        velocityCount: 5,
        historyMinimum: 5,
        historyMultiplier: 5,
        ranges: [{
            maxScore: 19,
            action: "allow"
        }, {
            maxScore: 39,
            action: "notify"
        }, {
            maxScore: 69,
            action: "review"
        }, {
            maxScore: 100,
            action: "reject"
        }]
    };
};

/** Valida dinero público y devuelve centavos exactos; no acepta coerciones, negativos ni más de dos decimales. */
export const moneyToCents = (value, field = "withdrawalAmount") => {
    const cents = value * 100;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || !Number.isSafeInteger(Math.round(cents)) || Math.abs(cents - Math.round(cents)) > 0.000001) {
        const error = new Error(`${field} debe ser un número positivo con máximo dos decimales.`);
        error.status = 400;
        error.code = "INVALID_WITHDRAWAL_AMOUNT";
        throw error;
    }
    return Math.round(cents);
};

/** Normaliza el monto opcional. Omitirlo conserva un valor desconocido; enviarlo inválido produce 400. */
export const withdrawalMoney = body => {
    if (Object.hasOwn(body || {}, "montoRetiro")) {
        const error = new Error("El campo del contrato es withdrawalAmount.");
        error.status = 400;
        error.code = "USE_WITHDRAWAL_AMOUNT";
        throw error;
    }
    if (!Object.hasOwn(body || {}, "withdrawalAmount")) return {
        amountCents: null,
        currency: null
    };
    const amountCents = moneyToCents(body.withdrawalAmount);
    const currency = body.currency === undefined ? "MXN" : body.currency;
    if (currency !== "MXN" && currency !== "USD") {
        const error = new Error("El importe del retiro tiene una configuración incompatible.");
        error.status = 400;
        error.code = "INVALID_WITHDRAWAL_CURRENCY";
        throw error;
    }
    return {
        amountCents,
        currency
    };
};

/** Comprueba una política completa y devuelve solo sus campos permitidos, sin operadores MongoDB. */
export const validateRiskPolicy = body => {
    if (!body || Object.prototype.toString.call(body) !== "[object Object]" || typeof body.enabled !== "boolean") {
        const error = new Error("Indica enabled y todos los parámetros de riesgo.");
        error.status = 400;
        error.code = "INVALID_RISK_POLICY";
        throw error;
    }
    const result = defaultRiskPolicy();
    result.enabled = body.enabled;
    result.engine = body.engine || "score";
    if (!["score", "rules"].includes(result.engine)) {
        const error = new Error("Selecciona un modo de evaluación válido.");
        error.status = 400;
        error.code = "INVALID_RISK_ENGINE";
        throw error;
    }
    if (result.engine === "rules") {
        let activeRules = 0;
        for (const definition of riskRuleCatalog()) {
            const value = body.rules?.[definition.id] || (["sharedDevice", "sharedIp", "sharedMac"].includes(definition.id) ? { enabled: false, action: null } : null);
            if (!value || typeof value.enabled !== "boolean") {
                const error = new Error(`Indica si está activa la regla: ${definition.label}.`);
                error.status = 400;
                error.code = "RISK_RULE_REQUIRED";
                throw error;
            }
            if (value.enabled && !["allow", "notify", "review", "reject"].includes(value.action)) {
                const error = new Error(`Elige qué hacer en la sesión cuando ocurra: ${definition.label}.`);
                error.status = 400;
                error.code = "RISK_ACTION_REQUIRED";
                throw error;
            }
            result.rules[definition.id] = {
                enabled: value.enabled,
                action: value.enabled ? value.action : null
            };
            const operators = {};
            for (const [field, fallback] of Object.entries(riskComparisons[definition.id])) {
                const operator = normalizeRiskOperator(value.operators?.[field] || fallback);
                if (!riskOperators.includes(operator)) throw Object.assign(new Error("Operador no válido en " + definition.label), { status: 400, code: "INVALID_RISK_OPERATOR" });
                operators[field] = operator;
            }
            if (value.operators && Object.keys(value.operators).some(field => !Object.hasOwn(riskComparisons[definition.id], field))) {
                throw Object.assign(new Error("El operador no corresponde a un umbral de esta regla."), { status: 400, code: "INVALID_RISK_OPERATOR" });
            }
            const combination = value.combination || "and";
            if (!["and", "or"].includes(combination) || combination === "or" && Object.keys(operators).length < 2) {
                throw Object.assign(new Error("Combinación de condiciones no válida."), { status: 400, code: "INVALID_RISK_COMBINATION" });
            }
            result.rules[definition.id].operators = operators;
            result.rules[definition.id].combination = combination;
            if (value.enabled) activeRules += 1;
        }
        if (result.enabled && !activeRules) {
            const error = new Error("Activa al menos una regla y elige su acción antes de habilitar el análisis.");
            error.status = 400;
            error.code = "RISK_RULE_REQUIRED";
            throw error;
        }
    }
    if (body.currency !== "MXN" && body.currency !== "USD") {
        const error = new Error("Revisa la configuración de los importes.");
        error.status = 400;
        error.code = "INVALID_RISK_POLICY";
        throw error;
    }
    result.currency = body.currency;
    if (body.pldEnabled !== undefined && typeof body.pldEnabled !== "boolean") throw Object.assign(new Error("Indica si se activa la identificación PLD."), { status: 400, code: "INVALID_PLD_POLICY" });
    result.pldEnabled = body.pldEnabled ?? result.pldEnabled;
    const number = body.pldWithdrawalNumber ?? result.pldWithdrawalNumber;
    const accumulated = body.pldAccumulatedAmount ?? result.pldAccumulatedAmount;
    if (!Number.isInteger(number) || number < 1 || number > 1000000 || typeof accumulated !== "number" || !Number.isFinite(accumulated) || accumulated < 0 || accumulated > 100000000 || Math.abs(accumulated * 100 - Math.round(accumulated * 100)) > 0.000001) {
        throw Object.assign(new Error("Indica un número de retiro entero desde 1 y un monto acumulado válido desde 0."), { status: 400, code: "INVALID_PLD_POLICY" });
    }
    result.pldWithdrawalNumber = number;
    result.pldAccumulatedAmount = accumulated;
    Object.assign(result, normalizePldPrivacyNotice(body));
    Object.assign(result, normalizeWithdrawalIdentityPolicy(body));
    result.identityMatchMode = normalizeIdentityMatchMode(body.identityMatchMode);
    const limits = {
        periodDays: [1, 90],
        minimumAmount: [0.01, 100000000],
        ratioMedium: [1, 100000],
        ratioHigh: [1, 100000],
        ratioCritical: [1, 100000],
        sharedPlayers: [2, 1000],
        sharedRfcMinimum: [1, 1000],
        sharedDeviceMinimum: [1, 1000],
        sharedIpMinimum: [1, 1000],
        sharedMacMinimum: [1, 1000],
        velocityMinutes: [1, 1440],
        velocityCount: [2, 1000],
        historyMinimum: [3, 1000],
        historyMultiplier: [1, 1000],
        quickWithdrawalMinutes: [1, 1440],
        depositWindowMinutes: [1, 1440],
        depositCount: [2, 1000],
        depositTotalMinimum: [0.01, 100000000],
        newAccountMinimum: [0.01, 100000000]
    };
    for (const key of Object.keys(limits)) {
        const value = body[key] === undefined ? result[key] : body[key];
        const range = limits[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < range[0] || value > range[1]) {
            const error = new Error(`El parámetro ${key} debe estar entre ${range[0]} y ${range[1]}.`);
            error.status = 400;
            error.code = "INVALID_RISK_POLICY";
            throw error;
        }
        if (!["minimumAmount", "depositTotalMinimum", "newAccountMinimum"].includes(key) && !Number.isInteger(value)) {
            const error = new Error(`${key} debe ser entero.`);
            error.status = 400;
            error.code = "INVALID_RISK_POLICY";
            throw error;
        }
        result[key] = value;
    }
    moneyToCents(result.minimumAmount, "minimumAmount");
    if (result.engine === "rules") {
        for (const definition of riskRuleCatalog()) {
            const supplied = body.rules?.[definition.id]?.upperBounds;
            const rule = result.rules[definition.id];
            if (supplied !== undefined && (!supplied || typeof supplied !== "object" || Array.isArray(supplied))) {
                throw Object.assign(new Error("Indica los límites superiores de " + definition.label + " como campos numéricos."), { status: 400, code: "INVALID_RISK_INTERVAL" });
            }
            for (const field of Object.keys(supplied || {})) {
                if (!Object.hasOwn(riskComparisons[definition.id], field) || rule.operators[field] !== "BETWEEN") {
                    throw Object.assign(new Error("El límite superior no corresponde a una comparación BETWEEN de esta regla."), { status: 400, code: "INVALID_RISK_INTERVAL" });
                }
            }
            const upperBounds = {};
            for (const [field, operator] of Object.entries(rule.operators)) {
                if (operator !== "BETWEEN") continue;
                const upper = supplied?.[field];
                const [minimum, maximum] = limits[field];
                if (typeof upper !== "number" || !Number.isFinite(upper) || upper < result[field] || upper < minimum || upper > maximum) {
                    throw Object.assign(new Error(`Indica un límite Hasta válido para ${definition.label}: debe ser mayor o igual a Desde y no superar ${maximum}.`), { status: 400, code: "INVALID_RISK_INTERVAL" });
                }
                if (["minimumAmount", "depositTotalMinimum", "newAccountMinimum"].includes(field)) {
                    moneyToCents(result[field], field);
                    moneyToCents(upper, field + " Hasta");
                } else if (!Number.isInteger(upper)) {
                    throw Object.assign(new Error("El límite Hasta de " + field + " debe ser entero."), { status: 400, code: "INVALID_RISK_INTERVAL" });
                }
                upperBounds[field] = upper;
            }
            if (Object.keys(upperBounds).length) rule.upperBounds = upperBounds;
        }
    }
    if (result.engine === "score" && !(result.ratioMedium < result.ratioHigh && result.ratioHigh < result.ratioCritical)) {
        const error = new Error("Los múltiplos deben aumentar: medio < alto < crítico.");
        error.status = 400;
        error.code = "INVALID_RISK_POLICY";
        throw error;
    }
    if (result.engine === "rules") return result;
    if (!(body.ranges instanceof Array) || body.ranges.length !== 4) {
        const error = new Error("Configura exactamente cuatro rangos de score.");
        error.status = 400;
        error.code = "INVALID_RISK_RANGES";
        throw error;
    }
    result.ranges = [];
    let previous = -1;
    for (const range of body.ranges) {
        if (!range || !Number.isInteger(range.maxScore) || range.maxScore <= previous || range.maxScore > 100 || !["allow", "notify", "review", "reject"].includes(range.action)) {
            const error = new Error("Los límites deben aumentar hasta 100 y cada rango debe tener una acción válida.");
            error.status = 400;
            error.code = "INVALID_RISK_RANGES";
            throw error;
        }
        result.ranges.push({
            maxScore: range.maxScore,
            action: range.action
        });
        previous = range.maxScore;
    }
    if (previous !== 100) {
        const error = new Error("El último rango debe terminar en 100.");
        error.status = 400;
        error.code = "INVALID_RISK_RANGES";
        throw error;
    }
    return result;
};

/** Resuelve límites inclusivos: el primer maxScore mayor o igual al score determina la acción. */
export const riskRangeForScore = (score, ranges) => {
    let minimum = 0;
    for (const range of ranges) {
        if (score <= range.maxScore) return {
            minimum,
            maximum: range.maxScore,
            action: range.action
        };
        minimum = range.maxScore + 1;
    }
    const error = new Error("La configuración no cubre todos los scores.");
    error.status = 500;
    error.code = "RISK_POLICY_INCONSISTENT";
    throw error;
};
