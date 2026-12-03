import AdminAuditLog from "../models/AdminAuditLog.js";
import BillingClosing from "../models/BillingClosing.js";
/**
 * Copia la evidencia del cierre/pago al registro administrativo con una clave única.
 * El actor, fecha, hora e importe provienen del cierre persistido, no de un reintento.
 * Si falla, el flag guardado junto al pago queda pendiente para recuperación.
 */
export const recoverClosingAudit = async closing => {
    const events = [
        {
            action: "usd_month_closed",
            flag: "closingAuditPending",
            date: closing.date,
            time: closing.time,
            operator: closing.createdBy,
            requestId: closing.closingRequestId
        },
    ];
    if (closing.status === "paid") {
        events.push({
            action: "usd_closing_paid",
            flag: "paymentAuditPending",
            date: closing.paidDate,
            time: closing.paidTime,
            operator: closing.paidBy,
            requestId: closing.paymentRequestId
        });
    }
    let pending = false;
    for (const event of events) {
        try {
            await AdminAuditLog.updateOne(
                {
                    _id: `${event.action}:${closing.clientId}:${closing.id}`
                },
                {
                    $setOnInsert: {
                        // El cierre conserva el nombre; no inventar un ID de usuario que no guardó.
                        operatorId: null,
                        operatorName: event.operator || "system",
                        action: event.action,
                        target: closing.clientId,
                        result: "success",
                        requestId: event.requestId || null,
                        date: event.date,
                        time: event.time,
                        details: {
                            closingId: closing.id,
                            month: closing.month,
                            amountUsd: closing.amountUsd,
                            reference: event.action === "usd_closing_paid" ? closing.paymentReference : null,
                            sha256: closing.sha256
                        },
                        createdAt: new Date()
                    }
                },
                {
                    upsert: true
                },
            );
            await BillingClosing.updateOne(
                {
                    id: closing.id,
                    clientId: closing.clientId
                },
                {
                    $set: {
                        [event.flag]: false
                    }
                },
            );
        } catch (error) {
            pending = true;
            console.error(
                "CLOSING_AUDIT_PENDING",
                {
                    closingId: closing.id,
                    action: event.action,
                    code: error.code || error.name
                },
            );
        }
    }
    return pending ? "pending" : "recorded";
};

/** Repara registros de auditoría; no crea cierres ni registra pagos nuevos. */
export const reconcileClosingAudits = async () => {
    const closings = await BillingClosing.find({
        $or: [
            {
                closingAuditPending: true
            },
            {
                paymentAuditPending: true
            },
        ]
    }).sort({
        createdAt: 1
    }).limit(200).lean();
    for (const closing of closings) {
        await recoverClosingAudit(closing);
    }
    return closings.length;
};

/** Programa recuperación local sin depender de que el cierre mensual automático esté activo. */
export const startClosingAuditRecovery = () => {
    let running = false;
    const run = async () => {
        if (running) {
            return;
        }
        running = true;
        try {
            await reconcileClosingAudits();
        } catch (error) {
            console.error("AUDIT_RECOVERY_FAILED", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    };
    void run();
    const timer = setInterval(run, 60000);
    timer.unref?.();
    return () => clearInterval(timer);
};
