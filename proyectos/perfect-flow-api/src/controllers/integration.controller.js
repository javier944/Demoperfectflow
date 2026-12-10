import { bankTimeoutResponse } from "../config/bankValidationDeadline.js";
import { expireBankValidationIfOverdue } from "../services/bankValidationTimeout.service.js";
/** Atiende consultas de integración de identidad y sesiones de retiro con el alcance del comercio autenticado. */
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import { createRiskWithdrawalSession } from "../services/risk/withdrawalRisk.service.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { hasNonProductionKyc, isHistoricalNonProductionBank } from "../config/realEvidence.js";
import { getLinkedVerification } from "../services/accountVerificationPortal.service.js";
import { recoverManualSessionAttempt } from "../services/manualAttemptRecovery.service.js";
import crypto from "crypto";
import { getDateTimeParts } from "../utils/dateTime.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import { assessAccount, getKycName, getEligibleAccounts, isAccountReadyForWithdrawal } from "../services/accountEligibility.service.js";
import { reevaluateWithdrawalNames } from "../services/withdrawalNameReevaluation.service.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { publicBaseUrl } from "../utils/publicUrl.js";
import { SESSION_MINUTES, isExpired } from "../services/integration.service.js";
import { requireWithdrawalPld } from "../services/withdrawalPld.service.js";
import { requireWithdrawalIdentity } from "../services/withdrawalIdentity.service.js";
import { readSessionCompositionOverview } from "../services/sessionCatalog.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";
/**
 * Crea la sesión de retiro con el contexto del cliente y las comprobaciones existentes.
  */
export const createWithdrawalSession = async (req, res) => {
    try {
        // Validar la dirección antes de guardar: un error de configuración no
        // debe crear una sesión inaccesible ni confiar en el encabezado Host.
        const portalBaseUrl = publicBaseUrl(req);
        const clientId = req.perfectFlowClientId;
        await assertCommercialCapabilityEnabled(clientId, { sessionId: "withdrawal" });
        const {
            websiteUsernameId,
            customerName
        } = req.perfectFlowCustomer;
        const approvedProfile = req.customerProfile || (await ensureWithdrawalProfile(clientId, websiteUsernameId, customerName));
        if (!getKycName(approvedProfile) || !approvedProfile?.kycProvider?.trim?.() || hasNonProductionKyc(approvedProfile)) {
            const response = {
                success: false,
                code: "KYC_REQUIRED",
                message: "Para proteger tu cuenta, primero necesitamos una verificación real de identidad. Completa la verificación para continuar.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(403).json(response);
        }

        // Recuperar el perfil por comercio y jugador conservando su identidad KYC.
        await ensureWithdrawalProfile(clientId, websiteUsernameId, customerName);

        // Recalcular aquí nameMatch con KYC actualizado y bancos ya consultados.
        // Reutiliza evidencia guardada; no hay otra consulta externa ni factura.
        const matchEvaluation = await reevaluateWithdrawalNames({
            clientId,
            websiteUsernameId,
            profile: approvedProfile
        });
        const accounts = await getEligibleAccounts(approvedProfile);

        // Un body del comercio NO puede promover un perfil a KYC verified.
        // La aprobación debe estar previamente persistida con su referencia.

        const sessionId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + SESSION_MINUTES * 60 * 1000);
        const created = await createRiskWithdrawalSession({
            sessionId,
            websiteUsernameId,
            clientId,
            customerName,
            matchEvaluation,
            expiresAt
        }, req.body || {}, req.get("Idempotency-Key"));
        const current = created.session;
        const response = {
            success: true,
            sessionId: current.sessionId,
            status: current.status,
            portalKey: current.portalKey || null,
            reused: created.reused,
            matchEvaluation: current.matchEvaluation,
            accounts,
            risk: created.transaction?.risk || null,
            canWithdraw: false,
            withdrawalUrl: `${portalBaseUrl}/withdrawal/${current.portalKey || current.sessionId}`,
            expiresAt: current.expiresAt,
            message: created.transaction?.risk?.customerMessage || "Selecciona una cuenta y pulsa Usar esta cuenta para confirmar tu solicitud.",
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(created.reused ? 200 : 201).json(response);
    } catch (error) {
        console.error("CREATE_WITHDRAWAL_SESSION_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: error.code || "WITHDRAWAL_SESSION_CREATE_ERROR",
            message: error.status ? error.message : "No fue posible iniciar la verificación del retiro.",
            ...(["PLD_WITHDRAWAL_REQUIRED", "WITHDRAWAL_IDENTITY_REQUIRED"].includes(error.code) ? { data: error.details, canWithdraw: false } : {}),
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(error.status || 500).json(response);
    }
};

/**
 * Consulta la sesión de retiro y devuelve su estado y los datos disponibles de la cuenta.
  */

/**
 * Consulta la sesión de retiro y devuelve su estado y los datos disponibles de la cuenta.
  */
export const getWithdrawalSession = async (req, res) => {
    try {
        const sessionId = String(req.params?.sessionId ?? "").trim();
        const session = await WithdrawalSession.findOne(Object.assign({}, {
            sessionId,
            clientId: req.perfectFlowClientId
        }, req.query?.websiteUsernameId !== undefined ? {
            websiteUsernameId: String(req.query.websiteUsernameId ?? "").trim()
        } : {}));
        if (!session) {
            const response = {
                success: false,
                code: "WITHDRAWAL_SESSION_NOT_FOUND",
                message: "Sesión de retiro no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (session.portalClosedAt && !session.withdrawalTransactionId) {
            const response = {
                success: false,
                status: "canceled",
                code: "SESSION_CLOSED",
                message: "Cerraste la sesión antes de confirmar el retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(410).json(response);
        }
        if (isExpired(session) && ["pending", "review"].includes(session.status)) {
            const response = {
                success: false,
                code: "WITHDRAWAL_SESSION_EXPIRED",
                status: "expired",
                message: "La sesión de retiro expiró.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(410).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        });
        if (session.status === "approved") {
            try {
                await requireWithdrawalPld(session.clientId, session.websiteUsernameId, profile, session);
                const account = profile?.accounts?.find(item => item.clabe === session.selectedAccount?.clabe);
                await requireWithdrawalIdentity(session, profile, account);
            }
            catch (error) {
                if (!["PLD_WITHDRAWAL_REQUIRED", "WITHDRAWAL_IDENTITY_REQUIRED"].includes(error.code)) throw error;
                const response = { success: false, code: error.code, message: error.message, data: error.details,
                    canWithdraw: false, requestId: req.requestId, source: "perfect-flow" };
                if (res.locals) res.locals.processResult = response;
                return res.status(403).json(response);
            }
        }
        const selected = session.selectedAccount?.clabe && profile?.accounts?.find(item => item.clabe === session.selectedAccount.clabe);
        const eligibility = session.status === "approved" && selected ? await assessAccount(profile, selected) : {
            eligible: false
        };
        if (session.status === "approved" && !isAccountReadyForWithdrawal(eligibility)) {
            const response = {
                status: "review",
                canWithdraw: false,
                code: "WITHDRAWAL_ACCOUNT_RECHECK_FAILED",
                reason: eligibility.code,
                message: "La cuenta dejó de cumplir las condiciones del retiro.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        const response = {
            success: true,
            sessionId: session.sessionId,
            websiteUsernameId: session.websiteUsernameId,
            status: session.status,
            canWithdraw: isAccountReadyForWithdrawal(eligibility),
            expiresAt: session.expiresAt,
            message: session.status === "approved" ? "Cuenta autorizada. Puedes continuar con el retiro." : "La verificación del retiro continúa pendiente.",
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        // Solo el canal autenticado del comercio recibe el análisis y el importe.
        if (session.withdrawalTransactionId) {
            const transaction = await WithdrawalTransaction.findOne({
                _id: session.withdrawalTransactionId,
                clientId: session.clientId
            }).lean();
            response.risk = transaction?.risk || null;
            response.withdrawalAmount = transaction?.amountCents == null ? null : transaction.amountCents / 100;
            response.currency = transaction?.currency || null;
            response.financialStatus = transaction?.status || null;
        }
        if (session.status === "review") response.message = response.risk?.customerMessage || "El comercio está revisando tu solicitud.";
        if (session.status === "rejected") response.message = response.risk?.customerMessage || "Contacta a Cuidado al Cliente para consultar el resultado de tu solicitud.";
        if (["completed", "failed", "canceled", "returned"].includes(session.status)) response.message = "El comercio notificó un resultado financiero para este retiro.";
        if (session.status === "approved" && session.selectedAccount) {
            response.account = {
                beneficiaryName: session.selectedAccount.beneficiaryName,
                name: session.selectedAccount.beneficiaryName,
                customerName: session.selectedAccount.customerName || getKycName(profile),
                bankName: session.selectedAccount.bankName,
                clabe: session.selectedAccount.clabe,
                rfc: session.selectedAccount.rfc || profile?.fiscalIdentity?.rfc || null,
                taxId: session.selectedAccount.taxId || null,
                matchRfc: session.selectedAccount.matchRfc ?? null,
                identityConfirmationMethod: session.selectedAccount.identityConfirmationMethod || null
            };
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        console.error("GET WITHDRAWAL SESSION ERROR:", error);
        const response = {
            success: false,
            code: "WITHDRAWAL_SESSION_GET_ERROR",
            message: "No fue posible consultar la sesión de retiro.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

// El backend de la empresa puede consultar el estado KYC guardado.
// Nunca se confía en un estado enviado desde el navegador.

/**
 * Devuelve el estado de identidad guardado; consultar no ejecuta una nueva verificación.
  */

// El backend de la empresa puede consultar el estado KYC guardado.
// Nunca se confía en un estado enviado desde el navegador.

/**
 * Devuelve el estado de identidad guardado; consultar no ejecuta una nueva verificación.
  */
export const getCustomerKycStatus = async (req, res) => {
    try {
        const websiteUsernameId = String(req.params.websiteUsernameId ?? "").trim();
        if (!websiteUsernameId) {
            const response = {
                success: false,
                code: "WEBSITE_USERNAME_ID_REQUIRED",
                message: "websiteUsernameId es requerido.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: req.perfectFlowClientId,
            websiteUsernameId
        }).select("webSiteKycStatus fiscalIdentity kycReferenceId kycProvider").lean();
        const historical = hasNonProductionKyc(profile);
        const alreadyVerified = !historical && profile?.webSiteKycStatus === "verified" &&
            Boolean(profile?.kycProvider?.trim?.() && getKycName(profile));
        const response = {
            success: true,
            websiteUsernameId,
            webSiteKycStatus: alreadyVerified ? "verified" :
                historical || profile?.webSiteKycStatus === "verified" ? "not_verified" : profile?.webSiteKycStatus ?? "not_verified",
            alreadyVerified,
            ...(historical ? { identityReverificationRequired: true } : {}),
            message: alreadyVerified ? "Tu identidad ya está verificada." : "Primero completa una verificación real de identidad con el comercio. Si necesitas ayuda, contacta a Cuidado al Cliente.",
            // Solo Perfect Flow entrega el nombre KYC; el comercio no lo inventa.
            customerName: alreadyVerified ? getKycName(profile) : null,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        console.error("GET CUSTOMER KYC STATUS ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            success: false,
            code: "KYC_STATUS_QUERY_ERROR",
            message: "No fue posible consultar el estado KYC.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

/** Consulta el resultado bancario del usuario y distingue el cierre de portal de una operación STP en curso. */
export const getAccountVerificationSession = async (req, res) => {
    try {
        const session = await AccountVerificationSession.findOne(Object.assign({}, {
            sessionId: String(req.params.sessionId ?? "").trim(),
            clientId: req.perfectFlowClientId
        }, req.query?.websiteUsernameId !== undefined ? {
            websiteUsernameId: String(req.query.websiteUsernameId ?? "").trim()
        } : {}));
        if (!session) {
            const response = {
                code: "SESSION_NOT_FOUND",
                message: "La sesión bancaria no existe.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (session.portalClosedAt && !session.trackingCode && !session.providerBillingAttemptId && session.status === "pending") {
            const response = {
                code: "SESSION_CLOSED",
                status: "canceled",
                message: "La sesión bancaria está cerrada.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(410).json(response);
        }
        // Reutilizar la misma evidencia que el portal; no reenviar la consulta bancaria.
        if (!session.linkedVerificationId && session.status !== "expired") {
            await recoverManualSessionAttempt(session);
        }
        let verification = session.linkedVerificationId
            ? await getLinkedVerification(session)
            : session.trackingCode ? await AccountVerification.findOne({
                clientId: session.clientId,
                websiteUsernameId: session.websiteUsernameId,
                trackingCode: session.trackingCode,
                clabe: session.clabe
            }) : null;
        verification = await expireBankValidationIfOverdue(verification);
        if (session.linkedVerificationId && !verification) {
            const response = {
                code: "VERIFICATION_NOT_FOUND",
                message: "La validación vinculada ya no está disponible.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(404).json(response);
        }
        // Reparación idempotente de una sesión histórica que quedó pending aun cuando
        // la verificación asociada terminó. El GET nunca inventa un éxito.
        const terminalStatuses = ["verified", "rejected", "review", "error"];
        if (session.status === "pending" && verification && terminalStatuses.includes(verification.status)) {
            const now = getDateTimeParts();
            const completedDate = verification.completedDate || now.date;
            const completedTime = verification.completedTime || now.time;
            await AccountVerificationSession.updateOne({
                _id: session._id,
                status: "pending"
            }, {
                $set: {
                    status: verification.status,
                    completedDate,
                    completedTime,
                    updatedDate: now.date,
                    updatedTime: now.time
                }
            });
            session.status = verification.status;
            session.completedDate = completedDate;
            session.completedTime = completedTime;
        }
        const status = session.linkedVerificationId && verification.status !== "initiating"
            ? verification.status : session.status;
        const isFinished = terminalStatuses.includes(status);
        if (!isFinished && isExpired(session) || session.status === "expired") {
            if (session.status !== "expired") {
                const now = getDateTimeParts();
                session.status = "expired";
                session.updatedDate = now.date;
                session.updatedTime = now.time;
                await session.save();
            }
            const response = {
                status: "expired",
                code: "SESSION_EXPIRED",
                sessionId: session.sessionId,
                canWithdraw: false,
                message: "La sesión bancaria expiró.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(410).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        });
        const account = profile?.accounts?.find(item => item.clabe === session.clabe);
        const eligibility = await assessAccount(profile, account);
        const historicalBank = isHistoricalNonProductionBank(verification);
        const response = {
            sessionId: session.sessionId,
            websiteUsernameId: session.websiteUsernameId,
            status: historicalBank ? "review" : status,
            clabe: session.clabe,
            canWithdraw: !historicalBank && !session.linkedVerificationId && status === "verified" && isAccountReadyForWithdrawal(eligibility),
            requiresIdentityConfirmation: eligibility.evidence?.requiresIdentityConfirmation === true,
            providerBillingAttemptId: session.providerBillingAttemptId || null,
            trackingCode: session.trackingCode || null,
            ...(session.linkedVerificationId ? { readOnly: true } : {}),
            ...bankTimeoutResponse(verification?.errorCode || session.lastErrorCode),
            ...(historicalBank ? { historicalNonProductionEvidence: true, billable: false,
                ...(verification?.source === DEMO_VALIDATION_SOURCE ? { simulation: true } : {}) } : {}),
            reconciliationRequired: verification?.reconciliationRequired === true || session.reconciliationRequired === true,
            lastError: session.lastErrorCode || verification?.errorCode ? {
                code: verification?.errorCode || session.lastErrorCode,
                message: verification?.errorMessage || session.lastErrorMessage,
                date: session.lastErrorDate,
                time: session.lastErrorTime,
                requestId: session.lastErrorRequestId,
                providerHttpStatus: session.providerHttpStatus
            } : null,
            eligibilityCode: eligibility.code,
            nameMatch: verification?.nameMatch ?? null,
            nameMatchStatus: verification?.nameMatchStatus ?? null,
            nameMatchScore: verification?.nameMatchScore ?? null,
            nameMatchReason: verification?.nameMatchReason ?? null,
            verificationId: verification ? String(verification._id) : null,
            completedDate: session.completedDate,
            completedTime: session.completedTime,
            expiresAt: session.expiresAt,
            message: historicalBank ? "La evidencia histórica no acredita una cuenta bancaria real. Solicita una nueva comprobación con un proveedor habilitado." : session.lastErrorMessage || verification?.errorMessage || (status === "verified" ? "Verificación bancaria finalizada." : "Consulta bancaria en proceso o revisión."),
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
        console.error("GET ACCOUNT SESSION ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            message: "No fue posible consultar la sesión bancaria.",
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

/** Catálogo de las capacidades reales habilitadas por esta versión; validar no ejecuta el pago. */
export const getCapabilities = async (req, res) => {
    let composition = null;
    if (req.perfectFlowClientId) {
        try {
            composition = await readSessionCompositionOverview(req.perfectFlowClientId);
        } catch (error) {
            console.error("CAPABILITIES_READ_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
            const errResponse = {
                success: false,
                code: "CAPABILITIES_UNAVAILABLE",
                capabilitiesStatus: "unknown",
                services: null,
                sessions: null,
                message: "No fue posible consultar la configuración vigente de servicios y sesiones del comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = errResponse;
            return res.status(503).json(errResponse);
        }
    }
    const response = {
        capabilitiesStatus: composition ? "available" : "unknown",
        withdrawalMethods: [{
            id: "bank_transfer",
            label: "Transferencia bancaria",
            currency: "MXN"
        }],
        paymentExecution: "merchant_backend",
        profileEndpoint: "/api/v1/accounts/profile",
        ...(composition ? {
            commercialPolicyVersion: composition.commercialPolicyVersion,
            services: composition.individualServices.map(({ id, label, category, kind, endpoint, integrated, contracted, enabled, configured, observedStatus, dependencies, mandatoryInSessions, notes }) => ({
                id, label, category, kind, endpoint, integrated, contracted, enabled, configured, observedStatus, dependencies,
                ...(Array.isArray(mandatoryInSessions) && mandatoryInSessions.length ? { mandatoryInSessions } : {}),
                notes
            })),
            sessions: composition.sessions.map(({ id, block, label, executionModel, executionModelLabel, endpoint, aliasEndpoint, statusEndpoint, stepEndpoint, closeEndpoint, livenessEndpoint, policyVersion, contracted, enabled, configured, coverageStatus, requiresDeposit, requiresWithdrawal, createsPldExpedient, independentFromPld, requiredServices, conditionalServices, mandatoryServices, composition: sessionComposition, warnings, notes }) => ({
                id,
                ...(block ? { block } : {}),
                label,
                ...(executionModel ? { executionModel } : {}),
                ...(executionModelLabel ? { executionModelLabel } : {}),
                endpoint,
                ...(aliasEndpoint ? { aliasEndpoint } : {}),
                statusEndpoint,
                ...(stepEndpoint ? { stepEndpoint } : {}),
                ...(closeEndpoint ? { closeEndpoint } : {}),
                ...(livenessEndpoint ? { livenessEndpoint } : {}),
                policyVersion, contracted, enabled, configured, coverageStatus, requiresDeposit, requiresWithdrawal, createsPldExpedient, independentFromPld, requiredServices, conditionalServices,
                ...(Array.isArray(mandatoryServices) ? { mandatoryServices } : {}),
                ...(sessionComposition ? { composition: sessionComposition } : {}),
                warnings, notes
            }))
        } : {}),
        message: "PerfectFlow comprueba la identidad y la cuenta; el backend del comercio ejecuta y confirma el retiro.",
        success: true,
        code: "OK",
        requestId: req.requestId,
        source: "perfect-flow"
    };
    if (res.locals) {
        res.locals.processResult = response;
    }
    return res.status(200).json(response);
};
