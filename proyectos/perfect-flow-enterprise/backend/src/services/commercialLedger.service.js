import LegacyBillingClosing from "../models/LegacyBillingClosing.js";
import { createHash, randomUUID } from "node:crypto";
import { adminConnection } from "../database/connections.js";
import BillingClosing from "../models/BillingClosing.js";
import BillingClosingEvent from "../models/BillingClosingEvent.js";
import {
    getBillingDateTime,
    previousMonth,
    getMonthPeriod,
} from "../utils/billingDateTime.js";
import { toCents, fromCents } from "./billingCalculation.service.js";
export { previousMonth };
export const cents = toCents;
export const money = fromCents;

/** Devuelve hora operativa separada de la fecha. */
export const mexicoTime = () => {
    return getBillingDateTime().time;
};

/** Obtiene la representación pública del cierre sin mezclar monedas ni documentos antiguos. */
export const presentClosing = closing => {
    const {
        _id,
        __v,
        ...data
    } = closing;
    return {
        ...data,
        closingId: data.id,
        paidUsd: data.status === "paid" ? data.amountUsd : 0,
        remainingUsd: data.status === "paid" ? 0 : data.amountUsd
    };
};

/** Crea una huella solo de los campos económicos inmutables; el pago no altera el cálculo. */
export const closingFingerprint = closing => {
    const immutable = {
        id: closing.id,
        clientId: closing.clientId,
        month: closing.month,
        startDate: closing.startDate,
        endDate: closing.endDate,
        currency: closing.currency,
        details: (closing.details || []).map(detail => ({
            eventType: detail.eventType,
            quantity: detail.quantity,
            eventCount: detail.eventCount,
            unitPrice: detail.unitPrice,
            amountCents: detail.amountCents,
            amountUsd: detail.amountUsd
        })).sort((left, right) => left.eventType.localeCompare(right.eventType) || left.unitPrice - right.unitPrice),
        eventCount: closing.eventCount,
        amountCents: closing.amountCents,
        eventHash: closing.eventHash,
        date: closing.date,
        time: closing.time,
        createdBy: closing.createdBy,
        version: 3
    };
    return createHash("sha256").update(JSON.stringify(immutable)).digest("hex");
};

/**
 * Guarda cierre y reservas en una sola transacción.
 * Los índices únicos impiden duplicar un mes o incluir un evento en dos cierres.
 * No ejecuta pagos, no consulta proveedores y no escribe en Perfect Flow API.
 */
export const saveProtectedClosing = async (snapshot, rows, repository = {}) => {
    const Closing = repository.Closing || BillingClosing;
    const ClosingEvent = repository.ClosingEvent || BillingClosingEvent;
    const startSession = repository.startSession || (() => adminConnection.startSession());
    // Validar el conjunto completo antes de reservar eventos. No aceptar datos de otro comercio.
    let totalCents = 0;
    for (const row of rows) {
        const eventDate = row.createdDate || row.date;
        if (!row._id ||
            row.clientId !== snapshot.clientId ||
            row.currency !== "USD" ||
            !Number.isSafeInteger(row.amountCents) ||
            row.amountCents < 0 ||
            !eventDate ||
            eventDate < snapshot.startDate ||
            eventDate > snapshot.endDate) {
            const invalidClosingEventError = new Error("El evento no corresponde al comercio, moneda o período del cierre.");
            invalidClosingEventError.status = 409;
            invalidClosingEventError.code = "INVALID_CLOSING_EVENT";
            throw invalidClosingEventError;
        }
        totalCents += row.amountCents;
    }
    if (!Number.isSafeInteger(totalCents) ||
        snapshot.currency !== "USD" ||
        totalCents !== snapshot.amountCents ||
        snapshot.amountUsd !== fromCents(totalCents)) {
        const invalidClosingTotalError = new Error("El total no coincide con los eventos del cierre.");
        invalidClosingTotalError.status = 409;
        invalidClosingTotalError.code = "INVALID_CLOSING_TOTAL";
        throw invalidClosingTotalError;
    }
    const eventIds = rows.map(row => String(row._id));
    if (new Set(eventIds).size !== eventIds.length) {
        const duplicatedBillingEventError = new Error("El cálculo contiene un evento repetido.");
        duplicatedBillingEventError.status = 409;
        duplicatedBillingEventError.code = "DUPLICATED_BILLING_EVENT";
        throw duplicatedBillingEventError;
    }
    const closing = {
        ...snapshot,
        id: randomUUID(),
        eventCount: eventIds.length,
        status: "closed",
        version: 3,
        eventHash: createHash("sha256").update(Array.from(eventIds).sort().join("\n")).digest("hex")
    };
    closing.sha256 = closingFingerprint(closing);
    let saved = closing;
    let alreadyRegistered = false;
    const session = await startSession();
    try {
        await session.withTransaction(
            async () => {
                const existing = await Closing.findOne({
                    clientId: closing.clientId,
                    month: closing.month
                }).session(session).lean();
                if (existing) {
                    saved = existing;
                    alreadyRegistered = true;
                    return;
                }
                // Procesar lotes secuenciales. No ejecutar operaciones paralelas en la transacción.
                for (let position = 0; position < rows.length; position += 1000) {
                    const reservations = rows.slice(position, position + 1000).map(row => ({
                        eventId: String(row._id),
                        clientId: closing.clientId,
                        closingId: closing.id,
                        eventType: row.eventType,
                        websiteUsernameId: row.websiteUsernameId,
                        quantity: row.quantity,
                        unitPrice: row.unitPrice,
                        currency: "USD",
                        amountCents: row.amountCents,
                        amountUsd: row.amountUsd,
                        date: row.createdDate || row.date,
                        time: row.createdTime || row.time
                    }));
                    await ClosingEvent.insertMany(
                        reservations,
                        {
                            session,
                            ordered: true
                        },
                    );
                }
                await Closing.create([closing], {
                    session
                });
            },
            {
                readConcern: {
                    level: "snapshot"
                },
                writeConcern: {
                    w: "majority"
                },
                readPreference: "primary"
            },
        );
    } catch (error) {
        if (error.code === 11000 || error.codeName === "WriteConflict") {
            const existing = await Closing.findOne({
                clientId: closing.clientId,
                month: closing.month
            }).lean();
            if (existing) {
                saved = existing;
                alreadyRegistered = true;
            } else {
                const billingEventAlreadyClosedError = new Error("Un evento ya pertenece a otro cierre. No se duplicó el cargo.");
                billingEventAlreadyClosedError.status = 409;
                billingEventAlreadyClosedError.code = "BILLING_EVENT_ALREADY_CLOSED";
                throw billingEventAlreadyClosedError;
            }
        } else {
            throw error;
        }
    } finally {
        await session.endSession();
    }
    return {
        ...presentClosing(saved),
        alreadyRegistered
    };
};

/**
 * Confirma el pago total de un cierre, de forma atómica e idempotente.
 * Solo cambia estado y datos de confirmación. No mueve dinero ni modifica el total.
 */
export const markClosingPaid = async ({
    clientId,
    closingId,
    reference = "",
    operator,
    requestId = null
}, repository = {}) => {
    const Closing = repository.Closing || BillingClosing;
    if (reference != null && typeof reference !== "string") {
        const invalidPaymentReferenceError = new Error("La referencia debe ser texto.");
        invalidPaymentReferenceError.status = 400;
        invalidPaymentReferenceError.code = "INVALID_PAYMENT_REFERENCE";
        throw invalidPaymentReferenceError;
    }
    const paymentReference = String(reference || "").trim();
    if (paymentReference.length > 120) {
        const invalidPaymentReferenceError = new Error("La referencia admite hasta 120 caracteres.");
        invalidPaymentReferenceError.status = 400;
        invalidPaymentReferenceError.code = "INVALID_PAYMENT_REFERENCE";
        throw invalidPaymentReferenceError;
    }
    const now = getBillingDateTime();
    const paid = await Closing.findOneAndUpdate(
        {
            clientId,
            id: closingId,
            status: "closed"
        },
        {
            $set: {
                status: "paid",
                paidDate: now.date,
                paidTime: now.time,
                paidBy: operator,
                paymentReference: paymentReference || null,
                paymentAuditPending: true,
                paymentRequestId: requestId
            }
        },
        {
            new: true,
            runValidators: true
        },
    ).lean();
    if (paid) {
        return {
            ...presentClosing(paid),
            alreadyRegistered: false
        };
    }
    const existing = await Closing.findOne({
        clientId,
        id: closingId
    }).lean();
    if (!existing) {
        const closingNotFoundError = new Error("El cierre no existe para este comercio.");
        closingNotFoundError.status = 404;
        closingNotFoundError.code = "CLOSING_NOT_FOUND";
        throw closingNotFoundError;
    }
    if (existing.status === "paid") {
        return {
            ...presentClosing(existing),
            alreadyRegistered: true
        };
    }
    const invalidClosingStateError = new Error("El cierre no admite confirmación de pago.");
    invalidClosingStateError.status = 409;
    invalidClosingStateError.code = "INVALID_CLOSING_STATE";
    throw invalidClosingStateError;
};

/** Suma cierres por estado. Los eventos 'billable' no representan un saldo de pago. */
export const summarizeClosings = closings => {
    let closedCents = 0;
    let paidCents = 0;
    for (const closing of closings) {
        closedCents += closing.amountCents;
        if (closing.status === "paid") {
            paidCents += closing.amountCents;
        }
    }
    return {
        currency: "USD",
        totalClosedUsd: fromCents(closedCents),
        totalPaidUsd: fromCents(paidCents),
        remainingUsd: fromCents(closedCents - paidCents)
    };
};

/** Consulta el estado de cuenta del comercio; no genera documentos ni sincronizaciones manuales. */
export const getAccountStatement = async clientId => {
    const closings = await BillingClosing.find({
        clientId
    }).sort({
        month: -1
    }).lean();
    const currentDate = getBillingDateTime().date;
    const currentMonth = getMonthPeriod(currentDate.slice(0, 7));
    const nextDay = new Date(`${currentMonth.endDate}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const nextClosingDate = nextDay.toISOString().slice(0, 10);
    const legacy = await LegacyBillingClosing.findOne({
        clientId
    }).lean();
    return {
        clientId,
        currency: "USD",
        ...summarizeClosings(closings),
        closings: closings.map(presentClosing),
        nextClosingDate,
        automaticClosingEnabled: process.env.ENTERPRISE_AUTO_BILLING_ENABLED === "true",
        legacyHistoryAvailable: Boolean(legacy),
        note: "Cálculo comercial en USD. Marcar pagado registra una confirmación administrativa; no ejecuta una transferencia ni emite CFDI."
    };
};

/** Responde de forma explícita a integraciones antiguas; evita registrar pagos en el flujo retirado. */
