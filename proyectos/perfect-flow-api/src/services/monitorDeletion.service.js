import { randomUUID } from "node:crypto";
import ProcessEvent from "../models/ProcessEvent.js";
import MonitorDeletion from "../models/MonitorDeletion.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { recordMerchantAction } from "./merchantAction.service.js";

/** Valida el alcance. Ni el operador ni el comercio se toman del navegador público. */
export const validateMonitorDeletion = (clientId, input, actor) => {
    if (!clientId || !actor?.id || !actor.username || !["admin", "superadmin"].includes(actor.role)) {
        const error = new Error("Un administrador del Backoffice debe confirmar el borrado.");
        error.status = 403; error.code = "MONITOR_DELETE_FORBIDDEN"; throw error;
    }
    if (typeof input.websiteUsernameId !== "string" || !/^[A-Za-z0-9._:@-]{1,120}$/.test(input.websiteUsernameId)) {
        const error = new Error("Indica un cliente válido."); error.status = 400; error.code = "INVALID_CUSTOMER"; throw error;
    }
    const dates = [input.startDate, input.endDate].map(value => {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
        const date = new Date(value + "T00:00:00Z");
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
    });
    if (!dates[0] || !dates[1] || dates[1] < dates[0] || (dates[1] - dates[0]) / 86400000 > 30) {
        const error = new Error("Selecciona un período válido de hasta 31 días."); error.status = 400; error.code = "INVALID_PERIOD"; throw error;
    }
    if (typeof input.reason !== "string" || input.reason.trim().length < 8 || input.reason.trim().length > 500) {
        const error = new Error("Describe el motivo del borrado, entre 8 y 500 caracteres."); error.status = 400; error.code = "REASON_REQUIRED"; throw error;
    }
    return { clientId, websiteUsernameId: input.websiteUsernameId, occurredAt: {
        $gte: new Date(input.startDate + "T00:00:00-06:00"),
        $lt: new Date(new Date(input.endDate + "T00:00:00-06:00").getTime() + 86400000)
    } };
};

/** Una vista previa congela los IDs; los eventos nuevos jamás entran en ese borrado. */
export const prepareMonitorDeletion = async (clientId, input, actor, requestId) => {
    const filter = validateMonitorDeletion(clientId, input, actor);
    const protectedFilter = { $or: [{ severity: "error" }, { httpStatus: { $gte: 400 } }, { status: { $in: ["error", "failed", "failure", "timeout", "uncertain"] } }] };
    const allowed = { ...filter, $nor: protectedFilter.$or };
    const rows = await ProcessEvent.find(allowed).select("_id").sort({ occurredAt: 1, _id: 1 }).limit(2001).lean();
    if (rows.length > 2000) {
        const error = new Error("Hay más de 2,000 eventos. Reduce el período para borrar un conjunto verificable.");
        error.status = 400; error.code = "MONITOR_DELETE_TOO_LARGE"; throw error;
    }
    const protectedErrors = await ProcessEvent.countDocuments({ ...filter, ...protectedFilter });
    const plan = await MonitorDeletion.create({
        id: randomUUID(), clientId, websiteUsernameId: input.websiteUsernameId,
        operatorId: String(actor.id), operator: actor.username, operatorRole: actor.role,
        startDate: input.startDate, endDate: input.endDate, reason: input.reason.trim(),
        eventIds: rows.map(row => row._id), protectedErrors,
        expiresAt: new Date(Date.now() + 10 * 60000), requestId
    });
    return { planId: plan.id, eligibleCount: rows.length, protectedErrors, expiresAt: plan.expiresAt,
        websiteUsernameId: plan.websiteUsernameId, startDate: plan.startDate, endDate: plan.endDate,
        message: "Solo se borrarán eventos informativos. Los errores, movimientos, autorizaciones y verificaciones se conservan." };
};

/** Consume el plan y borra exclusivamente eventos informativos, junto con su auditoría. */
export const executeMonitorDeletion = async (clientId, input, actor, requestId) => {
    if (!actor?.id || !["admin", "superadmin"].includes(actor.role) || input.confirm !== true || typeof input.planId !== "string") {
        const error = new Error("Confirma el borrado con una sesión administrativa válida."); error.status = 403; error.code = "MONITOR_DELETE_FORBIDDEN"; throw error;
    }
    return inTransaction(async session => {
        const plan = await MonitorDeletion.findOne({ id: input.planId, clientId, operatorId: String(actor.id) }).session(session);
        if (!plan) { const error = new Error("La vista previa no existe para este administrador."); error.status = 404; error.code = "MONITOR_DELETE_NOT_FOUND"; throw error; }
        if (plan.completedAt) return { deletedCount: plan.deletedCount, alreadyCompleted: true, eventIds: plan.eventIds.map(String), protectedErrors: plan.protectedErrors, planId: plan.id };
        if (plan.expiresAt <= new Date()) { const error = new Error("La vista previa venció. Consulta otra antes de borrar."); error.status = 409; error.code = "MONITOR_DELETE_EXPIRED"; throw error; }
        const deleted = await ProcessEvent.deleteMany({
            _id: { $in: plan.eventIds }, clientId, websiteUsernameId: plan.websiteUsernameId,
            $nor: [{ severity: "error" }, { httpStatus: { $gte: 400 } }, { status: { $in: ["error", "failed", "failure", "timeout", "uncertain"] } }]
        }, { session });
        plan.completedAt = new Date(); plan.deletedCount = deleted.deletedCount;
        await plan.save({ session });
        await recordMerchantAction({
            actionId: "monitor-delete:" + plan.id, clientId, websiteUsernameId: plan.websiteUsernameId,
            action: "monitor_events_deleted", operator: actor.username, reason: plan.reason,
            entityType: "process_events", entityId: plan.id,
            before: { eligibleCount: plan.eventIds.length, startDate: plan.startDate, endDate: plan.endDate },
            after: { deletedCount: plan.deletedCount, protectedErrors: plan.protectedErrors,
                userId: String(actor.id), role: actor.role, occurredAt: plan.completedAt, timezone: "America/Monterrey", requestId }
        }, session);
        return { deletedCount: plan.deletedCount, protectedErrors: plan.protectedErrors, planId: plan.id,
            eventIds: plan.eventIds.map(String), startDate: plan.startDate, endDate: plan.endDate,
            message: "Historial informativo eliminado. Errores y registros operativos conservados." };
    });
};
