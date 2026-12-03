import { readBankProviderPolicy, saveBankProviderPolicy, readBankProviderPolicyHistory } from "../services/bankProviderPolicy.service.js";
import { getBankProviderConfiguration } from "../utils/bankProviderConfiguration.js";

/** Expone únicamente indicadores de configuración, nunca valores privados del entorno. */
export const getBankProviderPolicy = async (req, res) => {
    try {
        const policy = await readBankProviderPolicy();
        const configured = getBankProviderConfiguration();
        return res.status(200).json({
            success: true,
            code: "BANK_PROVIDER_POLICY",
            data: {
                policy,
                configured
            },
            requestId: req.requestId
        });
    } catch (error) {
        console.error("READ_BANK_PROVIDER_POLICY_ERROR", {
            requestId: req.requestId,
            message: error.message,
            stack: error.stack
        });
        return res.status(503).json({
            success: false,
            code: "PROVIDER_POLICY_UNAVAILABLE",
            message: "No fue posible consultar la configuración de proveedores.",
            requestId: req.requestId
        });
    }
};

/** El actor procede exclusivamente del puente administrativo, nunca de la petición original del navegador. */
export const updateBankProviderPolicy = async (req, res) => {
    try {
        const result = await saveBankProviderPolicy(req.body?.settings, req.body?.actor, {
            ...req.body?.context,
            requestId: req.requestId
        });
        return res.status(200).json({
            success: true,
            code: "BANK_PROVIDER_POLICY_SAVED",
            message: result.unchanged ? "No hay cambios que guardar." : "Configuración y auditoría guardadas.",
            data: result,
            requestId: req.requestId
        });
    } catch (error) {
        const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        console.error("UPDATE_BANK_PROVIDER_POLICY_ERROR", {
            requestId: req.requestId,
            code: error.code,
            message: error.message,
            stack: controlled ? undefined : error.stack
        });
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "PROVIDER_POLICY_SAVE_FAILED",
            message: controlled ? error.message : "No se guardó la configuración. Consulta el historial antes de repetir el cambio.",
            requestId: req.requestId
        });
    }
};

/** Solo lectura del historial; no se ofrecen rutas para alterar o borrar la auditoría. */
export const getBankProviderPolicyHistory = async (req, res) => {
    try {
        const data = await readBankProviderPolicyHistory(req.query.page);
        return res.status(200).json({
            success: true,
            code: "BANK_PROVIDER_POLICY_HISTORY",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        console.error("READ_BANK_PROVIDER_HISTORY_ERROR", {
            requestId: req.requestId,
            message: error.message,
            stack: error.stack
        });
        return res.status(503).json({
            success: false,
            code: "PROVIDER_HISTORY_UNAVAILABLE",
            message: "No fue posible consultar la auditoría.",
            requestId: req.requestId
        });
    }
};
