import { compareRiskValues, ruleOperator, combineRiskConditions, describeRiskComparison } from "./riskOperators.js";
import { riskRuleCatalog, riskSessionMessage } from "./riskRuleCatalog.js";

/**
 * Evalúa reglas seleccionadas por el comercio. No consulta proveedores ni modifica documentos.
 * La acción más restrictiva prevalece. El score es informativo; cada grupo aporta su máximo,
 * evitando sumar repetidamente señales parecidas sobre el mismo importe o identidad.
 */
export const calculateRuleRisk = (policy, metrics) => {
    if (!policy.enabled) return {
        status: "disabled",
        score: null,
        action: "allow",
        range: null,
        rules: [],
        customerMessage: riskSessionMessage("allow")
    };
    const monetary = Number.isSafeInteger(metrics.amountCents) && metrics.currency === policy.currency;
    const comparable = monetary || metrics.profileMode && (metrics.pendingCents > 0 || (metrics.approvedCents ?? metrics.paidCents ?? 0) > 0);
    const exposure = comparable ? (metrics.amountCents || 0) + (metrics.pendingCents || 0) + (metrics.approvedCents ?? metrics.paidCents ?? 0) : null;
    const ratio = comparable && metrics.depositCents > 0 ? exposure / metrics.depositCents : null;
    const rank = {
        allow: 0,
        notify: 1,
        review: 2,
        reject: 3
    };
    const groups = {
        amount: 0,
        identity: 0,
        activity: 0
    };
    const rules = [];
    let action = "allow";
    let enabled = 0;
    let evaluated = 0;
    for (const definition of riskRuleCatalog()) {
        const selected = policy.rules[definition.id] || { enabled: false };
        const test = (value, field, threshold = policy[field]) => {
            const upper = selected.upperBounds?.[field];
            const money = ["minimumAmount", "depositTotalMinimum", "newAccountMinimum"].includes(field);
            const upperBound = money && upper !== undefined ? Math.round(upper * 100) : upper;
            return compareRiskValues(value, ruleOperator(policy, definition.id, field), threshold, upperBound);
        };
        const both = values => combineRiskConditions(values, selected.combination || "and");
        const result = {
            code: definition.code,
            label: definition.label,
            state: "disabled",
            points: 0,
            action: null,
            explanation: "Regla desactivada por el comercio."
        };
        if (selected.enabled) {
            enabled += 1;
            let available = true;
            let triggered = false;
            let points = 0;
            let explanation = "";
            switch (definition.id) {
                case "amountRatio":
                    available = ratio !== null;
                    triggered = available && both([test(exposure, "minimumAmount", Math.round(policy.minimumAmount * 100)), test(ratio, "ratioMedium")]);
                    points = 40;
                    explanation = available
                        ? `Solicitud actual: ${metrics.amountCents == null ? "sin solicitud actual" : metrics.amountCents / 100}; otros pendientes vigentes: ${(metrics.pendingCents || 0) / 100}; aprobados del periodo, incluidos los pagados: ${(metrics.approvedCents ?? metrics.paidCents ?? 0) / 100}. Total de retiros: ${exposure / 100}; depósitos del periodo: ${metrics.depositCents / 100}; proporción: ${ratio} veces. Condiciones: ${describeRiskComparison(policy, definition.id, "ratioMedium", "proporción retiros / depósitos")} ${(selected.combination || "and") === "and" ? "Y" : "O"} ${describeRiskComparison(policy, definition.id, "minimumAmount", "total de retiros acumulados")}. Los pendientes vigentes pueden proceder de antes del periodo; cada retiro se cuenta una sola vez.`
                        : "No se puede calcular la proporción sin montos comparables y depósitos del periodo mayores a cero. No se infiere saldo disponible.";
                    break;
                case "sharedClabe":
                    available = metrics.clabesCount > 0;
                    triggered = available && test(metrics.sharedPlayers, "sharedPlayers");
                    points = 25;
                    explanation = available ? `${metrics.sharedPlayers} usuarios distintos relacionados con la CLABE elegida. Umbral: ${policy.sharedPlayers}.` : "Selecciona una CLABE para evaluar esta regla.";
                    break;
                case "sharedRfc":
                    available = metrics.trustedRfcAvailable === true;
                    triggered = available && test(metrics.sharedRfcProfiles, "sharedRfcMinimum", policy.sharedRfcMinimum ?? 1);
                    points = 35;
                    explanation = available ? `RFC recibido (${metrics.rfcSource || "procedencia no disponible"}) relacionado con ${metrics.sharedRfcProfiles} perfiles adicionales del comercio. Revisa procedencia y posibles duplicados; no prueba fraude.` : "No existe RFC recibido con evidencia suficiente. No se compara CURP ni RFC genérico.";
                    break;
                case "sharedDevice":
                    available = metrics.sharedDeviceAvailable === true;
                    triggered = available && test(metrics.sharedDeviceProfiles, "sharedDeviceMinimum", policy.sharedDeviceMinimum ?? 1);
                    points = 20;
                    explanation = available ? metrics.sharedDeviceProfiles + " perfiles adicionales comparten un identificador de dispositivo declarado. Requiere análisis de contexto." : "No se recibió identificador de dispositivo.";
                    break;
                case "sharedIp":
                    available = metrics.sharedIpAvailable === true;
                    triggered = available && test(metrics.sharedIpProfiles, "sharedIpMinimum", policy.sharedIpMinimum ?? 2);
                    points = 10;
                    explanation = available ? metrics.sharedIpProfiles + " perfiles adicionales comparten una IP declarada. Una red compartida no prueba fraude." : "No se recibió IP del cliente.";
                    break;
                case "sharedMac":
                    available = metrics.sharedMacAvailable === true;
                    triggered = available && test(metrics.sharedMacProfiles, "sharedMacMinimum", policy.sharedMacMinimum ?? 1);
                    points = 20;
                    explanation = available ? metrics.sharedMacProfiles + " perfiles adicionales comparten una MAC declarada. Requiere revisar el contexto; no prueba fraude." : "No se recibió una dirección MAC.";
                    break;
                case "requestFrequency":
                    triggered = test(metrics.recentRequests, "velocityCount");
                    points = 20;
                    explanation = `${metrics.recentRequests} solicitudes distintas en ${policy.velocityMinutes} minutos; umbral: ${policy.velocityCount}.`;
                    break;
                case "quickWithdrawal":
                    available = monetary && metrics.minutesSinceDeposit !== null && metrics.minutesSinceDeposit !== undefined;
                    triggered = available && test(metrics.minutesSinceDeposit, "quickWithdrawalMinutes");
                    points = 10;
                    explanation = available ? `Retiro solicitado ${metrics.minutesSinceDeposit.toFixed(1)} minutos después del depósito; umbral: ${policy.quickWithdrawalMinutes}.` : "Falta monto o fecha de depósito comparable.";
                    break;
                case "depositFrequency":
                    available = Number.isInteger(metrics.recentDepositsCount);
                    triggered = available && both([test(metrics.recentDepositsCount, "depositCount"), test(metrics.recentDepositCents, "depositTotalMinimum", Math.round(policy.depositTotalMinimum * 100))]);
                    points = 15;
                    explanation = available ? `${metrics.recentDepositsCount} depósitos por ${metrics.recentDepositCents / 100} en ${policy.depositWindowMinutes} minutos.` : "No hay cobertura de depósitos para esta regla.";
                    break;
                case "unusualAmount":
                    available = monetary && (metrics.historicalApprovedCount ?? metrics.historicalPaidCount ?? 0) >= policy.historyMinimum && metrics.historicalMedianCents > 0;
                    triggered = available && test(metrics.amountCents / metrics.historicalMedianCents, "historyMultiplier");
                    points = 15;
                    explanation = available ? `Solicitud: ${metrics.amountCents / 100}; mediana: ${metrics.historicalMedianCents / 100}; umbral: ${policy.historyMultiplier} veces.` : `Se necesita monto comparable y al menos ${policy.historyMinimum} aprobaciones previas.`;
                    break;
                case "newAccountAmount":
                    available = monetary && metrics.clabesCount > 0 && typeof (metrics.accountHasApprovedWithdrawal ?? metrics.accountHasPaidWithdrawal) === "boolean";
                    const previousApproval = metrics.accountHasApprovedWithdrawal ?? metrics.accountHasPaidWithdrawal;
                    const exceedsApproval = Number.isSafeInteger(metrics.accountApprovedMaxCents) && metrics.amountCents > metrics.accountApprovedMaxCents;
                    triggered = available && (!previousApproval || exceedsApproval) && test(metrics.amountCents, "newAccountMinimum", Math.round(policy.newAccountMinimum * 100));
                    points = 15;
                    explanation = available ? `Aprobaciones anteriores de PerfectFlow en esta CLABE: ${previousApproval ? "sí" : "no"}; máximo autorizado: ${metrics.accountApprovedMaxCents == null ? "no disponible" : metrics.accountApprovedMaxCents / 100}; solicitud: ${metrics.amountCents / 100}.` : "Falta CLABE, monto o historial de aprobaciones de la cuenta.";
                    break;
            }
            result.state = !available ? "not_evaluated" : triggered ? "triggered" : "clear";
            result.explanation = explanation;
            result.action = triggered ? selected.action : "allow";
            if (available) evaluated += 1;
            if (triggered) {
                result.points = points;
                groups[definition.group] = Math.max(groups[definition.group], points);
                if (rank[selected.action] > rank[action]) action = selected.action;
            }
        }
        result.operatorDescription = Object.keys(definition.comparisons).map(field => describeRiskComparison(policy, definition.id, field)).join(selected.combination === "or" ? " O " : " Y ");
        if (selected.enabled && definition.id !== "amountRatio" && Object.values(selected.operators || {}).includes("BETWEEN")) {
            result.explanation += " Condición configurada: " + result.operatorDescription + ".";
        }
        rules.push(result);
    }
    return {
        status: evaluated === enabled && metrics.unknownWithdrawals === 0 ? "complete" : "partial",
        score: Math.min(100, groups.amount + groups.identity + groups.activity),
        action,
        range: null,
        rules,
        evaluatedRules: evaluated,
        totalRules: enabled,
        ratio,
        exposureCents: exposure,
        customerMessage: riskSessionMessage(action)
    };
};
