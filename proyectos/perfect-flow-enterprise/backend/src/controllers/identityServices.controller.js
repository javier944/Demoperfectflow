import { callPerfectFlow } from "../services/perfectFlow.service.js";

const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SERVICE_IDS = [
    "ine_ocr_front",
    "ine_ocr_back",
    "face_comparison",
    "face_liveness",
    "ine_nominal",
    "curp_renapo",
    "fiscal_rfc_validation"
];
const VALID_PROVIDERS = new Set(["aws", "verificamex", "perfect_flow_ocr", "perfect_flow_liveness", "apimarket"]);

/** Valida la estructura pública recibida de la API y devuelve únicamente el contrato esperado o null. */
function buildPublicIdentityServicesData(clientId, result) {
    const data = result?.data;
    const policy = data?.policy;
    if (
        !policy ||
        policy.clientId !== clientId ||
        !Number.isInteger(policy.version) ||
        policy.version < 0 ||
        !data.supported ||
        !data.configured ||
        !policy.services ||
        !Array.isArray(data.warnings)
    ) {
        return null;
    }
    const services = {};
    const supported = {};
    const configured = {};
    for (const id of SERVICE_IDS) {
        const setting = policy.services[id];
        const providers = data.supported[id];
        const ready = data.configured[id];
        if (
            !setting ||
            typeof setting.enabled !== "boolean" ||
            !Array.isArray(providers) ||
            !providers.length ||
            !providers.every((provider) => VALID_PROVIDERS.has(provider)) ||
            !providers.includes(setting.primaryProvider) ||
            (setting.fallbackProvider != null &&
                (!providers.includes(setting.fallbackProvider) || setting.fallbackProvider === setting.primaryProvider)) ||
            !Number.isInteger(setting.timeoutSeconds) ||
            setting.timeoutSeconds < 5 ||
            setting.timeoutSeconds > 60 ||
            !ready
        ) {
            return null;
        }
        services[id] = {
            enabled: setting.enabled,
            primaryProvider: setting.primaryProvider,
            fallbackProvider: setting.fallbackProvider || null,
            timeoutSeconds: setting.timeoutSeconds
        };
        supported[id] = [...new Set(providers)];
        configured[id] = Object.fromEntries(supported[id].map((provider) => [provider, ready[provider] === true]));
    }
    return {
        policy: {
            clientId,
            version: policy.version,
            services,
            allowTrustedOcrAutoReplace: policy.allowTrustedOcrAutoReplace === true,
            changedAt: policy.changedAt || null
        },
        supported,
        configured,
        warnings: data.warnings.filter((value) => typeof value === "string")
    };
}

/** Consulta exclusivamente el despliegue seleccionado; no expone credenciales. */
export const getIndependentIdentityServices = async (req, res) => {
    try {
        const rawClientId = req.query.clientId;
        if (typeof rawClientId !== "string" || !CLIENT_ID_PATTERN.test(rawClientId.trim())) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Selecciona un comercio válido.",
                requestId: req.requestId
            });
        }
        const clientId = rawClientId.trim();
        const result = await callPerfectFlow("/identity-services?clientId=" + encodeURIComponent(clientId), { clientId });
        const publicData = buildPublicIdentityServicesData(clientId, result);
        if (!publicData) {
            return res.status(502).json({
                success: false,
                code: "IDENTITY_SERVICES_INVALID_RESPONSE",
                message: "No fue posible confirmar la política del comercio.",
                requestId: req.requestId,
                upstreamRequestId: result?.requestId
            });
        }
        return res.status(200).json({
            success: true,
            code: result.code,
            data: publicData,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("INDEPENDENT_IDENTITY_SERVICES_ERROR", { requestId: req.requestId, code: error?.code });
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error?.code || "IDENTITY_SERVICES_UNAVAILABLE",
            message: error?.code ? error.message : "No fue posible confirmar los servicios del comercio.",
            requestId: req.requestId,
            upstreamRequestId: error?.upstreamRequestId
        });
    }
};

/** Sólo el administrador autenticado puede habilitar servicios independientes. */
export const saveIndependentIdentityServices = async (req, res) => {
    try {
        if (req.user?.role !== "admin") {
            return res.status(403).json({
                success: false,
                code: "ROLE_FORBIDDEN",
                message: "Solo un administrador puede modificar servicios.",
                requestId: req.requestId
            });
        }
        const queryClientId = req.query.clientId;
        const bodyClientId = req.body?.clientId;
        if (
            typeof queryClientId !== "string" ||
            !CLIENT_ID_PATTERN.test(queryClientId.trim()) ||
            typeof bodyClientId !== "string" ||
            !CLIENT_ID_PATTERN.test(bodyClientId.trim())
        ) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Selecciona un comercio válido.",
                requestId: req.requestId
            });
        }
        const clientId = queryClientId.trim();
        if (clientId !== bodyClientId.trim()) {
            return res.status(400).json({
                success: false,
                code: "DEPLOYMENT_CLIENT_MISMATCH",
                message: "Los identificadores del comercio no coinciden.",
                requestId: req.requestId
            });
        }
        const {
            expectedVersion,
            changeId,
            reason,
            services,
            allowTrustedOcrAutoReplace
        } = req.body;
        if (allowTrustedOcrAutoReplace !== undefined && typeof allowTrustedOcrAutoReplace !== "boolean") {
            return res.status(400).json({
                success: false,
                code: "INVALID_IDENTITY_SERVICE_POLICY",
                message: "Indica un valor booleano para el reemplazo automático con OCR.",
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow("/identity-services?clientId=" + encodeURIComponent(clientId), {
            clientId,
            method: "PUT",
            body: {
                settings: {
                    expectedVersion,
                    changeId,
                    reason,
                    services,
                    allowTrustedOcrAutoReplace: allowTrustedOcrAutoReplace === true
                },
                actor: { userId: req.user.id, username: req.user.username, role: req.user.role },
                context: { enterpriseRequestId: req.requestId, ip: req.ip, userAgent: req.get("user-agent") || "" }
            }
        });
        const publicData = buildPublicIdentityServicesData(clientId, result);
        if (!publicData) {
            return res.status(502).json({
                success: false,
                code: "IDENTITY_SERVICES_INVALID_RESPONSE",
                message: "No fue posible confirmar la política del comercio.",
                requestId: req.requestId,
                upstreamRequestId: result?.requestId
            });
        }
        return res.status(200).json({
            success: true,
            code: result.code,
            data: publicData,
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("INDEPENDENT_IDENTITY_SERVICES_ERROR", { requestId: req.requestId, code: error?.code });
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error?.code || "IDENTITY_SERVICES_UNAVAILABLE",
            message: error?.code ? error.message : "No fue posible confirmar los servicios del comercio.",
            requestId: req.requestId,
            upstreamRequestId: error?.upstreamRequestId
        });
    }
};
