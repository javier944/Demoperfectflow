import BillingProviderRate from "../models/BillingProviderRate.js";
import BillingClosingEvent from "../models/BillingClosingEvent.js";
import MerchantCompany from "../models/MerchantCompany.js";
import BillingEvent from "../models/source/BillingEvent.js";
import ProviderBillingAttempt from "../models/source/ProviderBillingAttempt.js";
import PldIdentityBillingAttempt from "../models/source/PldIdentityBillingAttempt.js";
import { StandaloneIdentityBillingAttempt, StandaloneLivenessBillingAttempt } from "../models/source/StandaloneIdentityBillingAttempt.js";
import { getBillingDateTime } from "../utils/billingDateTime.js";
import { reportMidnight } from "../utils/ReportDateRange.js";
import { BILLING_EVENT_TYPES, BILLING_EVENT_LABELS } from "../config/billing.js";
import { ensureClient, billingPeriod, calculateClientBilling } from "./commercialBilling.service.js";
import { withClientReportSource, reportModel, deploymentEnvironment } from "./merchantDeployment.service.js";

const MAX_ROWS = 50000;
const MICROS = 1000000;
const bankTypes = ["bank_account_verification", "manual_bank_account_verification"];
const identityTypes = ["pld_identity_verification", "pld_identity_verification_aws", "pld_identity_verification_internal"];
const independentIdentityServices = {
    identity_ocr_front: "ine_ocr_front", identity_ocr_back: "ine_ocr_back",
    identity_ocr_front_internal: "ine_ocr_front", identity_ocr_back_internal: "ine_ocr_back",
    identity_ocr_front_aws: "ine_ocr_front", identity_ocr_back_aws: "ine_ocr_back",
    identity_face_comparison: "face_comparison", identity_face_liveness: "face_liveness",
    identity_face_comparison_internal: "face_comparison", identity_face_liveness_internal: "face_liveness",
    identity_face_comparison_aws: "face_comparison", identity_face_liveness_aws: "face_liveness",
    identity_ine_nominal: "ine_nominal", identity_curp_renapo: "curp_renapo",
    identity_fiscal_rfc_validation: "fiscal_rfc_validation"
};
const operationalProviders = ["perfect_flow_ocr", "perfect_flow_liveness", "aws", "verificamex", "stp", "apimarket"];

// Tarifario público base (sin IVA ni descuentos). Es orientativo, no equivale a facturas del proveedor.
export const PROVIDER_COST_REFERENCE_EXCHANGE_RATE = { mxnPerUsd: 19.6127, date: "2026-12-03" };
const toReferenceMxn = value => value === null ? null :
    Number((value * PROVIDER_COST_REFERENCE_EXCHANGE_RATE.mxnPerUsd).toFixed(6));
const verificamexSource = "https://verificamex.com/precios/verificacion-identidad";
const textractSource = "https://aws.amazon.com/textract/pricing/";
const rekognitionSource = "https://aws.amazon.com/rekognition/pricing/";
const bedrockSource = "https://aws.amazon.com/bedrock/pricing/";

// El acceso regional directo y el perfil multirregión ejecutan el mismo modelo Nova Pro.
// Ambos comparten los identificadores de tarifa; conservamos el modelId observado en cada paso.
const NOVA_PRO_RATE_SERVICES = Object.freeze({
    label: "Bedrock Nova Pro",
    inputService: "bedrock_nova_pro_input_1k",
    outputService: "bedrock_nova_pro_output_1k"
});
export const BEDROCK_MODEL_RATE_SERVICES = Object.freeze({
    "amazon.nova-pro-v1:0": NOVA_PRO_RATE_SERVICES,
    "us.amazon.nova-pro-v1:0": NOVA_PRO_RATE_SERVICES,
    "us.anthropic.claude-haiku-4-5-20251001-v1:0": Object.freeze({
        label: "Bedrock Claude Haiku 4.5",
        inputService: "bedrock_claude_haiku_45_input_1k",
        outputService: "bedrock_claude_haiku_45_output_1k"
    })
});

// La referencia pública no activa ninguna tarifa. El administrador declara un costo USD vigente.
export const PROVIDER_COST_SERVICES = [
    { provider: "verificamex", service: "bank_validation", label: "Prueba de centavo", referenceUsd: 0.910125, referenceMxn: 17.85, referenceCurrency: "MXN", referenceBasis: "20 tokens de referencia", referenceSource: verificamexSource },
    { provider: "stp", service: "bank_validation", label: "Validación bancaria STP", referenceUsd: null, referenceMxn: null, referenceCurrency: null, referenceBasis: "Requiere contrato", referenceSource: null },
    { provider: "verificamex", service: "identity_integral", label: "Identidad integral", referenceUsd: 0.910125, referenceMxn: 17.85, referenceCurrency: "MXN", referenceBasis: "Paquete integral de 20 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "fiscal_rfc_validation", label: "Consulta fiscal SAT (5 tokens)", referenceUsd: 0.227531, referenceMxn: 4.4625, referenceCurrency: "MXN", referenceBasis: "5 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "ine_nominal", label: "INE Lista Nominal", referenceUsd: 0.136519, referenceMxn: 2.6775, referenceCurrency: "MXN", referenceBasis: "3 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "curp_renapo", label: "CURP RENAPO", referenceUsd: 0.136519, referenceMxn: 2.6775, referenceCurrency: "MXN", referenceBasis: "3 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "ine_ocr_front", label: "OCR Verificamex frente", referenceUsd: 0.227531, referenceMxn: 4.4625, referenceCurrency: "MXN", referenceBasis: "5 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "ine_ocr_back", label: "OCR Verificamex reverso", referenceUsd: 0.227531, referenceMxn: 4.4625, referenceCurrency: "MXN", referenceBasis: "5 tokens", referenceSource: verificamexSource },
    { provider: "verificamex", service: "face_comparison", label: "Comparación facial Verificamex", referenceUsd: 0.182025, referenceMxn: 3.57, referenceCurrency: "MXN", referenceBasis: "4 tokens", referenceSource: verificamexSource },
    { provider: "perfect_flow_ocr", service: "ine_ocr_front", engine: "perfect_flow_ocr", unitType: "page", label: "OCR interno Perfect Flow frente", referenceUsd: 0, referenceMxn: 0, referenceCurrency: "USD", referenceBasis: "Motor interno propio (sin costo externo)", referenceSource: null },
    { provider: "perfect_flow_ocr", service: "ine_ocr_back", engine: "perfect_flow_ocr", unitType: "page", label: "OCR interno Perfect Flow reverso", referenceUsd: 0, referenceMxn: 0, referenceCurrency: "USD", referenceBasis: "Motor interno propio (sin costo externo)", referenceSource: null },
    { provider: "perfect_flow_liveness", service: "face_liveness", engine: "perfect_flow_liveness", unitType: "session", label: "Prueba de vida interna Perfect Flow", referenceUsd: 0, referenceMxn: 0, referenceCurrency: "USD", referenceBasis: "Motor interno propio ONNX (sin costo externo)", referenceSource: null },
    { provider: "perfect_flow_liveness", service: "face_comparison", engine: "perfect_flow_liveness", unitType: "comparison", label: "Comparación facial interna Perfect Flow", referenceUsd: 0, referenceMxn: 0, referenceCurrency: "USD", referenceBasis: "Motor interno propio ONNX (sin costo externo)", referenceSource: null },
    { provider: "aws", service: "ine_ocr_front", engine: "textract", unitType: "page", label: "Textract OCR frente", referenceUsd: 0.0015, referenceMxn: toReferenceMxn(0.0015), referenceCurrency: "USD", referenceBasis: "Una página", referenceSource: textractSource },
    { provider: "aws", service: "ine_ocr_back", engine: "textract", unitType: "page", label: "Textract OCR reverso", referenceUsd: 0.0015, referenceMxn: toReferenceMxn(0.0015), referenceCurrency: "USD", referenceBasis: "Una página", referenceSource: textractSource },
    { provider: "aws", service: "bedrock_nova_pro_input_1k", engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", unitType: "per_1k_tokens", label: "Bedrock Nova Pro — entrada (1K tokens)", referenceUsd: 0.0008, referenceMxn: toReferenceMxn(0.0008), referenceCurrency: "USD", referenceBasis: "Por cada 1,000 tokens de entrada", referenceSource: bedrockSource },
    { provider: "aws", service: "bedrock_nova_pro_output_1k", engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", unitType: "per_1k_tokens", label: "Bedrock Nova Pro — salida (1K tokens)", referenceUsd: 0.0032, referenceMxn: toReferenceMxn(0.0032), referenceCurrency: "USD", referenceBasis: "Por cada 1,000 tokens de salida", referenceSource: bedrockSource },
    { provider: "aws", service: "bedrock_claude_haiku_45_input_1k", engine: "bedrock", modelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0", unitType: "per_1k_tokens", label: "Bedrock Claude Haiku 4.5 — entrada (1K tokens)", referenceUsd: 0.001, referenceMxn: toReferenceMxn(0.001), referenceCurrency: "USD", referenceBasis: "Por cada 1,000 tokens de entrada", referenceSource: bedrockSource },
    { provider: "aws", service: "bedrock_claude_haiku_45_output_1k", engine: "bedrock", modelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0", unitType: "per_1k_tokens", label: "Bedrock Claude Haiku 4.5 — salida (1K tokens)", referenceUsd: 0.005, referenceMxn: toReferenceMxn(0.005), referenceCurrency: "USD", referenceBasis: "Por cada 1,000 tokens de salida", referenceSource: bedrockSource },
    { provider: "aws", service: "face_comparison", label: "Rekognition CompareFaces", referenceUsd: 0.001, referenceMxn: toReferenceMxn(0.001), referenceCurrency: "USD", referenceBasis: "Una comparación", referenceSource: rekognitionSource },
    { provider: "aws", service: "face_liveness", label: "Rekognition Face Liveness", referenceUsd: 0.015, referenceMxn: toReferenceMxn(0.015), referenceCurrency: "USD", referenceBasis: "Una prueba de vida", referenceSource: rekognitionSource },
    { provider: "apimarket", service: "curp_renapo", label: "API Market CURP RENAPO", referenceUsd: null, referenceMxn: null, referenceCurrency: null, referenceBasis: "Confirmar tarifa de cuenta", referenceSource: "https://apimarket.mx/marketplace/valida-curp" },
    { provider: "apimarket", service: "fiscal_rfc_validation", label: "API Market datos fiscales SAT", referenceUsd: null, referenceMxn: null, referenceCurrency: null, referenceBasis: "Confirmar tarifa de cuenta", referenceSource: "https://apimarket.mx/marketplace" },
    { provider: "apimarket", service: "ine_ocr_front", label: "API Market OCR INE frente", referenceUsd: null, referenceMxn: null, referenceCurrency: null, referenceBasis: "Confirmar tarifa de cuenta", referenceSource: "https://apimarket.mx/docs/ocr-id" },
    { provider: "apimarket", service: "ine_ocr_back", label: "API Market OCR INE reverso", referenceUsd: null, referenceMxn: null, referenceCurrency: null, referenceBasis: "Confirmar tarifa de cuenta", referenceSource: "https://apimarket.mx/docs/ocr-id" }
];

const controlled = (message, code, status = 400) => Object.assign(new Error(message), { status, code });
const keyOf = (provider, service) => provider + ":" + service;
const catalog = new Map(PROVIDER_COST_SERVICES.map(row => [keyOf(row.provider, row.service), row]));
const validDate = value => {
    if (value == null || typeof value !== "string" && !(value instanceof Date)) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
};
const externalId = value => typeof value === "string" && value.trim() ? value : null;

export const toCostMicros = value => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw controlled("Indica un costo USD no negativo.", "INVALID_PROVIDER_COST");
    }
    const micros = Math.round(value * MICROS);
    if (!Number.isSafeInteger(micros) || Math.abs(micros - value * MICROS) > 0.000001) {
        throw controlled("El costo USD admite hasta seis decimales.", "INVALID_PROVIDER_COST");
    }
    return micros;
};

const companyRequired = async clientId => {
    ensureClient(clientId);
    if (!await MerchantCompany.exists({ clientId })) throw controlled("Empresa no encontrada.", "COMPANY_NOT_FOUND", 404);
};

const presentRate = item => ({
    provider: item.provider,
    service: item.service,
    version: item.version,
    unitCostUsd: item.unitCostMicros / MICROS,
    unitCostMxn: toReferenceMxn(item.unitCostMicros / MICROS),
    active: item.active,
    effectiveAt: item.effectiveAt,
    reason: item.reason
});

/** Una versión nueva nunca cambia el costo estimado de las operaciones realizadas antes de su vigencia. */
export const saveProviderRate = async (input, operator) => {
    const { clientId, provider, service, unitCostUsd, active, expectedVersion, reason } = input || {};
    const normalizedReason = typeof reason === "string" ? reason.trim() : "";
    const unitCostMicros = toCostMicros(unitCostUsd);
    if (typeof provider !== "string" || typeof service !== "string" || !catalog.has(keyOf(provider, service)) || typeof active !== "boolean" ||
        !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
        normalizedReason.length < 10 || normalizedReason.length > 500 ||
        typeof operator !== "string" || !operator.trim()) {
        throw controlled("Selecciona proveedor y servicio, costo, versión y motivo (10 a 500 caracteres).", "INVALID_PROVIDER_COST_RATE");
    }
    await companyRequired(clientId);
    const filter = { clientId, environment: deploymentEnvironment(), provider, service };
    const previous = await BillingProviderRate.findOne(filter).sort({ version: -1 }).lean();
    if ((previous?.version || 0) !== expectedVersion) {
        throw controlled("La tarifa cambió. Consulta nuevamente antes de guardar.", "PROVIDER_RATE_VERSION_CONFLICT", 409);
    }
    if (previous?.active === active && previous?.unitCostMicros === unitCostMicros) {
        return presentRate(previous);
    }
    try {
        const rate = await BillingProviderRate.create({
            ...filter, version: expectedVersion + 1, unitCostMicros, active,
            effectiveAt: new Date(), reason: normalizedReason, createdBy: operator
        });
        return presentRate(rate);
    } catch (error) {
        if (error?.code === 11000) throw controlled("La tarifa cambió. Consulta nuevamente.", "PROVIDER_RATE_VERSION_CONFLICT", 409);
        throw error;
    }
};

/** Registra las referencias explícitamente solicitadas sólo cuando no existe ninguna versión para ese servicio. */
export const applyProviderReferences = async (input, operator) => {
    const { clientId, reason } = input || {};
    const normalizedReason = typeof reason === "string" ? reason.trim() : "";
    if (normalizedReason.length < 10 || normalizedReason.length > 500 || typeof operator !== "string" || !operator.trim()) {
        throw controlled("Indica un motivo de 10 a 500 caracteres para aplicar el tarifario de referencia.", "INVALID_PROVIDER_COST_RATE");
    }
    await companyRequired(clientId);
    const environment = deploymentEnvironment();
    const existing = rateIndex(await collect(BillingProviderRate.find({ clientId, environment })));
    const result = { created: [], skipped: [], failed: [] };
    for (const row of PROVIDER_COST_SERVICES) {
        const { provider, service, referenceUsd } = row;
        if (referenceUsd === null) {
            result.skipped.push({ provider, service, status: "reference_unavailable" });
            continue;
        }
        if (existing.has(keyOf(provider, service))) {
            result.skipped.push({ provider, service, status: "already_configured" });
            continue;
        }
        try {
            // El índice único comercio/entorno/proveedor/servicio/versión protege también entre procesos.
            const saved = await BillingProviderRate.create({
                clientId, environment, provider, service, version: 1,
                unitCostMicros: toCostMicros(referenceUsd), active: true, effectiveAt: new Date(),
                reason: normalizedReason, createdBy: operator
            });
            result.created.push(presentRate(saved));
        } catch (error) {
            if (error?.code === 11000) result.skipped.push({ provider, service, status: "conflict" });
            else {
                console.error("PROVIDER_REFERENCE_RATE_FAILED", { provider, service, code: error?.code });
                result.failed.push({ provider, service, status: "failed" });
            }
        }
    }
    return result;
};

const statusOf = value => ["accepted", "not_sent", "failed", "uncertain", "sending", "unattributed"].includes(value) ? value : "unattributed";

const cleanUsage = usage => {
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) return null;
    const inputTokens = Number.isInteger(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null;
    const outputTokens = Number.isInteger(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
    const totalTokens = Number.isInteger(usage.totalTokens) && usage.totalTokens >= 0
        ? usage.totalTokens
        : (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
    if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
    return { inputTokens, outputTokens, totalTokens };
};

const observedStep = (provider, service, status, occurredAt, quantity = 1, meta = {}) => {
    const engine = ["textract", "bedrock", "perfect_flow_ocr", "perfect_flow_liveness"].includes(meta?.engine) ? meta.engine : null;
    const modelId = typeof meta?.modelId === "string" && meta.modelId.trim() ? meta.modelId.trim().slice(0, 128) : null;
    const attemptRole = ["primary", "complement", "fallback", "rescue"].includes(meta?.attemptRole) ? meta.attemptRole : null;
    const operationId = externalId(meta?.operationId);
    const usage = cleanUsage(meta?.usage);
    return {
        provider: operationalProviders.includes(provider) || provider === "perfectflow" ? provider : null,
        service: catalog.has(keyOf(provider, service)) || provider === "perfectflow" ? service : null,
        status: statusOf(status),
        occurredAt: validDate(occurredAt),
        quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null,
        ...(operationId ? { operationId } : {}),
        ...(engine ? { engine } : {}),
        ...(modelId ? { modelId } : {}),
        ...(attemptRole ? { attemptRole } : {}),
        ...(usage ? { usage } : {})
    };
};

const unknownStep = (provider = null) => observedStep(provider, null, "unattributed", null);

const bankSteps = attempt => {
    if (!attempt) return [unknownStep()];
    const steps = Array.isArray(attempt.providerAttempts) ? attempt.providerAttempts : [];
    if (!steps.length) {
        // Histórico sólo cuando existe evidencia de aceptación y referencia del proveedor real.
        if (attempt.orderAccepted === true && attempt.trackingCode && ["stp", "verificamex"].includes(attempt.bankProvider)) {
            return [observedStep(attempt.bankProvider, "bank_validation", "accepted", attempt.createdAt)];
        }
        return [unknownStep()];
    }
    const unique = new Map();
    const conflicts = new Set();
    for (let idx = 0; idx < steps.length; idx++) {
        const item = steps[idx];
        const id = externalId(item.id);
        if (!id) {
            conflicts.add("missing");
            continue;
        }
        const inferredRole = ["primary", "fallback", "rescue", "complement"].includes(item.attemptRole)
            ? item.attemptRole
            : (idx === 0 ? "primary" : "fallback");
        const value = observedStep(item.provider, "bank_validation",
            item.status === "not_sent" && item.notSentConfirmed !== true ? "uncertain" :
                item.status === "accepted" && !item.trackingCode ? "uncertain" : item.status,
            item.startedAt, 1, { attemptRole: inferredRole });
        if (unique.has(id)) {
            const previous = unique.get(id);
            if (previous.provider !== value.provider || previous.status !== value.status ||
                previous.occurredAt?.getTime() !== value.occurredAt?.getTime()) conflicts.add(id);
        } else unique.set(id, value);
    }
    const result = [...unique].filter(([id]) => !conflicts.has(id)).map(([, value]) => value);
    if (conflicts.size) result.push(unknownStep());
    // Si hubo una aceptación posterior al envío y no está reflejada en el paso, no se inventa otro costo.
    if (attempt.orderAccepted && !result.some(item => item.status === "accepted")) result.push(unknownStep(attempt.bankProvider));
    return result.length ? result : [unknownStep()];
};

const identitySteps = event => {
    const execution = event.providerExecution;
    if (execution && Array.isArray(execution.steps) && execution.steps.length) {
        return execution.steps.map(item => observedStep(item.provider, item.service, item.status, item.occurredAt, item.quantity, item));
    }
    if (event.verificationSource === "verificamex_v3" && event.providerStatus === "FINISHED") {
        // Registro terminal antiguo: un paquete integral, no seis cobros por sus componentes.
        return [observedStep("verificamex", "identity_integral", "accepted", event.createdAt, event.quantity)];
    }
    if (event.verificationSource === "verificamex_v3" && event.providerStatus === "FAILED") {
        return [observedStep("verificamex", "identity_integral", "failed", event.createdAt, event.quantity)];
    }
    // No se infieren OCR, biometría o consultas oficiales a partir del nombre del modo híbrido.
    return [unknownStep()];
};

const eventSteps = (event, attempt) => {
    if (bankTypes.includes(event.eventType)) return bankSteps(attempt);
    if (identityTypes.includes(event.eventType)) return identitySteps(event);
    if (event.eventType === "identity_verification_session") {
        const steps = event.providerExecution?.steps;
        if (!Array.isArray(steps) || !steps.length) return [unknownStep()];
        return steps.map(step => observedStep(step.provider, step.service, step.status, step.occurredAt, step.quantity, step));
    }
    const standaloneService = independentIdentityServices[event.eventType];
    if (standaloneService) {
        const steps = event.providerExecution?.steps;
        if (!Array.isArray(steps) || !steps.length) return [unknownStep()];
        return steps.map(step => step.service === standaloneService
            ? observedStep(step.provider, step.service, step.status, step.occurredAt, step.quantity, step)
            : unknownStep());
    }
    if (event.eventType === "fiscal_rfc_validation") {
        if (event.verificationSource === "verificamex_sat" && event.providerHttpStatus === 200 && ["VALID", "INVALID"].includes(event.providerStatus)) {
            return [observedStep("verificamex", "fiscal_rfc_validation", "accepted", event.createdAt, event.quantity)];
        }
        return [unknownStep()];
    }
    if (["rfc_calculation", "withdrawal_management", "name_matching", "ine_document_math"].includes(event.eventType)) {
        // Costo externo cero no significa costo de infraestructura, personal ni operación cero.
        return [observedStep("perfectflow", event.eventType, "accepted", event.createdAt, event.quantity)];
    }
    return [unknownStep()];
};

/** Un intento sin evento comercial sólo señala posible consumo; jamás confirma un cargo por sí solo. */
const identityAttempt = row => {
    const sessionId = externalId(row?.sessionId);
    if (!sessionId) return null;
    const observed = new Map();
    const add = (provider, service, at, meta = null) => {
        const occurredAt = validDate(at);
        const catKey = keyOf(provider, service);
        if (!occurredAt || !catalog.has(catKey)) return;
        const dedupKey = meta?.engine === "bedrock"
            ? `${catKey}:bedrock:${meta.modelId || "unknown"}:${meta.attemptRole || "primary"}`
            : `${catKey}:${meta?.attemptRole || "primary"}`;
        const previous = observed.get(dedupKey);
        if (!previous || previous.occurredAt > occurredAt) {
            observed.set(dedupKey, observedStep(provider, service, "uncertain", occurredAt, 1, meta));
        }
    };
    add("aws", "face_liveness", row.awsCaptureStartedAt);
    for (const item of Array.isArray(row.providerSteps) ? row.providerSteps : []) {
        if (!["open", "ok", "failed", "unavailable", "uncertain", "accepted", "not_sent", "sending"].includes(item?.status)) continue;
        let service = item.step;
        if (item.provider === "aws" && ["face_liveness_session", "aws_session_init"].includes(service)) service = "face_liveness";
        if (item.provider === "verificamex" && ["verificamex_session", "verificamex_session_init"].includes(service)) service = "identity_integral";
        add(item.provider, service, item.at, item);
    }
    const steps = [...observed.values()].sort((a, b) => a.occurredAt - b.occurredAt);
    if (!steps.length) return null;
    const hasFallbackStep = steps.some(s => s.attemptRole === "fallback" || s.attemptRole === "rescue");
    return { sessionId, steps, date: getBillingDateTime(steps[0].occurredAt).date, fallbackUsed: row.fallbackUsed === true || hasFallbackStep };
};

const rateIndex = rates => {
    const result = new Map();
    for (const rate of rates) {
        const key = keyOf(rate.provider, rate.service);
        const list = result.get(key) || [];
        list.push(rate);
        result.set(key, list);
    }
    for (const list of result.values()) list.sort((a, b) => b.version - a.version);
    return result;
};

/** Comparación hipotética de costo unitario externo por evento; no representa consumo ni precio de venta. */
export const buildProviderReferenceFlows = rates => {
    const bankVariants = eventType => [
        { id: eventType + ":verificamex", eventType, providerLabel: "Verificamex", components: [["verificamex", "bank_validation"]] },
        { id: eventType + ":stp", eventType, providerLabel: "STP", components: [["stp", "bank_validation"]] }
    ];
    const flows = [
        { id: "rfc_calculation:perfectflow", eventType: "rfc_calculation", providerLabel: "Perfect Flow (interno)", components: [] },
        ...bankVariants("bank_account_verification"),
        ...bankVariants("manual_bank_account_verification"),
        { id: "withdrawal_management:perfectflow", eventType: "withdrawal_management", providerLabel: "Perfect Flow (interno)", components: [] },
        { id: "pld_identity_verification:verificamex", eventType: "pld_identity_verification", providerLabel: "Verificamex integral", components: [["verificamex", "identity_integral"]] },
        { id: "pld_identity_verification_aws:hybrid", eventType: "pld_identity_verification_aws", providerLabel: "AWS + Verificamex (INE/CURP)", components: [
            ["aws", "ine_ocr_front"], ["aws", "ine_ocr_back"], ["aws", "face_comparison"], ["aws", "face_liveness"],
            ["verificamex", "ine_nominal"], ["verificamex", "curp_renapo"]
        ] },
        { id: "pld_identity_verification_internal:hybrid", eventType: "pld_identity_verification_internal", providerLabel: "Motores internos ONNX + Verificamex (INE/CURP)", components: [
            ["perfect_flow_ocr", "ine_ocr_front"], ["perfect_flow_ocr", "ine_ocr_back"],
            ["perfect_flow_liveness", "face_comparison"], ["perfect_flow_liveness", "face_liveness"],
            ["verificamex", "ine_nominal"], ["verificamex", "curp_renapo"]
        ] },
        { id: "name_matching:perfectflow", eventType: "name_matching", providerLabel: "Perfect Flow (interno)", components: [] },
        { id: "ine_document_math:perfectflow", eventType: "ine_document_math", providerLabel: "Perfect Flow (interno)", components: [] },
        { id: "fiscal_rfc_validation:verificamex", eventType: "fiscal_rfc_validation", providerLabel: "Verificamex", components: [["verificamex", "fiscal_rfc_validation"]] }
    ];
    for (const [eventType, service] of Object.entries(independentIdentityServices)) {
        for (const item of PROVIDER_COST_SERVICES.filter(row => row.service === service && ["aws", "verificamex", "apimarket"].includes(row.provider) &&
            (row.provider !== "apimarket" || !/_(internal|aws)$/.test(eventType)))) {
            flows.push({ id: eventType + ":" + item.provider, eventType, providerLabel: item.provider === "aws" ? "Amazon AWS" : item.provider === "apimarket" ? "API Market" : "Verificamex",
                components: [[item.provider, service]] });
        }
    }
    return flows.map(flow => {
        const components = flow.components.map(([provider, service]) => {
            const item = catalog.get(keyOf(provider, service));
            const rate = rates.get(keyOf(provider, service))?.[0];
            const currentMicros = rate?.active && Number.isSafeInteger(rate.unitCostMicros) && rate.unitCostMicros >= 0
                ? rate.unitCostMicros : null;
            return { provider, service, label: item.label, referenceUsd: item.referenceUsd,
                referenceMicros: item.referenceUsd === null ? null : toCostMicros(item.referenceUsd),
                currentMicros };
        });
        const referenceMicros = components.some(row => row.referenceMicros === null) ? null :
            components.reduce((total, row) => total + row.referenceMicros, 0);
        const currentSum = components.some(row => row.currentMicros === null) ? null :
            components.reduce((total, row) => total + row.currentMicros, 0);
        const currentMicros = Number.isSafeInteger(currentSum) ? currentSum : null;
        const referenceUsd = referenceMicros === null ? null : referenceMicros / MICROS;
        const currentUsd = currentMicros === null ? null : currentMicros / MICROS;
        const hasAwsOcr = components.some(c => c.provider === "aws" && ["ine_ocr_front", "ine_ocr_back"].includes(c.service));
        return {
            ...flow, label: BILLING_EVENT_LABELS[flow.eventType],
            referenceUsd, referenceMxn: toReferenceMxn(referenceUsd),
            currentUsd, currentMxn: toReferenceMxn(currentUsd),
            ...(hasAwsOcr ? {
                ocrEngineReference: "textract_only",
                variableEngineNote: "Referencia fija por página con AWS Textract; si se habilita rescate opcional con AWS Bedrock el costo varía por modelo y tokens (entrada/salida)."
            } : {}),
            components: components.map(({ provider, service, label, referenceUsd }) => ({ provider, service, label, referenceUsd }))
        };
    });
};

const ratedStep = (step, rates) => {
    let costMicros = null;
    let rateVersion = null;
    let issue = null;
    if (step.provider === "aws" && step.engine === "bedrock") {
        // Bedrock nunca se valora con la tarifa por página de Textract; exige modelo y tokens entrada/salida.
        let referenceCostMicros = null;
        const modelDef = step.modelId ? BEDROCK_MODEL_RATE_SERVICES[step.modelId] : null;
        const hasTokens = Boolean(step.usage && Number.isInteger(step.usage.inputTokens) && Number.isInteger(step.usage.outputTokens));
        if (step.status === "not_sent") {
            costMicros = 0;
            referenceCostMicros = 0;
        } else if (step.status !== "accepted") {
            issue = step.status === "unattributed" ? "EVIDENCE_NOT_AVAILABLE" : "CHARGE_NOT_CONFIRMED";
        } else if (!step.occurredAt) {
            issue = "EVIDENCE_NOT_AVAILABLE";
        } else if (!hasTokens) {
            issue = "USAGE_NOT_AVAILABLE";
        } else if (!modelDef) {
            issue = "RATE_NOT_AVAILABLE";
        } else {
            const inRate = rates.get(keyOf("aws", modelDef.inputService))?.find(item =>
                validDate(item.effectiveAt)?.getTime() <= step.occurredAt.getTime());
            const outRate = rates.get(keyOf("aws", modelDef.outputService))?.find(item =>
                validDate(item.effectiveAt)?.getTime() <= step.occurredAt.getTime());
            if (!inRate || !inRate.active || !outRate || !outRate.active) {
                issue = "RATE_NOT_AVAILABLE";
            } else {
                const rawMicros = Math.round((inRate.unitCostMicros * step.usage.inputTokens + outRate.unitCostMicros * step.usage.outputTokens) / 1000);
                if (!Number.isSafeInteger(rawMicros)) issue = "AMOUNT_TOO_LARGE";
                else {
                    costMicros = rawMicros;
                    rateVersion = inRate.version + "/" + outRate.version;
                }
            }
            const refIn = catalog.get(keyOf("aws", modelDef.inputService))?.referenceUsd;
            const refOut = catalog.get(keyOf("aws", modelDef.outputService))?.referenceUsd;
            if (typeof refIn === "number" && typeof refOut === "number") {
                const refMicros = Math.round((toCostMicros(refIn) * step.usage.inputTokens + toCostMicros(refOut) * step.usage.outputTokens) / 1000);
                if (Number.isSafeInteger(refMicros)) referenceCostMicros = refMicros;
            }
        }
        return {
            ...step, rateVersion, costMicros, estimatedCostUsd: costMicros === null ? null : costMicros / MICROS,
            referenceCostMicros, referenceEstimatedCostUsd: referenceCostMicros === null ? null : referenceCostMicros / MICROS,
            issue, billingUnit: "tokens"
        };
    }
    const isInternalZeroCostProvider = step.provider === "perfect_flow_ocr" || step.provider === "perfect_flow_liveness";
    if ((step.status === "not_sent" || (isInternalZeroCostProvider && ["failed", "uncertain"].includes(step.status))) && step.provider && step.service && step.quantity) costMicros = 0;
    else if (step.status !== "accepted") issue = step.status === "unattributed" ? "EVIDENCE_NOT_AVAILABLE" : "CHARGE_NOT_CONFIRMED";
    else if (step.provider === "perfectflow" && step.quantity) costMicros = 0;
    else if (!step.provider || !step.service || !step.quantity || !step.occurredAt) issue = "EVIDENCE_NOT_AVAILABLE";
    else {
        const rate = rates.get(keyOf(step.provider, step.service))?.find(item =>
            validDate(item.effectiveAt)?.getTime() <= step.occurredAt.getTime());
        if (!rate || !rate.active) issue = "RATE_NOT_AVAILABLE";
        else if (!Number.isSafeInteger(rate.unitCostMicros * step.quantity)) issue = "AMOUNT_TOO_LARGE";
        else {
            costMicros = rate.unitCostMicros * step.quantity;
            rateVersion = rate.version;
        }
    }
    // Referencia independiente de la tarifa registrada. No se usa para cierres, venta o margen.
    let referenceCostMicros = null;
    if ((step.status === "not_sent" || (isInternalZeroCostProvider && ["failed", "uncertain"].includes(step.status))) && step.provider && step.service && step.quantity) referenceCostMicros = 0;
    else if (step.status === "accepted" && step.quantity && step.occurredAt) {
        const reference = step.provider === "perfectflow" ? 0 : catalog.get(keyOf(step.provider, step.service))?.referenceUsd;
        if (typeof reference === "number" && Number.isFinite(reference)) {
            const total = toCostMicros(reference) * step.quantity;
            if (Number.isSafeInteger(total)) referenceCostMicros = total;
        }
    }
    return {
        ...step, rateVersion, costMicros, estimatedCostUsd: costMicros === null ? null : costMicros / MICROS,
        referenceCostMicros, referenceEstimatedCostUsd: referenceCostMicros === null ? null : referenceCostMicros / MICROS,
        issue
    };
};

const sumSafe = (previous, value) => {
    const next = previous + value;
    if (!Number.isSafeInteger(next)) throw controlled("El total supera el límite de cálculo exacto.", "PROVIDER_COST_AMOUNT_TOO_LARGE", 422);
    return next;
};

const VALID_FILTER_PROVIDERS = new Set(["aws", "verificamex", "stp", "perfectflow", "perfect_flow_ocr", "perfect_flow_liveness", "apimarket"]);
const VALID_FILTER_ENGINES = new Set(["textract", "bedrock", "perfect_flow_ocr", "perfect_flow_liveness"]);
const VALID_FILTER_STATUSES = new Set(["accepted", "not_sent", "failed", "uncertain", "sending", "unattributed"]);

const normalizeReportFilters = (filters = {}) => {
    const clean = key => typeof filters[key] === "string" && filters[key].trim() ? filters[key].trim().toLowerCase() : null;
    const provider = clean("provider");
    const engine = clean("engine");
    const service = clean("service");
    const status = clean("status");
    if (provider && !VALID_FILTER_PROVIDERS.has(provider)) throw controlled("Filtro de proveedor inválido.", "INVALID_PROVIDER_COST_FILTER");
    if (engine && !VALID_FILTER_ENGINES.has(engine)) throw controlled("Filtro de motor inválido.", "INVALID_PROVIDER_COST_FILTER");
    if (status && !VALID_FILTER_STATUSES.has(status)) throw controlled("Filtro de estado inválido.", "INVALID_PROVIDER_COST_FILTER");
    if (service && !/^[a-z0-9_]{2,64}$/.test(service)) throw controlled("Filtro de servicio inválido.", "INVALID_PROVIDER_COST_FILTER");
    return { provider, engine, service, status };
};

const stepMatchesFilters = (step, filters) => {
    if (filters.provider && step.provider !== filters.provider) return false;
    if (filters.engine) {
        const stepEngine = step.engine === "bedrock"
            ? "bedrock"
            : ["perfect_flow_ocr", "perfect_flow_liveness"].includes(step.engine)
                ? step.engine
                : (step.provider === "aws" && ["ine_ocr_front", "ine_ocr_back"].includes(step.service) ? "textract" : null);
        if (stepEngine !== filters.engine) return false;
    }
    if (filters.service && step.service !== filters.service) return false;
    if (filters.status && step.status !== filters.status) return false;
    return true;
};

/** Valora únicamente pasos observados y separa estimaciones incompletas de costos cero reales. */
export const buildProviderCostReport = ({ events = [], attempts = [], identityAttempts = [], standaloneAttempts = [], standaloneLinks = [], packageLinks = [], eventLinks = [], identityLinks = [], rates = [], sales = new Map(), startDate = null, endDate = null, filters = {} }) => {
    const activeFilters = normalizeReportFilters(filters);
    const hasFilter = Boolean(activeFilters.provider || activeFilters.engine || activeFilters.service || activeFilters.status);
    const byAttempt = new Map(attempts.map(row => [row.id, row]));
    const byLink = new Map();
    for (const row of eventLinks) byLink.set(row.providerAttemptId, (byLink.get(row.providerAttemptId) || 0) + 1);
    const byIdentity = new Map();
    for (const row of identityLinks) byIdentity.set(row.referenceId, (byIdentity.get(row.referenceId) || 0) + 1);
    const index = rateIndex(rates);
    const rows = [];
    const groups = new Map();
    const daily = new Map();
    const totals = { rows: 0, partialRows: 0, knownSteps: 0, knownCostUsd: null, estimatedCostUsd: null,
        comparableSaleUsd: null, comparableCostUsd: null, comparableMarginUsd: null, comparableEvents: 0,
        consumptionStatus: "no_activity", referenceKnownSteps: 0, referencePartialRows: 0,
        referenceKnownCostUsd: null, referenceEstimatedCostUsd: null,
        fallbackRows: 0, reconciledEvents: 0, unreconciledAttempts: 0,
        textractSteps: 0, bedrockSteps: 0, primarySteps: 0, complementSteps: 0, fallbackSteps: 0 };

    let knownTotal = 0, comparableSale = 0, comparableCost = 0, referenceKnownTotal = 0;
    const append = (row, rawSteps, sale, confirmedProviders = null) => {
        const ratedSteps = rawSteps.map(item => ratedStep(item, index));
        const steps = hasFilter ? ratedSteps.filter(step => stepMatchesFilters(step, activeFilters)) : ratedSteps;
        if (hasFilter && !steps.length) return;
        let knownCost = 0, referenceKnownCost = 0;
        const knownSteps = steps.filter(item => item.costMicros !== null).length;
        const incomplete = steps.some(item => item.costMicros === null);
        const referenceKnownSteps = steps.filter(item => item.referenceCostMicros !== null).length;
        const referenceIncomplete = steps.some(item => item.referenceCostMicros === null);
        const rowFallbackUsed = row.fallbackUsed === true || steps.some(s => s.attemptRole === "fallback" || s.attemptRole === "rescue");
        if (rowFallbackUsed) totals.fallbackRows++;
        if (row.eventType) totals.reconciledEvents++; else totals.unreconciledAttempts++;
        for (const step of steps) {
            if (step.engine === "bedrock") totals.bedrockSteps++;
            else if (step.provider === "aws" && ["ine_ocr_front", "ine_ocr_back"].includes(step.service)) totals.textractSteps++;
            const role = step.attemptRole || (
                step.provider === "verificamex" && ["ine_nominal", "curp_renapo"].includes(step.service) && row.eventType === "pld_identity_verification_aws"
                    ? "complement"
                    : "primary"
            );
            if (role === "complement") totals.complementSteps++;
            else if (role === "fallback" || role === "rescue") totals.fallbackSteps++;
            else totals.primarySteps++;
            knownCost = sumSafe(knownCost, step.costMicros ?? 0);
            referenceKnownCost = sumSafe(referenceKnownCost, step.referenceCostMicros ?? 0);
            const key = step.engine === "bedrock"
                ? (step.provider || "unknown") + ":" + (step.service || "unknown") + ":bedrock:" + (step.modelId || "unknown")
                : keyOf(step.provider || "unknown", step.service || "unknown");
            const group = groups.get(key) || {
                provider: step.provider, service: step.service,
                ...(step.engine ? { engine: step.engine } : {}),
                ...(step.modelId ? { modelId: step.modelId } : {}),
                accepted: 0, notSent: 0, unconfirmed: 0, missingRate: 0,
                primaryAttempts: 0, complementAttempts: 0, fallbackAttempts: 0,
                inputTokens: 0, outputTokens: 0,
                knownSteps: 0, knownCostMicros: 0, partial: false,
                referenceKnownSteps: 0, referenceKnownCostMicros: 0, referencePartial: false
            };
            if (role === "complement") group.complementAttempts++;
            else if (role === "fallback" || role === "rescue") group.fallbackAttempts++;
            else group.primaryAttempts++;
            if (step.usage?.inputTokens) group.inputTokens = sumSafe(group.inputTokens, step.usage.inputTokens);
            if (step.usage?.outputTokens) group.outputTokens = sumSafe(group.outputTokens, step.usage.outputTokens);
            if (step.status === "accepted") group.accepted = sumSafe(group.accepted, step.quantity || 0);
            else if (step.status === "not_sent") group.notSent++;
            else group.unconfirmed++;
            if (step.issue === "RATE_NOT_AVAILABLE" || step.issue === "USAGE_NOT_AVAILABLE") group.missingRate++;
            if (step.costMicros === null) group.partial = true;
            else group.knownSteps++;
            group.knownCostMicros = sumSafe(group.knownCostMicros, step.costMicros ?? 0);
            if (step.referenceCostMicros === null) group.referencePartial = true;
            else group.referenceKnownSteps++;
            group.referenceKnownCostMicros = sumSafe(group.referenceKnownCostMicros, step.referenceCostMicros ?? 0);
            groups.set(key, group);
        }
        knownTotal = sumSafe(knownTotal, knownCost);
        totals.knownSteps += knownSteps;
        referenceKnownTotal = sumSafe(referenceKnownTotal, referenceKnownCost);
        totals.referenceKnownSteps += referenceKnownSteps;
        if (referenceIncomplete) totals.referencePartialRows++;
        const saleMicros = typeof sale === "number" && Number.isFinite(sale) && sale >= 0 && Number.isSafeInteger(Math.round(sale * MICROS))
            ? Math.round(sale * MICROS) : null;
        const comparable = saleMicros !== null && !incomplete && row.eventType != null && !hasFilter;
        if (incomplete) totals.partialRows++;
        if (comparable) {
            totals.comparableEvents++;
            comparableSale = sumSafe(comparableSale, saleMicros);
            comparableCost = sumSafe(comparableCost, knownCost);
        }
        const dayKey = row.date || "sin-fecha";
        const dayBucket = daily.get(dayKey) || {
            date: dayKey, rows: 0, partialRows: 0, fallbackRows: 0,
            knownSteps: 0, knownCostMicros: 0, comparableEvents: 0, comparableSaleMicros: 0, comparableCostMicros: 0
        };
        dayBucket.rows++;
        if (incomplete) dayBucket.partialRows++;
        if (rowFallbackUsed) dayBucket.fallbackRows++;
        dayBucket.knownSteps += knownSteps;
        dayBucket.knownCostMicros = sumSafe(dayBucket.knownCostMicros, knownCost);
        if (comparable) {
            dayBucket.comparableEvents++;
            dayBucket.comparableSaleMicros = sumSafe(dayBucket.comparableSaleMicros, saleMicros);
            dayBucket.comparableCostMicros = sumSafe(dayBucket.comparableCostMicros, knownCost);
        }
        daily.set(dayKey, dayBucket);
        const providers = confirmedProviders ?? [...new Set(steps.filter(item => item.status !== "not_sent" && item.status !== "unattributed").map(item => item.provider).filter(Boolean))];
        rows.push({
            ...row, fallbackUsed: rowFallbackUsed, providers, steps, knownCostUsd: knownSteps ? knownCost / MICROS : null,
            estimatedCostUsd: incomplete ? null : knownCost / MICROS,
            referenceKnownCostUsd: referenceKnownSteps ? referenceKnownCost / MICROS : null,
            referenceEstimatedCostUsd: referenceIncomplete ? null : referenceKnownCost / MICROS,
            saleUsd: saleMicros === null ? null : saleMicros / MICROS,
            marginUsd: comparable ? (saleMicros - knownCost) / MICROS : null
        });
    };
    const packageChildrenByRef = new Map();
    for (const child of standaloneAttempts) {
        if (child?.billingMode !== "package_step" || !child?.sessionReference) continue;
        const list = packageChildrenByRef.get(child.sessionReference) || [];
        list.push(child);
        packageChildrenByRef.set(child.sessionReference, list);
    }
    const standaloneSeen = new Set();

    for (const event of events) {
        const bank = bankTypes.includes(event.eventType);
        const attempt = bank ? byAttempt.get(event.providerAttemptId) : null;
        const conflicting = bank && (byLink.get(event.providerAttemptId) || 0) > 1 ||
            identityTypes.includes(event.eventType) && (byIdentity.get(event.referenceId) || 0) > 1;
        const sale = sales.get(String(event._id));
        const sessionRef = event.providerExecution?.sessionReference || (event.eventType === "identity_verification_session" ? "identity_verification_session:" + event.referenceId : null);
        let stepsForEvent = conflicting ? [unknownStep()] : eventSteps(event, attempt);
        let eventFallback = attempt?.fallbackUsed === true || event.providerExecution?.fallbackUsed === true;
        if (!conflicting && event.eventType === "identity_verification_session" && sessionRef) {
            const linkedChildren = packageChildrenByRef.get(sessionRef) || [];
            if (linkedChildren.length) {
                const mergedSteps = [...stepsForEvent];
                const includedOpIds = new Set(mergedSteps.map(st => st.operationId).filter(Boolean));
                const unmatchedSigCounts = new Map();
                const stepSig = st => [
                    st.provider || "",
                    st.service || "",
                    st.engine || (st.provider === "aws" && ["ine_ocr_front", "ine_ocr_back"].includes(st.service) ? "textract" : ""),
                    st.attemptRole || "primary"
                ].join("|");
                for (const st of mergedSteps) {
                    if (st.operationId) continue;
                    const sig = stepSig(st);
                    unmatchedSigCounts.set(sig, (unmatchedSigCounts.get(sig) || 0) + 1);
                }
                for (const child of linkedChildren) {
                    const childRefType = child.operationId ? "standalone_identity_operation" : "standalone_identity_session";
                    const childRefId = externalId(child.operationId || child.sessionId);
                    if (!childRefId) continue;
                    standaloneSeen.add(childRefType + ":" + childRefId);
                    if (child.fallbackUsed === true) eventFallback = true;
                    if (includedOpIds.has(childRefId)) continue;
                    const rawChildSteps = child.operationId
                        ? (child.providerSteps || [])
                        : [{ provider: child.provider || "aws", service: "face_liveness", status: "uncertain", occurredAt: child.providerAttemptedAt }];
                    for (const rawStep of rawChildSteps) {
                        if (!rawStep || rawStep.status === "not_sent" || !validDate(rawStep.occurredAt) || !catalog.has(keyOf(rawStep.provider, rawStep.service))) continue;
                        const sig = stepSig(rawStep);
                        const remaining = unmatchedSigCounts.get(sig) || 0;
                        if (remaining > 0 && rawStep.status === "accepted") {
                            unmatchedSigCounts.set(sig, remaining - 1);
                            continue;
                        }
                        const effectiveStatus = rawStep.status === "accepted" ? "accepted" : (rawStep.status === "failed" ? "failed" : "uncertain");
                        mergedSteps.push(observedStep(rawStep.provider, rawStep.service, effectiveStatus, rawStep.occurredAt, rawStep.quantity || 1, {
                            ...rawStep,
                            operationId: childRefId
                        }));
                    }
                }
                stepsForEvent = mergedSteps;
            }
        }
        append({
            id: String(event._id), reference: event.referenceId, eventType: event.eventType,
            sessionReference: sessionRef,
            label: BILLING_EVENT_LABELS[event.eventType], date: event.createdDate, source: event.verificationSource || null,
            fallbackUsed: eventFallback,
            attributionConflict: conflicting
        }, stepsForEvent, conflicting ? null : sale);
    }
    // Intenciones de proveedor sin evento final, o asociados ambiguamente, se cuentan una sola vez.
    for (const attempt of attempts) {
        if (!attempt.inPeriod || byLink.get(attempt.id) === 1) continue;
        append({
            id: "attempt:" + attempt.id, reference: attempt.id, eventType: null,
            label: "Intento bancario sin evento conciliado", date: attempt.date, source: attempt.source || null,
            fallbackUsed: attempt.fallbackUsed === true, attributionConflict: (byLink.get(attempt.id) || 0) > 1
        }, bankSteps(attempt), null);
    }
    // Un evento de identidad asociado, inclusive fuera del intervalo, tiene prioridad sobre el intento.
    const identityWithEvent = new Set(events.filter(row => identityTypes.includes(row.eventType) &&
        row.referenceType === "pld_identity_session").map(row => row.referenceId));
    const identitySeen = new Set();
    for (const row of identityAttempts) {
        const attempt = identityAttempt(row);
        if (!attempt || byIdentity.has(attempt.sessionId) || identityWithEvent.has(attempt.sessionId) ||
            identitySeen.has(attempt.sessionId) || startDate && attempt.date < startDate || endDate && attempt.date > endDate) continue;
        identitySeen.add(attempt.sessionId);
        append({
            id: "identity-attempt:" + attempt.sessionId, reference: attempt.sessionId, eventType: null,
            label: "Intento de identidad sin evento conciliado", date: attempt.date, source: null,
            fallbackUsed: attempt.fallbackUsed, attributionConflict: false
        }, attempt.steps, null, []);
    }
    const standaloneWithEvent = new Set([...standaloneLinks, ...events.filter(row => independentIdentityServices[row.eventType])]
        .map(row => row.referenceType + ":" + row.referenceId));
    const packageSessionRefs = new Set([
        ...events
            .filter(row => row.eventType === "identity_verification_session")
            .map(row => row.providerExecution?.sessionReference || ("identity_verification_session:" + row.referenceId)),
        ...packageLinks
            .map(row => row.providerExecution?.sessionReference || (row.referenceId ? "identity_verification_session:" + row.referenceId : null))
            .filter(Boolean)
    ]);
    for (const row of standaloneAttempts) {
        const referenceType = row.operationId ? "standalone_identity_operation" : "standalone_identity_session";
        const referenceId = externalId(row.operationId || row.sessionId);
        const key = referenceType + ":" + referenceId;
        if (!referenceId || standaloneSeen.has(key) || standaloneWithEvent.has(key)) continue;
        // Los pasos técnicos de un paquete ya facturado (en este período u otra fecha) pertenecen a su evento comercial identity_verification_session.
        if (row.billingMode === "package_step" && row.sessionReference && packageSessionRefs.has(row.sessionReference)) continue;
        const raw = row.operationId ? row.providerSteps : [{ provider: row.provider || "aws", service: "face_liveness", status: "uncertain", occurredAt: row.providerAttemptedAt }];
        const steps = (raw || []).filter(step => step.status !== "not_sent" && validDate(step.occurredAt) &&
            catalog.has(keyOf(step.provider, step.service))).map(step => observedStep(step.provider, step.service, "uncertain", step.occurredAt, step.quantity || 1, step));
        if (!steps.length) continue;
        steps.sort((a, b) => a.occurredAt - b.occurredAt);
        const date = getBillingDateTime(steps[0].occurredAt).date;
        if (startDate && date < startDate || endDate && date > endDate) continue;
        standaloneSeen.add(key);
        append({ id: key, reference: referenceId, eventType: null,
            sessionReference: row.sessionReference || null,
            label: "Intento independiente sin evento conciliado",
            date, source: null, fallbackUsed: row.fallbackUsed === true, attributionConflict: false }, steps, null, []);
    }
    totals.rows = rows.length;
    totals.consumptionStatus = !totals.rows ? "no_activity" : totals.partialRows ? "partial" : "complete";
    totals.knownCostUsd = totals.knownSteps ? knownTotal / MICROS : null;
    totals.estimatedCostUsd = totals.consumptionStatus === "complete" ? totals.knownCostUsd : null;
    totals.referenceKnownCostUsd = totals.referenceKnownSteps ? referenceKnownTotal / MICROS : null;
    totals.referenceEstimatedCostUsd = totals.rows && !totals.referencePartialRows ? totals.referenceKnownCostUsd : null;
    totals.comparableSaleUsd = totals.comparableEvents ? comparableSale / MICROS : null;
    totals.comparableCostUsd = totals.comparableEvents ? comparableCost / MICROS : null;
    totals.comparableMarginUsd = totals.comparableEvents ? (comparableSale - comparableCost) / MICROS : null;
    return {
        rows: rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || b.id.localeCompare(a.id)),
        totals,
        appliedFilters: activeFilters,
        dailyTrends: [...daily.values()]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(({ knownSteps, knownCostMicros, comparableEvents, comparableSaleMicros, comparableCostMicros, ...day }) => ({
                ...day,
                knownSteps,
                costComplete: day.partialRows === 0,
                knownCostUsd: knownSteps > 0 ? knownCostMicros / MICROS : null,
                estimatedCostUsd: day.partialRows === 0 && knownSteps > 0 ? knownCostMicros / MICROS : null,
                comparableEvents,
                comparableSaleUsd: comparableEvents > 0 ? comparableSaleMicros / MICROS : null,
                comparableMarginUsd: comparableEvents > 0 ? (comparableSaleMicros - comparableCostMicros) / MICROS : null
            })),
        groups: [...groups.values()].map(({ knownCostMicros, referenceKnownCostMicros, ...row }) => ({
            ...row, knownCostUsd: row.knownSteps ? knownCostMicros / MICROS : null,
            estimatedCostUsd: row.partial ? null : knownCostMicros / MICROS,
            referenceKnownCostUsd: row.referenceKnownSteps ? referenceKnownCostMicros / MICROS : null,
            referenceEstimatedCostUsd: row.referencePartial ? null : referenceKnownCostMicros / MICROS
        }))
    };
};

const collect = async query => {
    const rows = [];
    for await (const row of query.maxTimeMS(60000).lean()) {
        if (rows.length >= MAX_ROWS) throw controlled("Reduce el período: supera 50,000 registros.", "PROVIDER_COST_RESULT_LIMIT", 422);
        rows.push(row);
    }
    return rows;
};

export const getProviderCostReport = async query => {
    const { clientId } = query;
    await companyRequired(clientId);
    const { startDate, endDate } = billingPeriod(query);
    if ([query.page, query.limit].some(value => value != null && (typeof value !== "string" || !/^\d+$/.test(value)))) throw controlled("Paginación inválida.", "INVALID_PROVIDER_COST_PAGE");
    const page = Number(query.page || 1), limit = Number(query.limit || 30);
    if (!Number.isSafeInteger(page) || page < 1 || page > MAX_ROWS ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw controlled("Paginación inválida.", "INVALID_PROVIDER_COST_PAGE");
    }
    return withClientReportSource(clientId, async () => {
        const dates = { $gte: startDate, $lte: endDate };
        const events = await collect(reportModel(BillingEvent).find({
            clientId, createdDate: dates, status: "billable", eventType: { $in: BILLING_EVENT_TYPES }
        }, {
            _id: 1, eventType: 1, referenceId: 1, providerAttemptId: 1, createdDate: 1, createdAt: 1,
            quantity: 1, verificationSource: 1, providerStatus: 1, providerHttpStatus: 1, referenceType: 1,
            "providerExecution.providerMode": 1, "providerExecution.fallbackUsed": 1, "providerExecution.policyVersion": 1, "providerExecution.sessionReference": 1,
            "providerExecution.steps.provider": 1, "providerExecution.steps.service": 1, "providerExecution.steps.status": 1,
            "providerExecution.steps.quantity": 1, "providerExecution.steps.occurredAt": 1,
            "providerExecution.steps.operationId": 1,
            "providerExecution.steps.engine": 1, "providerExecution.steps.modelId": 1,
            "providerExecution.steps.attemptRole": 1, "providerExecution.steps.usage": 1
        }));
        const attemptIds = [...new Set(events.map(row => row.providerAttemptId).filter(Boolean))];
        const attempts = (await collect(reportModel(ProviderBillingAttempt).find({
            clientId, $or: [{ date: dates }, { id: { $in: attemptIds } }]
        }, {
            id: 1, date: 1, createdAt: 1, source: 1, bankProvider: 1, orderAccepted: 1, trackingCode: 1, fallbackUsed: 1,
            "providerAttempts.id": 1, "providerAttempts.provider": 1, "providerAttempts.status": 1,
            "providerAttempts.startedAt": 1, "providerAttempts.notSentConfirmed": 1, "providerAttempts.trackingCode": 1
        }))).map(row => ({ ...row, inPeriod: row.date >= startDate && row.date <= endDate }));
        const eventLinks = attempts.length ? await collect(reportModel(BillingEvent).find({
            clientId, status: "billable", eventType: { $in: bankTypes },
            providerAttemptId: { $in: attempts.map(row => row.id) }
        }, { providerAttemptId: 1 })) : [];
        // La fecha de intento es la primera señal observada. Sólo se proyectan claves contables, no datos del titular.
        const attemptDates = { $gte: reportMidnight(startDate), $lt: reportMidnight(endDate, true) };
        const identityAttempts = await collect(reportModel(PldIdentityBillingAttempt).find({
            clientId, $or: [{ awsCaptureStartedAt: attemptDates }, { "providerSteps.at": attemptDates }]
        }, {
            _id: 0, sessionId: 1, awsCaptureStartedAt: 1, fallbackUsed: 1,
            "providerSteps.step": 1, "providerSteps.provider": 1, "providerSteps.status": 1, "providerSteps.at": 1,
            "providerSteps.engine": 1, "providerSteps.modelId": 1, "providerSteps.attemptRole": 1, "providerSteps.usage": 1
        }));
        const identityIds = [...new Set([
            ...events.filter(row => identityTypes.includes(row.eventType) &&
                row.referenceType === "pld_identity_session").map(row => row.referenceId),
            ...identityAttempts.map(row => externalId(row.sessionId))
        ].filter(Boolean))];
        const identityLinks = identityIds.length ? await collect(reportModel(BillingEvent).find({
            clientId, status: "billable", eventType: { $in: identityTypes }, referenceType: "pld_identity_session",
            referenceId: { $in: identityIds }
        }, { referenceId: 1 })) : [];
        const packageRefsInPeriod = [...new Set(events
            .filter(row => row.eventType === "identity_verification_session")
            .map(row => row.providerExecution?.sessionReference || ("identity_verification_session:" + row.referenceId))
            .filter(Boolean))];
        const standaloneOperations = await collect(reportModel(StandaloneIdentityBillingAttempt).find({
            clientId,
            $or: [
                { "providerSteps.occurredAt": attemptDates },
                ...(packageRefsInPeriod.length ? [{ sessionReference: { $in: packageRefsInPeriod } }] : [])
            ]
        }, { _id: 0, operationId: 1, serviceId: 1, fallbackUsed: 1, sessionReference: 1, billingMode: 1, "providerSteps.provider": 1, "providerSteps.service": 1, "providerSteps.status": 1, "providerSteps.occurredAt": 1, "providerSteps.quantity": 1, "providerSteps.engine": 1, "providerSteps.modelId": 1, "providerSteps.attemptRole": 1, "providerSteps.usage": 1 }));
        const standaloneLiveness = await collect(reportModel(StandaloneLivenessBillingAttempt).find({
            clientId,
            $or: [
                { providerAttemptedAt: attemptDates },
                ...(packageRefsInPeriod.length ? [{ sessionReference: { $in: packageRefsInPeriod } }] : [])
            ]
        }, { _id: 0, sessionId: 1, provider: 1, providerAttemptedAt: 1, sessionReference: 1, billingMode: 1 }));
        const standaloneAttempts = [...standaloneOperations, ...standaloneLiveness];
        const standaloneIds = [...new Set(standaloneAttempts.map(row => externalId(row.operationId || row.sessionId)).filter(Boolean))];
        const standaloneLinks = standaloneIds.length ? await collect(reportModel(BillingEvent).find({
            clientId, status: "billable", eventType: { $in: Object.keys(independentIdentityServices) },
            referenceType: { $in: ["standalone_identity_operation", "standalone_identity_session"] },
            referenceId: { $in: standaloneIds }
        }, { referenceId: 1, referenceType: 1 })) : [];
        const childPackageRefs = [...new Set(standaloneAttempts
            .filter(row => row.billingMode === "package_step" && row.sessionReference)
            .map(row => row.sessionReference))];
        const childPackageIds = childPackageRefs
            .map(ref => ref.replace(/^identity_verification_session:/, ""))
            .filter(Boolean);
        const packageLinks = childPackageRefs.length ? await collect(reportModel(BillingEvent).find({
            clientId, status: "billable", eventType: "identity_verification_session",
            $or: [
                { "providerExecution.sessionReference": { $in: childPackageRefs } },
                ...(childPackageIds.length ? [{ referenceId: { $in: childPackageIds } }] : [])
            ]
        }, { referenceId: 1, "providerExecution.sessionReference": 1 })) : [];
        const rates = await collect(BillingProviderRate.find({ clientId, environment: deploymentEnvironment() }));
        const sales = new Map();
        const pricing = await calculateClientBilling({ clientId, startDate, endDate, billableOnly: true });
        for (const item of pricing.rows) if (!item.missingRate) sales.set(String(item._id), item.amountUsd);
        // Los cierres ya existentes conservan su venta congelada, nunca se modifican por costos.
        const closed = await collect(BillingClosingEvent.find({ clientId, eventId: { $in: events.map(row => String(row._id)) } },
            { eventId: 1, amountUsd: 1 }));
        for (const item of closed) sales.set(String(item.eventId), item.amountUsd);
        const filters = normalizeReportFilters(query);
        const result = buildProviderCostReport({ events, attempts, identityAttempts, standaloneAttempts, standaloneLinks, packageLinks, eventLinks, identityLinks, rates, sales, startDate, endDate, filters });
        const currentRates = rateIndex(rates);
        return {
            ...result, rows: result.rows.slice((page - 1) * limit, page * limit), total: result.rows.length, page, limit,
            clientId, environment: deploymentEnvironment(), startDate, endDate, currency: "USD",
            referenceExchangeRate: PROVIDER_COST_REFERENCE_EXCHANGE_RATE,
            referenceNote: "Tarifas públicas de referencia sin IVA ni descuentos. La conversión MXN usa un tipo de cambio histórico fechado, no es el cambio de liquidación. Los costos vigentes requieren registro explícito. El estimado según referencias cuenta sólo pasos observados aceptados; no es retroactivo ni modifica el costo histórico, y el costo externo cero no incluye la infraestructura ni operación interna.",
            referenceFlows: buildProviderReferenceFlows(currentRates),
            rates: PROVIDER_COST_SERVICES.map(row => ({ ...row, current: currentRates.get(keyOf(row.provider, row.service))?.[0] ?
                presentRate(currentRates.get(keyOf(row.provider, row.service))[0]) : null })),
            note: "Costos externos estimados según tarifa vigente al paso observado; no son cargos del proveedor conciliados. Los intentos sin evento se muestran por fecha de intento y los vinculados por fecha del evento. Los resultados inciertos, sin tarifa o sin evidencia no se convierten en costo cero. Los márgenes comparables excluyen registros incompletos. Los intentos de identidad con señales de proveedor y sin evento asociado figuran como inciertos: su costo no se conoce ni se presume cero. Una preparación sin intento no se cuenta."
        };
    });
};
