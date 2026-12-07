/** Servicio de política comercial por comercio (contratación y habilitación efectiva de servicios y sesiones). */
import { createHash } from "node:crypto";
import MerchantProductPolicy from "../models/MerchantProductPolicy.js";
import { STANDALONE_IDENTITY_SERVICES, readStandaloneIdentityPolicy } from "./standaloneIdentityPolicy.service.js";
import { getPldPolicy, withdrawalPldEnabled } from "./withdrawalPld.service.js";

export const COMMERCIAL_SERVICE_IDS = Object.freeze([
    "rfc_calculation",
    "fiscal_rfc_validation",
    "bank_validation",
    "ine_ocr_front",
    "ine_ocr_back",
    "face_comparison",
    "face_liveness",
    "ine_nominal",
    "curp_renapo",
    "risk_evaluation"
]);

export const COMMERCIAL_SESSION_IDS = Object.freeze([
    "account_verification",
    "identity_verification",
    "pld_expedient",
    "withdrawal"
]);

const policyError = (status, code, message, details = null) =>
    Object.assign(new Error(message), { status, code, ...(details ? { details } : {}) });

const validClientId = clientId => typeof clientId === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(clientId);

const DEFAULT_SESSION_BILLING_MODES = Object.freeze({
    identity_verification: "per_service"
});

const normalizeSessionBillingModes = input => {
    if (input === undefined || input === null) return { ...DEFAULT_SESSION_BILLING_MODES };
    if (typeof input !== "object" || Array.isArray(input)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "sessionBillingModes debe ser un objeto válido.");
    }
    const mode = input.identity_verification ?? "per_service";
    if (!["per_service", "package"].includes(mode)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "El modo de cobro de sesión de identidad debe ser per_service o package.");
    }
    return { identity_verification: mode };
};

export const readPldCommercialContract = async (clientId, mongoSession = null, store = MerchantProductPolicy) => {
    const query = store.findOne({ clientId }).sort({ version: -1 });
    const stored = await (mongoSession ? query.session(mongoSession) : query).lean();
    if (!stored) return { explicit: false, contracted: null, enabled: null, version: 0 };
    const entry = stored.sessions?.pld_expedient;
    return {
        explicit: true,
        contracted: entry?.contracted === true,
        enabled: entry?.contracted === true && entry?.enabled === true,
        version: stored.version
    };
};

const isBlockedWebhookOriginHost = hostname => {
    const h = String(hostname || "").toLowerCase();
    if (!h) return true;
    if (["localhost", "0.0.0.0", "::1", "[::1]"].includes(h) || h.endsWith(".local") || h.endsWith(".internal")) return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
    return false;
};

const normalizeWebhookPolicy = input => {
    if (input === undefined || input === null) return { allowedOrigins: [] };
    if (typeof input !== "object" || Array.isArray(input)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "webhookPolicy debe ser un objeto válido.");
    }
    const rawOrigins = input.allowedOrigins === undefined ? [] : input.allowedOrigins;
    if (!Array.isArray(rawOrigins) || rawOrigins.length > 10) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "webhookPolicy.allowedOrigins debe ser una lista de hasta 10 orígenes HTTPS.");
    }
    const origins = [];
    for (const item of rawOrigins) {
        if (typeof item !== "string") {
            throw policyError(400, "INVALID_PRODUCT_POLICY", "Cada origen webhook permitido debe ser texto HTTPS válido.");
        }
        try {
            const parsed = new URL(item.trim());
            if (parsed.protocol !== "https:" || parsed.username || parsed.password || isBlockedWebhookOriginHost(parsed.hostname)) {
                throw new Error();
            }
            if (!origins.includes(parsed.origin)) origins.push(parsed.origin);
        } catch {
            throw policyError(400, "INVALID_PRODUCT_POLICY", `Origen webhook no permitido: ${item}`);
        }
    }
    return { allowedOrigins: origins };
};

export const readMerchantWebhookPolicy = async (clientId, store = MerchantProductPolicy) => {
    const stored = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    return normalizeWebhookPolicy(stored?.webhookPolicy);
};

export const readSessionBillingMode = async (clientId, sessionId = "identity_verification", store = MerchantProductPolicy) => {
    const stored = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    const mode = stored?.sessionBillingModes?.[sessionId];
    return mode === "package" ? "package" : "per_service";
};

/** Política compatible por defecto para comercios existentes sin registro explícito en MerchantProductPolicy. */
export const buildDefaultMerchantProductPolicy = ({ standaloneServices = {}, pldActive = false } = {}) => {
    const anyStandaloneEnabled = Object.values(standaloneServices || {}).some(cfg => cfg?.enabled === true);
    const services = {
        rfc_calculation: { contracted: true, enabled: true },
        bank_validation: { contracted: true, enabled: true },
        risk_evaluation: { contracted: true, enabled: true },
        fiscal_rfc_validation: {
            contracted: standaloneServices?.fiscal_rfc_validation?.enabled === true,
            enabled: standaloneServices?.fiscal_rfc_validation?.enabled === true
        },
        ine_ocr_front: {
            contracted: standaloneServices?.ine_ocr_front?.enabled === true,
            enabled: standaloneServices?.ine_ocr_front?.enabled === true
        },
        ine_ocr_back: {
            contracted: standaloneServices?.ine_ocr_back?.enabled === true,
            enabled: standaloneServices?.ine_ocr_back?.enabled === true
        },
        face_comparison: {
            contracted: standaloneServices?.face_comparison?.enabled === true,
            enabled: standaloneServices?.face_comparison?.enabled === true
        },
        face_liveness: {
            contracted: standaloneServices?.face_liveness?.enabled === true,
            enabled: standaloneServices?.face_liveness?.enabled === true
        },
        ine_nominal: {
            contracted: standaloneServices?.ine_nominal?.enabled === true,
            enabled: standaloneServices?.ine_nominal?.enabled === true
        },
        curp_renapo: {
            contracted: standaloneServices?.curp_renapo?.enabled === true,
            enabled: standaloneServices?.curp_renapo?.enabled === true
        }
    };
    const sessions = {
        account_verification: { contracted: true, enabled: true },
        identity_verification: { contracted: anyStandaloneEnabled, enabled: anyStandaloneEnabled },
        pld_expedient: { contracted: Boolean(pldActive), enabled: Boolean(pldActive) },
        withdrawal: { contracted: true, enabled: true }
    };
    return { services, sessions };
};

export const readMerchantProductPolicy = async (clientId, { standalone = null, pldPolicy = null, env = process.env, store = MerchantProductPolicy } = {}) => {
    if (!validClientId(clientId)) {
        throw policyError(400, "INVALID_CLIENT", "clientId inválido.");
    }
    const stored = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    const standaloneData = standalone || await readStandaloneIdentityPolicy(clientId, env);
    const pldData = pldPolicy || await getPldPolicy(clientId);
    const pldActive = withdrawalPldEnabled() && pldData?.pldEnabled !== false;
    const defaults = buildDefaultMerchantProductPolicy({
        standaloneServices: standaloneData?.policy?.services || {},
        pldActive
    });

    if (!stored) {
        return {
            clientId,
            explicit: false,
            version: 0,
            services: defaults.services,
            sessions: defaults.sessions,
            sessionBillingModes: { ...DEFAULT_SESSION_BILLING_MODES },
            webhookPolicy: { allowedOrigins: [] },
            changedAt: null,
            actor: null,
            reason: null
        };
    }

    const services = Object.fromEntries(COMMERCIAL_SERVICE_IDS.map(id => {
        const entry = stored.services?.[id] || defaults.services[id];
        const contracted = entry?.contracted === true;
        const enabled = contracted && entry?.enabled === true;
        return [id, { contracted, enabled }];
    }));
    const sessions = Object.fromEntries(COMMERCIAL_SESSION_IDS.map(id => {
        const entry = stored.sessions?.[id] || defaults.sessions[id];
        const contracted = entry?.contracted === true;
        const enabled = contracted && entry?.enabled === true;
        return [id, { contracted, enabled }];
    }));
    return {
        clientId,
        explicit: true,
        version: stored.version,
        services,
        sessions,
        sessionBillingModes: normalizeSessionBillingModes(stored.sessionBillingModes),
        webhookPolicy: normalizeWebhookPolicy(stored.webhookPolicy),
        changedAt: stored.changedAt || null,
        actor: stored.actor || null,
        reason: stored.reason || null
    };
};

const normalizeFlagMap = (input, allowedIds, label) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", `Configuración inválida para ${label}.`);
    }
    const unknown = Object.keys(input).filter(id => !allowedIds.includes(id));
    if (unknown.length) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", `${label} no reconocidos: ${unknown.join(", ")}.`);
    }
    const normalized = {};
    for (const id of allowedIds) {
        const entry = input[id];
        if (!entry || typeof entry !== "object" || typeof entry.contracted !== "boolean" || typeof entry.enabled !== "boolean") {
            throw policyError(400, "INVALID_PRODUCT_POLICY", `Define contracted y enabled (boolean) para ${id}.`);
        }
        if (entry.enabled && !entry.contracted) {
            throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", `No se puede habilitar ${id} sin contratarlo primero.`);
        }
        normalized[id] = { contracted: entry.contracted, enabled: entry.enabled };
    }
    return normalized;
};

export const saveMerchantProductPolicy = async (clientId, input, actor, context = {}, store = MerchantProductPolicy) => {
    if (!validClientId(clientId)) throw policyError(400, "INVALID_CLIENT", "clientId inválido.");
    if (actor?.role !== "admin" || typeof actor.userId !== "string" || !actor.userId || typeof actor.username !== "string" || !actor.username) {
        throw policyError(403, "PRODUCT_POLICY_ADMIN_REQUIRED", "Sólo un administrador puede modificar la política comercial.");
    }
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (!Number.isInteger(input?.expectedVersion) || input.expectedVersion < 0 ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(input?.changeId || "") ||
        reason.length < 10 || reason.length > 500) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "Indica expectedVersion, changeId (UUID) y un motivo de 10 a 500 caracteres.");
    }

    const services = normalizeFlagMap(input.services, COMMERCIAL_SERVICE_IDS, "servicios");
    const sessions = normalizeFlagMap(input.sessions, COMMERCIAL_SESSION_IDS, "sesiones");
    const latest = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    const currentVersion = latest?.version || 0;
    const sessionBillingModes = input.sessionBillingModes !== undefined
        ? normalizeSessionBillingModes(input.sessionBillingModes)
        : normalizeSessionBillingModes(latest?.sessionBillingModes);
    const webhookPolicy = input.webhookPolicy !== undefined
        ? normalizeWebhookPolicy(input.webhookPolicy)
        : normalizeWebhookPolicy(latest?.webhookPolicy);

    // Incompatibilidades claras: no habilitar sesión compuesta si falta su servicio base obligatorio.
    if (sessions.account_verification.enabled && !services.bank_validation.enabled) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de verificación de cuenta requiere habilitar el servicio bank_validation.");
    }
    if (sessions.withdrawal.enabled && (!services.bank_validation.enabled || !services.rfc_calculation.enabled || !services.risk_evaluation.enabled)) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de retiro requiere habilitar bank_validation, rfc_calculation y risk_evaluation.");
    }
    if (sessions.identity_verification.enabled) {
        const hasAnyIdentity = Object.keys(STANDALONE_IDENTITY_SERVICES).some(id => services[id]?.enabled === true);
        if (!hasAnyIdentity) {
            throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de identidad requiere al menos un servicio individual de identidad habilitado.");
        }
    }
    if (sessions.withdrawal.enabled && !sessions.pld_expedient.enabled && withdrawalPldEnabled()) {
        const pldRisk = await (context.getPldPolicy || getPldPolicy)(clientId);
        if (pldRisk?.pldEnabled === true) {
            throw policyError(
                400,
                "INCOMPATIBLE_PRODUCT_POLICY",
                "No se puede deshabilitar pld_expedient mientras el comercio tenga PLD activo en Reglas de riesgo para retiros."
            );
        }
    }

    const operator = { userId: actor.userId, username: actor.username, role: actor.role };
    const payloadHash = createHash("sha256").update(JSON.stringify([input.expectedVersion, services, sessions, sessionBillingModes, webhookPolicy, reason, operator])).digest("hex");
    const replay = await store.findOne({ clientId, changeId: input.changeId }).lean();
    if (replay) {
        if (replay.payloadHash !== payloadHash) {
            throw policyError(409, "PRODUCT_POLICY_VERSION_CONFLICT", "La referencia de cambio ya fue usada con otros datos.");
        }
        return {
            clientId,
            explicit: true,
            version: replay.version,
            services: replay.services,
            sessions: replay.sessions,
            sessionBillingModes: normalizeSessionBillingModes(replay.sessionBillingModes),
            webhookPolicy: normalizeWebhookPolicy(replay.webhookPolicy),
            changedAt: replay.changedAt,
            actor: replay.actor,
            reason: replay.reason
        };
    }

    if (currentVersion !== input.expectedVersion) {
        throw policyError(409, "PRODUCT_POLICY_VERSION_CONFLICT", "La política comercial cambió concurrentemente. Recarga antes de guardar.");
    }

    const row = await store.create({
        clientId,
        version: currentVersion + 1,
        services,
        sessions,
        sessionBillingModes,
        webhookPolicy,
        changeId: input.changeId,
        payloadHash,
        actor: operator,
        reason,
        requestId: context.requestId || null,
        changedAt: new Date()
    });
    return {
        clientId,
        explicit: true,
        version: row.version,
        services: row.services,
        sessions: row.sessions,
        sessionBillingModes: normalizeSessionBillingModes(row.sessionBillingModes),
        webhookPolicy: normalizeWebhookPolicy(row.webhookPolicy),
        changedAt: row.changedAt,
        actor: row.actor,
        reason: row.reason
    };
};

/** Validación en servidor: impide ejecutar servicios o sesiones no contratados o deshabilitados para el comercio. */
export const assertCommercialCapabilityEnabled = async (clientId, { sessionId = null, serviceId = null } = {}, deps = {}) => {
    const store = deps.store || MerchantProductPolicy;
    const stored = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    // Compatibilidad con comercios existentes sin política comercial explícita registrada:
    // los servicios standalone siguen gobernados por StandaloneIdentityServicePolicy y PLD por MerchantRiskPolicy.
    if (!stored) return { explicit: false, version: 0 };

    if (sessionId) {
        const entry = stored.sessions?.[sessionId];
        if (!entry || entry.contracted !== true) {
            throw policyError(403, "SESSION_NOT_CONTRACTED", `La sesión ${sessionId} no está contratada para este comercio.`);
        }
        if (entry.enabled !== true) {
            throw policyError(403, "SESSION_DISABLED", `La sesión ${sessionId} está deshabilitada para este comercio.`);
        }
    }
    if (serviceId) {
        const entry = stored.services?.[serviceId];
        if (!entry || entry.contracted !== true) {
            throw policyError(403, "SERVICE_NOT_CONTRACTED", `El servicio ${serviceId} no está contratado para este comercio.`);
        }
        if (entry.enabled !== true) {
            throw policyError(403, "SERVICE_DISABLED", `El servicio ${serviceId} está deshabilitado para este comercio.`);
        }
    }
    return { explicit: true, version: stored.version };
};
