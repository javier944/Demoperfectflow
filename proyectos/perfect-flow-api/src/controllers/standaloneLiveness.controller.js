import { StandaloneLivenessService } from "../services/standaloneLiveness.service.js";
import { publicBaseUrl } from "../utils/publicUrl.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";

const service = new StandaloneLivenessService();

/** Crea una sesión independiente de prueba de vida para el comercio autenticado. */
export const createLiveness = async (req, res) => {
    try {
        const data = await service.create({
            clientId: req.perfectFlowClientId,
            body: req.body,
            idempotencyKey: req.get("Idempotency-Key"),
            baseUrl: publicBaseUrl(req)
        });
        // No registrar el enlace privado ni las credenciales temporales.
        return res.status(201).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled ? error.message : "No se pudo confirmar la prueba de vida.",
            data: controlled && error.data ? error.data : null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el estado de una sesión independiente de prueba de vida del comercio. */
export const getLiveness = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const data = await service.status(req.perfectFlowClientId, sessionId);
        return res.status(200).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled ? error.message : "No se pudo confirmar la prueba de vida.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Cancela un borrador prepared de prueba de vida del comercio y conserva capturas ya iniciadas. */
export const closeLiveness = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const keys = Object.keys(body);
        if (keys.some(key => key !== "websiteUsernameId")) {
            return res.status(400).json({
                success: false,
                code: "LIVENESS_INVALID_BODY",
                message: "Solo se permite el campo opcional websiteUsernameId.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const { websiteUsernameId } = body;
        if (websiteUsernameId !== undefined && (typeof websiteUsernameId !== "string" || !websiteUsernameId.trim() || websiteUsernameId.length > 128)) {
            return res.status(400).json({
                success: false,
                code: "LIVENESS_INVALID_BODY",
                message: "websiteUsernameId no es válido.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const data = await service.close(req.perfectFlowClientId, sessionId, {
            websiteUsernameId: websiteUsernameId || null
        });
        return res.status(200).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled ? error.message : "No se pudo cerrar la prueba de vida.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el estado público de captura desde el portal autenticado por token de sesión. */
export const getLivenessState = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const sessionToken = /^Bearer ([a-f0-9]{64})$/.exec(req.get("Authorization") || "")?.[1];
        let baseUrl = null;
        try {
            baseUrl = publicBaseUrl(req);
        } catch {
            baseUrl = null;
        }
        const data = await service.state(sessionId, sessionToken, { baseUrl });
        return res.status(200).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No se pudo confirmar la prueba de vida.")
                : "No se pudo confirmar la prueba de vida.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Inicia la captura biométrica guiada (motor interno ONNX o AWS) en el portal de liveness. */
export const startLiveness = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const sessionToken = /^Bearer ([a-f0-9]{64})$/.exec(req.get("Authorization") || "")?.[1];
        const data = await service.start(sessionId, sessionToken, req.body);
        return res.status(200).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No se pudo confirmar la prueba de vida.")
                : "No se pudo confirmar la prueba de vida.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Evalúa y confirma el resultado final de la captura de prueba de vida. */
export const getLivenessResult = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const sessionToken = /^Bearer ([a-f0-9]{64})$/.exec(req.get("Authorization") || "")?.[1];
        const data = await service.result(sessionId, sessionToken, req.body);
        return res.status(200).json({
            success: true,
            code: "LIVENESS_SESSION",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No se pudo confirmar la prueba de vida.")
                : "No se pudo confirmar la prueba de vida.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};
