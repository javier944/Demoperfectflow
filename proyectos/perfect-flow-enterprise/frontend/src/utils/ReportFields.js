import { mexicoDates } from "./MexicoDateFormatter.js";

/** Encabezados públicos, sin renombrar campos de la API ni de MongoDB. */
export const FIELD_NAMES = {
    billingUnavailable: "Facturación no disponible",
    billingWarning: "Observación de facturación",
    customerRiskRawScore: "Score bruto del perfil",
    customerRiskEffectiveScore: "Score efectivo del perfil",
    _id: "Identificador",
    id: "Identificador",
    clientId: "ID de empresa",
    websiteUsernameId: "ID del cliente",
    customerName: "Nombre del cliente",
    depositsTotal: "Depósitos acumulados",
    withdrawalsTotal: "Pagos confirmados",
    officialBalance: "Balance oficial",
    webSiteKycStatus: "Estado KYC",
    kycProvider: "Proveedor KYC",
    createdAt: "Fecha de creación",
    updatedAt: "Última actualización",
    approvedAt: "Fecha de aprobación",
    expiresAt: "Vencimiento",
    createdDate: "Fecha de registro",
    createdTime: "Hora de registro",
    billedDate: "Fecha de facturación",
    verifiedDate: "Fecha de verificación",
    verifiedTime: "Hora de verificación",
    completedDate: "Fecha de finalización",
    date: "Fecha",
    status: "Estado",
    transactionId: "Referencia del depósito",
    sessionId: "Sesión",
    name: "Nombre",
    email: "Correo electrónico",
    mobile: "Teléfono",
    message: "Mensaje",
    companyName: "Empresa",
    amount: "Monto",
    amounts: "Importes",
    customerRiskScore: "Score del perfil",
    customerRiskCoverage: "Cobertura",
    riskEvaluatedAt: "Última evaluación",
    paymentProcessor: "Procesador de pagos",
    confirmedData: "Información bancaria certera",
    evidenceTrust: "Confianza de la evidencia",
    clabe: "CLABE",
    beneficiaryName: "Titular bancario",
    bankName: "Banco",
    source: "Origen",
    bankVerificationId: "Verificación bancaria vinculada",
    bankVerificationReused: "Evidencia reutilizada",
    matchRfc: "Coincidencia de RFC",
    matchRfcReason: "Motivo de coincidencia RFC",
    nameMatch: "Coincidencia de nombre",
    nameMatchScore: "Puntuación del nombre",
    nameMatchReason: "Motivo de coincidencia",
    trackingCode: "Referencia bancaria",
    verificationStatus: "Estado bancario",
    canWithdraw: "Disponible para retiro",
    eventType: "Tipo de evento facturable",
    referenceType: "Tipo de referencia",
    referenceId: "Referencia",
    quantity: "Cantidad",
    unitPrice: "Precio unitario",
    active: "Activo",
    reason: "Motivo",
    updatedBy: "Modificado por",
    username: "Usuario",
    role: "Rol",
    operatorName: "Operador",
    action: "Acción",
    target: "Registro afectado",
    details: "Detalles",
    owners: "Clientes relacionados",
    playerCount: "Clientes distintos",
    occurrences: "Apariciones",
    accountStatuses: "Estados de cuentas",
    statuses: "Estados de cuentas",
    processors: "Procesadores",
    hourCoincidences: "Coincidencias horarias",
    deposits: "Depósitos",
    verified: "Verificadas",
    rejected: "Rechazadas",
    reviews: "En revisión",
    pending: "Pendientes",
    withdrawals: "Retiros registrados",
    approvedWithdrawals: "Retiros aprobados",
    billableEvents: "Eventos registrados",
    billedEvents: "Eventos históricos",
    customers: "Clientes",
    validations: "Total de evidencias",
    depositValidations: "Evidencias por depósito",
    manualValidations: "Evidencias manuales",
    certifiedAccounts: "Evidencias con certeza",
    otherValidations: "Otros orígenes",
    operations: "Operaciones",
    estimatedAmount: "Importe estimado",
    total: "Total",
    missingRate: "Tarifa no configurada",
    verificationSource: "Origen de verificación bancaria",
    billingConcept: "Concepto facturable",
    amountUsd: "Importe",
    billingAmountUsd: "Facturación",
    unpricedEvents: "Eventos sin tarifa",
    estimatedEvents: "Tarifas históricas estimadas",
    estimatedHistoricalPrice: "Precio histórico estimado",
    pricingIssue: "Incidencia de tarifa",
    pendingWithdrawals: "Sesiones de retiro pendientes",
    rejectedWithdrawals: "Sesiones de retiro rechazadas",
    sessions: "Total de sesiones",
    lastSessionDate: "Última sesión",
    verificationDurationMinutes: "Duración de la verificación (min)",
    billedStatus: "Estado de facturación",
    "accounts.clabe": "CLABE",
    "accounts.beneficiaryName": "Titular bancario",
    "accounts.bankName": "Banco",
    "accounts.matchRfc": "Coincidencia de RFC",
    "accounts.verificationStatus": "Estado bancario",
    "accounts.canWithdraw": "Disponible para retiro",
    "accounts.paymentProcessor": "Procesador de pagos",
    "selectedAccount.clabe": "CLABE seleccionada",
};
const STATUS_NAMES = {
    allow: "Permitido",
    notify: "Aviso",
    reject: "Rechazo",
    closed: "Cerrado",
    paid: "Pagado",
    approved: "Aprobado",
    verified: "Verificado",
    pending: "Pendiente",
    rejected: "Rechazado",
    review: "En revisión",
    error: "Error",
    active: "Activo",
    inactive: "Inactivo",
    suspended: "Suspendido",
    revoked: "Revocado",
    billable: "Registrado",
    billed: "Facturado",
    expired: "Expirado",
    completed: "Finalizado",
    // Describe quién inició la evidencia; reutilizarla desde otro flujo no cambia su origen.
    manual: "Verificación manual",
    external_validation: "Automática (validate)",
    payment_processor: "Datos con certeza del procesador",
    withdrawal: "Automática desde retiro",
    aws_verificamex_hybrid: "Amazon AWS + Verificamex oficial",
    aws_only: "Solo Amazon AWS",
    verificamex_v3: "Verificamex",
    true: "Sí",
    false: "No",
    admin: "Administrador",
    superadmin: "Superadministrador",
    moderator: "Moderador",
    auditor: "Auditor",
    user: "Usuario",
    marketing: "Marketing",
    systems: "Sistemas",
};
export const BILLABLE_EVENTS = [
    {
        value: "",
        text: "Todos los eventos",
    },
    {
        value: "manual_bank_account_verification",
        text: "Verificación bancaria manual",
    },
    {
        value: "rfc_calculation",
        text: "Cálculo de RFC",
    },
    {
        value: "bank_account_verification",
        text: "Verificación bancaria automática",
    },
    {
        value: "withdrawal_management",
        text: "Gestión de retiro",
    }, { value: "pld_identity_verification", text: "Validación de identidad PLD" },
    { value: "pld_identity_verification_aws", text: "Validación de identidad PLD (AWS)" },
    { value: "pld_identity_verification_internal", text: "Validación de identidad PLD (motor interno ONNX + oficial)" },
    { value: "fiscal_rfc_validation", text: "Consulta de datos fiscales SAT" },
    { value: "identity_ocr_front", text: "OCR frontal INE (independiente)" },
    { value: "identity_ocr_back", text: "OCR reverso INE (independiente)" },
    { value: "identity_ocr_front_internal", text: "OCR frontal INE (motor interno)" },
    { value: "identity_ocr_back_internal", text: "OCR reverso INE (motor interno)" },
    { value: "identity_ocr_front_aws", text: "OCR frontal INE (respaldo Amazon AWS)" },
    { value: "identity_ocr_back_aws", text: "OCR reverso INE (respaldo Amazon AWS)" },
    { value: "identity_face_comparison", text: "Comparación facial (independiente)" },
    { value: "identity_face_liveness", text: "Prueba de vida (independiente)" },
    { value: "identity_face_comparison_internal", text: "Comparación facial (motor interno)" },
    { value: "identity_face_liveness_internal", text: "Prueba de vida (motor interno)" },
    { value: "identity_face_comparison_aws", text: "Comparación facial (respaldo Amazon AWS)" },
    { value: "identity_face_liveness_aws", text: "Prueba de vida (respaldo Amazon AWS)" },
    { value: "identity_ine_nominal", text: "Consulta INE Lista Nominal (independiente)" },
    { value: "identity_curp_renapo", text: "Consulta CURP RENAPO (independiente)" },
    { value: "identity_fiscal_rfc_validation", text: "Consulta SAT (independiente)" },
    { value: "identity_verification_session", text: "Sesión compuesta de identidad / KYC (paquete)" },
    { value: "name_matching", text: "Match de nombres (API independiente)" },
    { value: "ine_document_math", text: "Validación matemática INE CURP/MRZ (API independiente)" },
];

/**
 * Obtiene el texto visible del campo del reporte.
 */
export const fieldLabel = (name) => {
    return FIELD_NAMES[name] || FIELD_NAMES[name.split(".").at(-1)] || name;
};

/**
 * Obtiene el texto visible del tipo de evento.
 */
export const eventLabel = (event) => {
    return BILLABLE_EVENTS.find((item) => item.value === event)?.text || event || "Sin tipo";
};

const providerLabels = {
    stp: "Conector bancario 1",
    verificamex: "Conector bancario 2",
    mercadopago: "Procesador de pagos 1",
    stripe: "Procesador de pagos 2",
    sumsub: "Servicio de identidad",
};

/** Presenta el origen o mensaje sin mostrar nombres comerciales. */
export function formatProviderText(value, fallback = "Sin dato") {
    if (!value) return fallback;
    return String(value).replace(/\b(?:stp|verificamex|mercado[\s_-]*pago|stripe|sum[\s_-]*sub)\b/gi, name =>
        providerLabels[name.toLowerCase().replace(/[\s_-]/g, "")],
    );
}

/**
 * Formatea el campo para mostrarlo sin cambiar el valor de la operación.
 */
export function formatField(value, field = "") {
    if (field === "customerRiskCoverage") {
        const coverage={complete:"Completa",partial:"Parcial",disabled:"Análisis desactivado",pending:"Pendiente"};
        return coverage[value] || "Pendiente";
    }
    if (value === null || value === undefined || value === "") {
        return "Sin dato";
    }
    if (typeof value === "boolean") {
        return value ? "Sí" : "No";
    }
    if (field === "eventType") {
        return eventLabel(value);
    }
    if (field === "verificationSource") {
        return STATUS_NAMES[String(value)] || String(value);
    }
    if (["paymentProcessor", "kycProvider", "bankProvider", "evidenceProvider", "primaryProvider", "provider", "message"].includes(field.split(".").at(-1))) {
        return formatProviderText(value);
    }
    if (["amountUsd", "billingAmountUsd", "amount", "depositsTotal", "withdrawalsTotal", "officialBalance", "unitPrice"].includes(field)) {
        return Number(value).toLocaleString("es-MX", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        });
    }
    if (["status", "source", "role", "active"].includes(field) || field.endsWith("Status")) {
        return STATUS_NAMES[String(value).toLowerCase()] || String(value);
    }
    if (/(At|Date)$/.test(field) || field === "date" || field === "billedDate") {
        return mexicoDates.format(value);
    }
    if (typeof value === "object") {
        return JSON.stringify(value);
    }
    return String(value);
}
