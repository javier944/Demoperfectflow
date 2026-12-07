/** Catálogo unificado de servicios individuales y sesiones compuestas por comercio. */
import { readBankProviderPolicy } from "./bankProviderPolicy.service.js";
import { readIdentityProviderPolicy } from "./identityProviderPolicy.service.js";
import { readStandaloneIdentityPolicy, STANDALONE_IDENTITY_SERVICES } from "./standaloneIdentityPolicy.service.js";
import { readMerchantProductPolicy, buildDefaultMerchantProductPolicy } from "./merchantProductPolicy.service.js";
import { getPldPolicy, withdrawalPldEnabled } from "./withdrawalPld.service.js";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";
import { getBankProviderConfiguration, bankProviderConfigured } from "../utils/bankProviderConfiguration.js";
import { bankProviderOrder } from "../utils/bankProviderPolicy.js";
import { getIdentityProviderConfiguration, identityProviderConfigured } from "../utils/identityProviderConfiguration.js";
import { evaluateIdentityCoverage, defaultIdentityProviderPolicy } from "../utils/identityProviderPolicy.js";

export const INDIVIDUAL_SERVICE_DEFINITIONS = Object.freeze([
    {
        id: "rfc_calculation",
        label: "Cálculo de RFC",
        category: "fiscal",
        endpoint: "/api/v1/rfc/calculate",
        providers: ["perfectflow"],
        billingEventType: "rfc_calculation",
        integrated: true,
        dependencies: [],
        notes: "Cálculo interno; no sustituye una validación oficial ante el SAT."
    },
    {
        id: "fiscal_rfc_validation",
        label: "Consulta fiscal SAT",
        category: "fiscal",
        endpoint: "/api/v1/identity-services/fiscal_rfc_validation",
        providers: ["verificamex"],
        billingEventType: "identity_fiscal_rfc_validation",
        integrated: true,
        dependencies: [],
        notes: "Validación oficial del RFC ante el SAT vía Verificamex."
    },
    {
        id: "bank_validation",
        label: "Verificación bancaria (automática / manual)",
        category: "bank",
        endpoint: "/api/v1/accounts/verification-session",
        providers: ["verificamex", "stp"],
        billingEventType: "bank_account_verification",
        integrated: true,
        dependencies: [],
        notes: "Puede utilizarse de forma independiente sin depósito ni retiro."
    },
    {
        id: "ine_ocr_front",
        label: "OCR frontal INE",
        category: "identity",
        endpoint: "/api/v1/identity-services/ine_ocr_front",
        providers: [...STANDALONE_IDENTITY_SERVICES.ine_ocr_front],
        billingEventType: "identity_ocr_front",
        integrated: true,
        dependencies: [],
        notes: "Extracción de datos visibles; OCR no acredita vigencia oficial ante el INE."
    },
    {
        id: "ine_ocr_back",
        label: "OCR reverso INE",
        category: "identity",
        endpoint: "/api/v1/identity-services/ine_ocr_back",
        providers: [...STANDALONE_IDENTITY_SERVICES.ine_ocr_back],
        billingEventType: "identity_ocr_back",
        integrated: true,
        dependencies: [],
        notes: "Lectura de MRZ, CIC e identificador ciudadano del reverso."
    },
    {
        id: "face_comparison",
        label: "Comparación facial",
        category: "identity",
        endpoint: "/api/v1/identity-services/face_comparison",
        providers: [...STANDALONE_IDENTITY_SERVICES.face_comparison],
        billingEventType: "identity_face_comparison",
        integrated: true,
        dependencies: [],
        notes: "Comparación biométrica 1:1 entre rostro vivo e identificación."
    },
    {
        id: "face_liveness",
        label: "Prueba de vida (captura en vivo)",
        category: "identity",
        endpoint: "/api/v1/identity-services/liveness/session",
        providers: [...STANDALONE_IDENTITY_SERVICES.face_liveness],
        billingEventType: "identity_face_liveness",
        integrated: true,
        dependencies: [],
        notes: "Sólo mediante captura en vivo; AWS conserva imágenes de auditoría, no video completo."
    },
    {
        id: "ine_nominal",
        label: "Validación oficial INE (Lista Nominal)",
        category: "identity",
        endpoint: "/api/v1/identity-services/ine_nominal",
        providers: [...STANDALONE_IDENTITY_SERVICES.ine_nominal],
        billingEventType: "identity_ine_nominal",
        integrated: true,
        dependencies: [],
        optionalInputSources: ["ine_ocr_back"],
        notes: "Consulta oficial sobre Lista Nominal del INE vía Verificamex. Acepta CIC e identificador ciudadano directamente o desde OCR."
    },
    {
        id: "curp_renapo",
        label: "Validación oficial CURP (RENAPO)",
        category: "identity",
        endpoint: "/api/v1/identity-services/curp_renapo",
        providers: [...STANDALONE_IDENTITY_SERVICES.curp_renapo],
        billingEventType: "identity_curp_renapo",
        integrated: true,
        dependencies: [],
        optionalInputSources: ["ine_ocr_front"],
        notes: "Consulta oficial RENAPO vía Verificamex. Acepta CURP directamente o extraída por OCR."
    },
    {
        id: "risk_evaluation",
        label: "Evaluación de riesgo",
        category: "risk",
        kind: "commercial_service",
        endpoint: "/api/v1/risk-evaluations",
        providers: ["perfectflow"],
        billingEventType: null,
        integrated: true,
        dependencies: [],
        notes: "Motor de reglas de riesgo y autorización configurable por comercio."
    },
    {
        id: "evidence_storage",
        label: "Custodia cifrada de evidencias",
        category: "compliance",
        kind: "internal_capability",
        endpoint: null,
        providers: ["gridfs"],
        billingEventType: null,
        integrated: true,
        dependencies: [],
        notes: "Capacidad interna de almacenamiento cifrado AES-256-GCM por comercio y sesión; no es un producto comercial aislado."
    },
    {
        id: "electronic_signature",
        label: "Firma electrónica externa",
        category: "compliance",
        endpoint: null,
        providers: [],
        billingEventType: null,
        integrated: false,
        status: "pending_integration",
        dependencies: [],
        notes: "Integración externa pendiente (candidato Adobe Acrobat Sign). No se simula disponibilidad."
    }
]);

const coverageFrom = (enabled, complete, hasWarnings) => {
    if (!enabled) return "disabled";
    if (!complete) return "incomplete";
    return hasWarnings ? "warning" : "complete";
};

/** Construye la vista de sesiones compuestas y servicios individuales para un comercio y entorno. */
export function buildSessionCompositionOverview({
    clientId = null,
    bankPolicy,
    identityPolicy = defaultIdentityProviderPolicy(),
    pldPolicy = null,
    riskSettings = null,
    standalone = null,
    productPolicy = null,
    env = process.env
}) {
    const bankConfig = getBankProviderConfiguration(env);
    const bankOrder = bankProviderOrder(bankPolicy);
    const bankPrimary = bankOrder[0];
    const bankFallback = bankOrder[1] || null;
    const bankConfigured = bankProviderConfigured(bankPrimary, bankConfig);

    const idConfig = getIdentityProviderConfiguration(env);
    const idCoverage = evaluateIdentityCoverage(identityPolicy, {
        aws: { configured: idConfig.aws, activatable: identityProviderConfigured("aws", idConfig) },
        verificamex: identityProviderConfigured("verificamex", idConfig)
    });

    const pldEnvEnabled = env && Object.hasOwn(env, "PLD_IDENTITY_ENABLED")
        ? env.PLD_IDENTITY_ENABLED === "true"
        : withdrawalPldEnabled();
    const pldActiveByRisk = pldEnvEnabled && pldPolicy?.pldEnabled !== false;
    const standaloneServices = standalone?.policy?.services || {};
    const standaloneConfigured = standalone?.configured || {};
    const effectiveProducts = productPolicy?.services && productPolicy?.sessions
        ? productPolicy
        : {
            explicit: false,
            version: 0,
            ...buildDefaultMerchantProductPolicy({ standaloneServices, pldActive: pldActiveByRisk })
        };

    const serviceContracted = id => effectiveProducts.services?.[id]?.contracted === true;
    const serviceEnabled = id => serviceContracted(id) && effectiveProducts.services?.[id]?.enabled === true;
    const sessionContracted = id => effectiveProducts.sessions?.[id]?.contracted === true;
    const sessionEnabled = id => sessionContracted(id) && effectiveProducts.sessions?.[id]?.enabled === true;

    const pldActive = pldActiveByRisk && sessionEnabled("pld_expedient");
    const enabledStandaloneIds = Object.entries(standaloneServices)
        .filter(([id, cfg]) => cfg?.enabled === true && (!effectiveProducts.explicit || serviceEnabled(id)))
        .map(([id]) => id);
    const standaloneComplete = enabledStandaloneIds.length > 0 && enabledStandaloneIds.every(id => {
        const cfg = standaloneServices[id];
        return standaloneConfigured[id]?.[cfg.primaryProvider] === true ||
            Boolean(cfg.fallbackProvider && standaloneConfigured[id]?.[cfg.fallbackProvider] === true);
    });
    const standaloneWarnings = [];
    for (const id of enabledStandaloneIds) {
        const cfg = standaloneServices[id];
        if (!standaloneConfigured[id]?.[cfg.primaryProvider]) {
            standaloneWarnings.push(`${id}: proveedor principal (${cfg.primaryProvider}) sin configuración local.`);
        }
        if (cfg.fallbackProvider && !standaloneConfigured[id]?.[cfg.fallbackProvider]) {
            standaloneWarnings.push(`${id}: proveedor de respaldo (${cfg.fallbackProvider}) sin configuración local.`);
        }
    }

    const wdIdentityEnabled = riskSettings?.withdrawalIdentityEnabled === true;
    const wdIdentityServices = Object.entries(riskSettings?.withdrawalIdentityServices || {})
        .filter(([, enabled]) => enabled === true)
        .map(([id]) => id);
    const wdIdentityReady = !wdIdentityEnabled || (
        wdIdentityServices.includes("ine_ocr_front") &&
        wdIdentityServices.every(id => standaloneServices[id]?.enabled === true && (
            standaloneConfigured[id]?.[standaloneServices[id]?.primaryProvider] === true ||
            Boolean(standaloneServices[id]?.fallbackProvider && standaloneConfigured[id]?.[standaloneServices[id]?.fallbackProvider] === true)
        ))
    );

    const pldComplete = pldActive && idCoverage.completeCoverage && idCoverage.activatable && idConfig.evidenceConfigured;
    const pldWarnings = [];
    if (pldActive && idCoverage.uncoveredServices.length > 0) {
        pldWarnings.push("Servicios descubiertos en PLD: " + idCoverage.uncoveredServices.map(item => item.label).join(", "));
    }
    if (pldActive && !idConfig.evidenceConfigured) {
        pldWarnings.push("Falta configurar clave de cifrado de evidencias PLD.");
    }

    const accountSessionEnabled = sessionEnabled("account_verification") && serviceEnabled("bank_validation");
    const identitySessionEnabled = sessionEnabled("identity_verification") && enabledStandaloneIds.length > 0;
    const withdrawalSessionEnabled = sessionEnabled("withdrawal") && serviceEnabled("bank_validation") && serviceEnabled("rfc_calculation") && serviceEnabled("risk_evaluation");
    const withdrawalComplete = withdrawalSessionEnabled && bankConfigured && wdIdentityReady && (!pldActive || pldComplete);

    const sessions = [
        {
            id: "account_verification",
            label: "Sesión de verificación de cuenta bancaria",
            endpoint: "/api/v1/accounts/verification-session",
            statusEndpoint: "/api/v1/accounts/verification-session/:sessionId",
            closeEndpoint: "/api/v1/accounts/verification-session/:sessionId/close",
            policyVersion: effectiveProducts.explicit ? effectiveProducts.version : (bankPolicy?.version ?? 0),
            contracted: sessionContracted("account_verification"),
            enabled: accountSessionEnabled,
            configured: bankConfigured,
            coverageStatus: coverageFrom(accountSessionEnabled, bankConfigured, Boolean(bankFallback && !bankProviderConfigured(bankFallback, bankConfig))),
            requiresDeposit: false,
            requiresWithdrawal: false,
            createsPldExpedient: false,
            independentFromPld: true,
            requiredServices: ["bank_validation"],
            conditionalServices: ["rfc_calculation", "evidence_storage"],
            providers: { primary: bankPrimary, fallback: bankFallback },
            warnings: bankConfigured ? [] : ["Proveedor bancario principal sin configuración local."],
            notes: "Opera de manera independiente sin exigir depósito, retiro ni expediente PLD."
        },
        {
            id: "identity_verification",
            label: "Sesión compuesta de identidad independiente",
            endpoint: "/api/v1/identity-sessions",
            statusEndpoint: "/api/v1/identity-sessions/:sessionId",
            stepEndpoint: "/api/v1/identity-sessions/:sessionId/steps/:serviceId",
            closeEndpoint: "/api/v1/identity-sessions/:sessionId/close",
            retryNotificationEndpoint: "/api/v1/identity-sessions/:sessionId/retry-notification",
            portalPath: "/identity-session/:sessionId",
            livenessEndpoint: "/api/v1/identity-services/liveness/session",
            livenessStatusEndpoint: "/api/v1/identity-services/liveness/session/:sessionId",
            billingMode: effectiveProducts.sessionBillingModes?.identity_verification || "per_service",
            policyVersion: standalone?.policy?.version ?? 0,
            contracted: sessionContracted("identity_verification"),
            enabled: identitySessionEnabled,
            configured: standaloneComplete,
            coverageStatus: coverageFrom(identitySessionEnabled, standaloneComplete, standaloneWarnings.length > 0),
            requiresDeposit: false,
            requiresWithdrawal: false,
            createsPldExpedient: false,
            independentFromPld: true,
            requiredServices: enabledStandaloneIds,
            conditionalServices: Object.keys(STANDALONE_IDENTITY_SERVICES).filter(id => !enabledStandaloneIds.includes(id)),
            warnings: standaloneWarnings,
            notes: "Orquesta pasos de identidad independientes con referencia, expiración, idempotencia y notificación sin crear expediente PLD."
        },
        {
            id: "pld_expedient",
            label: "Sesión de expediente PLD integral",
            endpoint: "/api/v1/kyc/session",
            statusEndpoint: "/api/v1/pld/status/:websiteUsernameId",
            policyVersion: identityPolicy?.version ?? 0,
            contracted: sessionContracted("pld_expedient"),
            enabled: pldActive,
            configured: pldComplete,
            coverageStatus: coverageFrom(pldActive, pldComplete, pldWarnings.length > 0),
            requiresDeposit: false,
            requiresWithdrawal: false,
            createsPldExpedient: true,
            independentFromPld: false,
            requiredServices: ["ine_ocr_front", "ine_ocr_back", "face_liveness", "face_comparison", "ine_nominal", "curp_renapo", "evidence_storage"],
            conditionalServices: ["fiscal_rfc_validation"],
            providers: {
                primary: idCoverage.primaryProvider,
                complement: idCoverage.officialComplement || null,
                fallback: identityPolicy?.fallbackProvider || null
            },
            warnings: pldWarnings,
            notes: "Orquesta identidad integral, domicilio, perfil y declaraciones dentro de Expedientes PLD."
        },
        {
            id: "withdrawal",
            label: "Sesión de retiro",
            endpoint: "/api/v1/withdrawals/session",
            statusEndpoint: "/api/v1/withdrawals/session/:sessionId",
            closeEndpoint: "/api/v1/withdrawals/session/:sessionId/close",
            policyVersion: riskSettings?.version ?? bankPolicy?.version ?? 0,
            contracted: sessionContracted("withdrawal"),
            enabled: withdrawalSessionEnabled,
            configured: withdrawalComplete,
            coverageStatus: coverageFrom(
                withdrawalSessionEnabled,
                withdrawalComplete,
                Boolean(bankFallback && !bankProviderConfigured(bankFallback, bankConfig))
            ),
            requiresDeposit: false,
            requiresWithdrawal: true,
            createsPldExpedient: pldActive,
            independentFromPld: !pldActive,
            requiredServices: ["bank_validation", "rfc_calculation", "risk_evaluation"],
            conditionalServices: [
                ...(pldActive ? ["pld_expedient"] : []),
                ...(wdIdentityEnabled ? wdIdentityServices : []),
                "fiscal_rfc_validation"
            ],
            warnings: [
                ...(!bankConfigured ? ["Verificación bancaria sin configuración local completa."] : []),
                ...(wdIdentityEnabled && !wdIdentityReady ? ["Controles adicionales de identidad de retiro con servicios pendientes de contratar/configurar."] : []),
                ...(pldActive && !pldComplete ? ["PLD activo con cobertura o configuración incompleta."] : [])
            ],
            notes: "Secuencia obligatoria: lectura OCR/identidad y controles requeridos primero; corrección corroborada y confirmación del RFC vigente después."
        }
    ];

    const individualServices = INDIVIDUAL_SERVICE_DEFINITIONS.map(def => {
        const kind = def.kind || "commercial_service";
        if (def.id === "electronic_signature") {
            return {
                ...def,
                kind,
                contracted: false,
                enabled: false,
                configured: false,
                observedStatus: "pending_integration"
            };
        }
        if (def.id === "evidence_storage") {
            return {
                ...def,
                kind: "internal_capability",
                contracted: null,
                enabled: true,
                configured: idConfig.evidenceConfigured,
                primaryProvider: "gridfs",
                fallbackProvider: null,
                observedStatus: idConfig.evidenceConfigured ? "configured_local" : "missing_local_config"
            };
        }
        if (Object.hasOwn(STANDALONE_IDENTITY_SERVICES, def.id)) {
            const setting = standaloneServices[def.id];
            const configured = Boolean(setting && standaloneConfigured[def.id]?.[setting.primaryProvider]);
            const isContracted = effectiveProducts.explicit ? serviceContracted(def.id) : (setting?.enabled === true);
            const isEnabled = isContracted && setting?.enabled === true && (!effectiveProducts.explicit || serviceEnabled(def.id));
            return {
                ...def,
                kind,
                contracted: isContracted,
                enabled: isEnabled,
                configured,
                primaryProvider: setting?.primaryProvider || def.providers[0],
                fallbackProvider: setting?.fallbackProvider || null,
                observedStatus: isEnabled ? (configured ? "configured_local" : "missing_local_config") : (isContracted ? "disabled" : "not_contracted")
            };
        }
        if (def.id === "bank_validation") {
            const isContracted = serviceContracted("bank_validation");
            const isEnabled = serviceEnabled("bank_validation");
            return {
                ...def,
                kind,
                contracted: isContracted,
                enabled: isEnabled,
                configured: bankConfigured,
                primaryProvider: bankPrimary,
                fallbackProvider: bankFallback,
                observedStatus: isEnabled ? (bankConfigured ? "configured_local" : "missing_local_config") : (isContracted ? "disabled" : "not_contracted")
            };
        }
        const isContracted = serviceContracted(def.id);
        const isEnabled = serviceEnabled(def.id);
        return {
            ...def,
            kind,
            contracted: isContracted,
            enabled: isEnabled,
            configured: true,
            primaryProvider: "perfectflow",
            fallbackProvider: null,
            observedStatus: isEnabled ? "configured_local" : (isContracted ? "disabled" : "not_contracted")
        };
    });

    return {
        clientId,
        commercialPolicyVersion: effectiveProducts.version ?? 0,
        commercialPolicyExplicit: effectiveProducts.explicit === true,
        generatedAtUtc: new Date().toISOString(),
        individualServices,
        sessions
    };
}

export async function readSessionCompositionOverview(clientId, env = process.env) {
    const [bankPolicy, identityPolicy, pldPolicy, standalone, riskDoc] = await Promise.all([
        readBankProviderPolicy(),
        readIdentityProviderPolicy(),
        clientId ? getPldPolicy(clientId) : Promise.resolve(null),
        clientId ? readStandaloneIdentityPolicy(clientId, env) : Promise.resolve(null),
        clientId ? MerchantRiskPolicy.findOne({ clientId }).select("settings version").lean() : Promise.resolve(null)
    ]);
    const productPolicy = clientId
        ? await readMerchantProductPolicy(clientId, { standalone, pldPolicy, env })
        : null;
    const riskSettings = riskDoc?.settings ? { ...riskDoc.settings, version: riskDoc.version ?? 0 } : null;
    return buildSessionCompositionOverview({
        clientId,
        bankPolicy,
        identityPolicy,
        pldPolicy,
        riskSettings,
        standalone,
        productPolicy,
        env
    });
}
