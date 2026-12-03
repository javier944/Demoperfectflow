import DepositTransaction from "../models/DepositTransaction.js";
import { getDateTimeParts } from "../utils/dateTime.js";

/**
 * Vincula un depósito con evidencia del mismo comercio, jugador y CLABE.
 * No duplica verificaciones ni sustituye un vínculo que otra solicitud ya guardó.
 * Devuelve true si el vínculo coincide; false si requiere revisión.
 * Conserva la fecha original al reenviar la misma operación.
 */
export const linkDepositToVerification = async (deposit, verification, reused = false) => {
    if (!deposit || !verification || deposit.clientId !== verification.clientId || deposit.websiteUsernameId !== verification.websiteUsernameId || deposit.clabe !== verification.clabe) {
        return false;
    }
    if (String(deposit.bankVerificationId || "") === String(verification._id)) {
        return true;
    }
    const now = getDateTimeParts();
    const result = await DepositTransaction.updateOne({
        _id: deposit._id,
        clientId: verification.clientId,
        websiteUsernameId: verification.websiteUsernameId,
        bankVerificationId: null
    }, {
        $set: {
            bankVerificationId: verification._id,
            bankVerificationReused: Boolean(reused),
            bankVerificationLinkedAt: new Date(),
            updatedDate: now.date,
            updatedTime: now.time
        }
    });
    if (result.matchedCount === 1) {
        return true;
    }

    // Comprobar una posible carrera sin sobrescribir una asociación diferente.
    const saved = await DepositTransaction.findOne({
        _id: deposit._id,
        clientId: verification.clientId,
        websiteUsernameId: verification.websiteUsernameId
    });
    return String(saved?.bankVerificationId || "") === String(verification._id);
};
