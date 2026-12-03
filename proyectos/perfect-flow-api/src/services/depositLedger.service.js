import { createHash } from "node:crypto";
import DepositTransaction from "../models/DepositTransaction.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { redactPaymentData } from "../utils/paymentData.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { classifyRegisteredDeposit } from "./risk/firstDeposit.service.js";
import { evaluateDepositRisk } from "./risk/depositRisk.service.js";

/**
 * Calcula la huella del valor recibido.
  */
const digest = value => {
    return createHash("sha256").update(JSON.stringify(value)).digest("hex");
};

// Mantener el orden estable evita que un JSON idéntico con distinto orden de
// propiedades sea tratado como una transacción diferente.

/**
 * Serializa los datos con el orden estable que utiliza la comparación.
  */
const stable = value => {
    if (value instanceof Array) {
        return value.map(stable);
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
    }
    return value;
};

/** Recupera la huella de idempotencia de depósitos anteriores al campo requestHash. */
function storedRequestHash(deposit) {
    if (deposit.requestHash) return deposit.requestHash;
    const evidence = {
        clientId: deposit.clientId,
        websiteUsernameId: deposit.websiteUsernameId,
        transactionId: deposit.transactionId,
        paymentProcessor: deposit.paymentProcessor,
        paymentReferenceId: deposit.paymentReferenceId || null,
        amount: deposit.amount,
        currency: deposit.currency,
        customerName: deposit.customerName,
        beneficiaryName: deposit.beneficiaryName || null,
        clabe: deposit.clabe || null,
        email: deposit.email || null,
        paymentData: redactPaymentData(deposit.paymentData ?? null)
    };
    if (typeof deposit.confirmedData === "boolean") evidence.confirmedData = deposit.confirmedData;
    if (deposit.rfc) evidence.rfc = deposit.rfc;
    if (deposit.deviceId) evidence.deviceId = deposit.deviceId;
    if (deposit.deviceMac) evidence.deviceMac = deposit.deviceMac;
    if (deposit.clientIp) evidence.clientIp = deposit.clientIp;
    return digest(stable(evidence));
}

/** Registra el movimiento y su primer aviso en una transacción. Repetir la misma evidencia recupera el registro.
 * @param {object} evidence Campos normalizados que identifican la operación.
 * @param {string} evidenceTrust Procedencia y nivel de confianza de la evidencia.
 * @returns {Promise<object>} Estado persistido del depósito, con su referencia y marca de primer depósito.
  */
export async function recordDeposit(evidence, evidenceTrust) {
    const {
        clientId,
        websiteUsernameId,
        transactionId
    } = evidence;
    const requestHash = digest(stable(evidence));
    const now = getDateTimeParts();
    const stored = await inTransaction(async mongoSession => {
        const result = await DepositTransaction.findOneAndUpdate({
            clientId,
            transactionId
        }, {
            $setOnInsert: Object.assign({}, evidence, {
                evidenceTrust,
                requestHash,
                createdDate: now.date,
                createdTime: now.time,
                updatedDate: now.date,
                updatedTime: now.time
            })
        }, {
            upsert: true,
            new: true,
            includeResultMetadata: true,
            session: mongoSession
        }).select("+deviceId +clientIp +deviceMac");
        const inserted = !result.lastErrorObject?.updatedExisting;
        if (inserted || storedRequestHash(result.value) === requestHash) {
            await classifyRegisteredDeposit(result.value, inserted, mongoSession);
        }
        return result;
    });
    const deposit = stored.value;
    if (storedRequestHash(deposit) !== requestHash) {
        const error = new Error("transactionId ya existe con datos bancarios o evidencia distintos.");
        error.status = 409;
        error.code = "DEPOSIT_IDEMPOTENCY_CONFLICT";
        throw error;
    }
    await evaluateDepositRisk(deposit);
    const alreadyRegistered = Boolean(stored.lastErrorObject?.updatedExisting);
    return {
        status: "recorded",
        alreadyRegistered,
        transactionId,
        websiteUsernameId,
        isFirstDeposit: deposit.isFirstDeposit,
        evidenceTrust: deposit.evidenceTrust,
        confirmedData: deposit.confirmedData ?? null,
        bankAccountStatus: deposit.evidenceTrust === "unverified" ? "not_verified" : "pending_kyc_evaluation",
        message: "Depósito registrado correctamente."
    };
}
