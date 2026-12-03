import { BILLING_EVENT_TYPES, BILLING_EVENT_LABELS } from "../config/billing.js";

/** Valida dinero USD y trabaja con centavos enteros; nunca convierte MXN silenciosamente. */
export const toCents = value => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        const invalidUsdAmountError = new Error("El precio USD debe ser un número no negativo.");
        invalidUsdAmountError.status = 400;
        invalidUsdAmountError.code = "INVALID_USD_AMOUNT";
        throw invalidUsdAmountError;
    }
    const cents = Math.round(value * 100);
    if (!Number.isSafeInteger(cents) || Math.abs(cents - value * 100) > 0.000001) {
        const invalidUsdAmountError = new Error("Usa un importe USD con máximo dos decimales.");
        invalidUsdAmountError.status = 400;
        invalidUsdAmountError.code = "INVALID_USD_AMOUNT";
        throw invalidUsdAmountError;
    }
    return cents;
};

/** Convierte centavos a la representación decimal pública, sin cambiar la moneda. */
export const fromCents = cents => {
    return cents / 100;
};

/** Añade un nombre legible al evento; no decide si una cuenta bancaria es elegible. */
export const classifyBillingEvent = (event, verification = null) => {
    return {
        ...event,
        verificationSource: verification?.source || event.verificationSource || null,
        billingConcept: BILLING_EVENT_LABELS[event.eventType] || event.eventType
    };
};

/** Valora un evento con la tarifa del comercio. La tarifa se congela al cerrar el mes. */
export const priceBillingEvent = (event, rate) => {
    const quantity = event.quantity ?? 1;
    let issue = null;
    let amountCents = null;
    if (!BILLING_EVENT_TYPES.includes(event.eventType)) {
        issue = "UNSUPPORTED_BILLING_EVENT";
    } else if (!Number.isSafeInteger(quantity) || quantity < 1) {
        issue = "INVALID_QUANTITY";
    } else if (!rate || rate.active !== true) {
        issue = "RATE_NOT_AVAILABLE";
    } else if (rate.currency !== "USD") {
        issue = "USD_RATE_REQUIRED";
    } else {
        try {
            amountCents = toCents(rate.unitPrice) * quantity;
            if (!Number.isSafeInteger(amountCents)) {
                issue = "AMOUNT_TOO_LARGE";
            }
        } catch {
            issue = "INVALID_USD_PRICE";
        }
    }
    return {
        ...classifyBillingEvent(event),
        quantity,
        unitPrice: issue ? null : rate.unitPrice,
        currency: "USD",
        amountCents: issue ? null : amountCents,
        amount: issue ? null : fromCents(amountCents),
        amountUsd: issue ? null : fromCents(amountCents),
        missingRate: Boolean(issue),
        pricingIssue: issue,
        estimatedHistoricalPrice: false
    };
};

/** Suma cantidades e importes completos; una tarifa ausente nunca se convierte en precio cero. */
export const summarizePrices = rows => {
    const totals = {
        currency: "USD",
        events: rows.length,
        quantity: 0,
        pricedQuantity: 0,
        unpricedEvents: 0,
        estimatedEvents: 0,
        amountCents: 0,
        amountUsd: 0,
        byClient: []
    };
    const companies = new Map();
    for (const row of rows) {
        const item = companies.get(row.clientId) ||
            {
                clientId: row.clientId,
                currency: "USD",
                events: 0,
                quantity: 0,
                unpricedEvents: 0,
                estimatedEvents: 0,
                amountCents: 0,
                amountUsd: 0
            };
        item.events += 1;
        const quantity = Number.isSafeInteger(row.quantity) && row.quantity > 0 ? row.quantity : 0;
        item.quantity += quantity;
        totals.quantity += quantity;
        if (row.missingRate) {
            item.unpricedEvents += 1;
            totals.unpricedEvents += 1;
        } else {
            item.amountCents += row.amountCents;
            totals.amountCents += row.amountCents;
            totals.pricedQuantity += quantity;
        }
        if (!Number.isSafeInteger(totals.amountCents)) {
            const amountTooLargeError = new Error("El total excede el límite de cálculo exacto.");
            amountTooLargeError.status = 422;
            amountTooLargeError.code = "AMOUNT_TOO_LARGE";
            throw amountTooLargeError;
        }
        item.amountUsd = fromCents(item.amountCents);
        companies.set(row.clientId, item);
    }
    totals.amountUsd = fromCents(totals.amountCents);
    totals.byClient = Array.from(companies.values());
    return totals;
};

/** Agrupa el detalle por servicio y precio sin sumar monedas distintas. */
export const groupBillingDetails = rows => {
    const groups = new Map();
    for (const row of rows) {
        const key = `${row.eventType}:${row.unitPrice}`;
        const detail = groups.get(key) ||
            {
                eventType: row.eventType,
                unitPrice: row.unitPrice,
                eventCount: 0,
                quantity: 0,
                amountCents: 0,
                amountUsd: 0
            };
        detail.eventCount += 1;
        detail.quantity += row.quantity;
        detail.amountCents += row.amountCents;
        detail.amountUsd = fromCents(detail.amountCents);
        groups.set(key, detail);
    }
    return Array.from(groups.values());
};
