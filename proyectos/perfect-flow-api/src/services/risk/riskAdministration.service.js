import { saveRiskAuthorizations } from "./riskAuthorization.service.js";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import ProcessEvent from "../../models/ProcessEvent.js";
import { recordMerchantAction } from "../merchantAction.service.js";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import MerchantRiskPolicy from "../../models/MerchantRiskPolicy.js";
import WithdrawalTransaction from "../../models/WithdrawalTransaction.js";
import WithdrawalSession from "../../models/WithdrawalSession.js";
import RiskAlert from "../../models/RiskAlert.js";
import { validateRiskPolicy, moneyToCents } from "./riskPolicy.js";
import { defaultWithdrawalIdentityPolicy, requireWithdrawalIdentityAvailability } from "./withdrawalIdentityPolicy.js";
import { getRiskPolicy, prepareRiskLock, acquireRiskLock } from "./withdrawalRisk.service.js";

/** Guarda la configuración con control de versión; Enterprise consulta la misma política que ejecuta la API. */
export const saveRiskPolicy = async (clientId, body, operator, actor = {}) => {
    const supplied = Object.assign({}, body.settings);
    const current = (await getRiskPolicy(clientId)).settings;
    if (supplied.currency === undefined) supplied.currency = current.currency;
    for (const field of ["pldEnabled", "pldWithdrawalNumber", "pldAccumulatedAmount", "pldPrivacyNoticeVersion", "identityMatchMode", ...Object.keys(defaultWithdrawalIdentityPolicy())]) {
        if (supplied[field] === undefined && current[field] !== undefined) supplied[field] = current[field];
    }
    const settings = validateRiskPolicy(supplied);
    await requireWithdrawalIdentityAvailability(clientId, settings);
    if (!Number.isInteger(body.version) || body.version < 0) {
        const error = new Error("Envía la versión de configuración consultada.");
        error.status = 400;
        error.code = "RISK_VERSION_REQUIRED";
        throw error;
    }
    try {
        return await mongoose.connection.transaction(async session => {
            const previous = await MerchantRiskPolicy.findOne({
                clientId
            }).session(session).lean();
            const saved = await MerchantRiskPolicy.findOneAndUpdate({
                clientId,
                version: body.version
            }, {
                $set: {
                    settings,
                    updatedBy: operator
                },
                $inc: {
                    version: 1
                },
                $setOnInsert: {
                    clientId
                }
            }, {
                upsert: body.version === 0,
                new: true,
                runValidators: true,
                setDefaultsOnInsert: false,
                session
            });
            if (!saved) {
                const error = new Error("La configuración cambió. Consulta la versión actual antes de guardar.");
                error.status = 409;
                error.code = "RISK_POLICY_CHANGED";
                throw error;
            }
            await recordMerchantAction({
                actionId: `risk-policy:${clientId}:${saved.version}`,
                clientId,
                action: "risk_policy_updated",
                operator,
                reason: "El cliente guardó su configuración de riesgo.",
                entityType: "risk_policy",
                entityId: clientId,
                before: previous ? {
                    version: previous.version,
                    settings: previous.settings
                } : null,
                after: {
                    version: saved.version,
                    operatorId: actor.userId || null, operatorRole: actor.role || null,
                    requestId: actor.requestId || null, occurredAt: new Date(), timezone: "America/Monterrey",
                    settings
                }
            }, session);
            return saved;
        });
    } catch (error) {
        if (error.code === 11000) {
            const riskPolicyChangedError = new Error("Otro administrador guardó una configuración. Actualiza la pantalla.");
            riskPolicyChangedError.status = 409;
            riskPolicyChangedError.code = "RISK_POLICY_CHANGED";
            throw riskPolicyChangedError;
        }
        throw error;
    }
};

/** Limita consultas a fechas del calendario operativo del comercio. */
export function dateFilter(query) {
    const range = {};
    for (const key of ["startDate", "endDate"]) {
        if (!query[key]) continue;
        const date = new Date(query[key] + "T00:00:00-06:00");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(query[key]) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== query[key]) {
            const error = new Error("Revisa las fechas.");
            error.status = 400;
            error.code = "INVALID_DATE";
            throw error;
        }
        if (key === "startDate") range.$gte = date;else range.$lt = new Date(date.getTime() + 86400000);
    }
    if (range.$gte >= range.$lt) {
        const error = new Error("La fecha final debe ser posterior al inicio.");
        error.status = 400;
        error.code = "INVALID_DATE";
        throw error;
    }
    return Object.keys(range).length ? range : null;
}

/** Devuelve alertas con su evidencia. El agregado global requiere autorización explícita de infraestructura. */
export const listRiskAlerts = async (clientId, query, {
    infrastructure = false
} = {}) => {
    if (!clientId && !infrastructure) {
        const error = new Error("La consulta requiere un comercio autenticado.");
        error.status = 403;
        error.code = "CLIENT_SCOPE_FORBIDDEN";
        throw error;
    }
    const page = Number(query.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
        const error = new Error("Página inválida.");
        error.status = 400;
        error.code = "INVALID_PAGE";
        throw error;
    }
    const filter = {};
    if (clientId) filter.clientId = clientId;
    if (query.state) {
        if (!["open", "acknowledged", "resolved"].includes(query.state)) {
            const error = new Error("Estado de alerta inválido.");
            error.status = 400;
            error.code = "INVALID_ALERT_STATE";
            throw error;
        }
        filter.state = query.state;
    }
    if (query.websiteUsernameId) filter.websiteUsernameId = String(query.websiteUsernameId).trim();
    const range = dateFilter(query);
    if (range) filter.createdAt = range;
    if (query.type) filter.operationType = String(query.type);
    if (query.level) filter["evaluation.action"] = String(query.level);
    if (query.alertId) {
        if (!mongoose.isValidObjectId(query.alertId)) {
            const error = new Error("Identificador de alerta inválido.");
            error.status = 400;
            error.code = "INVALID_ALERT_ID";
            throw error;
        }
        filter._id = query.alertId;
    }
    const unread = {};
    if (clientId) unread.clientId = clientId;
    if (query.readerId) unread["reads.userId"] = {
        $ne: String(query.readerId)
    };else unread.state = "open";
    if (query.state === "open" && query.readerId) {
        delete filter.state;
        filter["reads.userId"] = unread["reads.userId"];
    }
    if (query.state === "acknowledged" && query.readerId) {
        delete filter.state;
        filter["reads.userId"] = String(query.readerId);
    }
    const rows = await RiskAlert.find(filter).sort({
        createdAt: -1,
        _id: -1
    }).skip((page - 1) * 20).limit(20).lean();
    // Una consulta por página. La alerta debe corresponder al mismo usuario y retiro del comercio.
    const withdrawalAlerts = rows.filter(row => (!row.operationType || row.operationType === "withdrawal") && row.sessionId);
    const transactions = withdrawalAlerts.length ? await WithdrawalTransaction.find({
        $or: withdrawalAlerts.map(row => ({
            clientId: row.clientId,
            sessionId: row.sessionId
        }))
    }).select("clientId websiteUsernameId sessionId status expiresAt review risk.fingerprint").lean() : [];
    const bySession = new Map(transactions.map(row => [JSON.stringify([row.clientId, row.sessionId]), row]));
    for (const row of rows) {
        const levels = {
            allow: "Informativo",
            notify: "Aviso",
            review: "Revisión requerida",
            reject: "Restrictivo"
        };
        row.riskLevel = levels[row.evaluation?.action] || "Sin nivel";
        row.readByMe = query.readerId ? Boolean(row.reads?.some(read => read.userId === query.readerId)) : row.state !== "open";
        if (["deposit", "identity", "registration"].includes(row.operationType)) {
            row.withdrawalStatus = null;
            row.sessionExpiresAt = null;
            row.currentEvaluation = true;
            continue;
        }
        const related = bySession.get(JSON.stringify([row.clientId, row.sessionId]));
        const transaction = related?.websiteUsernameId === row.websiteUsernameId ? related : null;
        row.withdrawalStatus = transaction?.status || "unknown";
        row.sessionExpiresAt = transaction?.expiresAt || null;
        row.review = transaction?.review || null;
        row.currentEvaluation = Boolean(transaction && row.fingerprint && transaction.risk?.fingerprint === row.fingerprint);
    }
    return {
        rows,
        page,
        limit: 20,
        total: await RiskAlert.countDocuments(filter),
        open: await RiskAlert.countDocuments(unread)
    };
};

/** Consulta el historial permanente: incluye retiros sin alerta y sesiones que ya vencieron. */
export const listRiskWithdrawals = async (clientId, query) => {
    const page = Number(query.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
        const error = new Error("Página inválida.");
        error.status = 400;
        error.code = "INVALID_PAGE";
        throw error;
    }
    const filter = {
        clientId
    };
    if (query.websiteUsernameId !== undefined) {
        if (typeof query.websiteUsernameId !== "string" || !query.websiteUsernameId.trim()) {
            const error = new Error("Usuario inválido.");
            error.status = 400;
            error.code = "INVALID_USER";
            throw error;
        }
        filter.websiteUsernameId = query.websiteUsernameId.trim();
    }
    const range = dateFilter(query);
    if (range) filter.createdAt = range;
    if (query.status) filter.status = String(query.status);
    if (query.method) filter.paymentMethod = String(query.method);
    if (query.sessionId) filter.sessionId = String(query.sessionId);
    const rows = await WithdrawalTransaction.find(filter).select("clientId websiteUsernameId sessionId customerName amountCents currency status expiresAt risk payment review createdAt approvedAt paymentMethod clabe riskHistory").sort({
        createdAt: -1,
        _id: -1
    }).skip((page - 1) * 20).limit(20).lean();
    // Una consulta por página; cada alerta pertenece a un retiro del comercio autenticado.
    const alerts = rows.length ? await RiskAlert.find({
        clientId,
        sessionId: {
            $in: rows.map(row => row.sessionId)
        },
        operationType: {
            $ne: "deposit"
        }
    }).select("_id sessionId websiteUsernameId state createdAt evaluation.action evaluation.rules.label evaluation.rules.state evaluation.rules.explanation").sort({
        createdAt: -1
    }).lean() : [];
    for (const row of rows) {
        row.alerts = alerts.filter(alert => alert.sessionId === row.sessionId && alert.websiteUsernameId === row.websiteUsernameId);
        row.accountLast4 = row.clabe ? row.clabe.slice(-4) : null;
        delete row.clabe;
        if (!query.sessionId) {
            delete row.riskHistory;
            continue;
        }
        row.events = await ProcessEvent.find({
            clientId,
            websiteUsernameId: row.websiteUsernameId,
            sessionId: row.sessionId
        }).select("occurredAt process code phase message status").sort({
            occurredAt: 1,
            _id: 1
        }).lean();
    }
    // Calcular el periodo completo; un pago deja el grupo pendiente y aparece solo entre pagados.
    const grouped = await WithdrawalTransaction.aggregate([{
        $match: filter
    }, {
        $group: {
            _id: {
                unit: "$currency",
                status: "$status"
            },
            total: {
                $sum: "$amountCents"
            },
            count: {
                $sum: 1
            },
            missing: {
                $sum: {
                    $cond: [{
                        $eq: [{
                            $ifNull: ["$amountCents", null]
                        }, null]
                    }, 1, 0]
                }
            }
        }
    }]);
    const balances = {
        requested: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        paid: 0
    };
    const units = new Set();
    let missingAmounts = 0;
    for (const group of grouped) {
        if (!group._id.unit) {
            missingAmounts += group.count;
            continue;
        }
        missingAmounts += group.missing;
        units.add(group._id.unit);
        balances.requested += group.total;
        if (["pending", "review"].includes(group._id.status)) balances.pending += group.total;
        if (["approved", "paid"].includes(group._id.status)) balances.approved += group.total;
        if (group._id.status === "rejected") balances.rejected += group.total;
        if (group._id.status === "paid") balances.paid += group.total;
    }
    return {
        rows,
        totals: units.size <= 1 ? balances : null,
        missingAmounts,
        page,
        limit: 20,
        total: await WithdrawalTransaction.countDocuments(filter)
    };
};

/** Registra lectura de una alerta. Leerla nunca equivale a aprobar una sesión. */
export const acknowledgeRiskAlert = async (clientId, alertId, operator, userId = operator) => {
    if (!mongoose.isValidObjectId(alertId)) {
        const error = new Error("Identificador de alerta inválido.");
        error.status = 400;
        error.code = "INVALID_ALERT_ID";
        throw error;
    }
    return mongoose.connection.transaction(async session => {
        const alert = await RiskAlert.findOne({
            _id: alertId,
            clientId
        }).session(session);
        if (!alert) {
            const error = new Error("La alerta no pertenece a este comercio.");
            error.status = 404;
            error.code = "RISK_ALERT_NOT_FOUND";
            throw error;
        }
        if (alert.reads.some(read => read.userId === userId)) return alert;
        const before = alert.state;
        const readAt = new Date();
        alert.reads.push({
            userId,
            username: operator,
            readAt
        });
        if (before === "open") alert.state = "acknowledged";
        await alert.save({
            session
        });
        await recordMerchantAction({
            actionId: "alert-read:" + alertId + ":" + userId,
            clientId,
            websiteUsernameId: alert.websiteUsernameId,
            action: "risk_alert_read",
            operator,
            reason: "Lectura de la notificación",
            entityType: "risk_alert",
            entityId: String(alert._id),
            sessionId: alert.sessionId,
            before: {
                state: before
            },
            after: {
                state: alert.state,
                userId,
                username: operator,
                readAt
            }
        }, session);
        return alert;
    });
};

/** Cierra un aviso informativo con motivo, sin alterar la autorización bancaria ni el retiro. */
export async function attendRiskAlert(clientId, alertId, username, userId, reason) {
    if (!mongoose.isValidObjectId(alertId)) {
        const error = new Error("Aviso inválido.");
        error.status = 400;
        error.code = "INVALID_ALERT_ID";
        throw error;
    }
    if (typeof reason !== "string" || reason.trim().length < 10 || reason.length > 500) {
        const error = new Error("Explica la atención en 10 a 500 caracteres.");
        error.status = 400;
        error.code = "REASON_REQUIRED";
        throw error;
    }
    return mongoose.connection.transaction(async session => {
        const alert = await RiskAlert.findOne({
            _id: alertId,
            clientId
        }).session(session);
        if (!alert) {
            const error = new Error("No se encontró la alerta.");
            error.status = 404;
            error.code = "RISK_ALERT_NOT_FOUND";
            throw error;
        }
        if (alert.state === "resolved") return alert;
        const pending = (!alert.operationType || alert.operationType === "withdrawal") && alert.sessionId && (await WithdrawalTransaction.exists({
            clientId,
            sessionId: alert.sessionId,
            status: "review",
            "risk.fingerprint": alert.fingerprint,
            expiresAt: {
                $gt: new Date()
            }
        }).session(session));
        if (pending) {
            const error = new Error("Resuelve primero la revisión vigente de la sesión.");
            error.status = 409;
            error.code = "REVIEW_REQUIRED";
            throw error;
        }
        const before = alert.state;
        alert.state = "resolved";
        alert.resolution = reason.trim();
        alert.resolvedBy = username;
        alert.resolvedAt = new Date();
        await alert.save({
            session
        });
        await recordMerchantAction({
            actionId: "alert-attended:" + alert.id,
            clientId,
            websiteUsernameId: alert.websiteUsernameId,
            sessionId: alert.sessionId,
            action: "risk_alert_attended",
            operator: username,
            reason: alert.resolution,
            entityType: "risk_alert",
            entityId: alert.id,
            before: {
                state: before
            },
            after: {
                state: "resolved",
                userId,
                resolvedAt: alert.resolvedAt
            }
        }, session);
        return alert;
    });
}

/**
 * Resuelve exclusivamente una revisión de riesgo vigente. Aprobarla permite continuar la selección de cuenta;
 * nunca omite KYC, titularidad ni confirma un pago. La decisión y la sesión se confirman juntas.
  */
export const decideWithdrawalRisk = async (clientId, sessionId, body, operator, actor = {}) => {
    if (!["approved", "rejected"].includes(body.decision) || typeof body.reason !== "string" || body.reason.trim().length < 10 || body.reason.length > 500 || typeof body.fingerprint !== "string") {
        const error = new Error("Indica decisión, huella de evaluación y motivo de 10 a 500 caracteres.");
        error.status = 400;
        error.code = "INVALID_RISK_DECISION";
        throw error;
    }
    const initial = await WithdrawalTransaction.findOne({
        clientId,
        sessionId
    }).lean();
    if (!initial) {
        const error = new Error("Retiro no encontrado.");
        error.status = 404;
        error.code = "WITHDRAWAL_NOT_FOUND";
        throw error;
    }
    await prepareRiskLock(clientId, initial.websiteUsernameId);
    return mongoose.connection.transaction(async mongoSession => {
        await acquireRiskLock(clientId, initial.websiteUsernameId, mongoSession);
        const transaction = await WithdrawalTransaction.findOne({
            clientId,
            sessionId
        }).session(mongoSession);
        if (transaction.risk.fingerprint !== body.fingerprint) {
            const error = new Error("La evaluación cambió. Revisa la nueva explicación.");
            error.status = 409;
            error.code = "RISK_EVALUATION_CHANGED";
            throw error;
        }
        const currentPolicy = await getRiskPolicy(clientId, mongoSession);
        if (transaction.risk.policyVersion !== currentPolicy.version) {
            const error = new Error("La política cambió desde esta evaluación. Actualiza la evaluación del retiro antes de decidir.");
            error.status = 409; error.code = "RISK_POLICY_CHANGED"; throw error;
        }
        if (transaction.review?.fingerprint === body.fingerprint && transaction.review.decision === body.decision && transaction.review.reason === body.reason.trim()) return transaction;
        if (transaction.status !== "review" || transaction.risk.action !== "review") {
            const error = new Error("La sesión no está en revisión vigente; no se puede anular un rechazo automático desde esta acción.");
            error.status = 409;
            error.code = "RISK_REVIEW_NOT_AVAILABLE";
            throw error;
        }
        await WithdrawalSession.updateOne({
            clientId,
            sessionId,
            status: "review"
        }, {
            $set: {
                status: body.decision === "approved" ? "pending" : "rejected"
            }
        }, {
            session: mongoSession
        });
        const previousStatus = transaction.status;
        transaction.status = body.decision === "approved" ? "pending" : "rejected";
        transaction.review = {
            decision: body.decision,
            fingerprint: body.fingerprint,
            operator,
            userId: actor.userId || null,
            role: actor.role || null,
            reason: body.reason.trim(),
            decidedAt: new Date()
        };
        await transaction.save({
            session: mongoSession
        });
        if (body.decision === "approved") await saveRiskAuthorizations(transaction, actor, mongoSession);
        await WithdrawalProfile.updateOne({ clientId, websiteUsernameId: transaction.websiteUsernameId }, { $set: { riskNextCheck: new Date(0), riskTrigger: "risk_review_decided", riskTriggerId: sessionId } }, { session: mongoSession });
        await recordMerchantAction({
            actionId: `risk-review:${sessionId}:${body.fingerprint}:${body.decision}`,
            clientId,
            websiteUsernameId: transaction.websiteUsernameId,
            sessionId,
            action: "risk_review_decided",
            operator,
            reason: body.reason.trim(),
            entityType: "withdrawal",
            entityId: sessionId,
            before: {
                status: previousStatus,
                fingerprint: body.fingerprint
            },
            after: {
                status: transaction.status,
                decision: body.decision,
                userId: actor.userId || null, role: actor.role || null, occurredAt: transaction.review.decidedAt,
                timezone: "America/Monterrey"
            }
        }, mongoSession);
        await RiskAlert.updateMany({
            clientId,
            sessionId,
            fingerprint: body.fingerprint
        }, {
            $set: {
                state: "resolved",
                resolution: body.reason.trim(),
                resolvedBy: operator,
                resolvedAt: new Date()
            }
        }, {
            session: mongoSession
        });
        return transaction;
    });
};

/**
 * Registra la confirmación financiera enviada por el backend autenticado del comercio.
 * La referencia única y la huella impiden duplicados o cambios de monto en el mismo retiro.
 * Un pago se admite después de autorizar la cuenta; una devolución solo después de registrar ese pago.
  */
export const notifyWithdrawalPayment = async (clientId, sessionId, body) => {
    if (!["paid", "failed", "canceled", "returned"].includes(body.status) || typeof body.reference !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(body.reference)) {
        const error = new Error("Indica status y una referencia de pago válida.");
        error.status = 400;
        error.code = "INVALID_WITHDRAWAL_PAYMENT";
        throw error;
    }
    const occurredAt = new Date(body.occurredAt);
    if (typeof body.occurredAt !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(body.occurredAt) || !Number.isFinite(occurredAt.getTime()) || occurredAt.getTime() > Date.now() + 60000) {
        const error = new Error("occurredAt debe ser una fecha ISO con zona horaria, sin adelantar el pago.");
        error.status = 400;
        error.code = "INVALID_PAYMENT_DATE";
        throw error;
    }
    if (typeof body.websiteUsernameId !== "string" || !body.websiteUsernameId.trim() || body.websiteUsernameId.length > 128) {
        const error = new Error("Indica el usuario al que pertenece el retiro.");
        error.status = 400;
        error.code = "WEBSITE_USERNAME_ID_REQUIRED";
        throw error;
    }
    const initial = await WithdrawalTransaction.findOne({
        clientId,
        sessionId,
        websiteUsernameId: body.websiteUsernameId
    }).lean();
    if (!initial) {
        const error = new Error("El retiro no pertenece al comercio y usuario indicados.");
        error.status = 404;
        error.code = "WITHDRAWAL_NOT_FOUND";
        throw error;
    }
    if (body.withdrawalAmount !== undefined && moneyToCents(body.withdrawalAmount) !== initial.amountCents || body.currency !== undefined && body.currency !== initial.currency) {
        const error = new Error("La notificación no puede cambiar el monto o la moneda de la solicitud.");
        error.status = 409;
        error.code = "WITHDRAWAL_AMOUNT_CONFLICT";
        throw error;
    }
    if (occurredAt < new Date(initial.createdAt)) {
        const error = new Error("El evento no puede ocurrir antes de crear el retiro.");
        error.status = 400;
        error.code = "INVALID_PAYMENT_DATE";
        throw error;
    }
    const eventHash = createHash("sha256").update(JSON.stringify([body.status, body.reference, occurredAt.toISOString()])).digest("hex");
    await prepareRiskLock(clientId, initial.websiteUsernameId);
    return mongoose.connection.transaction(async mongoSession => {
        await acquireRiskLock(clientId, initial.websiteUsernameId, mongoSession);
        const transaction = await WithdrawalTransaction.findOne({
            clientId,
            sessionId
        }).session(mongoSession);
        if (transaction.payment?.events?.some(event => event.eventHash === eventHash)) return {
            transaction,
            reused: true
        };
        const allowed = body.status === "paid" ? transaction.status === "approved" : body.status === "returned" ? transaction.status === "paid" : ["pending", "review", "approved"].includes(transaction.status);
        if (!allowed) {
            const error = new Error("El estado financiero actual no permite esa transición.");
            error.status = 409;
            error.code = "INVALID_PAYMENT_TRANSITION";
            throw error;
        }
        if (transaction.payment?.occurredAt && occurredAt < transaction.payment.occurredAt) {
            const error = new Error("El evento es anterior al último resultado financiero.");
            error.status = 409;
            error.code = "PAYMENT_EVENT_OUT_OF_ORDER";
            throw error;
        }
        transaction.status = body.status;
        transaction.payment.reference = transaction.payment.reference || body.reference;
        transaction.payment.occurredAt = occurredAt;
        transaction.payment.notifiedAt = new Date();
        transaction.payment.events.push({
            status: body.status,
            reference: body.reference,
            occurredAt,
            notifiedAt: new Date(),
            eventHash
        });
        await transaction.save({
            session: mongoSession
        });
        // Un resultado financiero terminal impide reutilizar la sesión pública para otra selección.
        await WithdrawalSession.updateOne({
            clientId,
            sessionId
        }, {
            $set: {
                status: body.status === "paid" ? "completed" : body.status
            }
        }, {
            session: mongoSession
        });
        return {
            transaction,
            reused: false
        };
    });
};

/** Consulta la política y el resumen de sus notificaciones para una empresa en Enterprise. */
export const getMerchantRiskOverview = async clientId => {
    return {
        policy: await getRiskPolicy(clientId),
        alerts: await listRiskAlerts(clientId, {
            page: 1
        })
    };
};
