import AccountVerification from "../models/AccountVerification.js";
import { expireBankValidationIfOverdue } from "./bankValidationTimeout.service.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import { getDateTimeParts } from "../utils/dateTime.js";

/**
 * Guarda el último fallo técnico de la sesión. No declara rechazo bancario ni altera
 * las reglas de titularidad/RFC. Conserva fecha y hora separadas y la correlación.
  */
export const saveManualSessionError = async (session, error, requestId) => {
    const now = getDateTimeParts();
    session.providerBillingAttemptId = error.attemptId || session.providerBillingAttemptId;
    session.lastErrorCode = typeof error.code === "string" ? error.code : "BANK_OPERATION_FAILED";
    const known = typeof error.code === "string" && (Number.isInteger(error.status) || error.code.startsWith("STP_") || error.code === "VALIDATION_RECONCILIATION_REQUIRED");
    session.lastErrorMessage = known ? error.message : "No fue posible guardar o consultar la operación bancaria.";
    session.lastErrorDate = now.date;
    session.lastErrorTime = now.time;
    session.lastErrorRequestId = requestId || error.requestId || null;
    session.providerHttpStatus = error.providerHttpStatus || null;
    session.reconciliationRequired = error.reconciliationRequired === true || Boolean(session.trackingCode);
    session.updatedDate = now.date;
    session.updatedTime = now.time;
    session.status = session.reconciliationRequired ? "pending" : "error";
    await session.save();
};

/**
 * Crea o recupera la verificación local correspondiente a un UUID ya recibido.
 * El índice por intento impide registros paralelos. Nunca llama al proveedor.
  */
export const ensureManualVerification = async (session, trackingCode, attemptId) => {
    const timestamp = new Date();
    const now = getDateTimeParts(timestamp);
    const providerAttempt = attemptId ? await ProviderBillingAttempt.findOne({ id: attemptId, clientId: session.clientId, websiteUsernameId: session.websiteUsernameId, clabe: session.clabe }) : null;
    const filter = {
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId,
        trackingCode,
        clabe: session.clabe
    };
    try {
        return await AccountVerification.findOneAndUpdate(filter, {
            $setOnInsert: {
                ...filter,
                bankProvider: providerAttempt?.bankProvider || null,
                providerPolicy: providerAttempt?.providerPolicy || null,
                fallbackUsed: providerAttempt?.fallbackUsed === true,
                source: "manual",
                providerBillingAttemptId: attemptId || null,
                withdrawalSessionId: null,
                transactionId: null,
                expectedBeneficiaryName: session.customerName,
                reportedBeneficiaryName: null,
                status: "pending",
                createdAt: providerAttempt?.createdAt || timestamp,
                updatedAt: timestamp,
                createdDate: now.date,
                createdTime: now.time
            }
        }, {
            upsert: true,
            new: true,
            runValidators: true,
            timestamps: false
        });
    } catch (error) {
        if (error.code !== 11000) {
            throw error;
        }
        const existing = await AccountVerification.findOne(filter);
        if (!existing) {
            throw error;
        }
        return existing;
    }
};

/**
 * Repara el vínculo sesión/intento/verificación usando evidencia persistida.
 * Recupera un UUID huérfano después de un fallo de escritura, sin repetir el POST.
 * Si no existe evidencia suficiente, mantiene incertidumbre en vez de pedir otra CLABE.
  */
export const recoverManualSessionAttempt = async session => {
    const scope = Object.assign({}, {
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId
    }, session.clabe ? {
        clabe: session.clabe
    } : {});
    const attempt = await ProviderBillingAttempt.findOne({
        ...scope,
        ...(session.providerBillingAttemptId ? {
            id: session.providerBillingAttemptId
        } : {
            source: "manual",
            operationReference: session.sessionId
        })
    }).sort({
        createdAt: -1
    });
    if (!attempt) {
        return null;
    }
    let changed = session.providerBillingAttemptId !== attempt.id;
    // Solo se recupera por vínculo exacto de sesión/comercio/jugador, nunca por cercanía de fechas.
    if (!session.clabe && attempt.clabe) {
        session.clabe = attempt.clabe;
        changed = true;
    }
    session.providerBillingAttemptId = attempt.id;
    if (attempt.trackingCode) {
        if (session.trackingCode !== attempt.trackingCode) {
            session.trackingCode = attempt.trackingCode;
            changed = true;
        }
        const verification = await expireBankValidationIfOverdue(await ensureManualVerification(session, attempt.trackingCode, attempt.id));
        await ProviderBillingAttempt.updateOne({
            id: attempt.id,
            clientId: session.clientId
        }, {
            $set: {
                verificationId: verification._id
            }
        });
        if (session.status !== verification.status) {
            session.status = verification.status;
            changed = true;
        }
        const errorCode = verification.status === "error" ? verification.errorCode || null : null;
        const errorMessage = verification.status === "error" ? verification.errorMessage || null : null;
        const reconciliationRequired = verification.reconciliationRequired === true;
        if (changed || session.lastErrorCode !== errorCode || session.lastErrorMessage !== errorMessage ||
            session.reconciliationRequired !== reconciliationRequired) {
            const now = getDateTimeParts();
            session.lastErrorCode = errorCode;
            session.lastErrorMessage = errorMessage;
            session.reconciliationRequired = reconciliationRequired;
            session.updatedDate = now.date;
            session.updatedTime = now.time;
            if (verification.status !== "pending") {
                session.completedDate = verification.completedDate || verification.errorDate || now.date;
                session.completedTime = verification.completedTime || verification.errorTime || now.time;
            }
            await session.save();
        }
    } else if (!session.lastErrorCode || changed) {
        const failed = attempt.status === "failed";
        await saveManualSessionError(session, {
            attemptId: attempt.id,
            code: attempt.errorCode || (failed ? "BANK_VERIFICATION_ERROR" : "VALIDATION_RECONCILIATION_REQUIRED"),
            message: attempt.errorMessage || "La operación requiere conciliación. No se enviará otra consulta.",
            providerHttpStatus: attempt.providerHttpStatus,
            reconciliationRequired: !failed
        }, attempt.requestId);
    }
    return attempt;
};
