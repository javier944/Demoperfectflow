import { calculateRuleRisk } from "./riskRuleCalculation.js";
import { riskRangeForScore } from "./riskPolicy.js";

/** Crea una explicación auditable de una regla; un dato ausente se diferencia de un resultado sin señales. */
const rule = (code, label, state, points, explanation) => {
    return {
        code,
        label,
        state,
        points,
        explanation
    };
};

/**
 * Calcula el score a partir de métricas obtenidas por el servidor, sin llamadas bancarias ni escrituras.
 * Los grupos aportan como máximo 40 + 25 + 20 + 15 puntos. El resultado no expresa probabilidad de fraude.
 * @param {Object} policy Política completa del comercio.
 * @param {Object} metrics Totales en centavos, conteos y cobertura del periodo.
 * @returns {Object} Score, acción por rango y explicación de cada regla evaluada.
 */
export const calculateWithdrawalRisk = (policy, metrics) => {
    if (policy.engine === "rules") return calculateRuleRisk(policy, metrics);
    if (!policy.enabled) return {
        status: "disabled",
        score: null,
        action: "allow",
        range: null,
        rules: []
    };
    const rules = [];
    const monetary = metrics.amountCents !== null && metrics.currency === policy.currency;
    const minimumCents = Math.round(policy.minimumAmount * 100);
    const comparable = monetary || metrics.profileMode && (metrics.pendingCents > 0 || (metrics.approvedCents ?? metrics.paidCents ?? 0) > 0);
    const exposure = comparable ? (metrics.amountCents || 0) + metrics.pendingCents + (metrics.approvedCents ?? metrics.paidCents ?? 0) : null;
    let ratio = null;
    let points = 0;
    if (!comparable) {
        rules.push(rule("amount_ratio", "Relación retiros / depósitos", "not_evaluated", 0, metrics.amountCents === null ? "La solicitud no incluye withdrawalAmount; no se calcularon importes." : "Los importes de este retiro y del historial no son comparables."));
    } else if (metrics.depositsCount === 0) {
        rules.push(rule("amount_ratio", "Relación retiros / depósitos", "not_evaluated", 0, "No hay depósitos registrados en el periodo. No se puede inferir saldo cero ni calcular una proporción."));
    } else {
        ratio = metrics.depositCents > 0 ? exposure / metrics.depositCents : null;
        if (exposure >= minimumCents && ratio !== null) {
            if (ratio >= policy.ratioCritical) points = 40;else if (ratio >= policy.ratioHigh) points = 30;else if (ratio >= policy.ratioMedium) points = 15;
        }
        rules.push(rule("amount_ratio", "Relación retiros / depósitos", points ? "triggered" : "clear", points, `Solicitud + pendientes + pagados: ${exposure / 100}; depósitos registrados: ${metrics.depositCents / 100}; relación: ${ratio === null ? "no disponible" : ratio.toFixed(2)} veces. Umbrales: ${policy.ratioMedium}, ${policy.ratioHigh} y ${policy.ratioCritical}; mínimo acumulado: ${policy.minimumAmount}. No acredita saldo disponible.`));
    }
    points = metrics.sharedPlayers >= policy.sharedPlayers + 1 ? 25 : metrics.sharedPlayers >= policy.sharedPlayers ? 15 : 0;
    rules.push(rule("shared_clabe", "CLABEs compartidas", metrics.clabesCount ? points ? "triggered" : "clear" : "not_evaluated", points, metrics.clabesCount ? `Máximo de usuarios distintos del mismo comercio relacionados con una CLABE del usuario: ${metrics.sharedPlayers}. Umbral: ${policy.sharedPlayers}. Se contaron usuarios, no depósitos repetidos.` : "Todavía no existen CLABEs registradas para este usuario."));
    points = metrics.recentRequests >= policy.velocityCount * 2 ? 20 : metrics.recentRequests >= policy.velocityCount ? 10 : 0;
    rules.push(rule("request_velocity", "Frecuencia de solicitudes", points ? "triggered" : "clear", points, `${metrics.recentRequests} solicitudes distintas, incluida la actual, en ${policy.velocityMinutes} minutos. Umbral: ${policy.velocityCount}; los reintentos con la misma Idempotency-Key no se cuentan de nuevo.`));
    points = 0;
    if (!monetary || (metrics.historicalApprovedCount ?? metrics.historicalPaidCount ?? 0) < policy.historyMinimum || !metrics.historicalMedianCents) {
        rules.push(rule("historical_amount", "Cambio de importe habitual", "not_evaluated", 0, !monetary ? "No hay monto comparable para esta solicitud." : `Se requieren ${policy.historyMinimum} retiros aprobados con importe comparable; hay ${(metrics.historicalApprovedCount ?? metrics.historicalPaidCount ?? 0)}.`));
    } else {
        if (metrics.amountCents >= minimumCents && metrics.amountCents >= metrics.historicalMedianCents * policy.historyMultiplier) points = 15;
        rules.push(rule("historical_amount", "Cambio de importe habitual", points ? "triggered" : "clear", points, `Monto solicitado: ${metrics.amountCents / 100}; mediana de aprobaciones anteriores: ${metrics.historicalMedianCents / 100}; umbral: ${policy.historyMultiplier} veces la mediana.`));
    }
    let score = 0;
    let evaluated = 0;
    for (const entry of rules) {
        score += entry.points;
        if (entry.state !== "not_evaluated") evaluated += 1;
    }
    const range = riskRangeForScore(score, policy.ranges);
    return {
        status: evaluated === rules.length && metrics.unknownWithdrawals === 0 ? "complete" : "partial",
        score,
        action: range.action,
        range,
        rules,
        evaluatedRules: evaluated,
        totalRules: rules.length,
        ratio,
        exposureCents: exposure
    };
};
