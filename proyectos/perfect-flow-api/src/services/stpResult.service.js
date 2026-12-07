import { NON_BILLABLE_BANK_ERRORS, bankValidationOverdue } from "../config/bankValidationDeadline.js";
import { expireBankValidation } from "./bankValidationTimeout.service.js";
import { recordVerificationCharge } from "./bankBilling.service.js";
import StpCep from "../models/StpCep.js";
import StpPennyTest from "../models/StpPennyTest.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames } from "../utils/nameComparison.js";
import { getKycName } from "./accountEligibility.service.js";
import { compareBankRfc, describeRfcEvidence } from "./rfcWithdrawalMatch.service.js";
import { writeNameDecision, saveVerifiedAccount } from "./depositVerification.service.js";

/**
 * Aplica exclusivamente evidencia persistida por la consulta firmada. Ignora nombres enviados en órdenes o callbacks.
 * Cuenta, perfil y sesiones cambian en una transacción; los reenvíos no revierten decisiones administrativas.
 */
export const applyStpEvidence = async trackingCode => {
    return inTransaction(async session => {
        const evidence = await StpCep.findOne({
            claveRastreo: trackingCode,
            source: "signed_order_query"
        }).select("+sello").session(session);
        if (!evidence) return null;
        const order = await StpPennyTest.findById(evidence.attemptId).session(session);
        if (!order) return null;
        const billing = await ProviderBillingAttempt.findOne({
            clientId: order.clientId,
            websiteUsernameId: order.websiteUsernameId,
            clabe: order.clabe,
            bankProvider: "stp",
            $or: [{
                operationKey: order.idempotencyKey
            }, {
                operationReference: order.idempotencyKey
            }]
        }).session(session);
        let verification = await AccountVerification.findOne({
            clientId: order.clientId,
            websiteUsernameId: order.websiteUsernameId,
            clabe: order.clabe,
            $or: [{
                trackingCode
            }, {
                _id: order.accountVerificationId || billing?.verificationId || null
            }]
        }).session(session);
        if (!verification || (verification.bankProvider && verification.bankProvider !== "stp")) return null; // El recuperador vincula primero los envíos cuyo guardado se interrumpió.
        const receivedAt = new Date();
        if (bankValidationOverdue(verification, receivedAt)) {
            verification = await expireBankValidation(verification._id, receivedAt, {
                transactionSession: session, provider: "stp", providerAttemptId: billing?.id,
            }) || verification;
        }
        if (NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode)) {
            // Conservar la evidencia de STP sin convertir una respuesta tardía en aprobación.
            verification.bankDataMatchesClabe = evidence.clabe === verification.clabe;
            verification.verifiedBeneficiaryName = evidence.nombreCep || null;
            verification.bankName = evidence.bankName || verification.bankName;
            verification.reconciliationRequired = false;
            await verification.save({ session });
            await StpPennyTest.updateOne({ _id: order._id }, { $set: { evidenceAppliedAt: new Date() } }, { session });
            if (billing) await ProviderBillingAttempt.updateOne({ id: billing.id }, { $set: {
                activeClaim: false, status: "completed", billingState: "not_billable", verificationId: verification._id
            } }, { session });
            return verification;
        }
        const returned = ["returned", "cancelled"].includes(evidence.transferStatus);
        if (!returned && (evidence.transferStatus !== "liquidated" || !evidence.nombreCep || !evidence.sello)) return null;
        if (verification.bankEvidenceConfirmed && !returned) return verification;
        if (returned && verification.errorCode === "STP_TRANSFER_NOT_COMPLETED") return verification;
        const profile = await WithdrawalProfile.findOne({
            clientId: order.clientId,
            websiteUsernameId: order.websiteUsernameId
        }).session(session);
        if (!profile) return null;
        const now = getDateTimeParts();
        verification.trackingCode = trackingCode;
        verification.bankProvider = "stp";
        verification.providerBillingAttemptId = billing?.id || verification.providerBillingAttemptId;
        verification.bankDataMatchesClabe = evidence.clabe === verification.clabe;
        // El CEP del conector de pruebas se archiva como historial, nunca como titularidad real.
        verification.bankEvidenceConfirmed = false;
        verification.verifiedBeneficiaryName = evidence.nombreCep;
        verification.taxId = evidence.rfcCep;
        verification.reconciliationRequired = false;
        verification.errorCode = returned ? "STP_TRANSFER_NOT_COMPLETED" : null;
        verification.errorMessage = returned ? "La comprobación bancaria no se completó. Contacta a Cuidado al Cliente." : null;
        const kycName = getKycName(profile);
        const comparison = compareNames(kycName || verification.expectedBeneficiaryName, evidence.nombreCep || "");
        writeNameDecision(verification, comparison);
        const fiscal = compareBankRfc(profile, null, verification);
        verification.matchRfc = fiscal.matchRfc;
        verification.matchRfcReason = fiscal.reason;
        verification.rfcEvidence = describeRfcEvidence(profile, fiscal, verification);
        verification.status = returned ? "error" : "review";
        verification.completedDate = now.date;
        verification.completedTime = now.time;
        if (verification.status === "verified") {
            saveVerifiedAccount(profile, {
                clabe: order.clabe,
                beneficiaryName: evidence.nombreCep,
                taxId: evidence.rfcCep,
                matchRfc: fiscal.matchRfc,
                trackingCode,
                accountVerificationId: verification._id,
                transactionId: verification.originalTransactionId || verification.transactionId,
                source: verification.source,
                verificationMethod: "stp_cep",
                verifiedDate: now.date,
                verifiedTime: now.time,
                paymentProcessor: verification.paymentProcessor
            });
        } else {
            const account = profile.accounts.find(item => item.clabe === order.clabe);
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
            clientId: order.clientId,
            websiteUsernameId: order.websiteUsernameId,
            trackingCode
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
        await StpPennyTest.updateOne({
            _id: order._id
        }, {
            $set: {
                evidenceAppliedAt: new Date()
            }
        }, {
            session
        });
        if (billing) await ProviderBillingAttempt.updateOne({
            _id: billing._id
        }, {
            $set: {
                activeClaim: false,
                status: "completed",
                providerEvidenceAppliedAt: billing.providerEvidenceAppliedAt || new Date(),
                billingState: billing.billingState === "registered" ? "registered" : "not_billable",
                verificationId: verification._id
            }
        }, {
            session
        });
        await recordVerificationCharge(verification, now, session, evidence.transferStatus);
        return verification;
    });
};
