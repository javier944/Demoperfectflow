import { closeWithdrawalSession, closeVerificationSession } from "../services/sessionClose.service.js";

/** Cierra el acceso del comercio autenticado sin alterar pagos confirmados. */
export async function closeMerchantWithdrawal(req, res) {
    try {
        const sessionId = req.params.sessionId;
        if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
            const response = {
                success: false,
                code: "SESSION_NOT_FOUND",
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(404).json(response);
        }
        const websiteUsernameId = req.body?.websiteUsernameId;
        if (typeof websiteUsernameId !== "string" || !websiteUsernameId.trim()) {
            const response = {
                success: false,
                code: "CUSTOMER_REQUIRED",
                message: "Indica el usuario de la sesión.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const portalKey = req.body.portalKey;
        if (portalKey != null && (typeof portalKey !== "string" || !/^[0-9a-f-]{36}$/i.test(portalKey))) {
            const response = {
                success: false,
                code: "INVALID_PORTAL_KEY",
                message: "Referencia de portal inválida.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const filter = {
            sessionId,
            clientId: req.perfectFlowClientId,
            websiteUsernameId,
            portalKey: portalKey || null
        };
        await closeWithdrawalSession(filter);
        const response = {
            success: true,
            code: "SESSION_CLOSED",
            message: "La sesión se cerró.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        const response = {
            success: false,
            code: known ? error.code : "INTERNAL_ERROR",
            message: known ? error.message : "No fue posible cerrar la sesión.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(known ? error.status : 500).json(response);
    }
}

/** Cierra el acceso del comercio autenticado sin alterar pagos confirmados. */
export async function closeMerchantVerification(req, res) {
    try {
        const sessionId = req.params.sessionId;
        if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
            const response = {
                success: false,
                code: "SESSION_NOT_FOUND",
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(404).json(response);
        }
        const websiteUsernameId = req.body?.websiteUsernameId;
        if (typeof websiteUsernameId !== "string" || !websiteUsernameId.trim()) {
            const response = {
                success: false,
                code: "CUSTOMER_REQUIRED",
                message: "Indica el usuario de la sesión.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        const filter = {
            sessionId,
            clientId: req.perfectFlowClientId,
            websiteUsernameId
        };
        await closeVerificationSession(filter);
        const response = {
            success: true,
            code: "SESSION_CLOSED",
            message: "La sesión se cerró.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        const response = {
            success: false,
            code: known ? error.code : "INTERNAL_ERROR",
            message: known ? error.message : "No fue posible cerrar la sesión.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(known ? error.status : 500).json(response);
    }
}

/** Cierra el acceso del portal público sin alterar pagos confirmados. */
export async function closeWithdrawalPortal(req, res) {
    try {
        const sessionId = req.params.sessionId;
        if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
            const response = {
                success: false,
                code: "SESSION_NOT_FOUND",
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(404).json(response);
        }
        const filter = {
            $or: [{
                portalKey: sessionId
            }, {
                sessionId,
                portalKey: null
            }]
        };
        await closeWithdrawalSession(filter);
        const response = {
            success: true,
            code: "SESSION_CLOSED",
            message: "La sesión se cerró.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        const response = {
            success: false,
            code: known ? error.code : "INTERNAL_ERROR",
            message: known ? error.message : "No fue posible cerrar la sesión.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(known ? error.status : 500).json(response);
    }
}

/** Cierra el acceso del portal público sin alterar pagos confirmados. */
export async function closeVerificationPortal(req, res) {
    try {
        const sessionId = req.params.sessionId;
        if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
            const response = {
                success: false,
                code: "SESSION_NOT_FOUND",
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(404).json(response);
        }
        const filter = {
            sessionId
        };
        await closeVerificationSession(filter);
        const response = {
            success: true,
            code: "SESSION_CLOSED",
            message: "La sesión se cerró.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const known = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        const response = {
            success: false,
            code: known ? error.code : "INTERNAL_ERROR",
            message: known ? error.message : "No fue posible cerrar la sesión.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        res.locals.processResult = response;
        return res.status(known ? error.status : 500).json(response);
    }
}
