import { reportModel, withClientReportSource, listReportClients } from "./merchantDeployment.service.js";
import DepositTransaction from "../models/source/DepositTransaction.js";
import AccountVerification from "../models/source/AccountVerification.js";
import WithdrawalTransaction from "../models/source/FinancialWithdrawal.js";
import BillingEvent from "../models/source/BillingEvent.js";
import { validateReportDateRange } from "../utils/ReportDateRange.js";
import {
    buildDepositsFilters,
    buildValidationsFilters,
    buildWithdrawalsFilters,
    buildBillingFilters,
} from "./reportFilters.service.js";

/** Agrupa depósitos por fecha manteniendo el alcance autorizado. */
const aggregateDepositsByDate = async query => {
    const filter = buildDepositsFilters(query);
    return reportModel(DepositTransaction).aggregate(
        [
            {
                $match: filter
            },
            {
                $group: {
                    _id: {
                        date: "$createdDate",
                        status: "$status",
                        currency: "$currency"
                    },
                    count: {
                        $sum: 1
                    },
                    amount: {
                        $sum: "$amount"
                    }
                }
            },
            {
                $sort: {
                    "_id.date": 1
                }
            },
        ],
        {
            maxTimeMS: 15000
        },
    ).exec();
};

/** Agrupa validaciones por origen por fecha manteniendo el alcance autorizado. */
const aggregateValidationsByDate = async query => {
    const filter = buildValidationsFilters(query);
    return reportModel(AccountVerification).aggregate(
        [
            {
                $match: filter
            },
            {
                $group: {
                    _id: {
                        date: "$createdDate",
                        status: "$status"
                    },
                    count: {
                        $sum: 1
                    }
                }
            },
            {
                $sort: {
                    "_id.date": 1
                }
            },
        ],
        {
            maxTimeMS: 15000
        },
    ).exec();
};

/** Agrupa retiros por fecha manteniendo el alcance autorizado. */
const aggregateWithdrawalsByDate = async query => {
    const filter = buildWithdrawalsFilters(query);
    return reportModel(WithdrawalTransaction).aggregate(
        [
            {
                $match: filter
            },
            {
                $group: {
                    _id: {
                        date: {
                            $dateToString: {
                                format: "%Y-%m-%d",
                                date: "$createdAt",
                                timezone: "America/Mexico_City"
                            }
                        },
                        status: "$status"
                    },
                    count: {
                        $sum: 1
                    }
                }
            },
            {
                $sort: {
                    "_id.date": 1
                }
            },
        ],
        {
            maxTimeMS: 15000
        },
    ).exec();
};

/** Agrupa facturación por fecha manteniendo el alcance autorizado. */
const aggregateBillingByDate = async query => {
    const filter = buildBillingFilters(query);
    return reportModel(BillingEvent).aggregate(
        [
            {
                $match: filter
            },
            {
                $group: {
                    _id: {
                        date: "$createdDate",
                        status: "$status"
                    },
                    count: {
                        $sum: 1
                    },
                    quantity: {
                        $sum: {
                            $ifNull: ["$quantity", 1]
                        }
                    }
                }
            },
            {
                $sort: {
                    "_id.date": 1
                }
            },
        ],
        {
            maxTimeMS: 15000
        },
    ).exec();
};

/**
 * Calcula el reporte diario con los datos y criterios actuales.
 */
const getDailyReportForSource = async query => {
    const startDate = String(query.startDate ?? "").trim();
    const endDate = String(query.endDate ?? "").trim();
    try {
        validateReportDateRange(startDate, endDate);
    } catch (error) {
        if (!(Number.isInteger(error?.status) && typeof error?.code === "string")) {
            throw error;
        }
        // Conservar el código de error que ya consumen los clientes del reporte diario.
        const invalidDailyPeriodError = new Error("El reporte diario requiere fechas válidas y un máximo de 31 días calendario.");
        invalidDailyPeriodError.status = 400;
        invalidDailyPeriodError.code = "INVALID_DAILY_PERIOD";
        throw invalidDailyPeriodError;
    }
    let billingUnavailable = false;
    const [deposits, validations, withdrawals, billing] = await Promise.all([
        aggregateDepositsByDate(query),
        aggregateValidationsByDate(query),
        aggregateWithdrawalsByDate(query),
        aggregateBillingByDate(query).catch(error => {
            billingUnavailable = true;
            console.error("DAILY_BILLING_SOURCE_UNAVAILABLE", { name: error.name, code: error.code });
            return [];
        }),
    ]);
    const dates = new Map();

    /**
     * Obtiene o inicializa la fila del día dentro del acumulador.
     */
    const entry = day => {
        if (!dates.has(day)) {
            dates.set(
                day,
                {
                    date: day,
                    deposits: 0,
                    amounts: {},
                    verified: 0,
                    rejected: 0,
                    reviews: 0,
                    pending: 0,
                    withdrawals: 0,
                    approvedWithdrawals: 0,
                    billableEvents: 0,
                    billedEvents: 0
                },
            );
        }
        return dates.get(day);
    };
    for (const row of deposits) {
        const item = entry(row._id.date);
        item.deposits += row.count;
        const currency = row._id.currency || "Sin unidad";
        item.amounts[currency] = (item.amounts[currency] || 0) + (row.amount || 0);
    }
    for (const row of validations) {
        const item = entry(row._id.date);
        const key = {
            verified: "verified",
            rejected: "rejected",
            review: "reviews",
            pending: "pending"
        }[row._id.status];
        if (key) {
            item[key] += row.count;
        }
    }
    for (const row of withdrawals) {
        const item = entry(row._id.date);
        item.withdrawals += row.count;
        if (["approved", "paid"].includes(row._id.status)) {
            item.approvedWithdrawals += row.count;
        }
    }
    for (const row of billing) {
        const item = entry(row._id.date);
        if (row._id.status === "billable") {
            item.billableEvents += row.quantity ?? row.count;
        }
        if (row._id.status === "billed") {
            item.billedEvents += row.quantity ?? row.count;
        }
    }
    const rows = Array.from(dates.values()).sort((a, b) => a.date.localeCompare(b.date));
    if (billingUnavailable) {
        for (const row of rows) { row.billableEvents = null; row.billedEvents = null; row.billingUnavailable = true; row.billingWarning = "Conteos de facturación no disponibles; movimientos operativos conservados."; }
        rows.commercialWarning = "No se pudo consultar el registro de facturación.";
    }
    return rows;
};

/**
 * Reúne los indicadores que presenta el panel principal.
 */
export const getDashboard = async query => {
    const startDate = String(query.startDate ?? "").trim();
    const endDate = String(query.endDate ?? "").trim();
    const daily = await getDailyReport({
        ...query,
        startDate,
        endDate
    });

    /**
     * Acumula los valores de la serie recibida.
     */
    const sum = key => {
        if (daily.commercialWarning && ["billableEvents", "billedEvents"].includes(key)) return null;
        return daily.reduce((total, row) => total + (row[key] || 0), 0);
    };
    return {
        startDate,
        endDate,
        totals: {
            deposits: sum("deposits"),
            verified: sum("verified"),
            rejected: sum("rejected"),
            reviews: sum("reviews"),
            withdrawals: sum("withdrawals"),
            approvedWithdrawals: sum("approvedWithdrawals"),
            billableEvents: sum("billableEvents"),
            billedEvents: sum("billedEvents")
        },
        commercialWarning: daily.commercialWarning || null,
        daily
    };
};

export const getDailyReport = async query => {
    const clientId = String(query.clientId || "").trim();
    const clients = clientId ? null : await listReportClients();
    if (!clients) return withClientReportSource(clientId, () => getDailyReportForSource(query));
    const days = new Map();
    let commercialWarning = null;
    for (const id of clients) {
        const rows = await withClientReportSource(id, () => getDailyReportForSource({ ...query, clientId: id }));
        commercialWarning ||= rows.commercialWarning || null;
        for (const row of rows) {
            if (!days.has(row.date)) days.set(row.date, { date: row.date, amounts: {} });
            const day = days.get(row.date);
            for (const [key, value] of Object.entries(row)) if (typeof value === "number") day[key] = (day[key] || 0) + value;
            for (const [currency, amount] of Object.entries(row.amounts || {})) day.amounts[currency] = (day.amounts[currency] || 0) + amount;
        }
    }
    const result = [...days.values()].sort((a,b) => a.date.localeCompare(b.date));
    if (commercialWarning) { result.commercialWarning = commercialWarning; for (const row of result) { row.billableEvents = null; row.billedEvents = null; row.billingUnavailable = true; } }
    return result;
};
