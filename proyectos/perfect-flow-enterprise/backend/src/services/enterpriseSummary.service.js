import { reportModel, withClientReportSource, listReportClients } from "./merchantDeployment.service.js";
import { sourceModels } from "../models/source/index.js";
/** Resume actividad y cargos por comercio; los conteos de verificaciones no sustituyen los eventos facturables. */
import { calculateClientBilling } from "./commercialBilling.service.js";
import { validateReportDateRange } from "../utils/ReportDateRange.js";

/**
 * Valida el rango utilizado por los resúmenes administrativos.
 */
export const summaryRange = query => {
    const {
        startDate,
        endDate
    } = validateReportDateRange(query.startDate, query.endDate);
    const clientId = String(query.clientId ?? "").trim();
    if (clientId && !/^[a-zA-Z0-9._:-]{1,120}$/.test(clientId)) {
        const invalidClientIdError = new Error("clientId inválido.");
        invalidClientIdError.status = 400;
        invalidClientIdError.code = "INVALID_CLIENT_ID";
        throw invalidClientIdError;
    }
    return {
        startDate,
        endDate,
        clientId
    };
};

/**
 * Construye el filtro temporal utilizado por el reporte.
 */
const filterByDate = (dateField, query) => {
    const {
        startDate,
        endDate,
        clientId
    } = summaryRange(query);
    const filter = dateField === "createdAt" ? {
        createdAt: {
            $gte: new Date(startDate + "T00:00:00Z"),
            $lt: new Date(Date.parse(endDate + "T00:00:00Z") + 86400000)
        }
    } : {
        createdDate: {
            $gte: startDate,
            $lte: endDate
        }
    };
    if (clientId) {
        filter.clientId = clientId;
    }
    return filter;
};

/**
 * Agrupa los eventos de facturación para el resumen administrativo.
 */
export const billingSummary = async query => {
    const {
        startDate,
        endDate,
        clientId
    } = summaryRange(query);
    const priced = await calculateClientBilling({
        startDate,
        endDate,
        clientId
    });
    const grouped = new Map();
    for (const row of priced.rows) {
        const key = `${row.clientId}:${row.eventType}:${row.verificationSource || ""}:${row.status}`;
        const item = grouped.get(key) ||
            {
                clientId: row.clientId,
                eventType: row.eventType,
                verificationSource: row.verificationSource,
                billingConcept: row.billingConcept,
                status: row.status,
                operations: 0,
                quantity: 0,
                amountUsd: 0,
                unpricedEvents: 0,
                estimatedEvents: 0
            };
        item.operations++;
        item.quantity += row.quantity || 0;
        if (row.missingRate) {
            item.unpricedEvents++;
        } else {
            item.amountUsd += row.amountUsd;
        }
        if (row.estimatedHistoricalPrice) {
            item.estimatedEvents++;
        }
        grouped.set(key, item);
    }
    const rows = Array.from(grouped.values()).map(item => ({
        ...item,
        amountUsd: Math.round(item.amountUsd * 100) / 100
    }));
    return {
        rows,
        totals: priced.totals,
        startDate,
        endDate,
        clientId,
        note: priced.note
    };
};

/**
 * Agrupa la actividad por cliente para el resumen administrativo.
 */
const clientSummaryForSource = async query => {
    const filters = [
        {
            collection: "withdrawalprofiles",
            dateField: "createdAt",
            key: "customers"
        },
        {
            collection: "deposittransactions",
            dateField: "createdDate",
            key: "deposits"
        },
        {
            collection: "accountverifications",
            dateField: "createdDate",
            key: "validations"
        },
        {
            collection: "withdrawalsessions",
            dateField: "createdAt",
            key: "withdrawals"
        },
    ];
    const map = new Map();
    for (const config of filters) {
        const rows = await reportModel(sourceModels[config.collection]).aggregate(
            [
                {
                    $match: filterByDate(config.dateField, query)
                },
                {
                    $group: {
                        _id: config.key === "validations" ? {
                            clientId: "$clientId",
                            source: "$source"
                        } : "$clientId",
                        count: {
                            $sum: 1
                        }
                    }
                },
                {
                    $sort: {
                        count: -1
                    }
                },
            ],
            {
                maxTimeMS: 20000
            },
        ).exec();
        for (const item of rows) {
            const clientId = String((config.key === "validations" ? item._id?.clientId : item._id) || "unknown");
            if (!map.has(clientId)) {
                map.set(
                    clientId,
                    {
                        clientId,
                        customers: 0,
                        deposits: 0,
                        validations: 0,
                        depositValidations: 0,
                        manualValidations: 0,
                        certifiedAccounts: 0,
                        otherValidations: 0,
                        withdrawals: 0
                    },
                );
            }
            const row = map.get(clientId);
            row[config.key] += item.count;
            // Son partes del total de evidencias, no cargos adicionales ni sesiones del portal.
            if (config.key === "validations") {
                const key = {
                        external_validation: "depositValidations",
                        manual: "manualValidations",
                        payment_processor: "certifiedAccounts"
                    }[item._id?.source] ||
                    "otherValidations";
                row[key] += item.count;
            }
        }
    }
    return {
        ...summaryRange(query),
        rows: Array.from(map.values()).sort((a, b) => b.deposits - a.deposits)
    };
};

export const clientSummary = async query => {
    const clientId = String(query.clientId || "").trim();
    const clients = clientId ? null : await listReportClients();
    if (!clients) return withClientReportSource(clientId, () => clientSummaryForSource(query));
    const rows = [];
    for (const id of clients) {
        const result = await withClientReportSource(id, () => clientSummaryForSource({ ...query, clientId: id }));
        rows.push(...result.rows);
    }
    return { ...summaryRange(query), rows: rows.sort((a,b) => b.deposits - a.deposits) };
};
