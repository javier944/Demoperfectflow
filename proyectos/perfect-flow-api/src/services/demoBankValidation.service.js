import { randomUUID } from "node:crypto";
import { isDemoLabUser } from "../config/demoLab.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import AccountVerification from "../models/AccountVerification.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { linkDepositToVerification } from "./depositVerificationLink.service.js";

export const DEMO_VALIDATION_MESSAGE = "Consulta de prueba registrada. Usa el código de seguimiento para consultar su estado.";

export const demoBankValidationMode = (clientId, websiteUsernameId) => {
    const simulation = process.env.DEMO_BANK_VALIDATION_SIMULATION === "true";
    const live = process.env.DEMO_BANK_VALIDATION_PROVIDER === "verificamex";
    if ((!simulation && !live) || !isDemoLabUser(clientId, websiteUsernameId)) return null;
    return simulation ? "simulation" : "verificamex";
};

export const presentDemoBankValidation = verification => ({
    accountVerificationId: String(verification._id),
    transactionId: verification.transactionId,
    trackingCode: verification.trackingCode,
    validationStartedAt: verification.createdAt,
    status: "review",
    simulation: true,
    bankEvidenceConfirmed: false,
    canWithdraw: false,
    billable: false,
    retryAllowed: false,
    reconciliationRequired: false,
    message: DEMO_VALIDATION_MESSAGE,
});

export async function recordDemoBankValidation(deposit, input) {
    const filter = {
        clientId: deposit.clientId,
        websiteUsernameId: input.websiteUsernameId,
        transactionId: input.transactionId,
        clabe: input.clabe,
        source: DEMO_VALIDATION_SOURCE,
    };
    const now = getDateTimeParts();
    let verification;
    try {
        verification = await AccountVerification.findOneAndUpdate(filter, {
            $setOnInsert: {
                trackingCode: "demo_" + randomUUID(),
                paymentProcessor: input.paymentProcessor,
                expectedBeneficiaryName: input.customerName,
                reportedBeneficiaryName: input.beneficiaryName,
                status: "review",
                createdDate: now.date,
                createdTime: now.time,
            },
        }, { upsert: true, new: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        verification = await AccountVerification.findOne(filter);
    }

    if (!verification || !await linkDepositToVerification(deposit, verification)) {
        throw Object.assign(new Error("La referencia del depósito ya corresponde a otra validación."), {
            status: 409, code: "VALIDATION_LINK_CONFLICT",
        });
    }
    return verification;
}
