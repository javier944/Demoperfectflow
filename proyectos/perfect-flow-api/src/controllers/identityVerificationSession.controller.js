/** Controlador HTTP para sesiones compuestas de verificación de identidad independientes de PLD (API comercio + portal usuario). */
import {
    createIdentityVerificationSession,
    getIdentityVerificationSession,
    executeIdentitySessionStep,
    closeIdentityVerificationSession,
    retryIdentitySessionNotification,
    authorizeIdentitySessionPortal
} from "../services/identityVerificationSession.service.js";
import { publicBaseUrl } from "../utils/publicUrl.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";

const portalToken = req => /^Bearer ([a-f0-9]{64})$/.exec(req.get("Authorization") || "")?.[1] || null;

const respondError = (req, res, error, portal = false) => {
    const controlled = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 && typeof error?.code === "string";
    if (!controlled) {
        console.error("IDENTITY_SESSION_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
    }
    const payload = {
        success: false,
        code: controlled ? error.code : "IDENTITY_SESSION_ERROR",
        message: controlled
            ? (portal ? publicIdentityMessage(error, error.message) : error.message)
            : "No fue posible procesar la sesión de identidad.",
        data: null,
        requestId: req.requestId,
        source: "perfect-flow"
    };
    if (res.locals) res.locals.processResult = payload;
    return res.status(controlled ? error.status : 500).json(payload);
};

export const postIdentityVerificationSession = async (req, res) => {
    try {
        const result = await createIdentityVerificationSession({
            clientId: req.perfectFlowClientId,
            idempotencyKey: req.get("Idempotency-Key"),
            body: req.body,
            requestId: req.requestId,
            baseUrl: publicBaseUrl(req)
        });
        const payload = {
            success: true,
            code: result.reused ? "IDENTITY_SESSION_REUSED" : "IDENTITY_SESSION_CREATED",
            data: result.session,
            message: result.reused ? "Sesión de identidad recuperada por idempotencia." : "Sesión de identidad creada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: payload.code, sessionId: result.session.sessionId };
        return res.status(result.reused ? 200 : 201).json(payload);
    } catch (error) {
        return respondError(req, res, error);
    }
};

export const readIdentityVerificationSession = async (req, res) => {
    try {
        const session = await getIdentityVerificationSession({
            clientId: req.perfectFlowClientId,
            sessionId: String(req.params.sessionId || "").trim(),
            baseUrl: publicBaseUrl(req)
        });
        const payload = {
            success: true,
            code: "OK",
            data: session,
            message: "Sesión de identidad consultada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: "OK", status: session.status };
        return res.status(200).json(payload);
    } catch (error) {
        return respondError(req, res, error);
    }
};

export const postIdentityVerificationSessionStep = async (req, res) => {
    try {
        const result = await executeIdentitySessionStep({
            clientId: req.perfectFlowClientId,
            sessionId: String(req.params.sessionId || "").trim(),
            serviceId: String(req.params.serviceId || "").trim(),
            body: req.body,
            baseUrl: publicBaseUrl(req)
        });
        const payload = {
            success: true,
            code: result.reused ? "IDENTITY_SESSION_STEP_REUSED" : "IDENTITY_SESSION_STEP_EXECUTED",
            data: {
                session: result.session,
                step: result.step,
                ...(result.liveness ? { liveness: result.liveness } : {})
            },
            message: "Paso de verificación procesado dentro de la sesión.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: payload.code, status: result.session.status };
        return res.status(200).json(payload);
    } catch (error) {
        return respondError(req, res, error);
    }
};

export const postCloseIdentityVerificationSession = async (req, res) => {
    try {
        const session = await closeIdentityVerificationSession({
            clientId: req.perfectFlowClientId,
            sessionId: String(req.params.sessionId || "").trim()
        });
        const payload = {
            success: true,
            code: "IDENTITY_SESSION_CLOSED",
            data: session,
            message: "Sesión de identidad cerrada.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: payload.code, status: session.status };
        return res.status(200).json(payload);
    } catch (error) {
        return respondError(req, res, error);
    }
};

export const postRetryIdentitySessionNotification = async (req, res) => {
    try {
        const session = await retryIdentitySessionNotification({
            clientId: req.perfectFlowClientId,
            sessionId: String(req.params.sessionId || "").trim()
        });
        const payload = {
            success: true,
            code: "IDENTITY_SESSION_NOTIFICATION_RETRY",
            data: session,
            message: session.notificationStatus === "delivered"
                ? "Notificación de sesión confirmada."
                : "La notificación continúa pendiente de entrega.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: true, code: payload.code, notificationStatus: session.notificationStatus };
        return res.status(200).json(payload);
    } catch (error) {
        return respondError(req, res, error);
    }
};

// --- Endpoints del portal público autenticado por token de sesión (marca Perfect Flow, sin nombres de proveedor) ---

export const getPortalIdentitySessionState = async (req, res) => {
    try {
        const auth = await authorizeIdentitySessionPortal(String(req.params.sessionId || "").trim(), portalToken(req));
        const session = await getIdentityVerificationSession({
            clientId: auth.clientId,
            sessionId: auth.sessionId,
            baseUrl: publicBaseUrl(req),
            publicPortal: true
        });
        return res.status(200).json({
            success: true,
            code: "OK",
            data: session,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        return respondError(req, res, error, true);
    }
};

export const postPortalIdentitySessionStep = async (req, res) => {
    try {
        const auth = await authorizeIdentitySessionPortal(String(req.params.sessionId || "").trim(), portalToken(req));
        const result = await executeIdentitySessionStep({
            clientId: auth.clientId,
            sessionId: auth.sessionId,
            serviceId: String(req.params.serviceId || "").trim(),
            body: req.body,
            baseUrl: publicBaseUrl(req),
            publicPortal: true
        });
        return res.status(200).json({
            success: true,
            code: result.reused ? "IDENTITY_SESSION_STEP_REUSED" : "IDENTITY_SESSION_STEP_EXECUTED",
            data: {
                session: result.session,
                step: result.step,
                ...(result.liveness ? { liveness: result.liveness } : {})
            },
            message: "Paso procesado correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        return respondError(req, res, error, true);
    }
};

export const postPortalIdentitySessionClose = async (req, res) => {
    try {
        const auth = await authorizeIdentitySessionPortal(String(req.params.sessionId || "").trim(), portalToken(req));
        const session = await closeIdentityVerificationSession({
            clientId: auth.clientId,
            sessionId: auth.sessionId,
            publicPortal: true
        });
        return res.status(200).json({
            success: true,
            code: "IDENTITY_SESSION_CLOSED",
            data: session,
            message: "Sesión de verificación cerrada.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        return respondError(req, res, error, true);
    }
};
