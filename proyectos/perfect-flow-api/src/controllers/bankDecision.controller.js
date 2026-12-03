import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
/** Aplica la decisión de revisión bancaria con su motivo, operador y evidencia asociada. */
import { recordMerchantAction } from "../services/merchantAction.service.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames } from "../utils/nameComparison.js";
import { getKycName, assessAccount, isAccountReadyForWithdrawal } from "../services/accountEligibility.service.js";
import DepositTransaction from "../models/DepositTransaction.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { findAccount, getProcessorEvidence, saveVerifiedAccount } from "../services/depositVerification.service.js";
/**
 * Guarda el perfil necesario para continuar con la verificación bancaria.
  */

// Solo la operación interna de Perfect Flow puede resolver estados dudosos.
// El comercio no puede cambiar status mediante sus peticiones de depósito.

/**
 * Registra la decisión administrativa y sus evidencias sobre una verificación.
  */

// Solo la operación interna de Perfect Flow puede resolver estados dudosos.
// El comercio no puede cambiar status mediante sus peticiones de depósito.

/**
 * Registra la decisión administrativa y sus evidencias sobre una verificación.
  */
export const setVerificationDecision = async (req, res) => {
    try {
        const status = String(req.body?.status || "").trim().toLowerCase();
        const reason = String(req.body?.authorizationReason || "").trim();
        if (!["verified", "review", "rejected"].includes(status)) {
            const response = {
                code: "INVALID_DECISION_STATUS",
                message: "status debe ser verified, review o rejected.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (reason.length < 12) {
            const response = {
                code: "DECISION_REASON_REQUIRED",
                message: "Explica el motivo de la decisión con al menos 12 caracteres.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const verification = await AccountVerification.findOne({
            _id: req.params.verificationId,
            clientId: req.perfectFlowClientId,
            source: { $ne: DEMO_VALIDATION_SOURCE }
        });
        if (!verification) {
            const response = {
                code: "VERIFICATION_NOT_FOUND",
                message: "La verificación no fue encontrada.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: verification.clientId,
            websiteUsernameId: verification.websiteUsernameId
        });
        if (!profile) {
            const response = {
                code: "PROFILE_NOT_FOUND",
                message: "No existe el perfil asociado.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        const now = getDateTimeParts();
        if (status === "verified") {
            const externalEvidenceMissing = verification.source !== "payment_processor" &&
                (verification.bankEvidenceConfirmed !== true || !["stp", "verificamex"].includes(verification.bankProvider));
            if (externalEvidenceMissing || verification.bankDataMatchesClabe === false || !verification.verifiedBeneficiaryName || !/^\d{18}$/.test(verification.clabe) || !verification.trackingCode && verification.source !== "payment_processor") {
                const response = {
                    code: "INSUFFICIENT_BANK_EVIDENCE",
                    message: "Faltan datos bancarios confiables para aprobar.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(422).json(response);
            }
            const kycName = getKycName(profile);
            if (!kycName) {
                const response = {
                    code: "KYC_EVIDENCE_REQUIRED",
                    message: "Completa la identidad KYC antes de autorizar esta cuenta.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(422).json(response);
            }
            // Resolver una duda no equivale a saltarse la evidencia del depósito.
            if (verification.source === "payment_processor") {
                const deposit = await DepositTransaction.findOne({
                    clientId: verification.clientId,
                    websiteUsernameId: verification.websiteUsernameId,
                    transactionId: verification.originalTransactionId || verification.transactionId
                });
                const evidence = await getProcessorEvidence(deposit);
                if (!evidence || evidence.clabe !== verification.clabe || evidence.processor !== verification.paymentProcessor || compareNames(evidence.beneficiaryName, verification.verifiedBeneficiaryName).decision !== "match") {
                    const response = {
                        code: "PROVIDER_EVIDENCE_CONFLICT",
                        message: "La evidencia del procesador no respalda la verificación.",
                        success: false,
                        requestId: req.requestId,
                        source: "perfect-flow"
                    };
                    if (res.locals) {
                        res.locals.processResult = response;
                    }
                    return res.status(422).json(response);
                }
            }
            saveVerifiedAccount(profile, {
                beneficiaryName: verification.verifiedBeneficiaryName,
                taxId: verification.taxId,
                bankName: verification.bankName,
                clabe: verification.clabe,
                verificationMethod: "backoffice",
                accountVerificationId: String(verification._id),
                transactionId: verification.originalTransactionId || verification.transactionId,
                paymentProcessor: verification.paymentProcessor,
                paymentReferenceId: verification.paymentReferenceId,
                trackingCode: verification.trackingCode,
                source: verification.source,
                authorizationReason: reason,
                authorizedBy: req.backofficeOperatorId,
                authorizedDate: now.date,
                authorizedTime: now.time,
                verifiedDate: now.date,
                verifiedTime: now.time
            });
            profile.requiresCustomerService = false;
            // El comercio asume la excepción; no se modifica la evidencia del match.
            verification.manuallyAuthorized = true;
        } else {
            verification.manuallyAuthorized = false;
            const account = findAccount(profile, verification.clabe);
            if (account && account.accountVerificationId === String(verification._id)) {
                account.canWithdraw = false;
                account.verificationStatus = status;
            }
        }
        const before = verification.status;
        const previousDecisionCount = verification.decisionHistory.length;
        verification.previousStatus = before;
        verification.decisionHistory.push({
            previousStatus: before,
            status,
            reason,
            operatorId: req.backofficeOperatorId,
            decidedAt: new Date()
        });
        verification.status = status;
        verification.decisionSource = "backoffice";
        verification.authorizationReason = reason;
        verification.authorizedBy = req.backofficeOperatorId;
        verification.authorizedDate = now.date;
        verification.authorizedTime = now.time;
        verification.completedDate = now.date;
        verification.completedTime = now.time;
        // La decisión, su auditoría y la cuenta deben confirmarse juntas.
        // Un fallo de persistencia no puede dejar una aprobación parcial.
        await inTransaction(async mongoSession => {
            const current = await AccountVerification.findById(verification._id).session(mongoSession);
            if (!current || current.decisionHistory.length !== previousDecisionCount || current.status !== before) {
                const error = new Error("La cuenta cambió mientras decidías. Consulta su estado actual.");
                error.status = 409;
                error.code = "VERIFICATION_CHANGED";
                throw error;
            }
            await recordMerchantAction({
                actionId: `bank-decision:${verification._id}:${previousDecisionCount + 1}`,
                clientId: verification.clientId,
                websiteUsernameId: verification.websiteUsernameId,
                action: "bank_account_decided",
                operator: req.backofficeOperatorId,
                reason,
                entityType: "verification",
                entityId: String(verification._id),
                clabe: verification.clabe,
                before: {
                    status: before
                },
                after: {
                    status,
                    manuallyAuthorized: verification.manuallyAuthorized,
                    source: "backoffice",
                    verificationSource: verification.source
                }
            }, mongoSession);
            await verification.save({
                session: mongoSession
            });
            await profile.save({
                session: mongoSession
            });
            await AccountVerificationSession.updateMany({
                clientId: verification.clientId,
                websiteUsernameId: verification.websiteUsernameId,
                trackingCode: verification.trackingCode,
                clabe: verification.clabe
            }, {
                $set: {
                    status,
                    completedDate: now.date,
                    completedTime: now.time,
                    updatedDate: now.date,
                    updatedTime: now.time
                }
            }, {
                session: mongoSession
            });
        });
        const response = {
            status,
            previousStatus: before,
            decisionSource: "backoffice",
            canWithdraw: status === "verified" && isAccountReadyForWithdrawal(await assessAccount(profile, findAccount(profile, verification.clabe))),
            accountVerificationId: String(verification._id),
            message: "Decisión registrada por Perfect Flow.",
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
        if (error.name === "CastError") {
            const response = {
                code: "INVALID_ID",
                message: "El identificador no es válido.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        console.error("ACCOUNT_DECISION_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: error.code || "BANK_DECISION_ERROR",
            message: error.status ? error.message : "No fue posible guardar la decisión. Contacta a Cuidado al Cliente.",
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
