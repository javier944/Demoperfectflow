import { applyRiskAuthorizations, riskRuleSignature, riskIdentitySignature } from "./riskAuthorizationCalculation.js";
import { riskRuleCatalog, riskActions, riskSessionMessage } from "./riskRuleCatalog.js";
import { defaultRiskPolicy, validateRiskPolicy, moneyToCents } from "./riskPolicy.js";
import { calculateWithdrawalRisk } from "./riskCalculation.js";
import { readWithdrawalIdentityAvailability } from "./withdrawalIdentityPolicy.js";

/** Incluye opciones de presentación sin almacenar otra copia de la política. */
export const presentRiskPolicy = (record, identityAvailability = null) => {
    const result = Object.assign({}, typeof record?.toObject === "function" ? record.toObject() : record);
    result.profiles = [];
    result.ruleCatalog = riskRuleCatalog();
    result.ruleDefaults = defaultRiskPolicy();
    result.pldIdentityEnabled = process.env.PLD_IDENTITY_ENABLED === "true";
    result.withdrawalIdentityAvailability = identityAvailability;
    result.actionEffects = {
        allow: "Continúa; conserva KYC, evidencia bancaria y bloqueos.",
        notify: "Continúa y notifica al Backoffice. No retiene la sesión.",
        review: "Retiene la sesión hasta que un operador del comercio decida; aprobar no paga el retiro.",
        reject: "Impide continuar esta solicitud. No bloquea permanentemente la CLABE ni elimina el perfil."
    };
    result.sessionMessages = {};
    for (const action of Object.keys(riskActions)) result.sessionMessages[action] = riskSessionMessage(action);
    result.actions = {
        allow: "Continuar",
        notify: "Avisar",
        review: "Revisar",
        reject: "Rechazar"
    };
    return result;
};

/** Consulta disponibilidad vigente; no mezcla las configuraciones de distintos comercios. */
export const presentRiskPolicyForMerchant = async record => {
    let availability = null;
    try {
        availability = await readWithdrawalIdentityAvailability(record.clientId);
    } catch {
        // Una consulta fallida nunca se representa como un servicio contratado y disponible.
    }
    return presentRiskPolicy(record, availability);
};

/**
 * Prueba didáctica sin depósitos, sesiones, cargos ni alertas persistidas.
 * Usa el mismo cálculo productivo y valida todo el borrador en la API.
 * Los importes del ejemplo no sustituyen evidencia de un cliente real.
  */
export const previewRiskPolicy = body => {
    const policy = validateRiskPolicy(body.settings || defaultRiskPolicy());
    const sample = body.sample || {};
    const number = (key, fallback, maximum = 100000000) => {
        const value = sample[key] === undefined ? fallback : sample[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) throw Object.assign(new Error("Revisa el dato del escenario: " + key), { status: 400, code: "INVALID_RISK_SAMPLE" });
        return value;
    };
    const count = (key, fallback) => {
        const value = number(key, fallback, 10000);
        if (!Number.isInteger(value)) throw Object.assign(new Error("El conteo debe ser entero: " + key), { status: 400, code: "INVALID_RISK_SAMPLE" });
        return value;
    };
    const cents = (key, fallback = 0) => {
        const value = number(key, fallback);
        return value === 0 ? 0 : moneyToCents(value, key);
    };
    const depositCents = cents("deposits");
    const amountCents = sample.withdrawalAmount === undefined ? null : moneyToCents(sample.withdrawalAmount);
    const metrics = {
        amountCents, currency: policy.currency, depositCents,
        depositsCount: count("depositsCount", depositCents > 0 ? 1 : 0),
        pendingCents: cents("pendingWithdrawals"), approvedCents: cents("approvedWithdrawals"), paidCents: 0,
        unknownWithdrawals: count("unknownWithdrawals", 0),
        sharedPlayers: count("sharedPlayers", 1), clabesCount: sample.clabeSelected === false ? 0 : 1,
        recentRequests: count("recentRequests", 1),
        historicalApprovedCount: count("historicalApprovedCount", 0), historicalPaidCount: 0,
        historicalMedianCents: cents("historicalMedian") || null,
        recentDepositsCount: count("recentDepositsCount", depositCents > 0 ? 1 : 0),
        recentDepositCents: cents("recentDepositTotal", sample.deposits || 0),
        minutesSinceDeposit: sample.minutesSinceDeposit == null ? null : number("minutesSinceDeposit", 0, 1000000),
        trustedRfcAvailable: sample.trustedRfcAvailable === true,
        sharedDeviceAvailable: sample.sharedDeviceAvailable === true, sharedDeviceProfiles: count("sharedDeviceProfiles", 0),
        sharedIpAvailable: sample.sharedIpAvailable === true, sharedIpProfiles: count("sharedIpProfiles", 0),
        sharedMacAvailable: sample.sharedMacAvailable === true, sharedMacProfiles: count("sharedMacProfiles", 0),
        sharedDeviceFingerprint: sample.sharedDeviceAvailable === true ? "simulation_device" : null,
        sharedIpFingerprint: sample.sharedIpAvailable === true ? "simulation_ip" : null,
        sharedMacFingerprint: sample.sharedMacAvailable === true ? "simulation_mac" : null,
        sharedRfcProfiles: count("sharedRfcProfiles", 0), rfcSource: sample.trustedRfcAvailable === true ? "simulated_evidence" : null,
        accountHasApprovedWithdrawal: sample.accountHasApprovedWithdrawal === true,
        accountApprovedMaxCents: cents("accountApprovedMaximum"), accountHasPaidWithdrawal: null,
        isFirstDeposit: depositCents > 0 ? true : null,
        depositContext: depositCents > 0 ? "first_recorded" : "no_related_deposit"
    };
    const raw = calculateWithdrawalRisk(policy, metrics);
    raw.metrics = metrics;
    const subject = { clientId: "simulation", websiteUsernameId: "simulation", customerName: "EJEMPLO", clabe: metrics.clabesCount ? "CUENTA_EJEMPLO" : null, currency: policy.currency, amountCents };
    const codes = sample.approvedRules || [];
    if (!Array.isArray(codes) || codes.some(code => !riskRuleCatalog().some(rule => rule.code === code))) throw Object.assign(new Error("Selecciona reglas válidas para la autorización ilustrativa."), { status: 400, code: "INVALID_RISK_SAMPLE" });
    const approvedAmount = cents("previousApprovalAmount");
    const authorizations = codes.map(code => ({
        id: "simulation:" + code, clientId: subject.clientId, websiteUsernameId: subject.websiteUsernameId,
        clabe: subject.clabe, currency: subject.currency, ruleCode: code, maxAmountCents: approvedAmount,
        ruleSignature: riskRuleSignature(policy, code), identitySignature: riskIdentitySignature(subject),
        operator: "Operador del ejemplo", role: "simulator", reason: "Autorización ilustrativa, no guardada", approvedAt: new Date(), active: true,
        metricLimits: { ...metrics, exposureCents: raw.exposureCents, ratio: raw.ratio }
    }));
    const result = applyRiskAuthorizations(raw, policy, subject, authorizations);
    const actions = {
        allow: "Continuar",
        notify: "Avisar",
        review: "Revisar",
        reject: "Rechazar"
    };
    const coverage = {
        complete: "Cobertura completa",
        partial: "Cobertura parcial",
        disabled: "Análisis desactivado"
    };
    result.actionLabel = actions[result.action];
    result.coverageLabel = coverage[result.status];
    return {
        simulation: true,
        evaluation: result,
        message: "Escenario simulado con el mismo motor productivo. La autorización indicada solo pertenece a este ejemplo; no crea operaciones, cargos ni permisos reales."
    };
};
