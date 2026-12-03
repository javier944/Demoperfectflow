import { reportModel, withClientReportSource } from "./merchantDeployment.service.js";
import ReportRiskAlert from "../models/source/ReportRiskAlert.js";
import WithdrawalProfile from "../models/source/WithdrawalProfile.js";
import DepositTransaction from "../models/source/DepositTransaction.js";
import AccountVerification from "../models/source/AccountVerification.js";
import WithdrawalTransaction from "../models/source/FinancialWithdrawal.js";
import { customerActivityStages } from "./customerActivity.service.js";
import BillingEvent from "../models/source/BillingEvent.js";
import { addCustomerTotals } from "./customerTotals.service.js";
import { addCustomerRiskSummary } from "./customerRiskSummary.service.js";
import {
    parsePagination,
    buildFilters,
    buildClientsFilters,
    buildDepositsFilters,
    buildManualVerificationsFilters,
    buildValidationsFilters,
    buildWithdrawalsFilters,
    buildBillingFilters,
    buildAccountsFilters,
} from "./reportFilters.service.js";
import { getDailyReport } from "./dailyReports.service.js";
export { buildFilters, parsePagination, getDailyReport };
export { getDashboard } from "./dailyReports.service.js";
export { createXlsx } from "./reportWorkbook.service.js";

/**
 * Devuelve la representación de CLABE permitida por el reporte.
 */
const displayClabe = (value, role) => {
    if (!value || ["admin", "moderator"].includes(role)) {
        return value;
    }
    const str = String(value);
    return `${"•".repeat(Math.max(0, str.length - 4))}${str.slice(-4)}`;
};

/**
 * Prepara las filas del reporte ocultando los datos que no deben exponerse.
 */
export const sanitizeRows = (rows, role) => {
    return rows.map(item => {
        const row = {
            ...item,
            _id: item._id ? String(item._id) : undefined
        };
        if (row.clabe) {
            row.clabe = displayClabe(row.clabe, role);
        }
        if (row.accounts?.clabe) {
            row.accounts = {
                ...row.accounts,
                clabe: displayClabe(row.accounts.clabe, role)
            };
        }
        if (row.selectedAccount?.clabe) {
            row.selectedAccount = {
                ...row.selectedAccount,
                clabe: displayClabe(row.selectedAccount.clabe, role)
            };
        }
        return row;
    });
};

/** Agrupa las operaciones registradas en el periodo por comercio y cliente. */
const getActivityByClientForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildWithdrawalsFilters(query);
    const { clientId, websiteUsernameId, startDate, endDate } = query;
    const period = { clientId, websiteUsernameId, startDate, endDate };
    // Los filtros históricos de retiro siguen limitando esa consulta a los retiros.
    const onlyWithdrawals = Boolean(String(query.status ?? "").trim() || String(query.sessionId ?? "").trim());
    const relatedOperations = onlyWithdrawals ? [] : [
        {
            $unionWith: {
                coll: DepositTransaction.collection.name,
                pipeline: [
                    { $match: buildDepositsFilters(period) },
                    { $project: {
                        clientId: 1,
                        websiteUsernameId: 1,
                        customerName: 1,
                        activityDate: "$createdDate",
                        activityType: { $literal: "deposit" }
                    } }
                ]
            }
        },
        {
            $unionWith: {
                coll: AccountVerification.collection.name,
                pipeline: [
                    { $match: buildValidationsFilters(period) },
                    { $project: {
                        clientId: 1,
                        websiteUsernameId: 1,
                        customerName: { $ifNull: ["$customerName", "$expectedBeneficiaryName"] },
                        activityDate: "$createdDate",
                        activityType: { $literal: "verification" }
                    } }
                ]
            }
        }
    ];
    const [result] = await reportModel(WithdrawalTransaction).aggregate(
        [
            {
                $match: filter
            },
            {
                $project: {
                    clientId: 1,
                    websiteUsernameId: 1,
                    customerName: 1,
                    withdrawalStatus: "$status",
                    withdrawalCreatedAt: "$createdAt",
                    activityDate: { $dateToString: { date: "$createdAt", format: "%Y-%m-%d", timezone: "America/Mexico_City" } },
                    activityType: { $literal: "withdrawal" }
                }
            },
            ...relatedOperations,
            {
                $match: {
                    clientId: { $type: "string", $ne: "" },
                    websiteUsernameId: { $type: "string", $ne: "" }
                }
            },
            { $sort: { activityDate: 1, _id: 1 } },
            {
                $group: {
                    _id: {
                        clientId: "$clientId",
                        websiteUsernameId: "$websiteUsernameId"
                    },
                    customerName: {
                        $last: "$customerName"
                    },
                    deposits: {
                        $sum: { $cond: [{ $eq: ["$activityType", "deposit"] }, 1, 0] }
                    },
                    validations: {
                        $sum: { $cond: [{ $eq: ["$activityType", "verification"] }, 1, 0] }
                    },
                    sessions: {
                        $sum: { $cond: [{ $eq: ["$activityType", "withdrawal"] }, 1, 0] }
                    },
                    pendingWithdrawals: {
                        $sum: {
                            $cond: [
                                {
                                    $eq: ["$withdrawalStatus", "pending"]
                                },
                                1,
                                0,
                            ]
                        }
                    },
                    approvedWithdrawals: {
                        $sum: {
                            $cond: [
                                {
                                    $in: [{ $ifNull: ["$withdrawalStatus", null] }, ["approved", "paid"]]
                                },
                                1,
                                0,
                            ]
                        }
                    },
                    rejectedWithdrawals: {
                        $sum: {
                            $cond: [
                                {
                                    $eq: ["$withdrawalStatus", "rejected"]
                                },
                                1,
                                0,
                            ]
                        }
                    },
                    lastSessionDate: {
                        $max: "$withdrawalCreatedAt"
                    },
                    lastActivityDate: {
                        $max: "$activityDate"
                    }
                }
            },
            {
                $sort: {
                    sessions: -1,
                    "_id.websiteUsernameId": 1,
                    "_id.clientId": 1
                }
            },
            {
                $facet: {
                    count: [
                        {
                            $count: "total"
                        },
                    ],
                    rows: [
                        {
                            $skip: (page - 1) * limit
                        },
                        {
                            $limit: limit
                        },
                        {
                            $project: {
                                _id: 0,
                                clientId: "$_id.clientId",
                                websiteUsernameId: "$_id.websiteUsernameId",
                                customerName: 1,
                                deposits: 1,
                                validations: 1,
                                sessions: 1,
                                pendingWithdrawals: 1,
                                approvedWithdrawals: 1,
                                rejectedWithdrawals: 1,
                                lastSessionDate: 1,
                                lastActivityDate: 1
                            }
                        },
                    ]
                }
            },
        ],
        {
            allowDiskUse: true,
            maxTimeMS: 30000
        },
    ).exec();
    return {
        page,
        limit,
        total: result?.count?.[0]?.total || 0,
        rows: sanitizeRows(result?.rows || [], role)
    };
};

/**
 * Añade al reporte la duración disponible de la verificación manual.
 */
const addManualDuration = row => {
    if (!row.completedDate || !row.completedTime || !row.createdDate || !row.createdTime) {
        return {
            ...row,
            verificationDurationMinutes: null
        };
    }
    const started = Date.parse(`${row.createdDate}T${row.createdTime}Z`);
    const completed = Date.parse(`${row.completedDate}T${row.completedTime}Z`);
    return {
        ...row,
        verificationDurationMinutes: Number.isFinite(started) && Number.isFinite(completed) ? Math.max(0, Math.round((completed - started) / 60000)) : null
    };
};

/**
 * Consulta clientes: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getClientsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildClientsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        customerName: 1,
        webSiteKycStatus: 1,
        customerRiskScore: 1,
        customerRiskRawScore: 1, customerRiskEffectiveScore: 1, customerRiskEvaluation: 1, lastActivityAt: 1,
        customerRiskRawScore: 1,
        customerRiskEffectiveScore: 1,
        customerRiskEvaluation: 1,
        lastActivityAt: 1,
        customerRiskCoverage: 1,
        riskEvaluatedAt: 1,
        kycProvider: 1,
        createdAt: 1
    };
    const [result] = await reportModel(WithdrawalProfile).aggregate([
        { $match: filter },
        ...customerActivityStages(query),
        { $sort: { lastActivityAt: -1, createdAt: -1, _id: -1 } },
        { $facet: { count: [{ $count: "total" }], rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: projection }] } }
    ], { maxTimeMS: 30000, allowDiskUse: true }).exec();
    const rows = result?.rows || [];
    const total = result?.count?.[0]?.total || 0;
    await Promise.all([
        addCustomerTotals(rows),
        addCustomerRiskSummary(rows)
    ]);
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows, role)
    };
};

/**
 * Consulta depósitos: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getDepositsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildDepositsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        transactionId: 1,
        customerName: 1,
        paymentProcessor: 1,
        amount: 1,
        confirmedData: 1,
        evidenceTrust: 1,
        bankVerificationId: 1,
        bankVerificationReused: 1,
        createdDate: 1,
        createdTime: 1
    };
    const [total, rows] = await Promise.all([
        reportModel(DepositTransaction).countDocuments(filter, {
            maxTimeMS: 15000
        }),
        reportModel(DepositTransaction).find(filter, projection, {
            maxTimeMS: 15000
        }).lean().sort({
            createdDate: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
    ]);
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows, role)
    };
};

/**
 * Consulta verificaciones bancarias manuales: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getManualVerificationsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildManualVerificationsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        clabe: 1,
        source: 1,
        status: 1,
        trackingCode: 1,
        createdDate: 1,
        createdTime: 1,
        completedDate: 1,
        completedTime: 1,
        verificationDurationMinutes: 1
    };
    const [total, rows] = await Promise.all([
        reportModel(AccountVerification).countDocuments(filter, {
            maxTimeMS: 15000
        }),
        reportModel(AccountVerification).find(filter, projection, {
            maxTimeMS: 15000
        }).lean().sort({
            createdDate: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
    ]);
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows.map(addManualDuration), role)
    };
};

/**
 * Consulta validaciones por origen: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getValidationsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildValidationsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        transactionId: 1,
        paymentProcessor: 1,
        clabe: 1,
        source: 1,
        status: 1,
        matchRfc: 1,
        matchRfcReason: 1,
        nameMatch: 1,
        nameMatchScore: 1,
        nameMatchReason: 1,
        trackingCode: 1,
        bankProvider: 1,
        bankEvidenceConfirmed: 1,
        providerPolicy: 1,
        fallbackUsed: 1,
        createdDate: 1,
        createdTime: 1
    };
    const [total, rows] = await Promise.all([
        reportModel(AccountVerification).countDocuments(filter, {
            maxTimeMS: 15000
        }),
        reportModel(AccountVerification).find(filter, projection, {
            maxTimeMS: 15000
        }).lean().sort({
            createdDate: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
    ]);
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows.map(row => ({
            ...row,
            evidenceProvider: row.bankEvidenceConfirmed === true ? row.bankProvider || null : null,
            primaryProvider: row.providerPolicy?.primaryProvider || null,
            providerPolicyVersion: row.providerPolicy?.version ?? null,
            decisionEngine: "perfectflow"
        })), role)
    };
};

/**
 * Consulta retiros: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getWithdrawalsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildWithdrawalsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        sessionId: 1,
        customerName: 1,
        status: 1,
        "selectedAccount.clabe": 1,
        "selectedAccount.beneficiaryName": 1,
        "selectedAccount.rfc": 1,
        createdAt: 1,
        approvedAt: 1,
        expiresAt: 1,
        amountCents: 1,
        currency: 1,
        clabe: 1,
        paymentMethod: 1,
        review: 1,
        payment: 1,
        risk: 1,
        riskHistory: 1
    };
    const [total, rows] = await Promise.all([
        reportModel(WithdrawalTransaction).countDocuments(filter, {
            maxTimeMS: 15000
        }),
        reportModel(WithdrawalTransaction).find(filter, projection, {
            maxTimeMS: 15000
        }).lean().sort({
            createdAt: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
    ]);
    // El movimiento sobrevive al TTL de la sesión; approved no acredita un pago.
    for (const row of rows) {
        row.amount = Number.isSafeInteger(row.amountCents) ? row.amountCents / 100 : null;
        row.selectedAccount = { clabe: row.clabe || null, beneficiaryName: row.customerName || null };
        row.paymentConfirmation = row.status === "paid" && row.payment?.reference ? "Confirmado por el comercio" : "Pago no confirmado";
    }
    const canReadRisk = ["admin", "superadmin", "moderator", "auditor"].includes(role);
    if (rows.length && canReadRisk) {
        const owners = rows.filter(row => row.sessionId).map(row => ({
            clientId: row.clientId,
            websiteUsernameId: row.websiteUsernameId,
            sessionId: row.sessionId
        }));
        const alerts = owners.length ? await reportModel(ReportRiskAlert).find({
            $or: owners,
            operationType: {
                $ne: "deposit"
            }
        }).select("clientId websiteUsernameId sessionId createdAt state evaluation.action evaluation.rules.label evaluation.rules.state evaluation.rules.explanation").sort({
            createdAt: -1
        }).lean().exec() : [];
        for (const row of rows) {
            // Una alerta de otro cliente o de otro retiro nunca se adjunta a esta fila.
            row.alerts = alerts.filter(alert => alert.clientId === row.clientId &&
                alert.websiteUsernameId === row.websiteUsernameId &&
                alert.sessionId === row.sessionId);
        }
    }
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows, role)
    };
};

/**
 * Consulta facturación: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getBillingReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildBillingFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        eventType: 1,
        referenceType: 1,
        referenceId: 1,
        paymentProcessor: 1,
        quantity: 1,
        createdDate: 1,
        createdTime: 1
    };
    const [total, rows] = await Promise.all([
        reportModel(BillingEvent).countDocuments(filter, {
            maxTimeMS: 15000
        }),
        reportModel(BillingEvent).find(filter, projection, {
            maxTimeMS: 15000
        }).lean().sort({
            createdDate: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
    ]);
    return {
        page,
        limit,
        total,
        rows: sanitizeRows(rows, role)
    };
};

/**
 * Consulta cuentas: filtros, modelo y campos están definidos en esta operación.
 * Devuelve una página y el total completo; el tamaño no modifica los importes del cliente.
 */
const getAccountsReportForSource = async (query = {}, role) => {
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = buildAccountsFilters(query);
    const projection = {
        _id: 1,
        clientId: 1,
        websiteUsernameId: 1,
        customerName: 1,
        webSiteKycStatus: 1,
        "accounts.clabe": 1,
        "accounts.beneficiaryName": 1,
        "accounts.bankName": 1,
        "accounts.matchRfc": 1,
        "accounts.verificationStatus": 1,
        "accounts.canWithdraw": 1,
        "accounts.paymentProcessor": 1
    };
    // Se filtra el propietario antes de desglosar las cuentas y cada cuenta después.
    const owners = [];
    const accounts = [];
    for (const condition of filter.$and) {
        const field = Object.keys(condition)[0];
        if (field.startsWith("accounts.")) {
            accounts.push(condition);
        } else {
            owners.push(condition);
        }
    }
    const [result] = await reportModel(WithdrawalProfile).aggregate(
        [
            {
                $match: owners.length ? {
                    $and: owners
                } : {}
            },
            {
                $unwind: "$accounts"
            },
            {
                $match: accounts.length ? {
                    $and: accounts
                } : {}
            },
            {
                $sort: {
                    createdAt: -1,
                    _id: -1
                }
            },
            {
                $project: projection
            },
            {
                $facet: {
                    rows: [
                        {
                            $skip: (page - 1) * limit
                        },
                        {
                            $limit: limit
                        },
                    ],
                    count: [
                        {
                            $count: "total"
                        },
                    ]
                }
            },
        ],
        {
            maxTimeMS: 15000
        },
    ).exec();
    return {
        page,
        limit,
        total: result?.count?.[0]?.total || 0,
        rows: sanitizeRows(result?.rows || [], role)
    };
};

/** Selección cerrada para Excel y consumidores internos; las consultas son específicas por reporte. */
export const getReport = async (name, query, role) => {
    switch (name) {
        case "clients":
            return getClientsReport(query, role);
        case "deposits":
            return getDepositsReport(query, role);
        case "manual_verifications":
            return getManualVerificationsReport(query, role);
        case "validations":
            return getValidationsReport(query, role);
        case "withdrawals":
            return getWithdrawalsReport(query, role);
        case "billing":
            return getBillingReport(query, role);
        case "accounts":
            return getAccountsReport(query, role);
        case "activity_by_client":
            return getActivityByClient(query, role);
        default:
            {
                const error = new Error("El reporte no existe.");
                error.status = 404;
                error.code = "REPORT_NOT_FOUND";
                throw error;
            }
    }
};

/**
 * Obtiene las filas permitidas para exportar el reporte.
 */
export const exportReport = async (name, query, role) => {
    if (name === "daily") {
        const rows = await getDailyReport(query);
        return rows.map(item => ({
            ...item,
            amounts: JSON.stringify(item.amounts)
        }));
    }
    const limit = 100;
    const rows = [];
    for (let page = 1; page <= 20; page++) {
        const result = await getReport(name, {
            ...query,
            page,
            limit
        }, role);
        for (const row of result.rows) {
            rows.push(row);
        }
        if (page * limit >= result.total) {
            break;
        }
    }
    if (rows.length >= 2000) {
        const next = await getReport(name, {
            ...query,
            page: 21,
            limit: 1
        }, role);
        if (next.total > 2000) {
            const exportLimitError = new Error("Reduce el período o los filtros: máximo 2000 registros por archivo.");
            exportLimitError.status = 422;
            exportLimitError.code = "EXPORT_LIMIT";
            throw exportLimitError;
        }
    }
    return rows;
};

export const getActivityByClient = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getActivityByClientForSource(query, role));

export const getClientsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getClientsReportForSource(query, role));

export const getDepositsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getDepositsReportForSource(query, role));

export const getManualVerificationsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getManualVerificationsReportForSource(query, role));

export const getValidationsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getValidationsReportForSource(query, role));

export const getWithdrawalsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getWithdrawalsReportForSource(query, role));

export const getBillingReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getBillingReportForSource(query, role));

export const getAccountsReport = (query = {}, role) => withClientReportSource(String(query.clientId || "").trim(), () => getAccountsReportForSource(query, role));
