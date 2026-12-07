import { randomUUID } from "node:crypto";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import AccountVerification from "../models/AccountVerification.js";
import { readBankProviderPolicy } from "./bankProviderPolicy.service.js";
import { bankProviderOrder, pickBankProviderPolicy } from "../utils/bankProviderPolicy.js";
import { isHistoricalNonProductionBank } from "../config/realEvidence.js";
import { assertStpSubmissionEnvironment } from "../utils/bankProviderConfiguration.js";
import { assertStpProviderConfigured, validateStpSubmission, createStpClabeValidation } from "./stpClabeValidation.service.js";
import { assertVerificamexConfigured, createVerificamexValidation } from "./verificamex.service.js";
import { recordProcessEvent } from "./processEvent.service.js";
export { getStpOperationData } from "./stpClabeValidation.service.js";

/** Obtiene el orden vigente y comprueba solo el principal. Un fallo de configuración no activa respaldo silencioso. */
export const assertClabeProviderConfigured = async suppliedPolicy => {
    const policy = suppliedPolicy || (await readBankProviderPolicy());
    const order = bankProviderOrder(policy);
    if (order[0] === "stp") await assertStpProviderConfigured();else assertVerificamexConfigured();
    return {
        version: policy.version,
        ...pickBankProviderPolicy(policy)
    };
};

/** Valida explícitamente los datos de la operación antes de reservar una consulta facturable. */
export const validateClabeSubmission = (clabe, context, policy) => {
    if (!/^\d{18}$/.test(clabe || "")) {
        const error = new Error("La CLABE debe tener 18 dígitos.");
        error.status = 400;
        error.code = "INVALID_CLABE";
        error.reconciliationRequired = false;
        throw error;
    }
    if (!context?.expectedBeneficiaryName) {
        const error = new Error("Falta el titular esperado de la cuenta.");
        error.status = 400;
        error.code = "BANK_HOLDER_REQUIRED";
        error.reconciliationRequired = false;
        throw error;
    }
    if (policy.primaryProvider === "stp") validateStpSubmission(clabe, context);
};

/** Expone procedencia sin confundir proveedor contactado, evidencia recibida y decisión de PerfectFlow. */
export const bankProviderAttribution = verification => ({
    bankProvider: verification.bankProvider || null,
    evidenceProvider: verification.bankEvidenceConfirmed === true && !isHistoricalNonProductionBank(verification) ? verification.bankProvider || null : null,
    ...(isHistoricalNonProductionBank(verification) ? { historicalNonProduction: true } : {}),
    decisionEngine: "perfectflow",
    providerPolicyVersion: verification.providerPolicy?.version ?? null,
    primaryProvider: verification.providerPolicy?.primaryProvider || null,
    fallbackUsed: verification.fallbackUsed === true
});

/**
  * Ejecuta el orden reservado para esta operación, con máximo un envío por proveedor.
  * No hace respaldo ante timeout, respuesta ambigua, error de credenciales ni rechazo de identidad.
  * Los errores se persisten en el intento y en ProcessEvent para Enterprise, aunque luego funcione el respaldo.
  */
export const createClabeValidation = async (clabe, context) => {
    const policy = context.providerPolicy || (await assertClabeProviderConfigured());
    const order = bankProviderOrder(policy);
    const attemptId = context.billingAttemptId;
    if (!attemptId) {
        const error = new Error("Falta reservar el intento de validación.");
        error.status = 409;
        error.code = "PROVIDER_ATTEMPT_REQUIRED";
        throw error;
    }
    for (let index = 0; index < order.length; index += 1) {
        const provider = order[index];
        // Incluso una alternativa histórica no puede reservar un envío STP sandbox en producción.
        if (provider === "stp") assertStpSubmissionEnvironment();
        const technicalId = randomUUID();
        const startedAt = new Date();
        const parameters = policy.providers[provider];
        // Persistir antes de llamar permite conservar incertidumbre tras un reinicio del proceso.
        const submission = await ProviderBillingAttempt.updateOne({
            id: attemptId,
            orderAccepted: false
        }, {
            $set: {
                bankProvider: provider,
                providerPolicy: policy,
                fallbackUsed: index > 0
            },
            $push: {
                providerAttempts: {
                    id: technicalId,
                    provider,
                    status: "sending",
                    startedAt,
                    requestId: context.requestId || null
                }
            }
        });
        if (submission.matchedCount !== 1) {
            const error = new Error("La operación cambió antes del envío. Consulta su estado sin repetirla.");
            error.status = 409;
            error.code = "VALIDATION_RECONCILIATION_REQUIRED";
            error.reconciliationRequired = true;
            throw error;
        }
        let response;
        let providerCallStarted = false;
        try {
            if (provider === "stp") {
                await assertStpProviderConfigured();
                validateStpSubmission(clabe, context);
                providerCallStarted = true;
                response = await createStpClabeValidation(clabe, {
                    ...context,
                    providerPolicy: policy,
                    providerParameters: parameters
                });
            } else {
                assertVerificamexConfigured();
                providerCallStarted = true;
                response = await createVerificamexValidation(clabe, parameters);
            }
        } catch (error) {
            // Una configuración local inválida no implica un envío y no activa respaldo.
            if (!providerCallStarted) error.reconciliationRequired = false;
            const notSent = error.requestNotSentConfirmed === true;
            const uncertain = error.reconciliationRequired !== false;
            const values = {
                "providerAttempts.$.status": notSent ? "not_sent" : uncertain ? "uncertain" : "failed",
                "providerAttempts.$.finishedAt": new Date(),
                "providerAttempts.$.code": error.code || "PROVIDER_REQUEST_FAILED",
                "providerAttempts.$.message": String(error.message || "Error de proveedor").slice(0, 1000),
                "providerAttempts.$.httpStatus": error.providerHttpStatus || null,
                "providerAttempts.$.notSentConfirmed": notSent
            };
            await ProviderBillingAttempt.updateOne({
                id: attemptId,
                "providerAttempts.id": technicalId
            }, {
                $set: values
            });
            await recordProcessEvent({
                eventId: `bank-provider:${technicalId}:error`,
                clientId: context.clientId,
                websiteUsernameId: context.websiteUsernameId,
                requestId: context.requestId,
                operationId: attemptId,
                sessionId: context.source === "manual" || context.source === "withdrawal" ? context.operationReference : null,
                provider,
                process: "bank_validation",
                phase: "provider_submission",
                status: notSent ? "not_sent" : uncertain ? "uncertain" : "failed",
                code: error.code || "PROVIDER_REQUEST_FAILED",
                message: error.message,
                severity: "error",
                httpStatus: error.providerHttpStatus || null
            });
            if (notSent && index + 1 < order.length) continue;
            error.bankProvider = provider;
            error.fallbackUsed = index > 0;
            throw error;
        }
        const data = response?.data || response;
        const trackingCode = String(data.uuid || data.trackingCode || data.id || "").trim();
        const result = {
            data: {
                ...data,
                uuid: trackingCode,
                provider,
                primaryProvider: policy.primaryProvider,
                providerPolicyVersion: policy.version,
                fallbackUsed: index > 0,
                decisionEngine: "perfectflow"
            }
        };
        try {
            await ProviderBillingAttempt.updateOne({
                id: attemptId,
                "providerAttempts.id": technicalId
            }, {
                $set: {
                    "providerAttempts.$.status": "accepted",
                    "providerAttempts.$.finishedAt": new Date(),
                    "providerAttempts.$.trackingCode": trackingCode,
                    bankProvider: provider,
                    providerPolicy: policy,
                    fallbackUsed: index > 0,
                    trackingCode,
                    orderAccepted: true,
                    providerResponded: true,
                    providerNextQueryAt: new Date(Date.now() + Math.max(parameters.intervalSeconds, provider === "verificamex" && process.env.VERIFICAMEX_WEBHOOK_URL ? 60 : 0) * 1000),
                    providerObservationUntil: new Date(startedAt.getTime() + parameters.observationMinutes * 60_000)
                }
            });
            if (context.verificationId) await AccountVerification.updateOne({
                _id: context.verificationId,
                clientId: context.clientId,
                websiteUsernameId: context.websiteUsernameId
            }, {
                $set: {
                    bankProvider: provider,
                    providerPolicy: policy,
                    fallbackUsed: index > 0
                }
            });
        } catch (cause) {
            const error = new Error("El proveedor aceptó la validación, pero no se confirmó su registro local.", {
                cause
            });
            error.code = "PROVIDER_ACCEPTED_PERSISTENCE_PENDING";
            error.status = 503;
            error.trackingCode = trackingCode;
            error.bankProvider = provider;
            error.providerResponded = true;
            error.reconciliationRequired = true;
            throw error;
        }
        return result;
    }
};
