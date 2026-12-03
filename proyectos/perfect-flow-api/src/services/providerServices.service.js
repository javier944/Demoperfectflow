import { bankProviderOrder } from "../utils/bankProviderPolicy.js";
import { getBankProviderConfiguration, bankProviderConfigured } from "../utils/bankProviderConfiguration.js";
import { readBankProviderPolicy } from "./bankProviderPolicy.service.js";
import { getPldPolicy } from "./withdrawalPld.service.js";

const capability = (id, label, integrated, notes) => ({ id, label, integrated, ...(notes ? { notes } : {}) });

/** Comprueba únicamente el formato local, sin leer claves ni consultar proveedores. */
const identityWebhookConfigured = env => {
    if (!env.VERIFICAMEX_WEBHOOK_URL) return true; // El conector admite consulta de estado.
    try {
        const url = new URL(env.VERIFICAMEX_WEBHOOK_URL);
        return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
            /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(env.VERIFICAMEX_WEBHOOK_SECRET || "");
    } catch { return false; }
};

/** Catálogo de capacidades del código instalado, no de servicios contratados ni de salud remota. */
export const buildProviderServicesOverview = (policy, env = process.env, pldPolicy = null) => {
    const bankOrder = bankProviderOrder(policy);
    const config = getBankProviderConfiguration(env);
    const primary = bankOrder[0];
    const fallback = bankOrder[1] || null;
    const bankReady = bankProviderConfigured(primary, config);
    const backupReady = fallback ? bankProviderConfigured(fallback, config) : false;
    const evidenceConfigured = typeof env.PLD_EVIDENCE_KEY === "string" &&
        /^[a-f0-9]{64}$/i.test(env.PLD_EVIDENCE_KEY);
    const identityEnabled = env.PLD_IDENTITY_ENABLED !== "false" && pldPolicy?.pldEnabled !== false;
    const identityRequired = env.PLD_IDENTITY_ENABLED === "true" && pldPolicy?.pldEnabled !== false;
    const identityConfigured = config.verificamex && evidenceConfigured && identityWebhookConfigured(env);

    const services = [
        {
            id: "bank_validation", label: "Verificación bancaria", required: true,
            primaryProvider: primary, complementaryProviders: [], fallbackProvider: fallback,
            enabled: true, configured: bankReady, editable: true,
            reason: "La política bancaria vigente determina el proveedor. El respaldo sólo se usa cuando se confirma que el primer envío no ocurrió; las respuestas inciertas se concilian."
        },
        {
            id: "identity_pld", label: "Identidad PLD (INE, CURP, rostro y prueba de vida)", required: identityRequired,
            primaryProvider: "verificamex", complementaryProviders: ["gridfs"], fallbackProvider: null,
            enabled: identityEnabled, configured: identityConfigured, editable: false,
            reason: identityEnabled
                ? "Sesión integral de Verificamex y archivo interno de evidencias. La obligatoriedad en cada retiro depende de la política y los umbrales."
                : "Identificación PLD deshabilitada por el entorno o la política del comercio."
        },
        {
            id: "fiscal_rfc_validation", label: "Consulta de datos fiscales SAT", required: false,
            primaryProvider: "verificamex", complementaryProviders: [], fallbackProvider: null,
            enabled: true, configured: config.verificamex, editable: false,
            reason: "Consulta fiscal real cuando se solicita corregir el RFC; si hay falla técnica se conserva el pendiente."
        },
        {
            id: "rfc_calculation", label: "Cálculo de RFC", required: true,
            primaryProvider: "perfectflow", complementaryProviders: [], fallbackProvider: null,
            enabled: true, configured: true, editable: false,
            reason: "Cálculo interno; no equivale a una validación oficial del SAT."
        },
        {
            id: "withdrawal_management", label: "Gestión de retiro", required: true,
            primaryProvider: "perfectflow", complementaryProviders: [], fallbackProvider: null,
            enabled: true, configured: true, editable: false,
            reason: "Sesión, elegibilidad, riesgo y seguimiento del resultado. El comercio ejecuta y comunica el pago."
        },
        {
            id: "pld_evidence_storage", label: "Almacenamiento de expedientes PLD", required: identityRequired,
            primaryProvider: "gridfs", complementaryProviders: [], fallbackProvider: null,
            enabled: true, configured: evidenceConfigured, editable: false,
            reason: "Evidencias cifradas en la base de datos de cada instalación. Conserva también expedientes históricos."
        },
        {
            id: "document_reading", label: "Lectura de documentos adicionales (OCR)", required: false,
            primaryProvider: null, complementaryProviders: [], fallbackProvider: null,
            enabled: false, configured: false, editable: false,
            reason: "Amazon AWS es candidato; no existe un adaptador OCR independiente habilitado."
        },
        {
            id: "electronic_signature", label: "Firma electrónica externa", required: false,
            primaryProvider: null, complementaryProviders: [], fallbackProvider: null,
            enabled: false, configured: false, editable: false,
            reason: "Adobe Acrobat Sign es candidato. Las declaraciones que conserva Perfect Flow no equivalen a un servicio externo de firma."
        },
        {
            id: "email_verification", label: "Verificación de correo electrónico", required: false,
            primaryProvider: null, complementaryProviders: [], fallbackProvider: null,
            enabled: false, configured: false, editable: false,
            reason: "Amazon AWS es candidato; no existe un adaptador de verificación de correo habilitado."
        },
    ];
    const active = new Set(services.filter(service => service.enabled && service.configured)
        .flatMap(service => [service.primaryProvider, ...service.complementaryProviders].filter(Boolean)));
    if (bankReady && fallback && backupReady) active.add(fallback);

    const catalog = [
        {
            id: "stp", name: "STP", status: "integrated", configured: config.stp,
            environmentSupported: config.stpEnvironmentSupported,
            active: active.has("stp"),
            capabilities: [capability("bank_validation", "Verificación bancaria", true,
                "Penny Test y conciliación; este conector utiliza las direcciones de pruebas STP del código actual.")]
        },
        {
            id: "verificamex", name: "Verificamex", status: "integrated", configured: config.verificamex,
            active: active.has("verificamex"),
            capabilities: [
                capability("bank_validation", "Verificación bancaria", true),
                capability("identity_pld", "Identidad PLD", true, "Sesión integral; no son adaptadores independientes."),
                capability("ine_reading", "Lectura del INE", true, "Parte de la sesión integral."),
                capability("ine_validation", "Validación del INE", true, "Parte de la sesión integral."),
                capability("curp_validation", "Validación CURP", true, "Parte de la sesión integral."),
                capability("face_comparison", "Comparación facial", true, "Parte de la sesión integral."),
                capability("face_liveness", "Prueba de vida", true, "Parte de la sesión integral."),
                capability("fiscal_rfc_validation", "Consulta de datos fiscales SAT", true),
            ]
        },
        {
            id: "aws", name: "Amazon AWS", status: "candidate", configured: false, active: false,
            capabilities: [
                capability("ine_reading", "Lectura del INE (OCR general)", false, "No acredita la autenticidad del documento mexicano."),
                capability("face_comparison", "Comparación facial", false),
                capability("face_liveness", "Prueba de vida", false, "Requiere confirmar disponibilidad regional."),
                capability("document_reading", "Lectura de documentos adicionales", false),
                capability("pld_evidence_storage", "Almacenamiento", false),
                capability("email_verification", "Entrega de códigos de verificación de correo", false),
            ]
        },
        {
            id: "adobe-sign", name: "Adobe Acrobat Sign", status: "candidate", configured: false, active: false,
            capabilities: [capability("electronic_signature", "Firma electrónica externa", false,
                "Sujeta a contratación y a una integración comprobada.")]
        },
        {
            id: "perfectflow", name: "Perfect Flow (interno)", status: "integrated", configured: true, active: true,
            capabilities: [
                capability("rfc_calculation", "Cálculo de RFC", true),
                capability("withdrawal_management", "Gestión de retiro", true),
            ]
        },
        {
            id: "gridfs", name: "MongoDB GridFS (interno)", status: "integrated", configured: evidenceConfigured,
            active: active.has("gridfs"),
            capabilities: [capability("pld_evidence_storage", "Archivo cifrado de evidencias PLD", true)]
        },
    ];
    const warnings = [];
    if (!bankReady) warnings.push({
        code: "BANK_PRIMARY_UNCONFIGURED", serviceId: "bank_validation",
        message: "El proveedor bancario principal no tiene los indicadores locales completos. No se cambiará automáticamente a otro por este motivo."
    });
    if (fallback && !backupReady) warnings.push({
        code: "BANK_FALLBACK_UNCONFIGURED", serviceId: "bank_validation",
        message: "El respaldo bancario seleccionado no tiene la configuración local necesaria."
    });
    if (!config.stpEnvironmentSupported) warnings.push({
        code: "STP_PRODUCTION_UNSUPPORTED", serviceId: "bank_validation",
        message: "STP no está habilitable en producción: las direcciones del conector instalado son de pruebas. La configuración histórica se conserva."
    });
    if (bankOrder.includes("stp")) warnings.push({
        code: "STP_TEST_ENDPOINTS", serviceId: "bank_validation",
        message: "El conector STP del código instalado utiliza direcciones de pruebas; no se acredita disponibilidad en producción."
    });
    if (identityEnabled && !identityConfigured) warnings.push({
        code: "IDENTITY_PLD_UNCONFIGURED", serviceId: "identity_pld",
        message: "Identidad PLD requiere credencial, clave de evidencia y configuración del webhook válida cuando se utilice."
    });
    if (!config.verificamex) warnings.push({
        code: "FISCAL_PROVIDER_UNCONFIGURED", serviceId: "fiscal_rfc_validation",
        message: "No está configurada la credencial del proveedor fiscal."
    });
    if (!evidenceConfigured) warnings.push({
        code: "PLD_STORAGE_UNCONFIGURED", serviceId: "pld_evidence_storage",
        message: "No está configurada una clave local con el formato necesario para conservar las evidencias."
    });
    if (!pldPolicy) warnings.push({
        code: "PLD_POLICY_SCOPE_UNKNOWN", serviceId: "identity_pld",
        message: "La vista refleja el entorno instalado; no se consultó una política PLD de comercio específica."
    });
    return { catalog, services, warnings, configurationVersion: policy.version };
};

/** La política bancaria vive en esta instalación; PLD usa la política del comercio cuando existe un alcance conocido. */
export const readProviderServicesOverview = async (clientId = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID) => {
    const policy = await readBankProviderPolicy();
    const pldPolicy = clientId ? await getPldPolicy(clientId) : null;
    return buildProviderServicesOverview(policy, process.env, pldPolicy);
};
