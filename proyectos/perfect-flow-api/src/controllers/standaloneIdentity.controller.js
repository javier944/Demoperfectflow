import { getStandaloneIdentityOperation, runStandaloneIdentityOperation } from "../services/standaloneIdentityOperation.service.js";
import { readStandaloneIdentityPolicy, saveStandaloneIdentityPolicy } from "../services/standaloneIdentityPolicy.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";

// La evidencia adicional de consistencia, telemetría OCR interna y datos ciudadanos oficiales se conservan cifrados para los controles internos.
export const publicStandaloneIdentityData = (data) => {
    if (
        !data?.result ||
        (!Object.hasOwn(data.result, "documentConsistency") &&
            !Object.hasOwn(data.result, "officialCitizen") &&
            !Object.hasOwn(data.result, "ocrExecution"))
    ) {
        return data;
    }
    const { documentConsistency, officialCitizen, ocrExecution, ...result } = data.result;
    return { ...data, result };
};

/** Ejecuta un servicio independiente de identidad validando primero la contratación comercial vigente. */
export const postStandaloneIdentityOperation = async (req, res) => {
    try {
        const { serviceId } = req.params;
        const idempotencyKey = req.get("Idempotency-Key");
        await assertCommercialCapabilityEnabled(req.perfectFlowClientId, { serviceId });
        const data = await runStandaloneIdentityOperation({
            clientId: req.perfectFlowClientId,
            serviceId,
            idempotencyKey,
            body: req.body
        });
        const code = data.status === "completed" ? "IDENTITY_SERVICE_COMPLETED" : "IDENTITY_SERVICE_PENDING";
        const httpStatus = data.status === "completed" ? 200 : 202;
        const publicData = publicStandaloneIdentityData(data);
        if (res.locals) {
            res.locals.processResult = { success: true, code, data: { status: publicData?.status } };
        }
        return res.status(httpStatus).json({
            success: true,
            code,
            data: publicData,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            /^[A-Z0-9_]+$/.test(error?.code || "");
        if (!controlled) {
            console.error("IDENTITY_SERVICE_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_SERVICE_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible completar el servicio.",
            requestId: req.requestId,
            source: "perfect-flow",
            ...(error?.operationId ? { data: { operationId: error.operationId } } : {})
        };
        if (res.locals) {
            res.locals.processResult = { success: false, code: response.code };
        }
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Consulta una operación independiente de identidad del comercio autenticado. */
export const readStandaloneIdentityOperation = async (req, res) => {
    try {
        const { operationId } = req.params;
        const data = await getStandaloneIdentityOperation(req.perfectFlowClientId, operationId);
        const publicData = publicStandaloneIdentityData(data);
        if (res.locals) {
            res.locals.processResult = { success: true, code: "IDENTITY_SERVICE_OPERATION", data: { status: publicData?.status } };
        }
        return res.status(200).json({
            success: true,
            code: "IDENTITY_SERVICE_OPERATION",
            data: publicData,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            /^[A-Z0-9_]+$/.test(error?.code || "");
        if (!controlled) {
            console.error("IDENTITY_SERVICE_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_SERVICE_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible completar el servicio.",
            requestId: req.requestId,
            source: "perfect-flow",
            ...(error?.operationId ? { data: { operationId: error.operationId } } : {})
        };
        if (res.locals) {
            res.locals.processResult = { success: false, code: response.code };
        }
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Consulta la política de servicios independientes configurada para un comercio. */
export const getStandaloneIdentityPolicy = async (req, res) => {
    try {
        const clientId = req.query.clientId || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
        const data = await readStandaloneIdentityPolicy(clientId);
        if (res.locals) {
            res.locals.processResult = { success: true, code: "IDENTITY_SERVICE_POLICY", data: { status: data?.status } };
        }
        return res.status(200).json({
            success: true,
            code: "IDENTITY_SERVICE_POLICY",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            /^[A-Z0-9_]+$/.test(error?.code || "");
        if (!controlled) {
            console.error("IDENTITY_SERVICE_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_SERVICE_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible completar el servicio.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = { success: false, code: response.code };
        }
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Actualiza la política de proveedores para servicios independientes de identidad. */
export const putStandaloneIdentityPolicy = async (req, res) => {
    try {
        const clientId = req.query.clientId || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
        const { settings, actor } = req.body || {};
        const data = await saveStandaloneIdentityPolicy(clientId, settings, actor, { requestId: req.requestId });
        if (res.locals) {
            res.locals.processResult = { success: true, code: "IDENTITY_SERVICE_POLICY_UPDATED", data: { status: data?.status } };
        }
        return res.status(200).json({
            success: true,
            code: "IDENTITY_SERVICE_POLICY_UPDATED",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            /^[A-Z0-9_]+$/.test(error?.code || "");
        if (!controlled) {
            console.error("IDENTITY_SERVICE_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const response = {
            success: false,
            code: controlled ? error.code : "IDENTITY_SERVICE_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible completar el servicio.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = { success: false, code: response.code };
        }
        return res.status(controlled ? error.status : 503).json(response);
    }
};
