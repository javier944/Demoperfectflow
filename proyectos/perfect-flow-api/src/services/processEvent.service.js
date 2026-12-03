import { NON_BILLABLE_BANK_ERRORS } from "../config/bankValidationDeadline.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { randomUUID } from "node:crypto";
import ProcessEvent from "../models/ProcessEvent.js";
/** Registra campos permitidos. Nunca acepta ni serializa un objeto de solicitud completo. */
export const recordProcessEvent = async data => {
    const event = {
        eventId: data.eventId || randomUUID(),
        occurredAt: new Date(),
        clientId: data.clientId || null,
        websiteUsernameId: data.websiteUsernameId || null,
        requestId: data.requestId || null,
        operationId: data.operationId || null,
        sessionId: data.sessionId || null,
        process: data.process || "api",
        phase: data.phase || "response",
        status: data.status || "completed",
        code: data.code || "OK",
        message: String(data.message || "Operación procesada.").slice(0, 1000),
        provider: data.provider || null,
        httpStatus: data.httpStatus || null,
        severity: data.severity === "error" ? "error" : "info",
        durationMs: data.durationMs || null
    };
    if (!event.websiteUsernameId && event.clientId && event.sessionId && event.severity !== "error") {
        const movement = await WithdrawalTransaction.findOne({
            clientId: event.clientId,
            sessionId: event.sessionId
        }).select("websiteUsernameId").lean();
        if (movement) event.websiteUsernameId = movement.websiteUsernameId;
    }
    await ProcessEvent.updateOne({
        eventId: event.eventId
    }, {
        $setOnInsert: event
    }, {
        upsert: true
    });
    // La apertura y el cierre son eventos de interfaz. El retiro actualiza el perfil al confirmarse en su transacción.
    const portalEvent = /(?:\/withdrawals\/session|\/accounts\/verification-session|\/close|\/select-account)$/.test(event.process);
    if (!portalEvent && event.clientId && event.websiteUsernameId && event.severity !== "error" && !event.process.startsWith("GET ")) {
        await WithdrawalProfile.updateOne({
            clientId: event.clientId,
            websiteUsernameId: event.websiteUsernameId
        }, {
            $set: {
                riskNextCheck: new Date(0),
                riskTrigger: event.process,
                riskTriggerId: event.eventId
            }
        });
    }
    return event;
};

/** Normaliza filtros de texto sin introducir expresiones regulares sobre datos del cliente. */
const textFilter = (value) => typeof value === "string" ? value.trim().slice(0, 150) : "";

/** Los filtros no alteran los identificadores ni los documentos de MongoDB. */
export const buildProcessEventFilter = (clientId, query = {}, errorsOnly = false) => {
    const filter = {};
    if (textFilter(clientId)) filter.clientId = textFilter(clientId);
    if (errorsOnly) filter.severity = "error";
    for (const field of ["websiteUsernameId", "requestId", "operationId", "sessionId", "code", "provider", "process"]) {
        if (textFilter(query[field])) filter[field] = textFilter(query[field]);
    }
    if (errorsOnly) {
        if (textFilter(query.status)) filter.status = textFilter(query.status);
        if (query.provider === "__none__") filter.provider = null;
        if (textFilter(query.httpStatus)) {
            const httpStatus = Number(query.httpStatus);
            if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599) {
                const error = new Error("El código HTTP no es válido.");
                error.status = 400;
                error.code = "INVALID_HTTP_STATUS";
                throw error;
            }
            filter.httpStatus = httpStatus;
        }
        if (textFilter(query.reference)) {
            const reference = textFilter(query.reference);
            filter.$or = [{ requestId: reference }, { operationId: reference }, { sessionId: reference }];
        }
    }
    if (query.startDate || query.endDate) {
        filter.occurredAt = {};
        for (const field of ["startDate", "endDate"]) {
            if (!query[field]) continue;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(query[field])) {
                const error = new Error("Selecciona una fecha válida.");
                error.status = 400;
                error.code = "INVALID_DATE";
                throw error;
            }
            const date = new Date(query[field] + "T00:00:00Z");
            if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== query[field]) {
                const error = new Error("Selecciona una fecha válida.");
                error.status = 400;
                error.code = "INVALID_DATE";
                throw error;
            }
            const localStart = new Date(query[field] + "T00:00:00-06:00");
            filter.occurredAt[field === "startDate" ? "$gte" : "$lt"] =
                field === "startDate" ? localStart : new Date(localStart.getTime() + 86400_000);
        }
    }
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
        const error = new Error("La fecha inicial no puede ser posterior a la final.");
        error.status = 400;
        error.code = "INVALID_DATE";
        throw error;
    }
    return filter;
};

/** Deduplica reconsultas técnicas de una misma operación para los conteos de incidentes. */
const uniqueIncidentStages = [
    { $addFields: { uniqueIncident: { $cond: [
        { $and: [
            { $in: ["$phase", ["provider_query", "incident"]] },
            { $ne: ["$operationId", null] }, { $ne: ["$operationId", ""] }
        ] },
        { $concat: [{ $ifNull: ["$code", "UNKNOWN"] }, ":", { $toString: "$operationId" }] },
        { $toString: "$eventId" }
    ] } } },
    { $sort: { occurredAt: 1 } },
    { $group: { _id: "$uniqueIncident", item: { $first: "$$ROOT" } } },
    { $replaceRoot: { newRoot: "$item" } },
];

/** Prepara las series sobre todos los documentos filtrados, no solo los de la página. */
const getErrorAnalytics = async filter => {
    const groupBy = (field, limit = 30) => [
        { $group: { _id: `$${field}`, count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: limit },
    ];
    const [result = {}] = await ProcessEvent.aggregate([
        { $match: filter },
        // Los eventos repetidos permanecen en la tabla, pero no inflan la gráfica.
        ...uniqueIncidentStages,
        { $facet: {
            incidentTotal: [{ $count: "total" }],
            byDay: [
                { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$occurredAt", timezone: "America/Monterrey" } }, count: { $sum: 1 } } },
                { $sort: { _id: -1 } },
                { $limit: 31 },
            ],
            byCode: groupBy("code", 30),
            byProvider: groupBy("provider", 20),
            byClient: groupBy("clientId", 20),
            byProcess: groupBy("process", 20),
            byStatus: groupBy("status", 20),
            recurrent: [
                { $group: { _id: "$code", count: { $sum: 1 } } },
                { $match: { count: { $gte: 3 } } },
                { $count: "total" },
            ],
            affectedClients: [
                { $match: { clientId: { $nin: [null, ""] } } },
                { $group: { _id: "$clientId" } },
                { $count: "total" },
            ],
            responseTime: [
                { $match: { durationMs: { $ne: null } } },
                { $group: { _id: null, averageMs: { $avg: "$durationMs" }, maximumMs: { $max: "$durationMs" } } },
            ],
        } },
    ]);
    return {
        incidentTotal: result.incidentTotal?.[0]?.total || 0,
        byDay: (result.byDay || []).reverse(),
        byCode: result.byCode || [],
        byProvider: result.byProvider || [],
        byClient: result.byClient || [],
        byProcess: result.byProcess || [],
        byStatus: result.byStatus || [],
        recurrentCodes: result.recurrent?.[0]?.total || 0,
        affectedClients: result.affectedClients?.[0]?.total || 0,
        averageDurationMs: result.responseTime?.[0]?.averageMs ?? null,
        maximumDurationMs: result.responseTime?.[0]?.maximumMs ?? null,
        daySeriesLimit: 31,
    };
};

/** Los selectores provienen de valores existentes, acotados al período, y no de códigos inventados. */
const getErrorFilterOptions = async period => {
    const optionsGroup = field => [
        { $match: { [field]: { $nin: [null, ""] } } },
        { $group: { _id: `$${field}` } },
        { $sort: { _id: 1 } },
        { $limit: 200 },
    ];
    const [result = {}] = await ProcessEvent.aggregate([
        { $match: period },
        { $facet: {
            clients: optionsGroup("clientId"),
            codes: optionsGroup("code"),
            providers: optionsGroup("provider"),
            statuses: optionsGroup("status"),
            processes: optionsGroup("process"),
            httpStatuses: optionsGroup("httpStatus"),
        } },
    ]);
    const values = field => (result[field] || []).map(entry => String(entry._id));
    return {
        clients: values("clients"),
        codes: values("codes"),
        providers: values("providers"),
        statuses: values("statuses"),
        processes: values("processes"),
        httpStatuses: values("httpStatuses"),
    };
};

/** Filtros acotados: el reporte utiliza los eventos centrales reales y respeta el comercio. */
export const readProcessEvents = async (clientId, query = {}, errorsOnly = false) => {
    const filter = buildProcessEventFilter(clientId, query, errorsOnly);
    // Recurrente significa al menos tres eventos del mismo código en el período y demás filtros.
    if (errorsOnly && query.recurrentOnly === "true") {
        const codes = await ProcessEvent.aggregate([
            { $match: filter },
            ...uniqueIncidentStages,
            { $group: { _id: "$code", count: { $sum: 1 } } },
            { $match: { count: { $gte: 3 } } },
        ]);
        const recurrentCodes = codes.map(item => item._id);
        filter.code = { $in: recurrentCodes };
    }
    const page = Math.max(1, Math.min(1000, Number.parseInt(query.page || "1", 10) || 1));
    const pageSize = errorsOnly ? 30 : 50;
    const rows = await ProcessEvent.find(filter).sort({ occurredAt: -1, _id: -1 })
        .skip((page - 1) * pageSize).limit(pageSize).lean();
    const total = await ProcessEvent.countDocuments(filter);
    let counts = [];
    const response = { rows, total, page, pageSize, counts, updatedAt: new Date(), refreshSeconds: 3 };
    if (errorsOnly && query.analytics === "1") {
        const analytics = await getErrorAnalytics(filter);
        response.analytics = analytics;
        response.counts = analytics.byCode.slice(0, 15);
        const period = { severity: "error" };
        if (filter.occurredAt) period.occurredAt = filter.occurredAt;
        response.filterOptions = await getErrorFilterOptions(period);
    } else {
        counts = await ProcessEvent.aggregate([
            { $match: filter },
            { $group: { _id: "$code", count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 15 },
        ]);
        response.counts = counts;
    }
    return response;
};

/** Bandeja de incidentes técnicos del comercio. No se mezclan con decisiones de riesgo. */
export const readBankIncidents = async (clientId, query = {}) => {
    const page = Math.max(1, Math.min(1000, Number.parseInt(query.page || "1", 10) || 1));
    const filter = {
        clientId, phase: "incident", severity: "error",
        code: { $in: NON_BILLABLE_BANK_ERRORS }
    };
    if (query.state === "unread") filter.acknowledgedAt = null;
    if (query.state === "pending") filter.attendedAt = null;
    if (query.state === "attended") filter.attendedAt = { $ne: null };
    return {
        rows: await ProcessEvent.find(filter).sort({ occurredAt: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
        total: await ProcessEvent.countDocuments(filter), page, pageSize: 20
    };
};

/** Marcar como leída/atendida solo modifica ProcessEvent, nunca AccountVerification. */
export const attendBankIncident = async (clientId, eventId, action, operatorId) => {
    if (!/^[a-zA-Z0-9:_-]{8,160}$/.test(eventId) || !["acknowledge", "attend"].includes(action) ||
        !/^[a-zA-Z0-9@._:-]{1,120}$/.test(operatorId)) {
        const error = new Error("Identificador, acción u operador no válido.");
        error.status = 400; error.code = "INVALID_INCIDENT_ACTION";
        throw error;
    }
    const field = action === "attend" ? "attendedAt" : "acknowledgedAt";
    const operatorField = action === "attend" ? "attendedBy" : "acknowledgedBy";
    const changes = { [field]: new Date(), [operatorField]: operatorId };
    if (action === "attend") { changes.acknowledgedAt = new Date(); changes.acknowledgedBy = operatorId; }
    const event = await ProcessEvent.findOneAndUpdate({
        eventId, clientId, phase: "incident",
        code: { $in: NON_BILLABLE_BANK_ERRORS },
        [field]: null
    }, { $set: changes }, { new: true });
    if (event) return event;
    const existing = await ProcessEvent.findOne({ eventId, clientId,
        code: { $in: NON_BILLABLE_BANK_ERRORS } });
    if (existing) return existing; // Idempotencia: una lectura repetida no altera el actor original.
    const error = new Error("No se encontró el incidente de este comercio.");
    error.status = 404; error.code = "BANK_INCIDENT_NOT_FOUND";
    throw error;
};
