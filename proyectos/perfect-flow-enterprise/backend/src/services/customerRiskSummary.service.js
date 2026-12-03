import { reportModel } from "./merchantDeployment.service.js";
import WithdrawalTransaction from "../models/source/FinancialWithdrawal.js";
import ReportRiskAlert from "../models/source/ReportRiskAlert.js";

/**
 * Añade la última evaluación con score registrada, sin recalcular ni alterar el riesgo.
 * Conserva customerRiskScore y riskEvaluatedAt: pertenecen al snapshot del perfil.
 * Los campos lastRisk* indican explícitamente la fuente y la fecha de la evidencia.
 * Una alerta informativa de primer depósito no sustituye una evaluación de retiro.
 * Leer o resolver una alerta tampoco elimina su evidencia del reporte de Clientes.
 */
export async function addCustomerRiskSummary(rows) {
    if (!rows.length) return;
    const owners = rows.map(row => ({
        clientId: row.clientId,
        websiteUsernameId: row.websiteUsernameId
    }));

    const [movements, alerts] = await Promise.all([
        reportModel(WithdrawalTransaction).aggregate([
            { $match: {
                $or: owners,
                "risk.score": { $type: "number", $gte: 0, $lte: 100 }
            } },
            { $project: {
                clientId: 1,
                websiteUsernameId: 1,
                sessionId: 1,
                evaluatedAt: { $ifNull: ["$risk.evaluatedAt", "$createdAt"] },
                score: "$risk.score",
                rawScore: "$risk.rawScore", effectiveScore: "$risk.effectiveScore", authorizationIds: "$risk.authorizationIds",
                status: "$risk.status",
                action: "$risk.action",
                policyVersion: "$risk.policyVersion",
                evaluatedRules: "$risk.evaluatedRules",
                totalRules: "$risk.totalRules",
                rules: "$risk.rules"
            } },
            { $sort: { evaluatedAt: -1, _id: -1 } },
            { $group: {
                _id: { clientId: "$clientId", user: "$websiteUsernameId" },
                latest: { $first: "$$ROOT" }
            } }
        ]).option({ maxTimeMS: 15000 }),
        reportModel(ReportRiskAlert).aggregate([
            { $match: {
                $and: [
                    { $or: owners },
                    { $or: [
                        { operationType: "withdrawal" },
                        { operationType: { $exists: false }, sessionId: { $type: "string", $ne: "" } }
                    ] }
                ],
                noticeType: { $in: [null, ""] },
                "evaluation.score": { $type: "number", $gte: 0, $lte: 100 }
            } },
            { $project: {
                clientId: 1,
                websiteUsernameId: 1,
                sessionId: 1,
                evaluatedAt: { $ifNull: ["$evaluation.evaluatedAt", "$createdAt"] },
                score: "$evaluation.score",
                rawScore: "$evaluation.rawScore", effectiveScore: "$evaluation.effectiveScore", authorizationIds: "$evaluation.authorizationIds",
                status: "$evaluation.status",
                action: "$evaluation.action",
                policyVersion: "$evaluation.policyVersion",
                evaluatedRules: "$evaluation.evaluatedRules",
                totalRules: "$evaluation.totalRules",
                rules: "$evaluation.rules"
            } },
            // Se ordena por evaluación, no por lectura, resolución ni updatedAt.
            { $sort: { evaluatedAt: -1, _id: -1 } },
            { $group: {
                _id: { clientId: "$clientId", user: "$websiteUsernameId" },
                latest: { $first: "$$ROOT" }
            } }
        ]).option({ maxTimeMS: 15000 })
    ]);

    for (const row of rows) {
        const candidates = [];
        const profile = {
            score: row.customerRiskScore,
            status: row.customerRiskCoverage,
            evaluatedAt: row.riskEvaluatedAt,
            source: "withdrawalprofiles",
            sourceLabel: "Perfil del cliente"
        };
        // En un empate se prefiere el perfil, luego el movimiento permanente.
        // Se conserva el score ya calculado: no se suman puntos de distintas reglas.
        if (hasDatedScore(profile)) candidates.push(profile);
        const movement = movements.find(group => belongsToCustomer(group, row));
        if (movement && hasDatedScore(movement.latest)) {
            candidates.push({
                ...movement.latest,
                source: "withdrawaltransactions",
                sourceLabel: "Evaluación del retiro"
            });
        }
        const alert = alerts.find(group => belongsToCustomer(group, row));
        if (alert && hasDatedScore(alert.latest)) {
            candidates.push({
                ...alert.latest,
                source: "riskalerts",
                sourceLabel: "Evaluación de alerta de retiro"
            });
        }
        // El score del perfil y los scores de retiros son métricas distintas.
        // No se sustituye un score de retiro por una reevaluación del perfil sin score.
        const withdrawalCandidates = candidates.filter(candidate =>
            candidate.source === "withdrawaltransactions" || candidate.source === "riskalerts"
        );
        withdrawalCandidates.sort((a, b) => new Date(b.evaluatedAt).getTime() - new Date(a.evaluatedAt).getTime());
        const latestWithdrawal = withdrawalCandidates[0] || null;
        row.latestWithdrawalRiskScore = latestWithdrawal?.score ?? null;
        row.latestWithdrawalRiskAction = latestWithdrawal?.action ?? null;
        row.latestWithdrawalRiskCoverage = latestWithdrawal?.status ?? null;
        row.latestWithdrawalRiskEvaluatedAt = latestWithdrawal?.evaluatedAt ?? null;
        row.latestWithdrawalRiskPolicyVersion = latestWithdrawal?.policyVersion ?? null;
        row.latestWithdrawalRiskEvaluatedRules = latestWithdrawal?.evaluatedRules ?? null;
        row.latestWithdrawalRiskTotalRules = latestWithdrawal?.totalRules ?? null;
        row.latestWithdrawalRiskSessionId = latestWithdrawal?.sessionId ?? null;
        row.latestWithdrawalRiskSource = latestWithdrawal?.sourceLabel ?? null;
        row.latestWithdrawalRiskDetails = latestWithdrawal ? {
            score: latestWithdrawal.score,
            rawScore: latestWithdrawal.rawScore ?? latestWithdrawal.score, effectiveScore: latestWithdrawal.effectiveScore ?? latestWithdrawal.score, authorizationIds: latestWithdrawal.authorizationIds || [],
            action: latestWithdrawal.action || null,
            status: latestWithdrawal.status || null,
            evaluatedAt: latestWithdrawal.evaluatedAt,
            sessionId: latestWithdrawal.sessionId || null,
            policyVersion: latestWithdrawal.policyVersion ?? null,
            evaluatedRules: latestWithdrawal.evaluatedRules ?? null,
            totalRules: latestWithdrawal.totalRules ?? null,
            rules: latestWithdrawal.rules || []
        } : null;
        candidates.sort((a, b) => new Date(b.evaluatedAt).getTime() - new Date(a.evaluatedAt).getTime());
        const latest = candidates[0] || null;
        row.lastRiskScore = latest?.score ?? null;
        row.lastRiskCoverage = latest?.status || "pending";
        row.lastRiskEvaluatedAt = latest?.evaluatedAt || null;
        row.lastRiskAction = latest?.action || null;
        row.lastRiskSource = latest?.source || null;
        row.lastRiskSourceLabel = latest?.sourceLabel || "Sin evaluación con score";
        row.lastRiskSessionId = latest?.sessionId || null;
        row.lastRiskPolicyVersion = latest?.policyVersion ?? null;
        row.lastRiskEvaluatedRules = latest?.evaluatedRules ?? null;
        row.lastRiskTotalRules = latest?.totalRules ?? null;
        row.lastRiskDetails = latest ? {
            score: latest.score,
            rawScore: latest.rawScore ?? latest.score, effectiveScore: latest.effectiveScore ?? latest.score,
            status: latest.status || "pending",
            action: latest.action || null,
            evaluatedAt: latest.evaluatedAt,
            source: latest.source,
            sourceLabel: latest.sourceLabel,
            sessionId: latest.sessionId || null,
            policyVersion: latest.policyVersion ?? null,
            evaluatedRules: latest.evaluatedRules ?? null,
            totalRules: latest.totalRules ?? null,
            rules: (latest.rules || []).map(rule => ({
                code: rule.code,
                label: rule.label,
                state: rule.state,
                points: rule.points,
                action: rule.action,
                explanation: rule.explanation, authorization: rule.authorization, authorizationId: rule.authorizationId, rawPoints: rule.rawPoints, rawAction: rule.rawAction
            }))
        } : null;
        row.lastRiskNote = latest
            ? "Última evaluación con score registrada. Conserva su fecha, cobertura y política; consultar este reporte no reevalúa ni aprueba retiros."
            : "No se encontró una evaluación fechada con score; la ausencia de evidencia no equivale a riesgo cero.";
    }
}

/** Un score cero es válido; null, texto vacío y fechas inválidas no lo son. */
function hasDatedScore(evaluation) {
    return typeof evaluation?.score === "number"
        && Number.isFinite(evaluation.score)
        && evaluation.score >= 0
        && evaluation.score <= 100
        && evaluation.evaluatedAt != null
        && Number.isFinite(new Date(evaluation.evaluatedAt).getTime());
}

/** El alcance es la pareja comercio-jugador, nunca el nombre del cliente. */
function belongsToCustomer(group, row) {
    return group._id.clientId === row.clientId && group._id.user === row.websiteUsernameId;
}
