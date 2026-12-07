import { callPerfectFlow } from "../services/perfectFlow.service.js";

const validClient = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value.trim());
const serviceIds = ["ine_ocr_front", "ine_ocr_back", "face_comparison", "face_liveness", "ine_nominal", "curp_renapo", "fiscal_rfc_validation"];
const validProvider = value => ["aws", "verificamex", "perfect_flow_ocr"].includes(value);

/** Confirma el alcance y devuelve únicamente la política pública del comercio. */
const respond = (req, res, clientId, result) => {
    const data = result?.data;
    const policy = data?.policy;
    const invalid = () => res.status(502).json({ success: false, code: "IDENTITY_SERVICES_INVALID_RESPONSE",
        message: "No fue posible confirmar la política del comercio.", requestId: req.requestId, upstreamRequestId: result?.requestId });
    if (!policy || policy.clientId !== clientId || !Number.isInteger(policy.version) || policy.version < 0 ||
        !data.supported || !data.configured || !policy.services || !Array.isArray(data.warnings)) return invalid();
    const services = {}, supported = {}, configured = {};
    for (const id of serviceIds) {
        const setting = policy.services[id];
        const providers = data.supported[id];
        const ready = data.configured[id];
        if (!setting || typeof setting.enabled !== "boolean" || !Array.isArray(providers) || !providers.length ||
            !providers.every(validProvider) || !providers.includes(setting.primaryProvider) ||
            (setting.fallbackProvider != null && (!providers.includes(setting.fallbackProvider) || setting.fallbackProvider === setting.primaryProvider)) ||
            !Number.isInteger(setting.timeoutSeconds) || setting.timeoutSeconds < 5 || setting.timeoutSeconds > 60 || !ready)
            return invalid();
        services[id] = { enabled: setting.enabled, primaryProvider: setting.primaryProvider,
            fallbackProvider: setting.fallbackProvider || null, timeoutSeconds: setting.timeoutSeconds };
        supported[id] = [...new Set(providers)];
        configured[id] = Object.fromEntries(supported[id].map(provider => [provider, ready[provider] === true]));
    }
    return res.status(200).json({
        success: true, code: result.code,
        data: { policy: { clientId, version: policy.version, services, changedAt: policy.changedAt || null },
            supported, configured, warnings: data.warnings.filter(value => typeof value === "string") },
        requestId: req.requestId, upstreamRequestId: result.requestId
    });
};

const fail = (req, res, error) => {
    console.error("INDEPENDENT_IDENTITY_SERVICES_ERROR", { requestId: req.requestId, code: error.code });
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
    return res.status(status).json({ success: false, code: error.code || "IDENTITY_SERVICES_UNAVAILABLE",
        message: error.code ? error.message : "No fue posible confirmar los servicios del comercio.",
        requestId: req.requestId, upstreamRequestId: error.upstreamRequestId });
};

/** Consulta exclusivamente el despliegue seleccionado; no expone credenciales. */
export const getIndependentIdentityServices = async (req, res) => {
    try {
        if (!validClient(req.query.clientId)) return res.status(400).json({
            success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId
        });
        const clientId = req.query.clientId.trim();
        const result = await callPerfectFlow("/identity-services?clientId=" + encodeURIComponent(clientId), { clientId });
        return respond(req, res, clientId, result);
    } catch (error) {
        return fail(req, res, error);
    }
};

/** Sólo el administrador autenticado puede habilitar servicios independientes. */
export const saveIndependentIdentityServices = async (req, res) => {
    try {
        if (req.user?.role !== "admin") return res.status(403).json({
            success: false, code: "ROLE_FORBIDDEN", message: "Solo un administrador puede modificar servicios.", requestId: req.requestId
        });
        if (!validClient(req.query.clientId) || !validClient(req.body?.clientId)) return res.status(400).json({
            success: false, code: "INVALID_CLIENT_ID", message: "Selecciona un comercio válido.", requestId: req.requestId
        });
        const clientId = req.query.clientId.trim();
        if (clientId !== req.body.clientId.trim()) return res.status(400).json({
            success: false, code: "DEPLOYMENT_CLIENT_MISMATCH", message: "Los identificadores del comercio no coinciden.", requestId: req.requestId
        });
        const result = await callPerfectFlow("/identity-services?clientId=" + encodeURIComponent(clientId), {
            clientId, method: "PUT", body: {
                settings: { expectedVersion: req.body.expectedVersion, changeId: req.body.changeId,
                    reason: req.body.reason, services: req.body.services },
                actor: { userId: req.user.id, username: req.user.username, role: req.user.role },
                context: { enterpriseRequestId: req.requestId, ip: req.ip, userAgent: req.get("user-agent") || "" }
            }
        });
        return respond(req, res, clientId, result);
    } catch (error) {
        return fail(req, res, error);
    }
};
