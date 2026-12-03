/** Formato exclusivo de salida de reportes y Excel. No modifica fechas de escritura. */
export class MexicoDateFormatter {
    static TIME_ZONE = "America/Mexico_City";

    /** Configura el formato de fechas y horas de México usado por las tablas. */
    constructor(timeZone = MexicoDateFormatter.TIME_ZONE) {
        this.timeZone = timeZone;
    }

    /**
     * Formatea el valor recibido para su presentación.
     */
    format(value) {
        if (!value) {
            return "";
        }
        if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
            const [year, month, day] = value.split("-");
            return `${day}/${month}/${year}`;
        }
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) {
            return String(value);
        }
        return new Intl.DateTimeFormat("es-MX", {
            timeZone: this.timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
        }).format(date);
    }
}
const labels = {
    depositsTotal: "Depósitos acumulados",
    withdrawalsTotal: "Retiros pagados",
    withdrawalsRequestedTotal: "Retiros solicitados",
    withdrawalsPendingTotal: "Retiros pendientes / revisión",
    withdrawalsApprovedTotal: "Retiros aprobados sin pago",
    withdrawalsRejectedTotal: "Retiros rechazados",
    withdrawalsCount: "Solicitudes confirmadas",
    withdrawalsByStatus: "Desglose por estado",
    lastRiskScore: "Último score registrado",
    lastRiskCoverage: "Cobertura de la evaluación",
    lastRiskEvaluatedRules: "Reglas evaluadas",
    lastRiskTotalRules: "Reglas activas",
    lastRiskAction: "Acción de la evaluación",
    lastRiskEvaluatedAt: "Fecha de la evaluación mostrada",
    lastRiskSourceLabel: "Origen del score",
    lastRiskSessionId: "Retiro de la evaluación",
    lastRiskPolicyVersion: "Versión de política",
    operationalBalance: "Balance calculado (no saldo oficial)",
    operationalBalanceBasis: "Fórmula del balance calculado",
    latestWithdrawalRiskScore: "Último score de retiro",
    latestWithdrawalRiskCoverage: "Cobertura del último retiro",
    latestWithdrawalRiskAction: "Acción del último retiro",
    latestWithdrawalRiskEvaluatedAt: "Fecha del último score de retiro",
    officialBalance: "Balance oficial",
    _id: "Identificador",
    name: "Nombre",
    email: "Correo electrónico",
    mobile: "Teléfono",
    message: "Mensaje",
    clientId: "ID de empresa",
    websiteUsernameId: "ID del cliente",
    customerName: "Nombre del cliente",
    webSiteKycStatus: "Estado KYC",
    kycProvider: "Proveedor KYC",
    transactionId: "Referencia del depósito",
    paymentProcessor: "Procesador",
    amount: "Monto",
    amounts: "Montos por moneda",
    customerRiskScore: "Score del perfil",
    customerRiskCoverage: "Cobertura del perfil",
    riskEvaluatedAt: "Evaluación del perfil",
    confirmedData: "Información certera",
    evidenceTrust: "Confianza de evidencia",
    status: "Estado",
    createdAt: "Fecha de creación",
    createdDate: "Fecha de registro",
    createdTime: "Hora de registro",
    billedDate: "Fecha de facturación",
    clabe: "CLABE",
    beneficiaryName: "Titular bancario",
    bankName: "Banco",
    source: "Origen",
    bankVerificationId: "Verificación bancaria vinculada",
    bankVerificationReused: "Evidencia reutilizada",
    matchRfc: "RFC coincidente",
    matchRfcReason: "Motivo del RFC",
    nameMatch: "Nombre coincidente",
    nameMatchScore: "Puntuación del nombre",
    nameMatchReason: "Motivo de coincidencia",
    trackingCode: "Referencia bancaria",
    verificationStatus: "Estado bancario",
    canWithdraw: "Disponible para retiro",
    eventType: "Evento facturable",
    referenceType: "Tipo de referencia",
    referenceId: "Referencia",
    quantity: "Cantidad",
    date: "Fecha",
    deposits: "Depósitos",
    verified: "Verificadas",
    rejected: "Rechazadas",
    reviews: "En revisión",
    withdrawals: "Retiros",
    approvedWithdrawals: "Retiros aprobados",
    billableEvents: "Eventos registrados",
    billedEvents: "Facturados",
    sessionId: "Sesión de retiro",
    expiresAt: "Vencimiento",
    approvedAt: "Aprobación",
    "accounts.clabe": "CLABE",
    "accounts.beneficiaryName": "Titular bancario",
    "accounts.bankName": "Banco",
    "accounts.matchRfc": "RFC coincidente",
    "accounts.verificationStatus": "Estado bancario",
    "accounts.canWithdraw": "Disponible para retiro",
    "accounts.paymentProcessor": "Procesador",
    "selectedAccount.clabe": "Cuenta seleccionada",
    unitPrice: "Precio unitario",
    amountUsd: "Importe",
    billingAmountUsd: "Facturación",
    currency: "Moneda",
    pricingIssue: "Incidencia tarifaria",
    unpricedEvents: "Eventos sin precio",
    verificationSource: "Origen de validación bancaria",
    billingConcept: "Concepto facturable",
    verificationDurationMinutes: "Duración (minutos)",
    sessions: "Sesiones",
    pendingWithdrawals: "Retiros pendientes",
    rejectedWithdrawals: "Retiros rechazados",
    lastSessionDate: "Última sesión",
    lastActivityDate: "Última actividad",
    validations: "Validaciones bancarias",
    estimatedEvents: "Eventos con tarifa estimada"
};

/**
 * Obtiene el encabezado de presentación utilizado en la exportación.
 */
export const excelLabel = key => {
    return labels[key] || labels[key.split(".").at(-1)] || key;
};

/**
 * Obtiene el valor de un campo anidado del reporte.
 */
export const getNestedField = (row, path) => {
    return path.split(".").reduce((value, field) => value?.[field], row);
};

/**
 * Prepara el valor de la celda con el formato previsto para Excel.
 */
export function excelValue(value, key, formatter = new MexicoDateFormatter()) {
    if (value === null || value === undefined) {
        return key === "officialBalance" ? "No disponible" : "";
    }
    // Conserva el origen registrado, aunque otra sesión reutilice la misma evidencia.
    // Los valores desconocidos se muestran sin reclasificarlos como manuales o automáticos.
    if (["source", "verificationSource"].includes(key)) {
        const origins = {
            manual: "Verificación manual",
            external_validation: "Automática (validate)",
            payment_processor: "Datos con certeza del procesador",
            withdrawal: "Automática desde retiro"
        };
        return origins[value] || value;
    }
    if (typeof value === "boolean") {
        return value ? "Sí" : "No";
    }
    if (value instanceof Date || /(?:At|Date)$/.test(key) || key === "date") {
        return formatter.format(value);
    }
    if (typeof value === "object") {
        return JSON.stringify(value);
    }
    return value;
}
