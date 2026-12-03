import { reportModel } from "./merchantDeployment.service.js";
import DepositTransaction from "../models/source/DepositTransaction.js";
import WithdrawalTransaction from "../models/source/FinancialWithdrawal.js";

/**
 * Completa los importes históricos de los perfiles de la página consultada.
 * La identidad siempre incluye comercio y jugador. Se consulta el movimiento
 * permanente una sola vez, no sus alertas, sus intentos ni las sesiones del modal.
 * Un retiro aprobado no es un pago: cada estado mantiene su propio acumulado.
 */
export async function addCustomerTotals(rows) {
    if (!rows.length) return;

    const owners = rows.map(row => ({
        clientId: row.clientId,
        websiteUsernameId: row.websiteUsernameId
    }));
    const depositHasAmount = {
        $and: [
            { $isNumber: "$amount" },
            { $gte: ["$amount", 0] }
        ]
    };
    const withdrawalHasAmount = {
        $cond: [
            { $isNumber: "$amountCents" },
            { $and: [
                { $gte: ["$amountCents", 0] },
                { $lte: ["$amountCents", Number.MAX_SAFE_INTEGER] },
                { $eq: [{ $mod: ["$amountCents", 1] }, 0] }
            ] },
            false
        ]
    };

    const [deposits, withdrawals] = await Promise.all([
        reportModel(DepositTransaction).aggregate([
            { $match: { $or: owners } },
            { $group: {
                _id: {
                    clientId: "$clientId",
                    user: "$websiteUsernameId",
                    unit: "$currency"
                },
                cents: { $sum: { $cond: [
                    depositHasAmount,
                    { $round: [{ $multiply: ["$amount", 100] }, 0] },
                    0
                ] } },
                missing: { $sum: { $cond: [depositHasAmount, 0, 1] } },
                count: { $sum: 1 }
            } }
        ]).option({ maxTimeMS: 15000 }),
        reportModel(WithdrawalTransaction).aggregate([
            // No se filtra solo por paid: se conservan también los retiros
            // aprobados, en revisión, pendientes, rechazados y finalizados.
            { $match: { $or: owners } },
            { $group: {
                _id: {
                    clientId: "$clientId",
                    user: "$websiteUsernameId",
                    unit: "$currency",
                    status: "$status"
                },
                cents: { $sum: { $cond: [withdrawalHasAmount, "$amountCents", 0] } },
                missing: { $sum: { $cond: [withdrawalHasAmount, 0, 1] } },
                count: { $sum: 1 }
            } }
        ]).option({ maxTimeMS: 15000 })
    ]);

    for (const row of rows) {
        const customerDeposits = deposits.filter(group => belongsToCustomer(group, row));
        const customerWithdrawals = withdrawals.filter(group => belongsToCustomer(group, row));
        const paid = customerWithdrawals.filter(group => group._id.status === "paid");
        const pending = customerWithdrawals.filter(group => ["pending", "review"].includes(group._id.status));
        const approved = customerWithdrawals.filter(group => group._id.status === "approved");
        const rejected = customerWithdrawals.filter(group => group._id.status === "rejected");

        row.depositsTotal = formatTotals(customerDeposits);
        // Balance calculado, NO saldo bancario ni saldo oficial del comercio.
        // El esquema de depósitos registra la operación pero no su liquidación bancaria.
        // Se descuentan movimientos con aprobación aún sin pago y los ya pagados.
        // Cada retiro tiene un solo estado vigente; no se suma una segunda vez al pagar.
        const deducted = customerWithdrawals.filter(group => ["approved", "paid"].includes(group._id.status));
        row.operationalBalance = calculateOperationalBalance(customerDeposits, deducted);
        row.operationalBalanceBasis = "deposittransactions - withdrawaltransactions(approved,paid)";
        row.operationalBalanceMessage = "Depósitos registrados menos retiros aprobados por PerfectFlow, contando una sola vez los que además tienen pago confirmado. No certifica fondos recibidos ni saldo disponible del comercio.";
        row.withdrawalsRequestedTotal = formatTotals(customerWithdrawals);
        row.withdrawalsPendingTotal = formatTotals(pending);
        row.withdrawalsApprovedTotal = formatTotals(approved);
        row.withdrawalsRejectedTotal = formatTotals(rejected);
        // Conserva el contrato anterior: withdrawalsTotal significa pagos,
        // no solicitudes, autorizaciones ni dinero disponible en la cartera.
        row.withdrawalsTotal = formatTotals(paid);
        row.withdrawalsCount = customerWithdrawals.reduce((total, group) => total + group.count, 0);
        row.withdrawalsSummaryBasis = "withdrawaltransactions";
        row.withdrawalsSummaryPeriod = "historical";
        row.withdrawalsByStatus = [];
        const statuses = [...new Set(customerWithdrawals.map(group => group._id.status || "unknown"))].sort();
        for (const status of statuses) {
            const groups = customerWithdrawals.filter(group => (group._id.status || "unknown") === status);
            row.withdrawalsByStatus.push({
                status,
                count: groups.reduce((total, group) => total + group.count, 0),
                total: formatTotals(groups)
            });
        }

        // PerfectFlow registra movimientos; el comercio administra la cartera.
        // No se fabrica un saldo restando pagos o solicitudes a los depósitos.
        row.officialBalance = null;
        row.balanceStatus = "not_provided";
        row.balanceSource = null;
        row.balanceMessage = "El comercio todavía no proporciona su saldo oficial.";
    }
}

/** Evita mezclar el mismo identificador de jugador entre dos comercios. */
function belongsToCustomer(group, row) {
    return group._id.clientId === row.clientId && group._id.user === row.websiteUsernameId;
}

/**
 * Suma grupos de estados en centavos y únicamente dentro de su propia moneda.
 * Los importes ausentes, inválidos o fuera del rango exacto no se presentan como cero.
 */
function formatTotals(groups) {
    if (!groups.length) return "0.00";
    const currencies = new Map();
    for (const group of groups) {
        const currency = group._id.unit || "";
        const accumulated = currencies.get(currency) || { cents: 0, incomplete: false };
        const cents = Number(group.cents);
        if (group.missing || !Number.isSafeInteger(cents) || cents < 0) {
            accumulated.incomplete = true;
        } else {
            const next = accumulated.cents + cents;
            if (Number.isSafeInteger(next)) accumulated.cents = next;
            else accumulated.incomplete = true;
        }
        currencies.set(currency, accumulated);
    }
    return [...currencies.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, value]) => {
            if (value.incomplete || !currency) return "Importe incompleto" + (currency ? " " + currency : " (sin moneda)");
            return (value.cents / 100).toFixed(2) + " " + currency;
        })
        .join(" · ");
}

/**
 * Diferencia monetaria por divisa. Nunca mezcla monedas, ni convierte una ausencia
 * de datos o una cifra inválida en un saldo de cero aparentemente exacto.
 */
function calculateOperationalBalance(deposits, withdrawals) {
    const currencies = new Map();
    for (const [groups, sign] of [[deposits, 1], [withdrawals, -1]]) {
        for (const group of groups) {
            const currency = group._id.unit || "";
            const previous = currencies.get(currency) || { cents: 0, incomplete: false };
            const cents = Number(group.cents);
            if (group.missing || !Number.isSafeInteger(cents) || cents < 0 || !currency) {
                previous.incomplete = true;
            } else {
                const next = previous.cents + sign * cents;
                if (Number.isSafeInteger(next)) previous.cents = next;
                else previous.incomplete = true;
            }
            currencies.set(currency, previous);
        }
    }
    if (!currencies.size) return "Sin movimientos";
    return [...currencies.entries()].sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, value]) => value.incomplete
            ? `Importe incompleto ${currency || "(sin moneda)"}`
            : `${(value.cents / 100).toFixed(2)} ${currency}`)
        .join(" · ");
}
