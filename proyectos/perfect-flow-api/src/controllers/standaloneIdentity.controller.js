import { getStandaloneIdentityOperation, runStandaloneIdentityOperation } from "../services/standaloneIdentityOperation.service.js";
import { readStandaloneIdentityPolicy, saveStandaloneIdentityPolicy } from "../services/standaloneIdentityPolicy.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";

// La evidencia adicional de consistencia, telemetría OCR interna y datos ciudadanos oficiales se conservan cifrados para los controles internos.
export const publicStandaloneIdentityData = data => {
    if (!data?.result || (
        !Object.hasOwn(data.result, "documentConsistency") &&
        !Object.hasOwn(data.result, "officialCitizen") &&
        !Object.hasOwn(data.result, "ocrExecution")
    )) return data;
    const { documentConsistency, officialCitizen, ocrExecution, ...result } = data.result;
    return { ...data, result };
};

const respond = (req, res, code, data, status = 200) => {
    res.locals.processResult = { success: true, code, data: { status: data?.status } };
    return res.status(status).json({ success: true, code, data, requestId: req.requestId, source: "perfect-flow" });
};
const fail = (req, res, error) => {
    const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && /^[A-Z0-9_]+$/.test(error.code || "");
    if (!controlled) console.error("IDENTITY_SERVICE_ERROR", { requestId: req.requestId, type: error.name });
    const result = { success: false, code: controlled ? error.code : "IDENTITY_SERVICE_UNAVAILABLE",
        message: controlled ? error.message : "No fue posible completar el servicio.", requestId: req.requestId, source: "perfect-flow",
        ...(error.operationId ? { data: { operationId: error.operationId } } : {}) };
    res.locals.processResult = { success: false, code: result.code };
    return res.status(controlled ? error.status : 503).json(result);
};

export const postStandaloneIdentityOperation = async (req, res) => {
    try {
        await assertCommercialCapabilityEnabled(req.perfectFlowClientId, { serviceId: req.params.serviceId });
        const data = await runStandaloneIdentityOperation({
            clientId: req.perfectFlowClientId, serviceId: req.params.serviceId, idempotencyKey: req.get("Idempotency-Key"), body: req.body
        });
        return respond(req, res, data.status === "completed" ? "IDENTITY_SERVICE_COMPLETED" : "IDENTITY_SERVICE_PENDING", publicStandaloneIdentityData(data), data.status === "completed" ? 200 : 202);
    } catch (error) { return fail(req, res, error); }
};

export const readStandaloneIdentityOperation = async (req, res) => {
    try {
        const data = await getStandaloneIdentityOperation(req.perfectFlowClientId, req.params.operationId);
        return respond(req, res, "IDENTITY_SERVICE_OPERATION", publicStandaloneIdentityData(data));
    } catch (error) { return fail(req, res, error); }
};

export const getStandaloneIdentityPolicy = async (req, res) => {
    try {
        const data = await readStandaloneIdentityPolicy(req.query.clientId || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID);
        return respond(req, res, "IDENTITY_SERVICE_POLICY", data);
    } catch (error) { return fail(req, res, error); }
};

export const putStandaloneIdentityPolicy = async (req, res) => {
    try {
        const { settings, actor } = req.body || {};
        const data = await saveStandaloneIdentityPolicy(req.query.clientId || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID, settings, actor, { requestId: req.requestId });
        return respond(req, res, "IDENTITY_SERVICE_POLICY_UPDATED", data);
    } catch (error) { return fail(req, res, error); }
};
