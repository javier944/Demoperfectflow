/** Evaluación de riesgo independiente de producción (reutiliza el motor de reglas vigente sin depender de demo-lab). */
import { randomUUID } from "node:crypto";
import ProcessEvent from "../models/ProcessEvent.js";
import { getRiskPolicy } from "../services/risk/withdrawalRisk.service.js";
import { validateRiskPolicy } from "../services/risk/riskPolicy.js";
import { calculateWithdrawalRisk } from "../services/risk/riskCalculation.js";
import { previewRiskPolicy } from "../services/risk/riskPresentation.js";
import { metricsForLegacyPreview } from "./demoLab.controller.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;

export const evaluateStandaloneRisk = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
        const clientId = req.perfectFlowClientId;
        await assertCommercialCapabilityEnabled(clientId, { serviceId: "risk_evaluation" });

        const idempotencyKey = req.get("Idempotency-Key");
        if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey)) {
            return res.status(400).json({
                success: false,
                code: "IDEMPOTENCY_KEY_REQUIRED",
                message: "Envía Idempotency-Key de 8 a 128 caracteres.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_RISK_EVALUATION_BODY",
                message: "Indica los parámetros de evaluación de riesgo.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const websiteUsernameId = typeof body.websiteUsernameId === "string" ? body.websiteUsernameId.trim() : "";
        if (!websiteUsernameId || !SAFE_ID.test(websiteUsernameId)) {
            return res.status(400).json({
                success: false,
                code: "WEBSITE_USERNAME_ID_REQUIRED",
                message: "websiteUsernameId válido es requerido.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const inputMetrics = body.metrics && typeof body.metrics === "object" && !Array.isArray(body.metrics)
            ? body.metrics
            : null;
        if (!inputMetrics) {
            return res.status(400).json({
                success: false,
                code: "RISK_METRICS_REQUIRED",
                message: "Indica el objeto metrics con los valores a evaluar.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const policy = await getRiskPolicy(clientId);
        let evaluation;
        let currency = policy?.settings?.currency || "MXN";
        const preview = previewRiskPolicy({ settings: policy.settings, sample: inputMetrics });
        if (preview?.evaluation?.metrics) {
            evaluation = preview.evaluation;
        } else {
            const settings = validateRiskPolicy(policy.settings);
            currency = settings.currency;
            const normalizedMetrics = metricsForLegacyPreview(inputMetrics, settings);
            evaluation = calculateWithdrawalRisk(settings, normalizedMetrics);
        }
        const evaluationId = randomUUID();
        const now = new Date();

        try {
            await ProcessEvent.create({
                eventId: randomUUID(),
                occurredAt: now,
                clientId,
                websiteUsernameId,
                requestId: req.requestId || null,
                operationId: evaluationId,
                process: "standalone_risk_evaluation",
                phase: "evaluated",
                status: evaluation.action || "allow",
                code: "RISK_EVALUATION_COMPLETED",
                message: `Evaluación de riesgo independiente resuelta con acción ${evaluation.action || "allow"}.`,
                severity: ["review", "reject"].includes(evaluation.action) ? "error" : "info"
            });
        } catch {
            // No bloquear la respuesta si falla el registro informativo.
        }

        const payload = {
            success: true,
            code: "RISK_EVALUATION_COMPLETED",
            message: "Evaluación de riesgo completada con la política vigente del comercio.",
            data: {
                evaluationId,
                clientId,
                websiteUsernameId,
                policyVersion: policy.version ?? 0,
                evaluatedAtUtc: now.toISOString(),
                action: evaluation.action,
                score: evaluation.score,
                reasons: evaluation.reasons || [],
                currency
            },
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: payload.code, action: evaluation.action };
        return res.status(200).json(payload);
    } catch (error) {
        const controlled = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 && typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_RISK_EVALUATION_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const payload = {
            success: false,
            code: controlled ? error.code : "RISK_EVALUATION_ERROR",
            message: controlled ? error.message : "No fue posible ejecutar la evaluación de riesgo.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = payload;
        return res.status(controlled ? error.status : 500).json(payload);
    }
};
