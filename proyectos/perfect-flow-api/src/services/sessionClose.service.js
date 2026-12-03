import WithdrawalSession from "../models/WithdrawalSession.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";

/** El borrador pierde el importe solo si aún no hay una transacción de retiro confirmada. */
export async function closeWithdrawalSession(filter) {
    const canceled = await WithdrawalSession.updateOne({
        ...filter,
        withdrawalTransactionId: null,
        status: "pending"
    }, {
        $set: {
            status: "canceled",
            portalClosedAt: new Date()
        },
        $unset: {
            withdrawalAmount: 1
        }
    });
    if (canceled.matchedCount === 1) return;
    const closed = await WithdrawalSession.updateOne({
        ...filter,
        portalClosedAt: null
    }, {
        $set: {
            portalClosedAt: new Date()
        }
    });
    if (!closed.matchedCount && !(await WithdrawalSession.exists(filter))) {
        const error = new Error("Sesión no encontrada.");
        error.status = 404;
        error.code = "SESSION_NOT_FOUND";
        throw error;
    }
}

/** Cierra únicamente el portal; conserva la revisión bancaria en curso y su evidencia. */
export async function closeVerificationSession(filter) {
    const closed = await AccountVerificationSession.updateOne({
        ...filter,
        portalClosedAt: null
    }, {
        $set: {
            portalClosedAt: new Date()
        }
    });
    if (!closed.matchedCount && !(await AccountVerificationSession.exists(filter))) {
        const error = new Error("Sesión no encontrada.");
        error.status = 404;
        error.code = "SESSION_NOT_FOUND";
        throw error;
    }
}
