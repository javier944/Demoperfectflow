import { previewRiskPolicy } from "../services/risk/riskPresentation.js";
import { calculateWithdrawalRisk } from "../services/risk/riskCalculation.js";
import { validateRiskPolicy, moneyToCents } from "../services/risk/riskPolicy.js";
import { getRiskPolicy } from "../services/risk/withdrawalRisk.service.js";
import { presentDemoRiskPolicy } from "../services/risk/riskDemoCases.js";
import { demoLabTargetMatches } from "../config/demoLab.js";

const demoRiskAvailable = clientId =>
    process.env.DEMO_LAB_RISK_ENABLED === "true" && demoLabTargetMatches(clientId);

export const readDemoRiskPolicy = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!demoRiskAvailable(req.perfectFlowClientId)) {
        return res.status(404).json({
            success: false,
            code: "DEMO_LAB_DISABLED",
            message: "El laboratorio de escenarios no está disponible en este entorno.",
            requestId: req.requestId,
            source: "perfect-flow",
        });
    }
    try {
        const policy = await getRiskPolicy(req.perfectFlowClientId);
        return res.status(200).json({
            success: true,
            code: "DEMO_LAB_RISK_POLICY",
            message: "Política de riesgo vigente del comercio.",
            source: "perfect-flow",
            requestId: req.requestId,
            data: presentDemoRiskPolicy(policy),
        });
    } catch (error) {
        console.error("DEMO_RISK_POLICY_ERROR", { type: error.name, requestId: req.requestId });
        return res.status(500).json({
            success: false,
            code: "DEMO_RISK_POLICY_ERROR",
            message: "No fue posible consultar las reglas de riesgo del comercio.",
            requestId: req.requestId,
            source: "perfect-flow",
        });
    }
};

/**
 * Compatibilidad con las primeras versiones del simulador de Backoffice.
 * Esas versiones solo utilizaban cuatro datos de ejemplo. Este adaptador
 * completa el contrato sample y llama al MISMO motor de riesgo productivo.
 * Jamás iguala aprobaciones con pagos: son conceptos diferentes.
 */
export const metricsForLegacyPreview = (sample, policy) => {
    const number = (key, fallback = 0, maximum = 100000000) => {
        const value = sample[key] === undefined ? fallback : sample[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum) {
            throw Object.assign(new Error("Valor inválido del escenario: " + key), { status: 400, code: "INVALID_RISK_SAMPLE" });
        }
        return value;
    };
    const count = (key, fallback = 0) => {
        const value = number(key, fallback, 10000);
        if (!Number.isInteger(value)) {
            throw Object.assign(new Error("El conteo debe ser entero: " + key), { status: 400, code: "INVALID_RISK_SAMPLE" });
        }
        return value;
    };
    const cents = (key, fallback = 0) => {
        const value = number(key, fallback);
        return value === 0 ? 0 : moneyToCents(value, key);
    };
    const depositCents = cents("deposits");
    const amountCents = moneyToCents(number("withdrawalAmount"), "withdrawalAmount");
    const clabe = sample.clabeSelected !== false;
    return {
        amountCents,
        currency: policy.currency,
        depositCents,
        depositsCount: count("depositsCount", depositCents ? 1 : 0),
        pendingCents: cents("pendingWithdrawals"),
        approvedCents: cents("approvedWithdrawals"),
        paidCents: cents("paidWithdrawals"),
        unknownWithdrawals: count("unknownWithdrawals"),
        sharedPlayers: count("sharedPlayers", 1),
        clabesCount: clabe ? 1 : 0,
        recentRequests: count("recentRequests", 1),
        historicalApprovedCount: count("historicalApprovedCount"),
        historicalPaidCount: count("historicalPaidCount"),
        historicalMedianCents: cents("historicalMedian") || null,
        recentDepositsCount: count("recentDepositsCount", depositCents ? 1 : 0),
        recentDepositCents: cents("recentDepositTotal", sample.deposits || 0),
        minutesSinceDeposit: sample.minutesSinceDeposit == null ? null : number("minutesSinceDeposit"),
        trustedRfcAvailable: sample.trustedRfcAvailable === true,
        sharedRfcProfiles: count("sharedRfcProfiles"),
        sharedDeviceAvailable: sample.sharedDeviceAvailable === true, sharedDeviceProfiles: count("sharedDeviceProfiles"),
        sharedIpAvailable: sample.sharedIpAvailable === true, sharedIpProfiles: count("sharedIpProfiles"),
        sharedMacAvailable: sample.sharedMacAvailable === true, sharedMacProfiles: count("sharedMacProfiles"),
        rfcSource: sample.trustedRfcAvailable === true ? "simulated_evidence" : null,
        accountHasApprovedWithdrawal: sample.accountHasApprovedWithdrawal === true,
        accountApprovedMaxCents: cents("accountApprovedMaximum"),
        accountHasPaidWithdrawal: sample.accountHasPaidWithdrawal === true,
        isFirstDeposit: depositCents > 0 ? true : null,
        depositContext: depositCents > 0 ? "first_recorded" : "no_related_deposit",
    };
};

/**
 * PREVISUALIZACIÓN DE RIESGO DEL LABORATORIO DEL DEMO.
 *
 * La credencial identifica al comercio configurado para el laboratorio y
 * la política se consulta en la base operativa de Perfect Flow.
 * No admite configuraciones ni acciones administrativas en el body.
 * No crea retiros, depósitos, autorizaciones ni eventos facturables.
 */
export const previewDemoRisk = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!demoRiskAvailable(req.perfectFlowClientId)) {
        return res.status(404).json({
            success: false,
            code: "DEMO_LAB_DISABLED",
            message: "El laboratorio de escenarios no está disponible en este entorno.",
            requestId: req.requestId,
            source: "perfect-flow",
        });
    }

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
        Object.keys(req.body).some(key => key !== "sample")) {
        return res.status(400).json({
            success: false,
            code: "DEMO_LAB_READ_ONLY",
            message: "Solo se aceptan datos de ejemplo. Las reglas se configuran en Backoffice.",
            requestId: req.requestId,
            source: "perfect-flow",
        });
    }

    if (!req.body.sample || typeof req.body.sample !== "object" ||
        Array.isArray(req.body.sample)) {
        return res.status(400).json({
            success: false,
            code: "INVALID_RISK_SAMPLE",
            message: "Indica los datos del escenario de riesgo.",
            requestId: req.requestId,
            source: "perfect-flow",
        });
    }

    try {
        // El clientId proviene de la credencial comprobada por clientApiKey.
        const policy = await getRiskPolicy(req.perfectFlowClientId);
        const result = previewRiskPolicy({
            settings: policy.settings,
            sample: req.body.sample,
        });
        if (!result.evaluation?.metrics) {
            // Adaptador de escenarios para el motor anterior: sin alterar sus
            // umbrales ni reemplazar las decisiones productivas.
            const settings = validateRiskPolicy(policy.settings);
            const metrics = metricsForLegacyPreview(req.body.sample, settings);
            const evaluation = calculateWithdrawalRisk(settings, metrics);
            evaluation.metrics = metrics;
            result.evaluation = evaluation;
            result.message = "Evaluación del motor vigente con métricas de ejemplo. Esta versión no simula autorizaciones administrativas previas.";
            result.compatibilityMode = true;
        }
        const response = {
            success: true,
            code: "DEMO_LAB_RISK_PREVIEW",
            message: "Evaluación realizada con la política vigente del comercio.",
            source: "perfect-flow",
            requestId: req.requestId,
            data: {
                ...result,
                policyVersion: policy.version,
                readOnly: true,
            },
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const known = Number.isInteger(error.status) && error.status >= 400 && error.status < 500;
        if (!known) console.error("DEMO_RISK_PREVIEW_ERROR", { type: error.name, requestId: req.requestId });
        const response = {
            success: false,
            code: known ? error.code || "INVALID_RISK_SAMPLE" : "DEMO_RISK_PREVIEW_ERROR",
            message: known ? error.message : "No fue posible evaluar el escenario de riesgo.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(known ? error.status : 500).json(response);
    }
};
