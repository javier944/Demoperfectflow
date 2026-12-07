import { reportModel, withClientReportSource, listReportClients } from "./merchantDeployment.service.js";
import MerchantCompany from "../models/MerchantCompany.js";
import BillingEvent from "../models/source/BillingEvent.js";
import ProviderBillingAttempt from "../models/source/ProviderBillingAttempt.js";
import LegacyBillingClosing from "../models/LegacyBillingClosing.js";
import { adminConnection } from "../database/connections.js";
import BillingRate from "../models/BillingRate.js";
import BillingRateChange from "../models/BillingRateChange.js";
import BillingClosing from "../models/BillingClosing.js";
import BillingClosingEvent from "../models/BillingClosingEvent.js";
import { validateReportDateRange } from "../utils/ReportDateRange.js";
import { getBillingDateTime, resolveClosingPeriod } from "../utils/billingDateTime.js";
import { BILLING_EVENT_TYPES } from "../config/billing.js";
import {
    priceBillingEvent,
    summarizePrices,
    groupBillingDetails,
    toCents,
} from "./billingCalculation.service.js";
import { saveProtectedClosing, presentClosing } from "./commercialLedger.service.js";

/** Obtiene la fecha operativa del servidor. */
export const mexicoDate = () => {
    return getBillingDateTime().date;
};

/** Valida un identificador de comercio antes de construir consultas. */
export const ensureClient = clientId => {
    if (typeof clientId !== "string" || !/^[a-zA-Z0-9._:-]{1,120}$/.test(clientId)) {
        const invalidClientIdError = new Error("Identificador de empresa inválido.");
        invalidClientIdError.status = 400;
        invalidClientIdError.code = "INVALID_CLIENT_ID";
        throw invalidClientIdError;
    }
    return clientId;
};

/** Valida un período de consulta; el cierre mensual utiliza además la validación de mes completo. */
export const billingPeriod = query => {
    const {
        startDate,
        endDate
    } = validateReportDateRange(query.startDate, query.endDate);
    if (!startDate || !endDate) {
        const billingPeriodRequiredError = new Error("Selecciona desde y hasta, máximo 31 fechas.");
        billingPeriodRequiredError.status = 400;
        billingPeriodRequiredError.code = "BILLING_PERIOD_REQUIRED";
        throw billingPeriodRequiredError;
    }
    return {
        startDate,
        endDate
    };
};

/** Consulta las tarifas actuales; no importa tarifas MXN ni convierte sus importes. */
export const getCurrentRates = async clientId => {
    return BillingRate.find({
        clientId: ensureClient(clientId)
    }).select("-_id").sort({
        eventType: 1
    }).lean();
};

/** Devuelve auditoría de cambios de precio, separada del cálculo económico de los cierres. */
export const getRateHistory = async clientId => {
    return BillingRateChange.find({
        clientId: ensureClient(clientId)
    }).select("-_id").sort({
        createdAt: -1
    }).limit(500).lean();
};

/**
 * Guarda el precio USD y su auditoría en una transacción.
 * No usa effectiveFrom: la tarifa actual se aplica al mes todavía abierto.
 * Un cierre existente conserva para siempre sus precios originales.
 */
export const saveRateHistory = async ({
    clientId,
    eventType,
    unitPrice,
    currency = "USD",
    active,
    operator
}) => {
    ensureClient(clientId);
    if (!BILLING_EVENT_TYPES.includes(eventType) || currency !== "USD" || typeof active !== "boolean") {
        const invalidBillingRateError = new Error("Selecciona un servicio del catálogo, moneda USD y estado booleano.");
        invalidBillingRateError.status = 400;
        invalidBillingRateError.code = "INVALID_BILLING_RATE";
        throw invalidBillingRateError;
    }
    toCents(unitPrice);
    if (unitPrice > 1000000) {
        const invalidBillingRateError = new Error("El precio excede el límite permitido.");
        invalidBillingRateError.status = 400;
        invalidBillingRateError.code = "INVALID_BILLING_RATE";
        throw invalidBillingRateError;
    }
    const company = await MerchantCompany.findOne({
        clientId
    }).lean();
    if (!company) {
        const companyNotFoundError = new Error("La empresa no existe.");
        companyNotFoundError.status = 404;
        companyNotFoundError.code = "COMPANY_NOT_FOUND";
        throw companyNotFoundError;
    }
    const now = getBillingDateTime();
    const session = await adminConnection.startSession();
    let result;
    try {
        await session.withTransaction(
            async () => {
                const previous = await BillingRate.findOne({
                    clientId,
                    eventType
                }).session(session).lean();
                result = await BillingRate.findOneAndUpdate(
                    {
                        clientId,
                        eventType
                    },
                    {
                        $set: {
                            unitPrice,
                            currency: "USD",
                            active,
                            date: now.date,
                            time: now.time,
                            updatedBy: operator
                        }
                    },
                    {
                        new: true,
                        upsert: true,
                        runValidators: true,
                        session
                    },
                ).lean();
                await BillingRateChange.create(
                    [
                        {
                            clientId,
                            eventType,
                            unitPrice,
                            previousPrice: previous?.unitPrice ?? null,
                            currency: "USD",
                            active,
                            date: now.date,
                            time: now.time,
                            createdBy: operator
                        },
                    ],
                    {
                        session
                    },
                );
            },
            {
                readPreference: "primary",
                writeConcern: {
                    w: "majority"
                }
            },
        );
    } finally {
        await session.endSession();
    }
    const {
        _id,
        ...data
    } = result;
    return data;
};

/**
 * Lee eventos de Perfect Flow y los valora en USD. El KYC externo o simulado no pertenece al catálogo.
 * Para los eventos cerrados utiliza su precio congelado, no la tarifa actual.
 * La consulta no modifica BillingEvent ni repite una validación bancaria.
 */
const calculateClientBillingForSource = async ({
    startDate,
    endDate,
    clientId,
    billableOnly = false,
    eventFilters = {}
}) => {
    billingPeriod({
        startDate,
        endDate
    });
    if (clientId) {
        ensureClient(clientId);
    }
    const filter = Object.assign(
        {},
        {
            createdDate: {
                $gte: startDate,
                $lte: endDate
            },
            eventType: {
                $in: BILLING_EVENT_TYPES
            },
            status: "billable",
            // Los cargos ya documentados con el sistema anterior no se cobran otra vez.
            billedDate: null,
            commercialStatementId: null
        },
        clientId ? {
            clientId
        } : {},
    );
    // Un reporte filtrado debe valorar el mismo subconjunto, nunca todo el período por accidente.
    // Los cierres llaman sin eventFilters y siempre incluyen el consumo completo del comercio.
    const conditions = [];
    for (const field of ["websiteUsernameId", "eventType", "paymentProcessor", "status"]) {
        const value = eventFilters[field];
        if (value == null || value === "") {
            continue;
        }
        if (typeof value !== "string" || value.trim().length > 120) {
            const invalidBillingFilterError = new Error("El filtro comercial debe ser texto de hasta 120 caracteres.");
            invalidBillingFilterError.status = 400;
            invalidBillingFilterError.code = "INVALID_BILLING_FILTER";
            throw invalidBillingFilterError;
        }
        if (value.trim()) {
            conditions.push({
                [field]: value.trim()
            });
        }
    }
    if (conditions.length) {
        filter.$and = conditions;
    }
    const rows = [];
    const cursor = reportModel(BillingEvent).find(
        filter,
        {
            clientId: 1,
            websiteUsernameId: 1,
            createdDate: 1,
            createdTime: 1,
            date: 1,
            time: 1,
            eventType: 1,
            referenceType: 1,
            referenceId: 1,
            accountVerificationId: 1,
            status: 1,
            quantity: 1,
            paymentProcessor: 1,
            providerStatus: 1,
            verificationSource: 1
        },
        {
            batchSize: 500,
            maxTimeMS: 60000
        },
    ).lean();
    for await (const row of cursor) {
        if (rows.length >= 50000) {
            const billingResultLimitError = new Error("El cálculo supera 50,000 eventos. No se devuelve un total parcial.");
            billingResultLimitError.status = 422;
            billingResultLimitError.code = "BILLING_RESULT_LIMIT";
            throw billingResultLimitError;
        }
        rows.push({
            ...row,
            _id: String(row._id),
            clientId: String(row.clientId || "")
        });
    }
    const clients = Array.from(new Set(rows.map(row => row.clientId)));
    const rates = await BillingRate.find({
        clientId: {
            $in: clients
        }
    }).lean();
    const stored = await BillingClosingEvent.find({
        clientId: {
            $in: clients
        },
        eventId: {
            $in: rows.map(row => row._id)
        }
    }).lean();
    const ratesByKey = new Map(rates.map(rate => [`${rate.clientId}:${rate.eventType}`, rate]));
    const reservations = new Map(stored.map(row => [`${row.clientId}:${row.eventId}`, row]));
    // Un cambio de proveedor no convierte la misma sesión de identidad en dos servicios.
    // Consulta también referencias facturables fuera de este filtro (inclusive las facturadas antes),
    // para no valorar un segundo registro histórico como otro consumo. No altera cierres existentes.
    const pldTypes = ["pld_identity_verification", "pld_identity_verification_aws"];
    const pldSessions = rows.filter(row => row.referenceType === "pld_identity_session" &&
        row.referenceId && pldTypes.includes(row.eventType));
    const identitySessionCounts = new Map();
    if (pldSessions.length) {
        const identityEvents = reportModel(BillingEvent).find({
            clientId: { $in: [...new Set(pldSessions.map(row => row.clientId))] },
            eventType: { $in: pldTypes },
            referenceType: "pld_identity_session",
            referenceId: { $in: [...new Set(pldSessions.map(row => row.referenceId))] },
            status: "billable"
        }, { clientId: 1, referenceId: 1 }, { batchSize: 500, maxTimeMS: 60000 }).lean();
        for await (const row of identityEvents) {
            const key = JSON.stringify([row.clientId, row.referenceId]);
            identitySessionCounts.set(key, (identitySessionCounts.get(key) || 0) + 1);
        }
    }
    const priced = [];
    for (const event of rows) {
        const saved = reservations.get(`${event.clientId}:${event._id}`);
        if (billableOnly && saved) {
            continue;
        }
        const rate = saved ? {
            unitPrice: saved.unitPrice,
            active: true,
            currency: "USD"
        } : ratesByKey.get(`${event.clientId}:${event.eventType}`);
        const duplicateIdentity = !saved && event.referenceType === "pld_identity_session" &&
            pldTypes.includes(event.eventType) &&
            identitySessionCounts.get(JSON.stringify([event.clientId, event.referenceId])) > 1;
        const row = priceBillingEvent(event, duplicateIdentity ? null : rate);
        if (duplicateIdentity) {
            row.pricingIssue = "DUPLICATED_PLD_BILLING_SESSION";
        }
        if (saved) {
            row.closingId = saved.closingId;
            row.amountCents = saved.amountCents;
            row.amountUsd = saved.amountUsd;
            row.amount = saved.amountUsd;
            row.unitPrice = saved.unitPrice;
            row.quantity = saved.quantity;
        }
        priced.push(row);
    }
    return {
        startDate,
        endDate,
        clientId: clientId || null,
        currency: "USD",
        rows: priced,
        totals: summarizePrices(priced),
        note: "Cantidad de eventos por precio USD. Los cierres conservan sus tarifas; las operaciones no cerradas utilizan el precio actual. No es CFDI ni un cobro bancario."
    };
};

/** Lista todos los cierres USD de un comercio, sin mezclar documentos MXN heredados. */
export const listClosings = async clientId => {
    const rows = await BillingClosing.find({
        clientId: ensureClient(clientId)
    }).sort({
        month: -1
    }).lean();
    return rows.map(presentClosing);
};

/**
 * Cierra un mes ya terminado. Es idempotente por comercio y mes.
 * Las incidencias de registro comercial del proveedor bloquean el cierre hasta recuperarse.
 */
const createClosingForSource = async ({
    clientId,
    month,
    startDate,
    endDate,
    operator,
    requestId = null
}) => {
    ensureClient(clientId);
    const period = resolveClosingPeriod({
        month,
        startDate,
        endDate
    });
    const now = getBillingDateTime();
    if (period.endDate >= now.date) {
        const billingMonthNotFinishedError = new Error("El mes aún no termina. Puedes consultar el cálculo; el cierre se realiza a partir del día 1 siguiente.");
        billingMonthNotFinishedError.status = 409;
        billingMonthNotFinishedError.code = "BILLING_MONTH_NOT_FINISHED";
        throw billingMonthNotFinishedError;
    }
    const company = await MerchantCompany.findOne({
        clientId
    }).lean();
    if (!company) {
        const companyNotFoundError = new Error("La empresa no existe.");
        companyNotFoundError.status = 404;
        companyNotFoundError.code = "COMPANY_NOT_FOUND";
        throw companyNotFoundError;
    }
    const existing = await BillingClosing.findOne({
        clientId,
        month: period.month
    }).lean();
    if (existing) {
        return {
            ...presentClosing(existing),
            alreadyRegistered: true
        };
    }
    const unresolved = await reportModel(ProviderBillingAttempt).findOne({
        clientId,
        date: {
            $gte: period.startDate,
            $lte: period.endDate
        },
        billingState: {
            $in: ["pending", "uncertain"]
        }
    }).lean();
    if (unresolved) {
        const providerBillingUnresolvedError = new Error("Hay intentos bancarios con registro comercial pendiente o incierto. Consulta su conciliación antes de cerrar.");
        providerBillingUnresolvedError.status = 409;
        providerBillingUnresolvedError.code = "PROVIDER_BILLING_UNRESOLVED";
        throw providerBillingUnresolvedError;
    }
    const legacy = await LegacyBillingClosing.findOne({
        clientId,
        startDate: {
            $lte: period.endDate
        },
        endDate: {
            $gte: period.startDate
        }
    }).lean();
    if (legacy) {
        const legacyClosingOverlapError = new Error("Este período ya tiene un cierre del sistema anterior. No se vuelve a cobrar ni convertir a USD.");
        legacyClosingOverlapError.status = 409;
        legacyClosingOverlapError.code = "LEGACY_CLOSING_OVERLAP";
        throw legacyClosingOverlapError;
    }
    const calculation = await calculateClientBilling({
        clientId,
        startDate: period.startDate,
        endDate: period.endDate,
        billableOnly: true
    });
    if (calculation.rows.some(row => row.pricingIssue === "DUPLICATED_PLD_BILLING_SESSION")) {
        const duplicateIdentityBillingError = new Error("Una sesión de identidad tiene registros comerciales duplicados. Revisa la incidencia antes de cerrar.");
        duplicateIdentityBillingError.status = 409;
        duplicateIdentityBillingError.code = "DUPLICATED_PLD_BILLING_SESSION";
        throw duplicateIdentityBillingError;
    }
    if (calculation.totals.unpricedEvents) {
        const billingNotConfirmedError = new Error("Hay eventos sin tarifa USD válida. Configura sus precios antes de cerrar.");
        billingNotConfirmedError.status = 422;
        billingNotConfirmedError.code = "BILLING_NOT_CONFIRMED";
        throw billingNotConfirmedError;
    }
    return saveProtectedClosing(
        {
            clientId,
            ...period,
            currency: "USD",
            details: groupBillingDetails(calculation.rows),
            amountCents: calculation.totals.amountCents,
            amountUsd: calculation.totals.amountUsd,
            date: now.date,
            time: now.time,
            createdBy: operator,
            closingAuditPending: true,
            closingRequestId: requestId
        },
        calculation.rows,
    );
};

/** El nuevo cálculo no utiliza tipo de cambio. Se rechazan escrituras antiguas en lugar de ignorarlas. */
export const saveExchangeRate = async () => {
    const usdOnlyBillingError = new Error("La facturación es exclusivamente USD y no utiliza tipo de cambio.");
    usdOnlyBillingError.status = 410;
    usdOnlyBillingError.code = "USD_ONLY_BILLING";
    throw usdOnlyBillingError;
};

/** Mantiene una lectura explícita de compatibilidad, sin convertir importes. */
export const getExchangeRates = async clientId => {
    ensureClient(clientId);
    return [];
};

export const createClosing = options => withClientReportSource(String(options.clientId || "").trim(), () => createClosingForSource(options));
export const calculateClientBilling = async options => {
    const clientId = String(options.clientId || "").trim();
    const clients = clientId ? null : await listReportClients();
    if (!clients) return withClientReportSource(clientId, () => calculateClientBillingForSource(options));
    const rows = [];
    for (const id of clients) {
        const result = await withClientReportSource(id, () => calculateClientBillingForSource({ ...options, clientId: id }));
        rows.push(...result.rows);
    }
    return { startDate: options.startDate, endDate: options.endDate, clientId: null, currency: "USD", rows, totals: summarizePrices(rows), note: "Consolidado de despliegues por comercio." };
};
