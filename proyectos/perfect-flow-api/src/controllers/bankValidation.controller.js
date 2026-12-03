/** Inicia y consulta la validación bancaria del depósito usando la evidencia aceptada por PerfectFlow. */

import { demoBankValidationMode, recordDemoBankValidation, presentDemoBankValidation } from "../services/demoBankValidation.service.js";

import { createHash } from "node:crypto";
import { readBankProviderPolicy } from "../services/bankProviderPolicy.service.js";
import { expireBankValidationIfOverdue, excludeFailedAttemptFromClientBilling } from "../services/bankValidationTimeout.service.js";
import { NON_BILLABLE_BANK_ERRORS, PROVIDER_ERROR_CODE, bankTimeoutResponse } from "../config/bankValidationDeadline.js";
import { recordProcessEvent } from "../services/processEvent.service.js";
import { isBankAccountBlocked } from "../services/bankAccountControl.service.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import { createBillableClabeValidation } from "../services/bankBilling.service.js";
import { linkDepositToVerification } from "../services/depositVerificationLink.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames } from "../utils/nameComparison.js";
import { statusMessage, DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { assessAccount, isAccountReadyForWithdrawal } from "../services/accountEligibility.service.js";
import DepositTransaction from "../models/DepositTransaction.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { assertClabeProviderConfigured, validateClabeSubmission, bankProviderAttribution } from "../services/clabeValidation.service.js";
import { findAccount, getRequestData, verifyRegisteredDeposit, getProviderTrackingCode, latestClabeVerification, reuseDepositVerification } from "../services/depositVerification.service.js";
/**
 * Guarda el perfil necesario para continuar con la verificación bancaria.
  */

/**
 * Lee el identificador del proveedor sin crear otra consulta bancaria.
  */

/**
 * Inicia la validación de la cuenta o reutiliza la operación que corresponde a su referencia.
  */
export const startAccountValidation = async (req, res) => {
    let stage = "before_provider";
    let acceptedTrackingCode = null;
    let reservation = null;
    let retryReference = null;
    let previousRetry = null;
    try {
        const input = getRequestData(req.body, req.perfectFlowCustomer);
        if (!input) {
            const response = {
                code: "INVALID_ACCOUNT_DATA",
                message: "Envía el body completo del depósito, con confirmedData false.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (input.confirmedData !== false) {
            const response = {
                code: "VALIDATION_REQUIRES_UNCONFIRMED_DATA",
                message: "Para depósitos con certeza utiliza /accounts/verified.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        const clientId = req.perfectFlowClientId;
        const deposit = await DepositTransaction.findOne({
            clientId,
            websiteUsernameId: input.websiteUsernameId,
            transactionId: input.transactionId
        });
        const conflict = verifyRegisteredDeposit(deposit, input);
        if (conflict) {
            const response = {
                ...conflict,
                success: false,
                code: conflict.code,
                message: conflict.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(conflict.status).json(response);
        }
        const profile = await ensureWithdrawalProfile(clientId, input.websiteUsernameId, input.customerName);
        // Consultar evidencia no exige KYC previo; la elegibilidad de retiro se decide posteriormente.
        if (await isBankAccountBlocked(clientId, input.clabe)) {
            const response = {
                success: false,
                code: "ACCOUNT_BLOCKED",
                message: "Esta cuenta está bloqueada. Contacta a Cuidado al Cliente para revisar el motivo.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }

        // Reintento explícito: conserva el depósito y crea una referencia bancaria nueva.
        // La misma retryRequestId no puede enviar dos POST por doble clic o reconexión.
        const retryValidation = req.body?.retryValidation === true;
        const retryRequestId = String(req.body?.retryRequestId || "").trim();
        if (retryValidation && !/^[a-zA-Z0-9_-]{8,80}$/.test(retryRequestId)) {
            const response = { success: false, code: "INVALID_RETRY_REFERENCE",
                message: "El nuevo intento requiere una referencia idempotente válida.", requestId: req.requestId, source: "perfect-flow" };
            res.locals.processResult = response;
            return res.status(400).json(response);
        }
        retryReference = retryValidation
            ? "retry_" + createHash("sha256").update(JSON.stringify([clientId, input.websiteUsernameId, input.transactionId, retryRequestId])).digest("hex")
            : input.transactionId;
        // Un depósito enlazado recupera la misma evidencia sin crear otro documento.
        if (!retryValidation && deposit.bankVerificationId) {
            const linked = await AccountVerification.findById(deposit.bankVerificationId);
            stage = "linked_verification";
            const linkedVerification = await reuseDepositVerification(clientId, input, deposit, linked, true);
            const response = {
                ...linkedVerification,
                success: true,
                code: linkedVerification.simulation ? "DEMO_BANK_VALIDATION" : "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(linkedVerification.status === "pending" ? 202 : 200).json(response);
        }

        const existing = await AccountVerification.findOne({ clientId, transactionId: retryReference });
        if (existing) {
            if (existing.websiteUsernameId !== input.websiteUsernameId || existing.clabe !== input.clabe || compareNames(existing.reportedBeneficiaryName, input.beneficiaryName).decision !== "match") {
                const response = {
                    code: "VALIDATION_IDEMPOTENCY_CONFLICT",
                    message: "La transacción existe con otra CLABE, titular o jugador.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(409).json(response);
            }
            stage = "linked_verification";
            const linkedVerification = await reuseDepositVerification(clientId, input, deposit, existing, true);
            const response = {
                ...linkedVerification,
                success: true,
                code: linkedVerification.simulation ? "DEMO_BANK_VALIDATION" : "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(linkedVerification.status === "pending" ? 202 : 200).json(response);
        }

        const demoMode = demoBankValidationMode(clientId, input.websiteUsernameId);
        if (demoMode === "simulation") {
            if (retryValidation) {
                const response = {
                    success: false,
                    code: "DEMO_BANK_RETRY_NOT_REQUIRED",
                    message: "Consulta la validación de prueba con su código de seguimiento.",
                    requestId: req.requestId,
                    source: "perfect-flow",
                };
                res.locals.processResult = response;
                return res.status(409).json(response);
            }
            const verification = await recordDemoBankValidation(deposit, input);
            const response = {
                ...presentDemoBankValidation(verification),
                success: true,
                code: "DEMO_BANK_VALIDATION",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            res.locals.processResult = response;
            return res.status(200).json(response);
        }

        if (retryValidation) {
            previousRetry = deposit.bankVerificationId
                ? await AccountVerification.findOne({ _id: deposit.bankVerificationId, clientId, websiteUsernameId: input.websiteUsernameId })
                : await AccountVerification.findOne({ clientId, transactionId: input.transactionId });
            previousRetry = await expireBankValidationIfOverdue(previousRetry);
            // No repetir una operación pendiente o una decisión bancaria, ni saltar un bloqueo de CLABE.
            if (!previousRetry || !NON_BILLABLE_BANK_ERRORS.includes(previousRetry.errorCode) || previousRetry.status !== "error") {
                const response = { success: false, code: "BANK_RETRY_NOT_ALLOWED",
                    message: "Solo puedes crear un nuevo intento después de un timeout o fallo técnico ya registrado.",
                    requestId: req.requestId, source: "perfect-flow" };
                res.locals.processResult = response;
                return res.status(409).json(response);
            }
        }

        // Elegimos el resultado MÁS RECIENTE de la CLABE en el mismo sitio/cliente.
        // Un rechazo o consulta incierta reciente impide reutilizar una aprobación antigua.
        const previous = retryValidation ? null : await latestClabeVerification(clientId, input.websiteUsernameId, input.clabe);
        if (previous) {
            stage = "linked_verification";
            const linkedVerification = await reuseDepositVerification(clientId, input, deposit, previous, true);
            const response = {
                ...linkedVerification,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(linkedVerification.status === "pending" ? 202 : 200).json(response);
        }

        // Una configuración ausente no es un resultado bancario incierto ni debe bloquear la CLABE.
        let demoPolicy;
        if (demoMode === "verificamex") {
            const current = await readBankProviderPolicy();
            demoPolicy = {
                ...current,
                primaryProvider: "verificamex",
                fallbackEnabled: false,
                providers: {
                    ...current.providers,
                    verificamex: { ...current.providers.verificamex, enabled: true }
                }
            };
        }
        const providerPolicy = await assertClabeProviderConfigured(demoPolicy);
        validateClabeSubmission(input.clabe, { expectedBeneficiaryName: input.customerName }, providerPolicy);

        // No hay evidencia previa: reservar en MongoDB antes del envío al proveedor.
        // El índice único parcial protege incluso contra solicitudes simultáneas.
        const now = getDateTimeParts();
        try {
            reservation = await AccountVerification.create({
                clientId,
                websiteUsernameId: input.websiteUsernameId,
                transactionId: retryReference,
                originalTransactionId: retryValidation ? input.transactionId : null,
                source: "external_validation",
                paymentProcessor: input.paymentProcessor,
                paymentReferenceId: String(req.body?.paymentReferenceId || "").trim() || null,
                clabe: input.clabe,
                clabeClaim: true,
                expectedBeneficiaryName: input.customerName,
                reportedBeneficiaryName: input.beneficiaryName,
                status: "initiating",
                bankProvider: providerPolicy.primaryProvider,
                providerPolicy,
                createdDate: now.date,
                createdTime: now.time
            });
        } catch (error) {
            if (error?.code !== 11000) {
                throw error;
            }
            // Otro proceso creó la reserva. Nunca duplicar el POST externo.
            const competing = (await AccountVerification.findOne({
                clientId,
                transactionId: retryReference
            })) || (await latestClabeVerification(clientId, input.websiteUsernameId, input.clabe));
            if (!competing) {
                const response = {
                    code: "VALIDATION_RECONCILIATION_REQUIRED",
                    message: "Existe otra reserva bancaria. Revisa su estado antes de continuar.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(409).json(response);
            }
            stage = "linked_verification";
            const linkedVerification = await reuseDepositVerification(clientId, input, deposit, competing, competing.transactionId !== input.transactionId);
            const response = {
                ...linkedVerification,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(linkedVerification.status === "pending" ? 202 : 200).json(response);
        }
        // CAS sobre el depósito: dos reintentos simultáneos no cambian el vínculo dos veces.
        let linked;
        if (retryValidation) {
            const switched = await DepositTransaction.updateOne({
                _id: deposit._id, clientId, websiteUsernameId: input.websiteUsernameId,
                bankVerificationId: previousRetry._id
            }, { $set: { bankVerificationId: reservation._id, bankVerificationReused: false,
                bankVerificationLinkedAt: new Date() } });
            linked = switched.matchedCount === 1;
        } else {
            linked = await linkDepositToVerification(deposit, reservation, false);
        }
        if (!linked) {
            await AccountVerification.updateOne({
                _id: reservation._id,
                status: "initiating"
            }, {
                $set: {
                    status: "error",
                    errorMessage: "El depósito tenía otra asociación bancaria."
                }
            });
            const response = {
                code: "VALIDATION_LINK_CONFLICT",
                message: "El depósito está vinculado a otra verificación bancaria.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        stage = "provider_post";
        const created = await createBillableClabeValidation(input.clabe, {
            clientId,
            websiteUsernameId: input.websiteUsernameId,
            source: "external_validation",
            paymentProcessor: input.paymentProcessor,
            operationReference: retryReference,
            transactionId: input.transactionId,
            requestId: req.requestId,
            expectedBeneficiaryName: profile.customerName,
            verificationId: reservation._id,
            providerPolicy
        });
        stage = "provider_response";
        acceptedTrackingCode = getProviderTrackingCode(created);
        if (!acceptedTrackingCode) {
            const error = new Error("El proveedor no devolvió un identificador de seguimiento confirmado.");
            error.code = "PROVIDER_TRACKING_MISSING";
            error.status = 502;
            error.bankProvider = created.data?.provider || providerPolicy.primaryProvider;
            error.attemptId = created.billingAttemptId || null;
            // La orden pudo llegar al banco: conservarla para conciliación, sin otro POST automático.
            error.reconciliationRequired = true;
            throw error;
        }
        stage = "mongodb_save";
        const saved = await AccountVerification.findOneAndUpdate({
            _id: reservation._id,
            status: "initiating",
            clabeClaim: true
        }, {
            $set: {
                trackingCode: acceptedTrackingCode,
                bankProvider: created.data?.provider || providerPolicy.primaryProvider,
                providerPolicy,
                fallbackUsed: created.data?.fallbackUsed === true,
                providerBillingAttemptId: created.billingAttemptId || null,
                status: "pending"
            }
        }, {
            new: true
        });
        if (!saved) {
            throw new Error("No se pudo asociar el identificador bancario con la reserva.");
        }
        stage = "tracking_saved";
        const response = {
            ...bankProviderAttribution(saved),
            accountVerificationId: String(reservation._id),
            transactionId: input.transactionId,
            retryRequestId: retryValidation ? retryRequestId : null,
            trackingCode: acceptedTrackingCode,
            validationStartedAt: saved.createdAt,
            status: "pending",
            reused: false,
            billable: false,
            canWithdraw: false,
            message: "La validación de CLABE fue iniciada correctamente.",
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(202).json(response);
    } catch (error) {
        acceptedTrackingCode = acceptedTrackingCode || error.trackingCode || null;
        // Los fallos del transporte/proveedor se notifican separados del rechazo bancario.
        // Conservamos el código original para diagnóstico, pero no facturamos al comercio.
        const originalErrorCode = String(error?.code || "VALIDATION_PROVIDER_UNAVAILABLE");
        const providerTechnicalFailure = ["provider_post", "provider_response", "mongodb_save"].includes(stage) &&
            (Number(error?.status || error?.providerHttpStatus || 0) >= 500 ||
                /TIMEOUT|ETIMEDOUT|ECONN|UNAVAILABLE|PROVIDER|STP_|VERIFICAMEX_/i.test(originalErrorCode)) &&
            !["VALIDATION_RECONCILIATION_REQUIRED", "BANK_ATTEMPT_LIMIT", "INVALID_CLABE", "ACCOUNT_BLOCKED"].includes(originalErrorCode);
        if (stage === "linked_verification") {
            let status = 500;
            let code = "INTERNAL_ERROR";
            let message = "No fue posible completar la operación.";
            if (Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
                status = error.status;
                code = error.code;
                message = error.message;
            } else if (error.name === "ValidationError" || error.name === "CastError") {
                status = 400;
                code = "INVALID_DATA";
                message = "Uno o más campos no tienen el formato permitido.";
            } else if (error.code === 11000) {
                status = 409;
                code = "DUPLICATE_RESOURCE";
                message = "La operación entra en conflicto con un registro existente.";
            }
            const response = {
                ...error.verification,
                success: false,
                code,
                message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (error.details && status !== 500) response.details = error.details;
            res.locals.processResult = response;
            return res.status(status).json(response);
        }
        // Reservas incompletas permanecen bloqueadas, evitando nuevos cargos.
        if (reservation && stage !== "tracking_saved") {
            try {
                await AccountVerification.updateOne({
                    _id: reservation._id,
                    status: "initiating"
                }, {
                    $set: Object.assign({}, {
                        status: "error",
                        providerBillingAttemptId: error.attemptId || null,
                        errorCode: providerTechnicalFailure ? PROVIDER_ERROR_CODE : error.code || "VALIDATION_START_ERROR",
                        errorRequestId: req.requestId || null,
                        errorMessage: providerTechnicalFailure
                            ? `Fallo técnico del proveedor (${originalErrorCode}): ${String(error.message || "Sin detalle").slice(0, 300)}`
                            : error.code ? error.message : "Inicio bancario sin confirmación. Conciliación requerida.",
                        errorDate: getDateTimeParts().date,
                        errorTime: getDateTimeParts().time,
                        reconciliationRequired: error.reconciliationRequired !== false,
                        clabeClaim: providerTechnicalFailure ? false : error.reconciliationRequired !== false
                    }, acceptedTrackingCode ? {
                        trackingCode: acceptedTrackingCode,
                        ...(error.bankProvider ? { bankProvider: error.bankProvider } : {})
                    } : {})
                });
            } catch (saveError) {
                console.error("BANK_RESERVATION_RECOVERY_ERROR", {
                    type: saveError.name
                });
            }
        }
        if (reservation && providerTechnicalFailure) {
            try {
                const failed = await AccountVerification.findById(reservation._id);
                if (failed) await excludeFailedAttemptFromClientBilling(failed);
                await recordProcessEvent({
                    eventId: `provider-error:${error.attemptId || reservation._id}`,
                    clientId: req.perfectFlowClientId, websiteUsernameId: reservation.websiteUsernameId,
                    requestId: req.requestId, operationId: error.attemptId || String(reservation._id),
                    provider: error.bankProvider || reservation.bankProvider,
                    process: "bank_validation", phase: "incident", status: "error",
                    code: PROVIDER_ERROR_CODE, severity: "error",
                    httpStatus: error.providerHttpStatus || null,
                    message: `Error técnico del proveedor. Código original: ${originalErrorCode}. ${String(error.message || "").replace(/\b\d{18}\b/g, "[CLABE OCULTA]").replace(/Bearer\s+[^\s]+/gi, "Bearer [OCULTO]").slice(0, 250)}`
                });
            } catch (logError) {
                console.error("PROVIDER_ERROR_RECORD_FAILED", { code: logError.code || logError.name });
            }
        }
        console.error("START_ACCOUNT_VALIDATION_ERROR", {
            requestId: req.requestId,
            stage,
            name: error?.name,
            code: error?.code,
            providerHttpStatus: error?.providerHttpStatus ?? null,
            causeCode: error?.cause?.code ?? null,
            trackingCode: acceptedTrackingCode
        });
        if (!error.attemptId && !acceptedTrackingCode && (error.code?.startsWith("STP_") || error.code?.startsWith("VERIFICAMEX_") || error.code?.startsWith("BANK_PROVIDER_"))) {
            const response = {
                code: error.code,
                message: error.message,
                ...(stage === "before_provider" && !reservation ? { validationStarted: false } : {}),
                reconciliationRequired: false,
                canWithdraw: false,
                billable: false,
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status || 503).json(response);
        }
        if (error.reconciliationRequired === false) {
            const response = {
                code: error.code || "STP_REQUEST_ERROR",
                errorCategory: providerTechnicalFailure ? PROVIDER_ERROR_CODE : null,
                originalErrorCode: providerTechnicalFailure ? originalErrorCode : null,
                message: error.message,
                retryAllowed: providerTechnicalFailure,
                billable: false,
                status: "error",
                accountVerificationId: reservation ? String(reservation._id) : null,
                providerBillingAttemptId: error.attemptId || null,
                providerHttpStatus: error.providerHttpStatus || null,
                reconciliationRequired: false,
                canWithdraw: false,
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status || 502).json(response);
        }
        if (["provider_post", "provider_response", "mongodb_save"].includes(stage)) {
            const response = {
                code: "VALIDATION_RECONCILIATION_REQUIRED",
                errorCategory: providerTechnicalFailure ? PROVIDER_ERROR_CODE : null,
                originalErrorCode: providerTechnicalFailure ? originalErrorCode : null,
                status: providerTechnicalFailure ? "error" : "pending",
                retryAllowed: providerTechnicalFailure,
                billable: providerTechnicalFailure ? false : null,
                accountVerificationId: reservation ? String(reservation._id) : null,
                providerBillingAttemptId: error.attemptId || null,
                reconciliationRequired: true,
                message: "No se pudo confirmar el inicio o registro de la validación bancaria. No repitas la solicitud hasta revisar el intento.",
                ...(acceptedTrackingCode ? {
                    trackingCode: acceptedTrackingCode
                } : {}),
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(502).json(response);
        }
        if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 499) {
            const response = {
                code: error.code || "VALIDATION_REQUEST_ERROR",
                message: error.message,
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status).json(response);
        }
        const response = {
            code: "VALIDATION_PROVIDER_UNAVAILABLE",
            message: "No fue posible preparar la validación de CLABE.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(502).json(response);
    }
};

/** Consulta la evidencia local vigente, sin reenviar órdenes bancarias. */
export const getAccountValidation = async (req, res) => {
    try {
        const trackingCode = String(req.params.trackingCode || "").trim();
        const filter = { clientId: req.perfectFlowClientId, trackingCode };
        if (req.query?.websiteUsernameId !== undefined) {
            const userId = req.query.websiteUsernameId;
            if (typeof userId !== "string" || !userId.trim() || userId.length > 128) {
                return res.status(400).json({
                    success: false, code: "INVALID_CUSTOMER", message: "Indica un usuario válido.",
                    requestId: req.requestId, source: "perfect-flow"
                });
            }
            filter.websiteUsernameId = userId.trim();
        }
        let verification = await AccountVerification.findOne(filter);
        if (!verification) {
            const response = {
                code: "VERIFICATION_NOT_FOUND",
                message: "Validación no encontrada.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (verification.source === DEMO_VALIDATION_SOURCE) {
            const response = {
                ...presentDemoBankValidation(verification),
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(200).json(response);
        }
        verification = await expireBankValidationIfOverdue(verification);
        const profile = await WithdrawalProfile.findOne({
            clientId: verification.clientId,
            websiteUsernameId: verification.websiteUsernameId
        });
        const account = findAccount(profile, verification.clabe);
        const eligibility = await assessAccount(profile, account);
        const response = {
            ...bankProviderAttribution(verification),
            trackingCode,
            validationStartedAt: verification.createdAt,
            accountVerificationId: String(verification._id),
            providerBillingAttemptId: verification.providerBillingAttemptId || null,
            transactionId: verification.originalTransactionId || verification.transactionId,
            status: verification.status,
            errorCode: verification.errorCode || null,
            ...bankTimeoutResponse(verification.errorCode),
            errorMessage: verification.errorMessage || null,
            retryAllowed: verification.status === "error" && NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode),
            billable: NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode) || ["pending", "initiating"].includes(verification.status) ? false : null,
            errorDate: verification.errorDate || null,
            errorTime: verification.errorTime || null,
            reconciliationRequired: verification.reconciliationRequired === true,
            rfcEvidence: verification.rfcEvidence,
            matchRfc: verification.matchRfc ?? null,
            matchRfcReason: verification.matchRfcReason || null,
            nameMatch: verification.nameMatch,
            nameMatchStatus: verification.nameMatchStatus,
            nameMatchScore: verification.nameMatchScore,
            nameMatchReason: verification.nameMatchReason,
            canWithdraw: isAccountReadyForWithdrawal(eligibility) && verification.status === "verified" && String(account?.accountVerificationId || "") === String(verification._id),
            requiresIdentityConfirmation: eligibility.evidence?.requiresIdentityConfirmation === true,
            eligibilityCode: eligibility.code,
            message: verification.status === "error" && verification.errorMessage
                ? verification.errorMessage : statusMessage(verification.status),
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        console.error("GET ACCOUNT VALIDATION ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            message: "No fue posible consultar la validación.",
            success: false,
            code: "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};
