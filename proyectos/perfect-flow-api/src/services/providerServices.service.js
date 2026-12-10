import { bankProviderOrder } from "../utils/bankProviderPolicy.js";
import { getBankProviderConfiguration, bankProviderConfigured } from "../utils/bankProviderConfiguration.js";
import { readBankProviderPolicy } from "./bankProviderPolicy.service.js";
import { readIdentityProviderPolicy } from "./identityProviderPolicy.service.js";
import {
    defaultIdentityProviderPolicy,
    evaluateIdentityCoverage,
    identityFallbackProvider
} from "../utils/identityProviderPolicy.js";
import {
    getIdentityProviderConfiguration,
    identityProviderConfigured
} from "../utils/identityProviderConfiguration.js";
import { getPldPolicy } from "./withdrawalPld.service.js";
import { readStandaloneIdentityPolicy } from "./standaloneIdentityPolicy.service.js";
import { buildSessionCompositionOverview } from "./sessionCatalog.service.js";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";

const capability = (id, label, integrated, notes) => ({ id, label, integrated, ...(notes ? { notes } : {}) });

/** Comprueba únicamente el formato local, sin leer claves ni consultar proveedores. */
const identityWebhookConfigured = env => {
    if (!env.VERIFICAMEX_WEBHOOK_URL) return true;
    try {
        const url = new URL(env.VERIFICAMEX_WEBHOOK_URL);
        return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
            /^whsec_[A-Za-z0-9+/]+={0,2}$/.test(env.VERIFICAMEX_WEBHOOK_SECRET || "");
    } catch { return false; }
};

/** Catálogo de capacidades del código instalado, no de servicios contratados ni de salud remota. */
export const buildProviderServicesOverview = (policy, env = process.env, pldPolicy = null, identityPolicy = defaultIdentityProviderPolicy(), independent = null, riskSettings = null) => {
    const bankOrder = bankProviderOrder(policy);
    const config = getBankProviderConfiguration(env);
    const identityConfig = getIdentityProviderConfiguration(env);
    const identityCoverage = evaluateIdentityCoverage(identityPolicy, {
        aws: { configured: identityConfig.aws, activatable: identityProviderConfigured("aws", identityConfig) },
        verificamex: identityProviderConfigured("verificamex", identityConfig)
    });
    const primary = bankOrder[0];
    const fallback = bankOrder[1] || null;
    const bankReady = bankProviderConfigured(primary, config);
    const backupReady = fallback ? bankProviderConfigured(fallback, config) : false;
    const evidenceConfigured = identityConfig.evidenceConfigured;
    const identityEnabled = env.PLD_IDENTITY_ENABLED === "true" && pldPolicy?.pldEnabled !== false;
    const identityRequired = env.PLD_IDENTITY_ENABLED === "true" && pldPolicy?.pldEnabled !== false;
    const idPrimary = identityCoverage.primaryProvider;
    const idFallback = identityFallbackProvider(identityPolicy);
    const idComplement = identityCoverage.officialComplement === "verificamex" && idPrimary === "aws" ? ["verificamex", "gridfs"] : ["gridfs"];
    const idPrimaryReady = identityProviderConfigured(idPrimary, identityConfig);
    const idComplementReady = idPrimary === "aws" && identityCoverage.officialComplement === "verificamex" ? identityConfig.verificamex : true;
    const identityConfigured = identityCoverage.completeCoverage && idPrimaryReady && idComplementReady && evidenceConfigured && (idPrimary === "verificamex" ? identityWebhookConfigured(env) : true);

    const services = [
        {
            id: "bank_validation", label: "Verificación bancaria", required: true,
            primaryProvider: primary, complementaryProviders: [], fallbackProvider: fallback,
            enabled: true, configured: bankReady, editable: true,
            reason: "La política bancaria vigente determina el proveedor. El respaldo sólo se usa cuando se confirma que el primer envío no ocurrió; las respuestas inciertas se concilian."
        },
        {
            id: "identity_pld", label: "Identidad PLD (INE, CURP, rostro y prueba de vida)", required: identityRequired,
            primaryProvider: idPrimary, complementaryProviders: idComplement, fallbackProvider: idFallback,
            enabled: identityEnabled, configured: identityConfigured, activatable: identityEnabled && identityConfigured && identityCoverage.activatable, editable: identityEnabled,
            coverage: identityCoverage,
            billingEventType: idPrimary === "aws" ? "pld_identity_verification_aws" : "pld_identity_verification",
            reason: !identityEnabled
                ? "Identificación PLD deshabilitada por el entorno o la política del comercio."
                : idPrimary === "aws"
                    ? !identityConfig.awsCaptureReady
                        ? "La captura oficial Face Liveness no está habilitada en este despliegue; no se pueden iniciar nuevas sesiones de AWS."
                        : identityCoverage.officialComplement === "verificamex"
                        ? "Flujo híbrido AWS (Textract + Rekognition Face Liveness/CompareFaces) complementado con INE/CURP oficial en Verificamex."
                        : "Solo Amazon AWS: cubre OCR, rostro y prueba de vida. Quedan descubiertas la validación oficial INE (Lista Nominal) y CURP (RENAPO)."
                    : "Sesión integral de Verificamex y archivo interno de evidencias. La obligatoriedad en cada retiro depende de la política y los umbrales."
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
            reason: "Amazon Textract está integrado para INE dentro de Identidad PLD; lectura de documentos adicionales pendiente."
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
            reason: "Amazon AWS es candidato para correo; no existe un adaptador de verificación de correo habilitado."
        }
    ];
    const independentLabels = {
        ine_ocr_front: "OCR frontal del INE", ine_ocr_back: "OCR reverso del INE",
        face_comparison: "Comparación facial", face_liveness: "Prueba de vida independiente",
        ine_nominal: "INE Lista Nominal", curp_renapo: "CURP RENAPO",
        fiscal_rfc_validation: "Consulta fiscal SAT independiente"
    };
    const independentEvents = {
        ine_ocr_front: "identity_ocr_front", ine_ocr_back: "identity_ocr_back",
        face_comparison: "identity_face_comparison", face_liveness: "identity_face_liveness",
        ine_nominal: "identity_ine_nominal", curp_renapo: "identity_curp_renapo",
        fiscal_rfc_validation: "identity_fiscal_rfc_validation"
    };
    const independentEventFor = (id, primaryProvider) => {
        if (primaryProvider === "perfect_flow_ocr" && id === "ine_ocr_front") return "identity_ocr_front_internal";
        if (primaryProvider === "perfect_flow_ocr" && id === "ine_ocr_back") return "identity_ocr_back_internal";
        if (primaryProvider === "perfect_flow_liveness" && id === "face_liveness") return "identity_face_liveness_internal";
        if (primaryProvider === "perfect_flow_liveness" && id === "face_comparison") return "identity_face_comparison_internal";
        return independentEvents[id];
    };
    for (const [id, settings] of Object.entries(independent?.policy?.services || {})) {
        if (!independentLabels[id]) continue;
        services.push({
            id: "standalone_" + id, label: independentLabels[id] + " (servicio independiente)",
            required: false, enabled: settings.enabled === true,
            primaryProvider: settings.primaryProvider, complementaryProviders: [],
            fallbackProvider: settings.fallbackProvider,
            configured: independent.configured[id]?.[settings.primaryProvider] === true,
            editable: true, billingEventType: independentEventFor(id, settings.primaryProvider),
            reason: "Contratación por comercio. No depende de PLD ni modifica el expediente."
        });
    }
    const standaloneApiMarketReady = Object.values(independent?.configured || {}).some(value => value.apimarket === true);
    const standaloneAwsReady = Object.values(independent?.configured || {}).some(value => value.aws === true);
    const standaloneInternalOcrReady = Object.values(independent?.configured || {}).some(value => value.perfect_flow_ocr === true);
    const standaloneInternalLivenessReady = Object.values(independent?.configured || {}).some(value => value.perfect_flow_liveness === true);
    const active = new Set(services.filter(service => service.enabled && service.configured)
        .flatMap(service => [service.primaryProvider, ...service.complementaryProviders].filter(Boolean)));
    if (bankReady && fallback && backupReady) active.add(fallback);
    if (identityEnabled && identityConfigured && identityCoverage.fallbackComplete && idFallback && identityProviderConfigured(idFallback, identityConfig)) active.add(idFallback);

    for (const [id, settings] of Object.entries(independent?.policy?.services || {})) {
        if (settings.enabled && settings.fallbackProvider && independent.configured[id]?.[settings.fallbackProvider]) active.add(settings.fallbackProvider);
    }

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
                capability("identity_pld", "Identidad PLD", true, "Sesión integral con video o complemento oficial INE/CURP."),
                capability("ine_reading", "Lectura del INE", true),
                capability("ine_validation", "Validación oficial INE (Lista Nominal)", true),
                capability("curp_validation", "Validación oficial CURP (RENAPO)", true),
                capability("face_comparison", "Comparación facial", true),
                capability("face_liveness", "Prueba de vida con video (PLD integral)", true, "No está disponible como servicio de captura independiente."),
                capability("fiscal_rfc_validation", "Consulta de datos fiscales SAT", true)
            ]
        },
        {
            id: "aws", name: "Amazon AWS", status: "integrated", configured: identityConfig.awsCaptureReady || standaloneAwsReady,
            activatable: identityConfig.awsCaptureReady || standaloneAwsReady, captureIntegrated: identityConfig.awsLivenessCaptureIntegrated,
            backendConfigured: identityConfig.aws || standaloneAwsReady, environmentSupported: identityConfig.awsLivenessRegionSupported || standaloneAwsReady,
            awsRegion: identityConfig.awsRegion,
            awsLivenessRegion: identityConfig.awsLivenessRegion,
            active: active.has("aws"),
            capabilities: [
                capability("ine_reading", "Lectura del INE (Textract frente y reverso)", true, "OCR únicamente; no acredita vigencia oficial ante INE."),
                capability("face_comparison", "Comparación facial (Rekognition CompareFaces)", true),
                capability("face_liveness", "Prueba de vida (Rekognition Face Liveness)", identityConfig.awsLivenessCaptureIntegrated, "Captura oficial sujeta a habilitación explícita del despliegue, con autorización temporal restringida. En región compatible entrega ReferenceImage y hasta cuatro AuditImages, no video completo."),
                capability("document_reading", "Lectura de documentos adicionales", false),
                capability("pld_evidence_storage", "Almacenamiento", false),
                capability("email_verification", "Entrega de códigos de verificación de correo", false)
            ]
        },
        {
            id: "apimarket", name: "API Market", status: "integrated", configured: standaloneApiMarketReady,
            active: active.has("apimarket"),
            capabilities: [
                capability("ine_reading", "OCR de INE frente y reverso", true, "Lectura documental, no validacion oficial de INE."),
                capability("curp_validation", "CURP RENAPO", true),
                capability("fiscal_rfc_validation", "Consulta de datos fiscales SAT", true)
            ]
        },
        {
            id: "adobe-sign", name: "Adobe Acrobat Sign", status: "candidate", configured: false, active: false,
            capabilities: [capability("electronic_signature", "Firma electrónica externa", false,
                "Sujeta a contratación y a una integración comprobada.")]
        },
        {
            id: "perfect_flow_ocr", name: "OCR interno Perfect Flow", status: "integrated", configured: standaloneInternalOcrReady,
            active: active.has("perfect_flow_ocr"),
            capabilities: [
                capability("ine_reading", "OCR de INE frente y reverso (motor interno)", true, "Motor propio local; sin costo externo de proveedor.")
            ]
        },
        {
            id: "perfect_flow_liveness", name: "Biometría interna Perfect Flow", status: "integrated", configured: standaloneInternalLivenessReady,
            active: active.has("perfect_flow_liveness"),
            capabilities: [
                capability("face_liveness", "Prueba de vida activa y anti-spoofing ONNX (motor interno)", true, "Reto activo verificado en servidor + MiniFASNetV2 ONNX en Node.js."),
                capability("face_comparison", "Comparación facial 1:1 ArcFace/MobileFaceNet ONNX (motor interno)", true, "Alineación 5 puntos YuNet + similitud coseno en Node.js.")
            ]
        },
        {
            id: "perfectflow", name: "Perfect Flow (interno)", status: "integrated", configured: true, active: true,
            capabilities: [
                capability("rfc_calculation", "Cálculo de RFC", true),
                capability("withdrawal_management", "Gestión de retiro", true)
            ]
        },
        {
            id: "gridfs", name: "MongoDB GridFS (interno)", status: "integrated", configured: evidenceConfigured,
            active: active.has("gridfs"),
            capabilities: [capability("pld_evidence_storage", "Archivo cifrado de evidencias PLD", true)]
        }
    ];

    const warnings = (independent?.warnings || []).map(message => ({ code: "INDEPENDENT_IDENTITY_UNCONFIGURED", serviceId: "identity_services", message }));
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
        message: "Identidad PLD requiere credenciales locales del proveedor principal, región compatible de Face Liveness cuando se usa AWS y clave de evidencia."
    });
    if (identityEnabled && identityCoverage.uncoveredServices.length) warnings.push({
        code: "IDENTITY_UNCOVERED_SERVICES", serviceId: "identity_pld",
        message: "Servicios descubiertos en Identidad PLD: " + identityCoverage.uncoveredServices.map(item => item.label).join(", ") + "."
    });
    if (!identityConfig.awsCaptureReady) warnings.push({
        code: "AWS_LIVENESS_CAPTURE_UNAVAILABLE", serviceId: "identity_pld",
        message: "No se puede activar ni abrir una nueva sesión AWS sin captura oficial comprobada, credenciales y rol de streaming configurados y habilitación explícita de este despliegue."
    });
    if (identityPolicy?.providers?.aws?.enabled && !identityConfig.awsLivenessRegionSupported) warnings.push({
        code: "AWS_LIVENESS_REGION_UNSUPPORTED", serviceId: "identity_pld",
        message: "La región de captura Face Liveness configurada no es compatible. Ohio (us-east-2) no admite esta capacidad."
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
    const composition = buildSessionCompositionOverview({
        clientId: independent?.policy?.clientId || null,
        bankPolicy: policy,
        identityPolicy,
        pldPolicy,
        riskSettings,
        standalone: independent,
        env
    });
    return {
        catalog,
        services,
        individualServices: composition.individualServices,
        sessions: composition.sessions,
        warnings,
        configurationVersion: policy.version,
        identityConfigurationVersion: identityPolicy?.version ?? 0
    };
};

/** La política bancaria y de identidad viven en esta instalación; PLD usa la política del comercio cuando existe alcance. */
export const readProviderServicesOverview = async (clientId = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID) => {
    const policy = await readBankProviderPolicy();
    const identityPolicy = await readIdentityProviderPolicy();
    const pldPolicy = clientId ? await getPldPolicy(clientId) : null;
    const independent = clientId ? await readStandaloneIdentityPolicy(clientId) : null;
    const riskDoc = clientId ? await MerchantRiskPolicy.findOne({ clientId }).select("settings version").lean() : null;
    const riskSettings = riskDoc?.settings ? { ...riskDoc.settings, version: riskDoc.version ?? 0 } : null;
    return buildProviderServicesOverview(policy, process.env, pldPolicy, identityPolicy, independent, riskSettings);
};
