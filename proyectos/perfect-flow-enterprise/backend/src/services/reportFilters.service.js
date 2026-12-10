import { reportMidnight, validateReportDateRange } from "../utils/ReportDateRange.js";

/** Valida los límites antes de ejecutar count, skip o limit sobre MongoDB. */
export const parsePagination = (query = {}) => {
    const page = Number(query.page ?? 1);
    const limit = Number(query.limit ?? 30);
    if (!Number.isInteger(page) ||
        page < 1 ||
        page > 10000 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100) {
        const invalidPaginationError = new Error("page debe ser 1..10000 y limit 1..100.");
        invalidPaginationError.status = 400;
        invalidPaginationError.code = "INVALID_PAGINATION";
        throw invalidPaginationError;
    }
    return {
        page,
        limit
    };
};

/** Aplica el mismo rango inclusivo al reporte y a Excel, usando el día de México. */
const addReportDates = (conditions, query, dateField) => {
    const {
        startDate,
        endDate
    } = validateReportDateRange(query.startDate, query.endDate);
    if (dateField === "createdAt") {
        conditions.push({
            createdAt: {
                $gte: reportMidnight(startDate),
                $lt: reportMidnight(endDate, true)
            }
        });
    } else {
        conditions.push({
            createdDate: {
                $gte: startDate,
                $lte: endDate
            }
        });
    }
};

/** Filtros de clientes; solo admite los campos visibles en este bloque. */
export const buildClientsFilters = (query = {}) => {
    const conditions = [];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            webSiteKycStatus: status
        });
    }
    const customerName = String(query.customerName ?? "").trim();
    if (customerName.length > 120) {
        const error = new Error("El filtro customerName es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (customerName) {
        const escaped = customerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        conditions.push({
            customerName: {
                $regex: escaped,
                $options: "i"
            }
        });
    }
    validateReportDateRange(query.startDate, query.endDate);
    if (query.dateBasis && !["activity", "created"].includes(query.dateBasis)) throw Object.assign(new Error("Selecciona actividad o fecha de alta."), { status: 400, code: "INVALID_DATE_BASIS" });
    if (query.dateBasis === "created") addReportDates(conditions, query, "createdAt");
    return conditions.length ? { $and: conditions } : {};
};

/** Filtros de depósitos; solo admite los campos visibles en este bloque. */
export const buildDepositsFilters = (query = {}) => {
    const conditions = [];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const paymentProcessor = String(query.paymentProcessor ?? "").trim();
    if (paymentProcessor.length > 120) {
        const error = new Error("El filtro paymentProcessor es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (paymentProcessor) {
        conditions.push({
            paymentProcessor: paymentProcessor
        });
    }
    const transactionId = String(query.transactionId ?? "").trim();
    if (transactionId.length > 120) {
        const error = new Error("El filtro transactionId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (transactionId) {
        const escaped = transactionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        conditions.push({
            transactionId: {
                $regex: escaped,
                $options: "i"
            }
        });
    }
    const confirmedData = String(query.confirmedData ?? "").trim();
    if (confirmedData.length > 120) {
        const error = new Error("El filtro confirmedData es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (confirmedData) {
        if (!["true", "false"].includes(confirmedData)) {
            const error = new Error("confirmedData debe ser true o false.");
            error.status = 400;
            error.code = "INVALID_FILTER";
            throw error;
        }
        conditions.push({
            confirmedData: confirmedData === "true"
        });
    }
    addReportDates(conditions, query, "createdDate");
    return {
        $and: conditions
    };
};

/** Filtros de verificaciones bancarias manuales; solo admite los campos visibles en este bloque. */
export const buildManualVerificationsFilters = (query = {}) => {
    const conditions = [
        {
            source: "manual"
        },
    ];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            status: status
        });
    }
    const clabe = String(query.clabe ?? "").trim();
    if (clabe.length > 120) {
        const error = new Error("El filtro clabe es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clabe) {
        conditions.push({
            clabe: clabe
        });
    }
    addReportDates(conditions, query, "createdDate");
    return {
        $and: conditions
    };
};

/** Filtros de validaciones por origen; solo admite los campos visibles en este bloque. */
export const buildValidationsFilters = (query = {}) => {
    const conditions = [];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            status: status
        });
    }
    const source = String(query.source ?? "").trim();
    if (source.length > 120) {
        const error = new Error("El filtro source es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (source) {
        conditions.push({
            source: source
        });
    }
    const paymentProcessor = String(query.paymentProcessor ?? "").trim();
    if (paymentProcessor.length > 120) {
        const error = new Error("El filtro paymentProcessor es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (paymentProcessor) {
        conditions.push({
            paymentProcessor: paymentProcessor
        });
    }
    const clabe = String(query.clabe ?? "").trim();
    if (clabe.length > 120) {
        const error = new Error("El filtro clabe es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clabe) {
        conditions.push({
            clabe: clabe
        });
    }
    const transactionId = String(query.transactionId ?? "").trim();
    if (transactionId.length > 120) {
        const error = new Error("El filtro transactionId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (transactionId) {
        const escaped = transactionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        conditions.push({
            transactionId: {
                $regex: escaped,
                $options: "i"
            }
        });
    }
    addReportDates(conditions, query, "createdDate");
    return {
        $and: conditions
    };
};

/** Filtros de retiros; solo admite los campos visibles en este bloque. */
export const buildWithdrawalsFilters = (query = {}) => {
    const conditions = [];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            status: status
        });
    }
    const sessionId = String(query.sessionId ?? "").trim();
    if (sessionId.length > 120) {
        const error = new Error("El filtro sessionId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (sessionId) {
        const escaped = sessionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        conditions.push({
            sessionId: {
                $regex: escaped,
                $options: "i"
            }
        });
    }
    addReportDates(conditions, query, "createdAt");
    return {
        $and: conditions
    };
};

/** Filtros de facturación; solo admite los campos visibles en este bloque. */
export const buildBillingFilters = (query = {}) => {
    const conditions = [];
    // Solo los conceptos comerciales vigentes contribuyen a este reporte.
    conditions.push({
        eventType: {
            $in: [
                "rfc_calculation",
                "bank_account_verification",
                "manual_bank_account_verification",
                "withdrawal_management",
                "pld_identity_verification",
                "pld_identity_verification_aws",
                "pld_identity_verification_internal",
                "fiscal_rfc_validation",
                "identity_ocr_front",
                "identity_ocr_back",
                "identity_ocr_front_internal",
                "identity_ocr_back_internal",
                "identity_ocr_front_aws",
                "identity_ocr_back_aws",
                "identity_face_comparison",
                "identity_face_liveness",
                "identity_face_comparison_internal",
                "identity_face_liveness_internal",
                "identity_face_comparison_aws",
                "identity_face_liveness_aws",
                "identity_ine_nominal",
                "identity_curp_renapo",
                "identity_fiscal_rfc_validation",
                "identity_verification_session",
                "name_matching",
                "ine_document_math",
            ]
        }
    });
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            status: status
        });
    }
    const eventType = String(query.eventType ?? "").trim();
    if (eventType.length > 120) {
        const error = new Error("El filtro eventType es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (eventType) {
        conditions.push({
            eventType: eventType
        });
    }
    const paymentProcessor = String(query.paymentProcessor ?? "").trim();
    if (paymentProcessor.length > 120) {
        const error = new Error("El filtro paymentProcessor es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (paymentProcessor) {
        conditions.push({
            paymentProcessor: paymentProcessor
        });
    }
    addReportDates(conditions, query, "createdDate");
    return {
        $and: conditions
    };
};

/** Filtros de cuentas; solo admite los campos visibles en este bloque. */
export const buildAccountsFilters = (query = {}) => {
    const conditions = [];
    const clientId = String(query.clientId ?? "").trim();
    if (clientId.length > 120) {
        const error = new Error("El filtro clientId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clientId) {
        conditions.push({
            clientId: clientId
        });
    }
    const websiteUsernameId = String(query.websiteUsernameId ?? "").trim();
    if (websiteUsernameId.length > 120) {
        const error = new Error("El filtro websiteUsernameId es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (websiteUsernameId) {
        conditions.push({
            websiteUsernameId: websiteUsernameId
        });
    }
    const status = String(query.status ?? "").trim();
    if (status.length > 120) {
        const error = new Error("El filtro status es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (status) {
        conditions.push({
            "accounts.verificationStatus": status
        });
    }
    const paymentProcessor = String(query.paymentProcessor ?? "").trim();
    if (paymentProcessor.length > 120) {
        const error = new Error("El filtro paymentProcessor es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (paymentProcessor) {
        conditions.push({
            "accounts.paymentProcessor": paymentProcessor
        });
    }
    const clabe = String(query.clabe ?? "").trim();
    if (clabe.length > 120) {
        const error = new Error("El filtro clabe es demasiado largo.");
        error.status = 400;
        error.code = "INVALID_FILTER";
        throw error;
    }
    if (clabe) {
        conditions.push({
            "accounts.clabe": clabe
        });
    }
    const accountPeriod = validateReportDateRange(query.startDate, query.endDate);
    conditions.push({ "accounts.verifiedDate": { $gte: accountPeriod.startDate, $lte: accountPeriod.endDate } });
    return {
        $and: conditions
    };
};

/** Conserva el contrato de exportación; cada operación tiene su validación explícita arriba. */
export const buildFilters = (name, query = {}) => {
    switch (name) {
        case "clients":
            return buildClientsFilters(query);
        case "deposits":
            return buildDepositsFilters(query);
        case "manual_verifications":
            return buildManualVerificationsFilters(query);
        case "validations":
            return buildValidationsFilters(query);
        case "withdrawals":
            return buildWithdrawalsFilters(query);
        case "billing":
            return buildBillingFilters(query);
        case "accounts":
            return buildAccountsFilters(query);
        default:
            {
                const error = new Error("El reporte no existe.");
                error.status = 404;
                error.code = "REPORT_NOT_FOUND";
                throw error;
            }
    }
};
