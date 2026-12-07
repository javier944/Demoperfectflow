import { BANK_TIMEOUT_CODES, bankTimeoutResponse } from "../config/bankValidationDeadline.js";
import { expireBankValidationIfOverdue } from "../services/bankValidationTimeout.service.js";
import { prepareRiskLock, acquireRiskLock } from "../services/risk/withdrawalRisk.service.js";

import { isHistoricalNonProductionBank, hasNonProductionKyc } from "../config/realEvidence.js";
import { DEMO_VALIDATION_MESSAGE } from "../services/demoBankValidation.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
/** Responde a la ventana de verificación de cuenta y conserva el estado y los límites de la sesión. */

import crypto from "crypto";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import { countRecentBankAttempts, createBillableClabeValidation } from "../services/bankBilling.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { getKycName } from "../services/accountEligibility.service.js";
import { ensureManualVerification, recoverManualSessionAttempt, saveManualSessionError } from "../services/manualAttemptRecovery.service.js";
import { publicBaseUrl } from "../utils/publicUrl.js";
import { statusMessage, DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { SESSION_MINUTES, getSession, getProfile, findVerifiedAccount, getRegisteredAccounts, getPendingVerifications, getTrackingCode, getLinkedVerification, getRecentDepositVerification } from "../services/accountVerificationPortal.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";
/**
 * Abre una sesión para verificar una cuenta con los datos y permisos del cliente.
    */
export const createAccountVerificationSession = async (req, res) => {
    try {
        // Reutilizar la misma validación de URL que el portal de retiros.
        const portalBaseUrl = publicBaseUrl(req);
        const clientId = req.perfectFlowClientId;
        await assertCommercialCapabilityEnabled(clientId, { sessionId: "account_verification" });
        const {
            websiteUsernameId,
            customerName
        } = req.perfectFlowCustomer;
        const suppliedTracking = req.body?.trackingCode;
        const useRecentValidation = req.body?.useRecentValidation;
        if (suppliedTracking === undefined && useRecentValidation !== undefined && typeof useRecentValidation !== "boolean") {
            const error = new Error("Indica si se debe recuperar la validación del último depósito.");
            error.code = "INVALID_RECENT_VALIDATION_OPTION";
            error.status = 400;
            throw error;
        }
        if (suppliedTracking !== undefined && (typeof suppliedTracking !== "string" || !suppliedTracking.trim() || suppliedTracking.length > 128)) {
            const error = new Error("Indica un código de seguimiento válido.");
            error.code = "INVALID_TRACKING_CODE";
            error.status = 400;
            throw error;
        }
        const explicitVerification = suppliedTracking === undefined ? null : await AccountVerification.findOne({
            clientId,
            websiteUsernameId,
            trackingCode: suppliedTracking.trim()
        });
        if (suppliedTracking !== undefined && !explicitVerification) {
            const error = new Error("No encontramos la validación de este cliente.");
            error.code = "VERIFICATION_NOT_FOUND";
            error.status = 404;
            throw error;
        }
        const profile = await ensureWithdrawalProfile(clientId, websiteUsernameId, customerName);
        // Abrir la sesión no aprueba identidad, cuenta bancaria ni retiro.
        const identityPending = (!getKycName(profile) || hasNonProductionKyc(profile));
        const sessionId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + SESSION_MINUTES * 60 * 1000);
        const now = getDateTimeParts();
        await prepareRiskLock(clientId, websiteUsernameId);
        const { session, simulation } = await inTransaction(async dbSession => {
            await acquireRiskLock(clientId, websiteUsernameId, dbSession);
            const verification = explicitVerification || (useRecentValidation === true
                ? await getRecentDepositVerification(clientId, websiteUsernameId, dbSession)
                : null);
            const session = {
                sessionId,
                clientId,
                websiteUsernameId,
                customerName,
                status: verification && verification.status !== "initiating" ? verification.status : "pending",
                createdDate: now.date,
                createdTime: now.time,
                updatedDate: now.date,
                updatedTime: now.time,
                expiresAt,
                ...(verification ? {
                    linkedVerificationId: verification._id,
                    trackingCode: verification.trackingCode,
                    clabe: verification.clabe
                } : {})
            };
            await AccountVerificationSession.updateMany({
                clientId,
                websiteUsernameId,
                portalClosedAt: null,
                expiresAt: {
                    $gt: new Date()
                }
            }, {
                $set: {
                    portalClosedAt: new Date()
                }
            }, {
                session: dbSession
            });
            await AccountVerificationSession.create([session], {
                session: dbSession
            });
            return { session, simulation: isHistoricalNonProductionBank(verification) };
        });
        const response = {
            sessionId,
            status: session.status,
            ...(session.trackingCode ? { trackingCode: session.trackingCode, readOnly: true } : {}),
            ...(simulation ? { simulation: true, billable: false } : {}),
            verificationUrl: `${portalBaseUrl}/account-verification/${sessionId}`,
            expiresAt,
            identityPending,
            canWithdraw: false,
            message: simulation ? DEMO_VALIDATION_MESSAGE : session.trackingCode ? "Sesión abierta para consultar la validación bancaria existente." : identityPending
                ? "Sesión de verificación creada. Puedes consultar la cuenta; la aprobación final requiere completar la identidad."
                : "Sesión de verificación creada correctamente.",
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(201).json(response);
    } catch (error) {
        console.error("CREATE_ACCOUNT_VERIFICATION_SESSION_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: error.code || "ACCOUNT_SESSION_CREATE_ERROR",
            message: error.status ? error.message : "No fue posible iniciar la verificación bancaria.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(error.status || 500).json(response);
    }
};

/**
 * Prepara el estado que necesita el portal de verificación de cuentas.
    */

/**
 * Prepara el estado que necesita el portal de verificación de cuentas.
    */
export const getAccountVerificationPortalState = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session) {
            const response = {
                scenario: "expired",
                message: "La sesión no existe o ya expiró.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        res.locals.bankAttempts = await countRecentBankAttempts(session);
        req.monitorClientId = session.clientId;
        req.monitorCustomerId = session.websiteUsernameId;
        if (session.linkedVerificationId) {
            const verification = await getLinkedVerification(session);
            const status = isHistoricalNonProductionBank(verification) ? "review" : verification?.status === "initiating" ? "pending" : verification?.status;
            const response = {
                scenario: "linked_validation",
                status: status || "unavailable",
                errorCode: verification?.errorCode || null,
                ...bankTimeoutResponse(verification?.errorCode),
                trackingCode: session.trackingCode,
                clabeLast4: verification?.clabe?.slice(-4) || null,
                reconciliationRequired: verification?.reconciliationRequired === true,
                readOnly: true,
                ...(isHistoricalNonProductionBank(verification)
                    ? { simulation: true, billable: false, canWithdraw: false }
                    : {}),
                message: isHistoricalNonProductionBank(verification)
                    ? DEMO_VALIDATION_MESSAGE
                    : verification ? verification.errorMessage || statusMessage(status) : "La validación ya no está disponible.",
                success: Boolean(verification),
                code: verification ? "OK" : "VERIFICATION_NOT_FOUND",
                requestId: req.requestId,
                source: "perfect-flow",
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            };
            res.locals.processResult = response;
            return res.status(verification ? 200 : 404).json(response);
        }
        const attempt = await recoverManualSessionAttempt(session);
        const profile = await getProfile(session);
        const accounts = await getRegisteredAccounts(profile);
        const pendingVerifications = await getPendingVerifications(session);
        if (profile && profile.requiresCustomerService === true) {
            const response = {
                scenario: "customer_service",
                message: "La validación requiere revisión por Atención al Cliente.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (attempt && !attempt.trackingCode) {
            const response = {
                scenario: session.reconciliationRequired ? "verification_pending" : "server_error",
                status: session.status,
                sessionId: session.sessionId,
                providerAttemptId: attempt.id,
                trackingCode: null,
                code: session.lastErrorCode,
                message: session.lastErrorMessage,
                providerHttpStatus: session.providerHttpStatus,
                lastErrorDate: session.lastErrorDate,
                lastErrorTime: session.lastErrorTime,
                errorRequestId: session.lastErrorRequestId,
                reconciliationRequired: session.reconciliationRequired,
                accounts,
                pendingVerifications,
                success: true,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        let currentVerification = null;
        if (session.trackingCode) {
            currentVerification = await AccountVerification.findOne({
                trackingCode: session.trackingCode,
                clientId: session.clientId,
                websiteUsernameId: session.websiteUsernameId,
                clabe: session.clabe
            });
            currentVerification = await expireBankValidationIfOverdue(currentVerification);
        }
        if (currentVerification && currentVerification.status !== "pending" && session.status !== currentVerification.status) {
            const now = getDateTimeParts();
            session.status = currentVerification.status;
            session.completedDate = currentVerification.completedDate || currentVerification.errorDate || now.date;
            session.completedTime = currentVerification.completedTime || currentVerification.errorTime || now.time;
            session.updatedDate = now.date;
            session.updatedTime = now.time;
            await session.save();
        }
        if (currentVerification && currentVerification.status === "pending") {
            const response = {
                scenario: accounts.length > 0 ? "accounts" : "verification_pending",
                message: "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (currentVerification && currentVerification.status === "review") {
            const response = {
                scenario: "customer_service",
                status: "review",
                identityPending: (!getKycName(profile) || hasNonProductionKyc(profile)),
                canWithdraw: false,
                message: (!getKycName(profile) || hasNonProductionKyc(profile))
                    ? "La evidencia bancaria está registrada. Completa la identidad para evaluar la cuenta; todavía no está autorizada para retirar."
                    : "La coincidencia requiere revisión de Perfect Flow.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (currentVerification && currentVerification.status === "rejected") {
            const response = {
                scenario: accounts.length > 0 ? "accounts" : "rejected",
                message: currentVerification.errorMessage || "La cuenta bancaria no pudo ser verificada.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (currentVerification && currentVerification.status === "error") {
            const response = {
                scenario: accounts.length > 0 ? "accounts" : "server_error",
                status: "error",
                errorCode: currentVerification.errorCode || null,
                ...bankTimeoutResponse(currentVerification.errorCode),
                message: currentVerification.errorMessage || "No fue posible completar la verificación bancaria.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (accounts.length > 0) {
            const response = {
                scenario: "accounts",
                message: "Estas son las cuentas registradas del cliente y su estado de verificación.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (pendingVerifications.length > 0) {
            const response = {
                scenario: "verification_pending",
                message: "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const response = {
            scenario: "request_clabe",
            status: session.status,
            code: session.lastErrorCode || null,
            identityPending: (!getKycName(profile) || hasNonProductionKyc(profile)),
            canWithdraw: false,
            message: session.lastErrorMessage || ((!getKycName(profile) || hasNonProductionKyc(profile))
                ? "Ingresa la CLABE que deseas consultar. Puedes obtener evidencia bancaria ahora; la aprobación final requiere completar la identidad."
                : "Ingresa la CLABE que deseas verificar."),
            errorRequestId: session.lastErrorRequestId || null,
            accounts: [],
            pendingVerifications: [],
            success: true,
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        console.error("GET ACCOUNT VERIFICATION PORTAL STATE ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const providerError = String(error.code || "").startsWith("STP_");
        const knownBankError = typeof error.code === "string" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        const bankStatus = knownBankError ? error.status : providerError ? 502 : 500;
        const bankCode = knownBankError || providerError ? error.code : "BANK_OPERATION_FAILED";
        const bankMessage = knownBankError || providerError ? error.message : "No fue posible guardar o consultar la operación bancaria.";
        const response = {
            scenario: error.reconciliationRequired ? "verification_pending" : "server_error",
            providerAttemptId: error.attemptId || null,
            trackingCode: error.trackingCode || null,
            providerHttpStatus: error.providerHttpStatus || null,
            reconciliationRequired: error.reconciliationRequired === true,
            success: false,
            code: bankCode,
            message: bankMessage,
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(bankStatus).json(response);
    }
};

/**
 * Procesa la cuenta enviada desde el portal y conserva las comprobaciones bancarias existentes.
    */

/**
 * Procesa la cuenta enviada desde el portal y conserva las comprobaciones bancarias existentes.
    */
export const verifyAccountFromPortal = async (req, res) => {
    let session;
    let operationStarted = false;
    try {
        const sessionId = String(req.params.sessionId || "").trim();
        const clabe = String(req.body?.clabe || "").trim();
        session = await getSession(sessionId);
        if (!session) {
            const response = {
                scenario: "expired",
                message: "La sesión no existe o ya expiró.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (session.linkedVerificationId) {
            const response = {
                scenario: "linked_validation",
                code: "SESSION_READ_ONLY",
                message: "Esta sesión consulta la validación existente.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(409).json(response);
        }
        if (!/^\d{18}$/.test(clabe)) {
            const response = {
                scenario: "request_clabe",
                message: "La CLABE debe contener exactamente 18 números.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        res.locals.bankAttempts = await countRecentBankAttempts(session);
        req.monitorClientId = session.clientId;
        req.monitorCustomerId = session.websiteUsernameId;
        const profile = await getProfile(session);
        if (!profile) {
            const response = {
                scenario: "profile_not_found",
                message: "No se encontró el perfil del cliente.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (profile.requiresCustomerService === true) {
            const response = {
                scenario: "customer_service",
                message: "La validación requiere revisión por Atención al Cliente.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        // La evidencia bancaria puede obtenerse antes del KYC, sin autorizar retiros.
        const identityPending = (!getKycName(profile) || hasNonProductionKyc(profile));
        const recordedEvidence = identityPending ? await AccountVerification.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            clabe,
            source: { $ne: DEMO_VALIDATION_SOURCE }
        }).sort({ createdAt: -1, _id: -1 }) : null;
        const savedAccount = (profile.accounts || []).find(account => account.clabe === clabe);
        if (savedAccount?.withdrawalBlocked === true) {
            const response = {
                scenario: "customer_service",
                code: "ACCOUNT_MANUALLY_BLOCKED",
                canWithdraw: false,
                message: "La cuenta está bloqueada para retiro. No se realizó otra consulta bancaria.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        const verifiedAccount = await findVerifiedAccount(profile, clabe);
        if (verifiedAccount && !verifiedAccount.assessment.eligible) {
            const response = {
                scenario: "customer_service",
                code: verifiedAccount.assessment.code,
                alreadyVerified: true,
                canWithdraw: false,
                message: "La cuenta ya tiene evidencia bancaria. Requiere revisión de elegibilidad; no se realizó otra consulta.",
                accounts: await getRegisteredAccounts(profile),
                success: false,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        // Reservar con comparación del estado leído. Dos peticiones con CLABEs
        // distintas no pueden sobrescribir la sesión ni iniciar dos consultas.
        const previousClabe = session.clabe || null;
        const pendingOtherAccount = previousClabe && previousClabe !== clabe && (session.status === "pending" || session.reconciliationRequired);
        if (pendingOtherAccount) {
            const response = {
                code: "SESSION_VALIDATION_PENDING",
                scenario: "verification_pending",
                message: "La sesión ya tiene otra CLABE pendiente. Espera su resultado.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        const started = getDateTimeParts();
        const claimed = await AccountVerificationSession.findOneAndUpdate({
            _id: session._id,
            clabe: previousClabe,
            status: session.status,
            expiresAt: {
                $gt: new Date()
            }
        }, {
            $set: Object.assign({}, {
                clabe,
                status: "pending",
                updatedDate: started.date,
                updatedTime: started.time
            }, previousClabe !== clabe ? {
                trackingCode: null,
                providerBillingAttemptId: null,
                lastErrorCode: null,
                lastErrorMessage: null,
                reconciliationRequired: false,
                completedDate: null,
                completedTime: null
            } : {})
        }, {
            new: true
        });
        if (!claimed) {
            const response = {
                code: "SESSION_VALIDATION_PENDING",
                scenario: "verification_pending",
                message: "Otra solicitud actualizó la sesión. Consulta su estado antes de continuar.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        session = claimed;
        // Reutilizar evidencia pendiente de identidad no duplica la consulta ni su cargo.
        if (recordedEvidence?.bankEvidenceConfirmed === true && ["review", "verified"].includes(recordedEvidence.status)) {
            session.trackingCode = recordedEvidence.trackingCode || null;
            session.providerBillingAttemptId = recordedEvidence.providerBillingAttemptId || null;
            session.status = "review";
            session.reconciliationRequired = false;
            session.lastErrorCode = null;
            session.lastErrorMessage = null;
            const now = getDateTimeParts();
            session.completedDate = now.date;
            session.completedTime = now.time;
            session.updatedDate = now.date;
            session.updatedTime = now.time;
            await session.save();
            const response = {
                success: true,
                code: "BANK_EVIDENCE_PENDING_IDENTITY",
                scenario: "customer_service",
                status: "review",
                identityPending: true,
                canWithdraw: false,
                reused: true,
                accountVerificationId: String(recordedEvidence._id),
                trackingCode: recordedEvidence.trackingCode || null,
                bankProvider: recordedEvidence.bankProvider || null,
                message: "La evidencia bancaria ya está registrada. Completa la identidad para evaluar su aprobación; no se envió otra consulta.",
                requestId: req.requestId,
                source: "perfect-flow",
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            };
            res.locals.processResult = response;
            return res.status(200).json(response);
        }
        if (verifiedAccount) {
            // Reutilizar evidencia no produce consumo ni repara cargos históricos desde una pantalla.
            session.clabe = clabe;
            session.trackingCode = verifiedAccount.verification.trackingCode || null;
            session.providerBillingAttemptId = verifiedAccount.verification.providerBillingAttemptId || null;
            session.lastErrorCode = null;
            session.lastErrorMessage = null;
            session.reconciliationRequired = false;
            session.status = "verified";
            const now = getDateTimeParts();
            session.completedDate = now.date;
            session.completedTime = now.time;
            session.updatedDate = now.date;
            session.updatedTime = now.time;
            await session.save();
            const response = {
                scenario: "accounts",
                status: "verified",
                alreadyVerified: true,
                message: "La CLABE ya se encuentra verificada.",
                accounts: await getRegisteredAccounts(profile),
                pendingVerifications: await getPendingVerifications(session),
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const currentVerification = await expireBankValidationIfOverdue(await AccountVerification.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            clabe,
            $or: [{ status: "pending" }, ...(session.trackingCode ? [{
                trackingCode: session.trackingCode,
                status: "error",
                errorCode: { $in: BANK_TIMEOUT_CODES }
            }] : [])]
        }).sort({ createdAt: -1, _id: -1 }));
        if (currentVerification) {
            const pending = currentVerification.status === "pending";
            const timedOut = BANK_TIMEOUT_CODES.includes(currentVerification.errorCode);
            session.clabe = clabe;
            session.status = currentVerification.status;
            session.trackingCode = currentVerification.trackingCode;
            session.providerBillingAttemptId = currentVerification.providerBillingAttemptId || null;
            session.lastErrorCode = currentVerification.errorCode || null;
            session.lastErrorMessage = currentVerification.errorMessage || null;
            session.lastErrorDate = currentVerification.errorDate || null;
            session.lastErrorTime = currentVerification.errorTime || null;
            session.reconciliationRequired = currentVerification.reconciliationRequired === true;
            session.completedDate = currentVerification.completedDate || null;
            session.completedTime = currentVerification.completedTime || null;
            const now = getDateTimeParts();
            session.updatedDate = now.date;
            session.updatedTime = now.time;
            await session.save();
            if (!pending && !timedOut) return getAccountVerificationPortalState(req, res);

            const response = {
                scenario: pending ? "verification_pending" : "server_error",
                status: currentVerification.status,
                ...(timedOut ? {
                    ...bankTimeoutResponse(currentVerification.errorCode),
                    trackingCode: currentVerification.trackingCode || null,
                    canWithdraw: false
                } : {}),
                message: pending
                    ? "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente."
                    : "La validación bancaria venció. Abre una sesión nueva si necesitas iniciar otra comprobación.",
                success: pending,
                code: pending ? "OK" : currentVerification.errorCode,
                requestId: req.requestId,
                source: "perfect-flow",
                ...(Number.isInteger(res.locals?.bankAttempts) ? {
                    bankAttempts: res.locals.bankAttempts,
                    maximumAttempts: 5
                } : {})
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(pending ? 202 : 409).json(response);
        }
        operationStarted = true;
        const created = await createBillableClabeValidation(clabe, {
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            source: "manual",
            operationReference: session.sessionId,
            requestId: req.requestId,
            expectedBeneficiaryName: getKycName(profile) || profile.customerName || session.customerName
        });
        const trackingCode = getTrackingCode(created);
        res.locals.bankAttempts = await countRecentBankAttempts(session);
        session.trackingCode = trackingCode;
        session.providerBillingAttemptId = created.billingAttemptId || null;
        session.status = "pending";
        session.lastErrorCode = null;
        session.lastErrorMessage = null;
        session.reconciliationRequired = false;
        const now = getDateTimeParts();
        session.updatedDate = now.date;
        session.updatedTime = now.time;
        try {
            // El vínculo se guarda antes de crear la verificación para permitir su recuperación.
            await session.save();
            await ensureManualVerification(session, trackingCode, created.billingAttemptId);
        } catch {
            const error = new Error("La consulta ya fue enviada. Falta recuperar su registro local; no la envíes nuevamente.");
            error.code = "BANK_PERSISTENCE_PENDING";
            error.status = 503;
            error.attemptId = created.billingAttemptId;
            error.trackingCode = trackingCode;
            error.reconciliationRequired = true;
            throw error;
        }

        // El trabajador central concilia el aviso del proveedor y aplica el resultado de su consulta firmada.
        const response = {
            scenario: "verification_pending",
            sessionId: session.sessionId,
            trackingCode,
            providerAttemptId: session.providerBillingAttemptId,
            identityPending,
            canWithdraw: false,
            message: identityPending
                ? "La consulta bancaria está en proceso. Su resultado no aprobará la cuenta mientras falte identidad verificada."
                : "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(202).json(response);
    } catch (error) {
        console.error("VERIFY ACCOUNT FROM PORTAL ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const providerError = String(error.code || "").startsWith("STP_");
        const knownBankError = typeof error.code === "string" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        const bankStatus = knownBankError ? error.status : providerError ? 502 : 500;
        const bankCode = knownBankError || providerError ? error.code : "BANK_OPERATION_FAILED";
        const bankMessage = knownBankError || providerError ? error.message : "No fue posible guardar o consultar la operación bancaria.";
        if (session && operationStarted) {
            try {
                await saveManualSessionError(session, {
                    ...error,
                    code: bankCode,
                    message: bankMessage
                }, req.requestId);
            } catch (persistenceError) {
                console.error("MANUAL_SESSION_ERROR_SAVE_FAILED", {
                    sessionId: session.sessionId,
                    requestId: req.requestId,
                    attemptId: error.attemptId,
                    code: persistenceError.code || persistenceError.name
                });
            }
        }
        const response = {
            scenario: error.reconciliationRequired ? "verification_pending" : "server_error",
            providerAttemptId: error.attemptId || null,
            trackingCode: error.trackingCode || null,
            providerHttpStatus: error.providerHttpStatus || null,
            reconciliationRequired: error.reconciliationRequired === true,
            success: false,
            code: bankCode,
            message: bankMessage,
            requestId: req.requestId,
            source: "perfect-flow",
            ...(Number.isInteger(res.locals?.bankAttempts) ? {
                bankAttempts: res.locals.bankAttempts,
                maximumAttempts: 5
            } : {})
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(bankStatus).json(response);
    }
};
