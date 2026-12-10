/** Servicio de política comercial por comercio (contratación y habilitación efectiva de servicios y sesiones). */
import { createHash } from "node:crypto";
import MerchantProductPolicy from "../models/MerchantProductPolicy.js";
import { STANDALONE_IDENTITY_SERVICES, readStandaloneIdentityPolicy } from "./standaloneIdentityPolicy.service.js";
import { getPldPolicy, withdrawalPldEnabled } from "./withdrawalPld.service.js";

export const COMMERCIAL_SERVICE_IDS = Object.freeze([
    "rfc_calculation",
    "fiscal_rfc_validation",
    "bank_validation",
    "bank_validation_manual",
    "ine_ocr_front",
    "ine_ocr_back",
    "ine_document_math",
    "name_matching",
    "face_comparison",
    "face_liveness",
    "ine_nominal",
    "curp_renapo",
    "risk_evaluation",
    "withdrawal_management"
]);

export const OPTIONAL_LEGACY_SERVICE_IDS = Object.freeze([
    "bank_validation_manual",
    "ine_document_math",
    "name_matching",
    "withdrawal_management"
]);

export const COMMERCIAL_SESSION_IDS = Object.freeze([
    "account_verification",
    "identity_verification",
    "pld_expedient",
    "withdrawal"
]);

export const KYC_COMPOSABLE_SERVICE_IDS = Object.freeze([
    "ine_ocr_front",
    "ine_ocr_back",
    "ine_document_math",
    "name_matching",
    "face_liveness",
    "face_comparison",
    "ine_nominal",
    "curp_renapo",
    "fiscal_rfc_validation"
]);

export const KYC_SESSION_PRESETS = Object.freeze({
    kyc_basic: Object.freeze({
        id: "kyc_basic",
        label: "KYC Básico",
        description: "Captura INE frente/reverso + OCR + validación matemática CURP/MRZ + match de nombres.",
        requiredServices: Object.freeze(["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching"])
    }),
    kyc_biometric: Object.freeze({
        id: "kyc_biometric",
        label: "KYC Biométrico",
        description: "Todo lo de KYC Básico + prueba de vida en vivo + comparación facial 1:1.",
        requiredServices: Object.freeze(["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching", "face_liveness", "face_comparison"])
    }),
    kyc_official: Object.freeze({
        id: "kyc_official",
        label: "KYC Oficial",
        description: "Todo lo de KYC Biométrico + validación oficial en Lista Nominal INE y CURP RENAPO.",
        requiredServices: Object.freeze(["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching", "face_liveness", "face_comparison", "ine_nominal", "curp_renapo"])
    })
});

const KYC_PRESET_IDS = Object.freeze([...Object.keys(KYC_SESSION_PRESETS), "custom"]);

const inferKycPreset = requiredServices => {
    const set = new Set(requiredServices);
    for (const preset of Object.values(KYC_SESSION_PRESETS)) {
        if (preset.requiredServices.length === set.size && preset.requiredServices.every(id => set.has(id))) {
            return preset.id;
        }
    }
    return "custom";
};

const defaultSessionCompositions = (services = {}) => {
    const enabledKyc = KYC_COMPOSABLE_SERVICE_IDS.filter(id => services?.[id]?.enabled === true);
    const hasOcr = enabledKyc.includes("ine_ocr_front") || enabledKyc.includes("ine_ocr_back");
    const requiredServices = [...enabledKyc];
    if (requiredServices.length && services?.name_matching?.enabled === true && !requiredServices.includes("name_matching")) {
        requiredServices.push("name_matching");
    }
    if (hasOcr && services?.ine_document_math?.enabled === true && !requiredServices.includes("ine_document_math")) {
        requiredServices.push("ine_document_math");
    }
    return {
        identity_verification: {
            preset: inferKycPreset(requiredServices),
            requiredServices
        }
    };
};

const normalizeSessionCompositions = (input, services = {}, sessions = {}) => {
    if (input === undefined || input === null) return defaultSessionCompositions(services);
    if (typeof input !== "object" || Array.isArray(input)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "sessionCompositions debe ser un objeto válido.");
    }
    const kycInput = input.identity_verification;
    if (kycInput === undefined || kycInput === null) return defaultSessionCompositions(services);
    if (typeof kycInput !== "object" || Array.isArray(kycInput)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "sessionCompositions.identity_verification debe ser un objeto válido.");
    }
    const rawList = Array.isArray(kycInput.requiredServices) ? kycInput.requiredServices : [];
    const requiredServices = [...new Set(rawList.map(id => String(id || "").trim()).filter(Boolean))];
    const invalidIds = requiredServices.filter(id => !KYC_COMPOSABLE_SERVICE_IDS.includes(id));
    if (invalidIds.length) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", `Servicios no compatibles con sesión KYC: ${invalidIds.join(", ")}.`);
    }
    const rawPreset = typeof kycInput.preset === "string" && kycInput.preset.trim() ? kycInput.preset.trim() : null;
    if (rawPreset && !KYC_PRESET_IDS.includes(rawPreset)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", "Preset de sesión KYC inválido.");
    }
    if (sessions?.identity_verification?.enabled) {
        for (const id of requiredServices) {
            if (services?.[id]?.enabled !== true) {
                throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", `La sesión KYC incluye ${id}, pero ese servicio no está habilitado.`);
            }
        }
    }
    return {
        identity_verification: {
            preset: rawPreset || inferKycPreset(requiredServices),
            requiredServices
        }
    };
};

export const readKycSessionComposition = async (clientId, store = MerchantProductPolicy) => {
    const stored = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    const list = stored?.sessionCompositions?.identity_verification?.requiredServices;
    if (!Array.isArray(list) || !list.length) return null;
    return {
        preset: stored.sessionCompositions.identity_verification.preset || inferKycPreset(list),
        requiredServices: list.filter(id => KYC_COMPOSABLE_SERVICE_IDS.includes(id))
    };
};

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
        bank_validation_manual: { contracted: true, enabled: true },
        name_matching: { contracted: true, enabled: true },
        ine_document_math: { contracted: true, enabled: true },
        risk_evaluation: { contracted: true, enabled: true },
        withdrawal_management: { contracted: true, enabled: true },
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
            sessionCompositions: defaultSessionCompositions(defaults.services),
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
        sessionCompositions: normalizeSessionCompositions(stored.sessionCompositions, services, sessions),
        webhookPolicy: normalizeWebhookPolicy(stored.webhookPolicy),
        changedAt: stored.changedAt || null,
        actor: stored.actor || null,
        reason: stored.reason || null
    };
};

const normalizeFlagMap = (input, allowedIds, label, legacyDefaults = {}) => {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", `Configuración inválida para ${label}.`);
    }
    const unknown = Object.keys(input).filter(id => !allowedIds.includes(id));
    if (unknown.length) {
        throw policyError(400, "INVALID_PRODUCT_POLICY", `${label} no reconocidos: ${unknown.join(", ")}.`);
    }
    const normalized = {};
    for (const id of allowedIds) {
        const entry = input[id] !== undefined ? input[id] : legacyDefaults[id];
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

    const sessions = normalizeFlagMap(input.sessions, COMMERCIAL_SESSION_IDS, "sesiones");
    const legacyBank = input.services?.bank_validation && typeof input.services.bank_validation === "object"
        ? input.services.bank_validation
        : { contracted: false, enabled: false };
    const services = normalizeFlagMap(input.services, COMMERCIAL_SERVICE_IDS, "servicios", {
        bank_validation_manual: { contracted: Boolean(legacyBank.contracted), enabled: Boolean(legacyBank.enabled) },
        name_matching: { contracted: true, enabled: true },
        ine_document_math: { contracted: true, enabled: true },
        withdrawal_management: { contracted: Boolean(sessions.withdrawal.contracted), enabled: Boolean(sessions.withdrawal.enabled) }
    });
    const latest = await store.findOne({ clientId }).sort({ version: -1 }).lean();
    const currentVersion = latest?.version || 0;
    const sessionBillingModes = input.sessionBillingModes !== undefined
        ? normalizeSessionBillingModes(input.sessionBillingModes)
        : normalizeSessionBillingModes(latest?.sessionBillingModes);
    const hasExplicitComposition = input.sessionCompositions !== undefined;
    const sessionCompositions = hasExplicitComposition
        ? normalizeSessionCompositions(input.sessionCompositions, services, sessions)
        : normalizeSessionCompositions(latest?.sessionCompositions, services, sessions);
    const webhookPolicy = input.webhookPolicy !== undefined
        ? normalizeWebhookPolicy(input.webhookPolicy)
        : normalizeWebhookPolicy(latest?.webhookPolicy);

    const hasAnyBankValidation = services.bank_validation.enabled || services.bank_validation_manual.enabled;

    // Incompatibilidades claras: no habilitar sesión compuesta si falta su servicio base obligatorio.
    if (sessions.account_verification.enabled && !hasAnyBankValidation) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de verificación bancaria requiere habilitar validación bancaria automática o manual.");
    }
    if (sessions.account_verification.enabled && !services.name_matching.enabled) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de verificación bancaria requiere habilitar el servicio obligatorio Match de nombres (name_matching).");
    }
    if (sessions.withdrawal.enabled && (!hasAnyBankValidation || !services.rfc_calculation.enabled || !services.risk_evaluation.enabled)) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de retiro requiere habilitar validación bancaria (automática o manual), Cálculo de RFC y Evaluación de riesgo.");
    }
    if (sessions.withdrawal.enabled && (!services.name_matching.enabled || !services.withdrawal_management.enabled)) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión de retiro requiere habilitar los servicios obligatorios Match de nombres (name_matching) y Gestión de retiro (withdrawal_management).");
    }
    if (sessions.identity_verification.enabled) {
        const hasAnyIdentity = Object.keys(STANDALONE_IDENTITY_SERVICES).some(id => services[id]?.enabled === true);
        if (!hasAnyIdentity) {
            throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión KYC requiere al menos un servicio individual de identidad habilitado.");
        }
        if (!services.name_matching.enabled) {
            throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "Match de nombres (name_matching) es obligatorio dentro de la sesión KYC.");
        }
        if (hasExplicitComposition) {
            const kycSteps = sessionCompositions.identity_verification?.requiredServices || [];
            if (!kycSteps.length) {
                throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "Selecciona al menos un paso para la sesión KYC.");
            }
            if (!kycSteps.includes("name_matching")) {
                throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "Match de nombres (name_matching) es obligatorio dentro de la sesión KYC.");
            }
            const hasOcrInKyc = kycSteps.includes("ine_ocr_front") || kycSteps.includes("ine_ocr_back");
            if (hasOcrInKyc && (!services.ine_document_math.enabled || !kycSteps.includes("ine_document_math"))) {
                throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "Validación matemática INE CURP/MRZ (ine_document_math) es obligatoria cuando la sesión KYC incluye OCR.");
            }
            if (kycSteps.includes("face_comparison") && (!kycSteps.includes("ine_ocr_front") || !kycSteps.includes("face_liveness"))) {
                throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "Comparación facial dentro de KYC requiere incluir OCR frontal del INE y Prueba de vida.");
            }
        }
    }
    if (sessions.pld_expedient.enabled && (!services.name_matching.enabled || !services.ine_document_math.enabled)) {
        throw policyError(400, "INCOMPATIBLE_PRODUCT_POLICY", "La sesión KYC + PLD requiere mantener habilitados los servicios obligatorios Match de nombres (name_matching) y Validación matemática INE (ine_document_math).");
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
    const payloadHash = createHash("sha256").update(JSON.stringify([input.expectedVersion, services, sessions, sessionBillingModes, sessionCompositions, webhookPolicy, reason, operator])).digest("hex");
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
            sessionCompositions: normalizeSessionCompositions(replay.sessionCompositions, replay.services, replay.sessions),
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
        sessionCompositions,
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
        sessionCompositions: normalizeSessionCompositions(row.sessionCompositions, row.services, row.sessions),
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
        let entry = stored.services?.[serviceId];
        // Compatibilidad con políticas comerciales guardadas antes de agregar servicios nuevos:
        if (entry === undefined) {
            if (serviceId === "bank_validation_manual") entry = stored.services?.bank_validation;
            else if (serviceId === "withdrawal_management") entry = stored.sessions?.withdrawal;
            else if (serviceId === "name_matching" || serviceId === "ine_document_math") entry = { contracted: true, enabled: true };
        }
        if (!entry || entry.contracted !== true) {
            throw policyError(403, "SERVICE_NOT_CONTRACTED", `El servicio ${serviceId} no está contratado para este comercio.`);
        }
        if (entry.enabled !== true) {
            throw policyError(403, "SERVICE_DISABLED", `El servicio ${serviceId} está deshabilitado para este comercio.`);
        }
    }
    return { explicit: true, version: stored.version };
};
