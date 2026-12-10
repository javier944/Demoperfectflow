/** Controlador de Backoffice para consultar y resolver propuestas de corrección de identidad con aserción firmada. */
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { recordAudit } from "../services/audit.service.js";
import { OPERATOR_ASSERTION_HEADER, signOperatorAssertion } from "../utils/operatorAssertion.js";

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const VALID_STATUSES = new Set(["collecting", "pending_review", "applied", "rejected", "superseded"]);
const SAFE_USER = /^[^\x00-\x1f\x7f]{1,120}$/;

/** Lista propuestas de corrección de identidad del comercio del Backoffice. */
export const listIdentityCorrections = async (req, res) => {
    try {
        const params = new URLSearchParams();
        if (req.query?.status) {
            const status = String(req.query.status).trim();
            if (!VALID_STATUSES.has(status)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_CORRECTION_STATUS",
                    message: "Estado de corrección no permitido.",
                    data: null,
                    requestId: req.requestId
                });
            }
            params.set("status", status);
        }
        if (req.query?.websiteUsernameId) {
            const user = String(req.query.websiteUsernameId).trim();
            if (!SAFE_USER.test(user)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_CUSTOMER_FILTER",
                    message: "Filtro de usuario inválido.",
                    data: null,
                    requestId: req.requestId
                });
            }
            params.set("websiteUsernameId", user);
        }
        if (req.query?.page !== undefined) params.set("page", String(req.query.page).trim());
        if (req.query?.limit !== undefined) params.set("limit", String(req.query.limit).trim());
        const query = params.toString() ? `?${params.toString()}` : "";
        const upstream = await callPerfectFlow(`/identity-corrections${query}`);
        return res.status(200).json({
            success: true,
            code: upstream.code || "OK",
            message: upstream.message || "Propuestas consultadas correctamente.",
            data: upstream.data,
            requestId: req.requestId
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("BACKOFFICE_IDENTITY_CORRECTION_ERROR", { requestId: req.requestId, name: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible consultar o resolver la corrección de identidad.",
            data: null,
            requestId: req.requestId
        });
    }
};

/** Consulta el detalle de una propuesta de corrección de identidad. */
export const getIdentityCorrection = async (req, res) => {
    try {
        const correctionId = String(req.params.correctionId || "").trim();
        if (!UUID_RE.test(correctionId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_ID",
                message: "Identificador de corrección inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const upstream = await callPerfectFlow(`/identity-corrections/${encodeURIComponent(correctionId)}`);
        return res.status(200).json({
            success: true,
            code: upstream.code || "OK",
            message: upstream.message || "Detalle consultado correctamente.",
            data: upstream.data,
            requestId: req.requestId
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("BACKOFFICE_IDENTITY_CORRECTION_ERROR", { requestId: req.requestId, name: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible consultar o resolver la corrección de identidad.",
            data: null,
            requestId: req.requestId
        });
    }
};

/** Consulta la evidencia autorizada de una propuesta de corrección de identidad. */
export const getIdentityCorrectionEvidence = async (req, res) => {
    try {
        const correctionId = String(req.params.correctionId || "").trim();
        if (!UUID_RE.test(correctionId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_ID",
                message: "Identificador de corrección inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const upstream = await callPerfectFlow(`/identity-corrections/${encodeURIComponent(correctionId)}/evidence`);
        return res.status(200).json({
            success: true,
            code: upstream.code || "OK",
            message: upstream.message || "Evidencia autorizada consultada correctamente.",
            data: upstream.data,
            requestId: req.requestId
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("BACKOFFICE_IDENTITY_CORRECTION_ERROR", { requestId: req.requestId, name: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible consultar o resolver la corrección de identidad.",
            data: null,
            requestId: req.requestId
        });
    }
};

/** Registra la decisión firmada del operador de Backoffice sobre una corrección de identidad. */
export const decideIdentityCorrection = async (req, res) => {
    try {
        const correctionId = String(req.params.correctionId || "").trim();
        if (!UUID_RE.test(correctionId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_ID",
                message: "Identificador de corrección inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const allowedKeys = new Set(["decision", "reason", "expectedProfileVersion", "expectedProfileFingerprint"]);
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => !allowedKeys.has(k))) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_DECISION_BODY",
                message: "La solicitud contiene campos no permitidos.",
                data: null,
                requestId: req.requestId
            });
        }
        const decision = typeof body.decision === "string" ? body.decision.trim().toLowerCase() : "";
        const reason = typeof body.reason === "string" ? body.reason.trim() : "";
        const expectedProfileVersion = body.expectedProfileVersion;
        const expectedProfileFingerprint = typeof body.expectedProfileFingerprint === "string" ? body.expectedProfileFingerprint.trim() : "";
        if (!["approve", "reject"].includes(decision)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_DECISION",
                message: "La decisión debe ser approve o reject.",
                data: null,
                requestId: req.requestId
            });
        }
        if (reason.length < 10 || reason.length > 500) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CORRECTION_REASON",
                message: "Indica un motivo documentado de 10 a 500 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!Number.isInteger(expectedProfileVersion) || expectedProfileVersion < 0 || !/^[a-f0-9]{64}$/i.test(expectedProfileFingerprint)) {
            return res.status(400).json({
                success: false,
                code: "EXPECTED_PROFILE_LOCK_REQUIRED",
                message: "Recarga el detalle vigente antes de resolver la propuesta.",
                data: null,
                requestId: req.requestId
            });
        }

        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        const operatorId = String(req.user?.id || req.user?._id || req.user?.userId || req.user?.username || "").trim();
        const operatorName = String(req.user?.username || req.user?.name || "").trim() || null;
        const operatorRole = String(req.user?.role || "").trim().toLowerCase();
        const assertion = signOperatorAssertion({
            clientId,
            operatorId,
            operatorRole,
            action: "identity_correction_decision",
            targetId: correctionId
        });

        const upstream = await callPerfectFlow(`/identity-corrections/${encodeURIComponent(correctionId)}/decision`, {
            method: "PATCH",
            extraHeaders: { [OPERATOR_ASSERTION_HEADER]: assertion },
            body: {
                decision,
                operatorId,
                operatorRole,
                reason,
                expectedProfileVersion,
                expectedProfileFingerprint
            }
        });

        let auditStatus = "recorded";
        try {
            await recordAudit({
                req,
                action: decision === "approve" ? "identity_correction_approved" : "identity_correction_rejected",
                target: correctionId,
                details: {
                    decision,
                    operatorId,
                    operatorName,
                    status: upstream.data?.correction?.status || null,
                    accountEligible: upstream.data?.accountEligible ?? null,
                    checkStatus: upstream.data?.checkStatus || null
                }
            });
        } catch (auditError) {
            auditStatus = "pending_reconciliation";
            console.error("BACKOFFICE_IDENTITY_CORRECTION_AUDIT_PENDING", {
                requestId: req.requestId,
                correctionId,
                operatorId,
                decision,
                errorType: auditError?.name || "Error"
            });
        }

        return res.status(200).json({
            success: true,
            code: upstream.code || "OK",
            message: auditStatus === "recorded"
                ? (upstream.message || "Decisión registrada correctamente.")
                : `${upstream.message || "Decisión confirmada en Perfect Flow."} La bitácora local quedó pendiente de conciliación; no reintentes la decisión.`,
            data: {
                ...upstream.data,
                auditStatus
            },
            requestId: req.requestId
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("BACKOFFICE_IDENTITY_CORRECTION_ERROR", { requestId: req.requestId, name: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible consultar o resolver la corrección de identidad.",
            data: null,
            requestId: req.requestId
        });
    }
};
