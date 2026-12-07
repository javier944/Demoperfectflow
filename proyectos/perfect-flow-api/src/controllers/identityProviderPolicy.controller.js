import {
    readIdentityProviderPolicy,
    saveIdentityProviderPolicy,
    readIdentityProviderPolicyHistory
} from "../services/identityProviderPolicy.service.js";
import { getIdentityProviderConfiguration } from "../utils/identityProviderConfiguration.js";
import { getPldPolicy, withdrawalPldEnabled } from "../services/withdrawalPld.service.js";

/** El comercio procede del despliegue seleccionado, nunca de los parámetros de proveedores. */
const configurationClientId = req => {
    const deploymentClientId = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    const clientId = req.query?.clientId ?? deploymentClientId;
    if (typeof clientId !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
        throw Object.assign(new Error("Selecciona un comercio válido para consultar la configuración PLD."), {
            status: 400, code: "DEPLOYMENT_CLIENT_REQUIRED"
        });
    }
    if ((deploymentClientId && clientId !== deploymentClientId) ||
        (req.body?.clientId !== undefined && req.body.clientId !== clientId)) {
        throw Object.assign(new Error("Comercio no autorizado en este despliegue."), {
            status: 403, code: "DEPLOYMENT_CLIENT_FORBIDDEN"
        });
    }
    return clientId;
};

const identityPldEnabled = async req => {
    const clientId = configurationClientId(req);
    return withdrawalPldEnabled() && (await getPldPolicy(clientId)).pldEnabled !== false;
};

/** Consulta la política de identidad PLD y la disponibilidad local de conectores. */
export const getIdentityProviderPolicy = async (req, res) => {
    try {
        const pldEnabled = await identityPldEnabled(req);
        const policy = await readIdentityProviderPolicy();
        return res.status(200).json({
            success: true,
            code: "IDENTITY_PROVIDER_POLICY",
            data: {
                policy,
                configured: getIdentityProviderConfiguration(),
                pldEnabled
            },
            requestId: req.requestId
        });
    } catch (error) {
        const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!controlled) console.error("READ_IDENTITY_PROVIDER_POLICY_ERROR", { requestId: req.requestId, code: error.code });
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_PROVIDER_POLICY_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible consultar la configuración de proveedores de identidad.",
            requestId: req.requestId
        });
    }
};

/** Actualiza la política de identidad PLD con validación de versión, actor y entorno local. */
export const updateIdentityProviderPolicy = async (req, res) => {
    try {
        if (!await identityPldEnabled(req)) {
            return res.status(403).json({
                success: false,
                code: "PLD_CONFIGURATION_DISABLED",
                message: "La configuración de Identidad PLD está desactivada para este comercio.",
                requestId: req.requestId
            });
        }
        const { settings, actor, context } = req.body || {};
        const saved = await saveIdentityProviderPolicy(settings, actor, {
            requestId: req.requestId,
            enterpriseRequestId: context?.enterpriseRequestId,
            ip: context?.ip,
            userAgent: context?.userAgent
        });
        const message = saved.alreadyApplied
            ? "Cambio de identidad confirmado previamente."
            : saved.unchanged
                ? "La configuración de identidad no presenta cambios."
                : "Configuración de proveedores de identidad actualizada.";
        return res.status(200).json({
            success: true,
            code: saved.alreadyApplied
                ? "IDENTITY_PROVIDER_POLICY_REPLAYED"
                : saved.unchanged
                    ? "IDENTITY_PROVIDER_POLICY_UNCHANGED"
                    : "IDENTITY_PROVIDER_POLICY_UPDATED",
            message,
            data: saved,
            requestId: req.requestId
        });
    } catch (error) {
        const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!controlled) {
            console.error("UPDATE_IDENTITY_PROVIDER_POLICY_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(controlled ? error.status : 503).json({
            success: false,
            code: controlled ? error.code : "IDENTITY_PROVIDER_POLICY_SAVE_FAILED",
            message: controlled ? error.message : "No fue posible guardar la configuración de proveedores de identidad.",
            requestId: req.requestId
        });
    }
};

/** Consulta el historial inmutable de cambios de proveedores de identidad PLD. */
export const getIdentityProviderPolicyHistory = async (req, res) => {
    try {
        const data = await readIdentityProviderPolicyHistory(req.query?.page);
        return res.status(200).json({
            success: true,
            code: "IDENTITY_PROVIDER_POLICY_HISTORY",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        console.error("READ_IDENTITY_PROVIDER_HISTORY_ERROR", { requestId: req.requestId, code: error.code });
        return res.status(503).json({
            success: false,
            code: "IDENTITY_PROVIDER_POLICY_HISTORY_UNAVAILABLE",
            message: "No fue posible consultar el historial de proveedores de identidad.",
            requestId: req.requestId
        });
    }
};
