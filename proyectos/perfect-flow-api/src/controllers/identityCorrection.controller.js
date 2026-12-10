/** Controlador interno de Backoffice para consultar y resolver propuestas de corrección de identidad. */
import {
    listIdentityCorrections,
    getIdentityCorrectionDetail,
    getIdentityCorrectionEvidence,
    resolveIdentityCorrection
} from "../services/identityCorrection.service.js";
import {
    OPERATOR_ASSERTION_HEADER,
    verifyBackofficeOperatorAssertion,
    resolveOperatorAssertionSecretForClient
} from "../utils/backofficeOperatorAssertion.js";

/** Lista propuestas de corrección de identidad acotadas al comercio autorizado. */
export const listIdentityCorrectionsController = async (req, res) => {
    try {
        const clientId = req.backofficeAuthScope === "merchant"
            ? req.backofficeClientId
            : String(req.query?.clientId || req.body?.clientId || "").trim();
        if (!clientId) {
            const response = {
                success: false,
                code: "CLIENT_ID_REQUIRED",
                message: "clientId es requerido.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const page = Number(req.query?.page ?? 1);
        const limit = Number(req.query?.limit ?? 50);
        if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
            const response = {
                success: false,
                code: "INVALID_PAGINATION",
                message: "page debe ser 1..10000 y limit 1..100.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const data = await listIdentityCorrections({
            clientId,
            status: req.query?.status ? String(req.query.status).trim() : null,
            websiteUsernameId: req.query?.websiteUsernameId ? String(req.query.websiteUsernameId).trim() : null,
            page,
            limit
        });
        const response = {
            success: true,
            code: "OK",
            data,
            message: "Propuestas de corrección consultadas correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: "OK", count: data.items.length };
        return res.status(200).json(response);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("IDENTITY_CORRECTION_CONTROLLER_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible procesar la corrección de identidad.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(controlled ? error.status : 500).json(response);
    }
};

/** Consulta el detalle de una propuesta de corrección de identidad. */
export const getIdentityCorrectionController = async (req, res) => {
    try {
        const clientId = req.backofficeAuthScope === "merchant"
            ? req.backofficeClientId
            : String(req.query?.clientId || req.body?.clientId || "").trim();
        const correctionId = String(req.params.correctionId || "").trim();
        if (!clientId || !correctionId) {
            const response = {
                success: false,
                code: "INVALID_CORRECTION_LOOKUP",
                message: "Comercio y correctionId son requeridos.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const data = await getIdentityCorrectionDetail({ clientId, correctionId });
        const response = {
            success: true,
            code: "OK",
            data,
            message: "Detalle de corrección consultado correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: "OK", status: data.status };
        return res.status(200).json(response);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("IDENTITY_CORRECTION_CONTROLLER_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible procesar la corrección de identidad.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(controlled ? error.status : 500).json(response);
    }
};

/** Consulta la evidencia autorizada de una propuesta de corrección de identidad. */
export const getIdentityCorrectionEvidenceController = async (req, res) => {
    try {
        const clientId = req.backofficeAuthScope === "merchant"
            ? req.backofficeClientId
            : String(req.query?.clientId || req.body?.clientId || "").trim();
        const correctionId = String(req.params.correctionId || "").trim();
        if (!clientId || !correctionId) {
            const response = {
                success: false,
                code: "INVALID_CORRECTION_LOOKUP",
                message: "Comercio y correctionId son requeridos.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const data = await getIdentityCorrectionEvidence({ clientId, correctionId });
        const response = {
            success: true,
            code: "OK",
            data,
            message: "Evidencia autorizada consultada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: "OK", status: data.status };
        return res.status(200).json(response);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("IDENTITY_CORRECTION_CONTROLLER_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible procesar la corrección de identidad.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(controlled ? error.status : 500).json(response);
    }
};

/** Resuelve (aprueba o rechaza) una propuesta de corrección verificando la aserción firmada del operador. */
export const decideIdentityCorrectionController = async (req, res) => {
    try {
        const allowedKeys = new Set([
            "clientId", "decision", "operatorId", "operatorRole", "reason",
            "expectedProfileVersion", "expectedProfileFingerprint"
        ]);
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !allowedKeys.has(key))) {
            const response = {
                success: false,
                code: "INVALID_CORRECTION_DECISION_BODY",
                message: "La solicitud contiene campos no permitidos.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const clientId = req.backofficeClientId;
        const correctionId = String(req.params.correctionId || "").trim();
        const signingSecret = await resolveOperatorAssertionSecretForClient(clientId);
        const verifiedOperator = verifyBackofficeOperatorAssertion(req.get(OPERATOR_ASSERTION_HEADER), {
            expectedClientId: clientId,
            expectedAction: "identity_correction_decision",
            expectedTargetId: correctionId,
            secret: signingSecret
        });
        if (
            (body.operatorId !== undefined && String(body.operatorId).trim() !== verifiedOperator.operatorId) ||
            (body.operatorRole !== undefined && String(body.operatorRole).trim().toLowerCase() !== verifiedOperator.operatorRole)
        ) {
            const response = {
                success: false,
                code: "OPERATOR_ASSERTION_MISMATCH",
                message: "El operador o rol enviados no coinciden con la aserción criptográfica verificada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        const data = await resolveIdentityCorrection({
            clientId,
            correctionId,
            decision: body.decision,
            operatorId: verifiedOperator.operatorId,
            operatorRole: verifiedOperator.operatorRole,
            operatorAttributionMode: "signed_assertion",
            reason: body.reason,
            expectedProfileVersion: body.expectedProfileVersion,
            expectedProfileFingerprint: body.expectedProfileFingerprint,
            requestId: req.requestId
        });
        const response = {
            success: true,
            code: data.correction.status === "applied" ? "IDENTITY_CORRECTION_APPLIED" : "IDENTITY_CORRECTION_REJECTED",
            data: {
                correction: data.correction,
                accountEligible: data.accountEligible,
                rfcConfirmationRequired: data.rfcConfirmationRequired,
                checkStatus: data.checkStatus
            },
            message: data.correction.status === "applied"
                ? "Corrección de identidad aplicada y reevaluada correctamente."
                : "Propuesta de corrección rechazada. El perfil se conservó sin cambios.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: response.code, status: data.correction.status };
        return res.status(200).json(response);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("IDENTITY_CORRECTION_CONTROLLER_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_CORRECTION_ERROR",
            message: controlled ? error.message : "No fue posible procesar la corrección de identidad.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(controlled ? error.status : 500).json(response);
    }
};
