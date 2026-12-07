import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Catálogo y rutas ejecutables del despliegue seleccionado; el API no entrega credenciales. */
export const getProviderServices = async (req, res) => {
    try {
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const clientId = req.query.clientId?.trim();
        if (!clientId) return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para consultar sus servicios.", requestId: req.requestId });
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        const result = await callPerfectFlow("/provider-services?clientId=" + encodeURIComponent(clientId), { clientId });
        const data = result.data;
        if (!Array.isArray(data?.catalog) || !Array.isArray(data?.services) || !Array.isArray(data?.warnings)) {
            return res.status(502).json({ success: false, code: "PROVIDER_SERVICES_INVALID_RESPONSE", message: "No fue posible confirmar el catálogo del despliegue.", requestId: req.requestId, upstreamRequestId: result.requestId });
        }
        return res.status(200).json({
            success: true,
            code: result.code,
            data: {
                catalog: data.catalog,
                services: data.services,
                warnings: data.warnings,
                configurationVersion: data.configurationVersion,
                identityConfigurationVersion: data.identityConfigurationVersion
            },
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("GETPROVIDERSERVICES_ERROR", { requestId: req.requestId, code: error.code });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false, code: error.code || "PROVIDER_SERVICES_ERROR",
            message: error.code ? error.message : "No fue posible consultar los servicios del despliegue.",
            requestId: req.requestId, upstreamRequestId: error.upstreamRequestId
        });
    }
};
/** Consulta configuración sin exponer claves. */
export const getValidationProviders = async (req, res) => {
    try {
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const clientId = req.query.clientId?.trim();
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para consultar sus proveedores.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const result = await callPerfectFlow("/validation-providers", { clientId });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("GETVALIDATIONPROVIDERS_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No fue posible consultar proveedores.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};

/** Consulta quién cambió cada versión y sus diferencias. */
export const getValidationProviderChanges = async (req, res) => {
    try {
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const clientId = req.query.clientId?.trim();
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para consultar el historial de proveedores.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const result = await callPerfectFlow("/validation-providers/history?page=" + encodeURIComponent(req.query.page || "1"), { clientId });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("GETVALIDATIONPROVIDERCHANGES_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No fue posible consultar proveedores.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};

/** Sobrescribe cualquier actor enviado por el navegador con la identidad autenticada del servidor. */
export const saveValidationProviders = async (req, res) => {
    try {
        if (req.user?.role !== "admin") return res.status(403).json({
            success: false,
            code: "ROLE_FORBIDDEN",
            message: "Solo un administrador puede cambiar proveedores.",
            requestId: req.requestId
        });
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        if (req.body?.clientId !== undefined && typeof req.body.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const queryClientId = req.query.clientId?.trim() || "";
        const bodyClientId = req.body?.clientId?.trim() || "";
        if (queryClientId && bodyClientId && queryClientId !== bodyClientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_MISMATCH", message: "Los identificadores del comercio no coinciden.", requestId: req.requestId });
        }
        const clientId = bodyClientId || queryClientId;
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para actualizar sus proveedores.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const settings = {
            expectedVersion: req.body?.expectedVersion,
            changeId: req.body?.changeId,
            reason: req.body?.reason,
            primaryProvider: req.body?.primaryProvider,
            fallbackEnabled: req.body?.fallbackEnabled,
            providers: req.body?.providers
        };
        const result = await callPerfectFlow("/validation-providers", {
            method: "PUT",
            clientId,
            body: {
                settings,
                actor: {
                    userId: req.user.id,
                    username: req.user.username,
                    role: req.user.role
                },
                context: {
                    enterpriseRequestId: req.requestId,
                    ip: req.ip,
                    userAgent: req.get("user-agent") || ""
                }
            }
        });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("SAVE_VALIDATION_PROVIDERS_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No se pudo confirmar el guardado. Conserva la referencia y consulta el historial.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};

/** Consulta la política de identidad PLD del comercio sin exponer claves ni secretos. */
export const getIdentityProviders = async (req, res) => {
    try {
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const clientId = req.query.clientId?.trim();
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para consultar sus proveedores de identidad.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const result = await callPerfectFlow("/identity-providers?clientId=" + encodeURIComponent(clientId), { clientId });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("GET_IDENTITY_PROVIDERS_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "IDENTITY_PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No fue posible consultar los proveedores de identidad.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};

/** Consulta el historial auditado de cambios de identidad PLD para el comercio seleccionado. */
export const getIdentityProviderChanges = async (req, res) => {
    try {
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const clientId = req.query.clientId?.trim();
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para consultar el historial de proveedores de identidad.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const result = await callPerfectFlow("/identity-providers/history?page=" + encodeURIComponent(req.query.page || "1"), { clientId });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("GET_IDENTITY_PROVIDER_CHANGES_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "IDENTITY_PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No fue posible consultar el historial de identidad.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};

/** Guarda la política de identidad PLD del comercio con identidad autenticada del servidor. */
export const saveIdentityProviders = async (req, res) => {
    try {
        if (req.user?.role !== "admin") return res.status(403).json({
            success: false,
            code: "ROLE_FORBIDDEN",
            message: "Solo un administrador puede cambiar proveedores de identidad.",
            requestId: req.requestId
        });
        if (req.query.clientId !== undefined && typeof req.query.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        if (req.body?.clientId !== undefined && typeof req.body.clientId !== "string") {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId });
        }
        const queryClientId = req.query.clientId?.trim() || "";
        const bodyClientId = req.body?.clientId?.trim() || "";
        if (queryClientId && bodyClientId && queryClientId !== bodyClientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_MISMATCH", message: "Los identificadores del comercio no coinciden.", requestId: req.requestId });
        }
        const clientId = bodyClientId || queryClientId;
        if (!clientId) {
            return res.status(400).json({ success: false, code: "DEPLOYMENT_CLIENT_REQUIRED", message: "Selecciona un comercio para actualizar sus proveedores de identidad.", requestId: req.requestId });
        }
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({ success: false, code: "INVALID_CLIENT_ID", message: "Comercio inválido.", requestId: req.requestId });
        }
        const settings = {
            expectedVersion: req.body?.expectedVersion,
            changeId: req.body?.changeId,
            reason: req.body?.reason,
            primaryProvider: req.body?.primaryProvider,
            officialComplement: req.body?.officialComplement,
            serviceAssignments: req.body?.serviceAssignments,
            fallbackEnabled: req.body?.fallbackEnabled,
            providers: req.body?.providers
        };
        const result = await callPerfectFlow("/identity-providers?clientId=" + encodeURIComponent(clientId), {
            method: "PUT",
            clientId,
            body: {
                settings,
                actor: {
                    userId: req.user.id,
                    username: req.user.username,
                    role: req.user.role
                },
                context: {
                    enterpriseRequestId: req.requestId,
                    ip: req.ip,
                    userAgent: req.get("user-agent") || ""
                }
            }
        });
        return res.status(200).json({
            ...result,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("SAVE_IDENTITY_PROVIDERS_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message
        });
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error.code || "IDENTITY_PROVIDER_CONFIGURATION_ERROR",
            message: error.code ? error.message : "No se pudo confirmar el guardado de identidad. Conserva la referencia y consulta el historial.",
            requestId: req.requestId,
            upstreamRequestId: error.upstreamRequestId
        });
    }
};
