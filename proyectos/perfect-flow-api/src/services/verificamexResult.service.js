import { NON_BILLABLE_BANK_ERRORS, bankValidationOverdue } from "../config/bankValidationDeadline.js";
import { expireBankValidation } from "./bankValidationTimeout.service.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import VerificamexEvidence from "../models/VerificamexEvidence.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames } from "../utils/nameComparison.js";
import { getKycName } from "./accountEligibility.service.js";
import { compareBankRfc, describeRfcEvidence } from "./rfcWithdrawalMatch.service.js";
import { writeNameDecision, saveVerifiedAccount } from "./depositVerification.service.js";
import { recordVerificationCharge } from "./bankBilling.service.js";

/**
  * Aplica evidencia persistida por el GET autenticado. Reutiliza las comparaciones actuales de nombre/RFC.
  * Guarda verificación, cuenta, sesión e intento en una sola transacción; nunca envía otro POST.
  */
export const applyVerificamexEvidence = async attemptId => {
    return inTransaction(async session => {
        const attempt = await ProviderBillingAttempt.findOne({
            id: attemptId,
            bankProvider: "verificamex",
            orderAccepted: true
        }).session(session);
        if (!attempt || attempt.providerEvidenceAppliedAt) return null;
        const evidence = await VerificamexEvidence.findOne({
            attemptId,
            trackingCode: attempt.trackingCode,
            source: "authenticated_provider_query"
        }).session(session);
        if (!evidence || evidence.clientId !== attempt.clientId || evidence.websiteUsernameId !== attempt.websiteUsernameId) return null;
        const finished = ["FINISHED", "FINALIZADO"].includes(evidence.status);
        const failed = ["FAILED", "ERROR", "CANCELLED", "CANCELED"].includes(evidence.status);
        if (!finished && !failed) return null;
        // FINISHED sin identidad bancaria no constituye aprobación; continúa la conciliación del UUID.
        if (finished && (!evidence.clabe || !evidence.beneficiaryName)) return null;
        const owner = {
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            clabe: attempt.clabe
        };
        let verification = await AccountVerification.findOne({
            ...owner,
            bankProvider: "verificamex",
            $or: [{
                providerBillingAttemptId: attempt.id
            }, {
                _id: attempt.verificationId || null
            }]
        }).session(session);
        if (!verification && attempt.source === "withdrawal") {
            // Los retiros anteriores guardaban el UUID y el intento, pero omitían el proveedor.
            verification = await AccountVerification.findOne({
                ...owner,
                source: "withdrawal",
                status: "pending",
                bankProvider: null,
                providerBillingAttemptId: attempt.id,
                trackingCode: attempt.trackingCode
            }).session(session);
        }
        if (!verification || verification.trackingCode && verification.trackingCode !== attempt.trackingCode) return null;
        if (verification.bankEvidenceConfirmed || verification.manuallyAuthorized || verification.decisionSource === "manual") return null;
        const receivedAt = new Date();
        if (bankValidationOverdue(verification, receivedAt)) {
            verification = await expireBankValidation(verification._id, receivedAt, {
                transactionSession: session, provider: "verificamex", providerAttemptId: attempt.id,
            }) || verification;
        }
        if (NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode)) {
            // La evidencia tardía queda asociada al intento original; no habilita la cuenta.
            verification.bankDataMatchesClabe = finished ? evidence.clabe === verification.clabe : null;
            verification.verifiedBeneficiaryName = finished ? evidence.beneficiaryName : null;
            verification.bankName = evidence.bankName || null;
            verification.reconciliationRequired = false;
            await verification.save({ session });
            await ProviderBillingAttempt.updateOne({ id: attempt.id }, { $set: {
                providerEvidenceAppliedAt: new Date(), activeClaim: false,
                status: "completed", billingState: "not_billable", verificationId: verification._id,
                providerStatus: evidence.status
            } }, { session });
            return verification;
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId
        }).session(session);
        if (!profile) return null;
        const now = getDateTimeParts();
        const matchesClabe = evidence.clabe === verification.clabe;
        verification.trackingCode = attempt.trackingCode;
        verification.bankProvider = attempt.bankProvider;
        verification.providerBillingAttemptId = attempt.id;
        verification.providerPolicy = attempt.providerPolicy;
        verification.fallbackUsed = attempt.fallbackUsed;
        verification.bankDataMatchesClabe = finished ? matchesClabe : null;
        verification.bankEvidenceConfirmed = finished && matchesClabe;
        verification.verifiedBeneficiaryName = finished ? evidence.beneficiaryName : null;
        verification.taxId = finished ? evidence.taxId : null;
        verification.bankName = evidence.bankName;
        verification.reconciliationRequired = false;
        verification.errorCode = failed ? "VERIFICAMEX_VALIDATION_NOT_COMPLETED" : null;
        verification.errorMessage = failed ? "El proveedor confirmó que la comprobación no se completó." : null;
        const kycName = getKycName(profile);
        const comparison = compareNames(kycName || verification.expectedBeneficiaryName, evidence.beneficiaryName || "");
        writeNameDecision(verification, comparison);
        const fiscal = compareBankRfc(profile, null, verification);
        verification.matchRfc = fiscal.matchRfc;
        verification.matchRfcReason = fiscal.reason;
        verification.rfcEvidence = describeRfcEvidence(profile, fiscal, verification);
        verification.status = failed ? "error" : !matchesClabe ? "rejected" : !kycName ? "review" : comparison.decision === "no_match" || fiscal.matchRfc === false ? "rejected" : comparison.decision === "review" ? "review" : "verified";
        verification.completedDate = now.date;
        verification.completedTime = now.time;
        if (failed) {
            verification.errorDate = now.date;
            verification.errorTime = now.time;
        }
        if (verification.status === "verified") {
            saveVerifiedAccount(profile, {
                clabe: verification.clabe,
                beneficiaryName: evidence.beneficiaryName,
                taxId: evidence.taxId,
                bankName: evidence.bankName,
                matchRfc: fiscal.matchRfc,
                trackingCode: attempt.trackingCode,
                accountVerificationId: verification._id,
                transactionId: verification.originalTransactionId || verification.transactionId,
                source: verification.source,
                verificationMethod: "verificamex_penny_test",
                verifiedDate: now.date,
                verifiedTime: now.time,
                paymentProcessor: verification.paymentProcessor
            });
        } else {
            const account = profile.accounts.find(item => item.clabe === verification.clabe);
            if (account && String(account.accountVerificationId || "") === String(verification._id)) {
                account.canWithdraw = false;
                account.verificationStatus = verification.status;
            }
        }
        await verification.save({
            session
        });
        await profile.save({
            session
        });
        await AccountVerificationSession.updateMany({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            trackingCode: attempt.trackingCode
        }, {
            $set: {
                status: verification.status,
                reconciliationRequired: false,
                completedDate: now.date,
                completedTime: now.time,
                updatedDate: now.date,
                updatedTime: now.time
            }
        }, {
            session
        });
        await ProviderBillingAttempt.updateOne({
            id: attempt.id
        }, {
            $set: {
                activeClaim: false,
                status: "completed",
                verificationId: verification._id,
                providerEvidenceAppliedAt: new Date(),
                providerQueryLastError: null
            }
        }, {
            session
        });
        // Usa la clave y el evento comercial originales; actualizar evidencia no crea un segundo cargo.
        await recordVerificationCharge(verification, now, session, evidence.status);
        return verification;
    });
};
