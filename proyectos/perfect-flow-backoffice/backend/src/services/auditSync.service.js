import AdminAuditLog from "../models/AdminAuditLog.js";
import { callPerfectFlow } from "./perfectFlow.service.js";

/** Reintenta la publicación del historial local. No repite cambios de configuración ni pierde el registro al fallar la API. */
export const syncAuditRecords = async () => {
    const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
    const records = await AdminAuditLog.find({
        centralSyncedAt: null
    }).sort({
        createdAt: 1
    }).limit(50).lean();
    for (const record of records) {
        await callPerfectFlow(
            "/actions/import",
            {
                method: "POST",
                body: {
                    clientId,
                    id: String(record._id),
                    operator: record.operatorName || record.operatorId || "system",
                    action: record.action,
                    target: record.target || record.action,
                    reason: record.details?.reason || "Acción administrativa del Backoffice.",
                    before: record.details?.before || null,
                    after: record.details?.after || record.details || null,
                    occurredAt: record.createdAt
                }
            },
        );
        await AdminAuditLog.updateOne(
            {
                _id: record._id
            },
            {
                $set: {
                    centralSyncedAt: new Date()
                }
            },
        );
    }
    return records.length;
};
/** Una ejecución a la vez; el arranque no depende de que Enterprise esté abierto. */
export const startAuditSync = () => {
    let running = false;
    const run = async () => {
        if (running) {
            return;
        }
        running = true;
        try {
            await syncAuditRecords();
        } catch (error) {
            console.error("AUDIT_SYNC_PENDING", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    };
    const timer = setInterval(run, 15000);
    timer.unref();
    void run();
    return () => clearInterval(timer);
};
