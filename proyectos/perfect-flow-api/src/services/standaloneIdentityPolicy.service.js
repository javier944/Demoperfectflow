import { createHash } from "node:crypto";
import StandaloneIdentityServicePolicy from "../models/StandaloneIdentityServicePolicy.js";
import { getIdentityProviderConfiguration } from "../utils/identityProviderConfiguration.js";
import { isInternalIneOcrConfigured } from "./internalIneOcr.service.js";
import { isInternalFaceLivenessConfigured } from "./internalFaceLiveness.service.js";
import { isApiMarketConfigured } from "./apimarketIdentity.service.js";

export const STANDALONE_IDENTITY_SERVICES = Object.freeze({
    ine_ocr_front: Object.freeze(["aws", "verificamex", "perfect_flow_ocr", "apimarket"]),
    ine_ocr_back: Object.freeze(["aws", "verificamex", "perfect_flow_ocr", "apimarket"]),
    face_comparison: Object.freeze(["aws", "verificamex", "perfect_flow_liveness"]),
    face_liveness: Object.freeze(["aws", "perfect_flow_liveness"]),
    ine_nominal: Object.freeze(["verificamex"]),
    curp_renapo: Object.freeze(["verificamex", "apimarket"]),
    fiscal_rfc_validation: Object.freeze(["verificamex", "apimarket"])
});

export const identityServiceError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

export const standaloneEvidenceKeyValue = (env = process.env) => env.IDENTITY_SERVICE_EVIDENCE_KEY || env.PLD_EVIDENCE_KEY;

export const validateStandaloneIdentityClient = (clientId, env = process.env) => {
    if (typeof clientId !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
        throw identityServiceError(400, "IDENTITY_SERVICE_CLIENT_REQUIRED", "Indica un comercio valido.");
    }
    if (env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && clientId !== env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID) {
        throw identityServiceError(403, "DEPLOYMENT_CLIENT_FORBIDDEN", "Comercio no autorizado en este despliegue.");
    }
    return clientId;
};

export const standaloneIdentityConfiguration = (env = process.env) => {
    const config = getIdentityProviderConfiguration(env);
    const keyConfigured = /^[a-f0-9]{64}$/i.test(standaloneEvidenceKeyValue(env) || "");
    const awsDocumentReady = keyConfigured && config.awsEnabled && config.awsCredentialsConfigured && config.awsRegionValid;
    const awsOcrReady = keyConfigured && config.awsOcrReady === true;
    const verificamexReady = keyConfigured && config.verificamex;
    const internalOcrReady = keyConfigured && isInternalIneOcrConfigured(env);
    const internalLivenessReady = keyConfigured && isInternalFaceLivenessConfigured(env);
    return Object.fromEntries(Object.entries(STANDALONE_IDENTITY_SERVICES).map(([id, providers]) => [
        id, {
            aws: providers.includes("aws") && (
                id === "face_liveness"
                    ? keyConfigured && config.aws && config.awsLivenessCaptureIntegrated && config.awsCaptureEnabled
                    : (id === "ine_ocr_front" || id === "ine_ocr_back") ? awsOcrReady : awsDocumentReady
            ),
            verificamex: providers.includes("verificamex") && verificamexReady,
            ...(providers.includes("apimarket") ? { apimarket: keyConfigured && isApiMarketConfigured(env) } : {}),
            ...(providers.includes("perfect_flow_ocr") ? { perfect_flow_ocr: internalOcrReady } : {}),
            ...(providers.includes("perfect_flow_liveness") ? { perfect_flow_liveness: internalLivenessReady } : {})
        }
    ]));
};

export const defaultStandaloneIdentityServices = () => Object.fromEntries(
    Object.entries(STANDALONE_IDENTITY_SERVICES).map(([id, providers]) => [
        id, { enabled: false, primaryProvider: providers[0], fallbackProvider: null, timeoutSeconds: 20 }
    ])
);

const policyView = (clientId, row, env) => {
    const services = { ...defaultStandaloneIdentityServices(), ...(row?.services || {}) };
    const configured = standaloneIdentityConfiguration(env);
    const warnings = [];
    for (const [id, settings] of Object.entries(services)) {
        if (settings.enabled && !configured[id]?.[settings.primaryProvider]) warnings.push(id + ": proveedor principal sin configuracion local.");
        if (settings.enabled && settings.fallbackProvider && !configured[id]?.[settings.fallbackProvider]) warnings.push(id + ": respaldo sin configuracion local.");
    }
    return {
        policy: {
            clientId,
            version: row?.version || 0,
            services,
            allowTrustedOcrAutoReplace: row?.allowTrustedOcrAutoReplace === true,
            changedAt: row?.changedAt || null
        },
        supported: STANDALONE_IDENTITY_SERVICES, configured, warnings
    };
};

export const readStandaloneIdentityPolicy = async (clientId, env = process.env, store = StandaloneIdentityServicePolicy) => {
    validateStandaloneIdentityClient(clientId, env);
    const current = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    return policyView(clientId, current, env);
};

const invalid = message => identityServiceError(400, "INVALID_IDENTITY_SERVICE_POLICY", message);

export const normalizeStandaloneIdentityServices = (input, env = process.env) => {
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(id => !Object.hasOwn(STANDALONE_IDENTITY_SERVICES, id))) throw invalid("Servicios no reconocidos.");
    const result = defaultStandaloneIdentityServices();
    const configured = standaloneIdentityConfiguration(env);
    for (const [id, providers] of Object.entries(STANDALONE_IDENTITY_SERVICES)) {
        const setting = input[id];
        if (!setting || typeof setting !== "object" || typeof setting.enabled !== "boolean") throw invalid("Completa la configuracion de " + id);
        const primaryProvider = !setting.enabled && !setting.primaryProvider ? providers[0] : setting.primaryProvider;
        const fallbackProvider = setting.fallbackProvider || null;
        const timeoutSeconds = setting.timeoutSeconds ?? 20;
        if (!providers.includes(primaryProvider) || fallbackProvider && (!providers.includes(fallbackProvider) || primaryProvider === fallbackProvider)) throw invalid("Proveedor incompatible con " + id);
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 60) throw invalid("Espera invalida para " + id);
        if (setting.enabled && (!configured[id][primaryProvider] || fallbackProvider && !configured[id][fallbackProvider])) throw invalid("Falta configuracion local del proveedor para " + id);
        result[id] = { enabled: setting.enabled, primaryProvider, fallbackProvider, timeoutSeconds };
    }
    return result;
};

export const saveStandaloneIdentityPolicy = async (clientId, input, actor, context = {}, env = process.env, store = StandaloneIdentityServicePolicy) => {
    validateStandaloneIdentityClient(clientId, env);
    if (actor?.role !== "admin" || typeof actor.userId !== "string" || !actor.userId || typeof actor.username !== "string" || !actor.username) {
        throw identityServiceError(403, "PROVIDER_ADMIN_REQUIRED", "Solo un administrador puede cambiar los servicios.");
    }
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (!Number.isInteger(input?.expectedVersion) || input.expectedVersion < 0 ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input?.changeId || "") ||
        reason.length < 10 || reason.length > 500) throw invalid("Indica version, referencia y motivo del cambio.");
    const services = normalizeStandaloneIdentityServices(input.services, env);
    if (input?.allowTrustedOcrAutoReplace !== undefined && typeof input.allowTrustedOcrAutoReplace !== "boolean") {
        throw invalid("Indica un valor booleano para el reemplazo automatico con OCR.");
    }
    const allowTrustedOcrAutoReplace = input?.allowTrustedOcrAutoReplace === true;
    if (allowTrustedOcrAutoReplace && services.ine_ocr_front?.enabled !== true) {
        throw invalid("Habilita OCR frontal del INE para permitir el reemplazo automatico con OCR.");
    }
    const operator = { userId: actor.userId, username: actor.username, role: actor.role };
    const payloadHash = createHash("sha256").update(JSON.stringify([input.expectedVersion, services, allowTrustedOcrAutoReplace, reason, operator])).digest("hex");
    const replay = await store.findOne({ clientId, changeId: input.changeId }).lean();
    const conflict = () => identityServiceError(409, "IDENTITY_SERVICE_VERSION_CONFLICT", "La configuracion cambio. Recarga antes de guardar.");
    if (replay) {
        if (replay.payloadHash !== payloadHash) throw conflict();
        return policyView(clientId, replay, env);
    }
    const current = await readStandaloneIdentityPolicy(clientId, env, store);
    if (current.policy.version !== input.expectedVersion) throw conflict();
    if (JSON.stringify(current.policy.services) === JSON.stringify(services) &&
        current.policy.allowTrustedOcrAutoReplace === allowTrustedOcrAutoReplace) return current;
    try {
        const row = await store.create({ clientId, version: input.expectedVersion + 1, services, allowTrustedOcrAutoReplace, changeId: input.changeId,
            payloadHash, actor: operator, reason, requestId: context.requestId || null, changedAt: new Date() });
        return policyView(clientId, row, env);
    } catch (error) {
        if (error.code !== 11000) throw error;
        const existing = await store.findOne({ clientId, changeId: input.changeId }).lean();
        if (existing?.payloadHash === payloadHash) return policyView(clientId, existing, env);
        throw conflict();
    }
};

export const resolveStandaloneIdentityService = async (clientId, serviceId, env = process.env, store = StandaloneIdentityServicePolicy) => {
    if (!Object.hasOwn(STANDALONE_IDENTITY_SERVICES, serviceId)) throw identityServiceError(404, "IDENTITY_SERVICE_UNKNOWN", "Servicio no disponible.");
    const data = await readStandaloneIdentityPolicy(clientId, env, store);
    const settings = data.policy.services[serviceId];
    if (!settings.enabled) throw identityServiceError(403, "IDENTITY_SERVICE_DISABLED", "El comercio no tiene habilitado este servicio.");
    if (!data.configured[serviceId][settings.primaryProvider] && !data.configured[serviceId][settings.fallbackProvider]) {
        throw identityServiceError(503, "IDENTITY_SERVICE_NOT_CONFIGURED", "El servicio no tiene un proveedor configurado.");
    }
    return { clientId, serviceId, version: data.policy.version, primaryProvider: settings.primaryProvider,
        fallbackProvider: settings.fallbackProvider, timeoutSeconds: settings.timeoutSeconds };
};
