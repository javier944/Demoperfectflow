import { expireBankValidationIfOverdue } from "./bankValidationTimeout.service.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
/** Prepara el estado y las reglas de la sesión de verificación bancaria. */
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import DepositTransaction from "../models/DepositTransaction.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { providerTrackingCode } from "../services/bankBilling.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { assessAccount, getKycName } from "../services/accountEligibility.service.js";
/** Reglas y operaciones compartidas de accountVerificationPortal. Los controladores conservan el contrato HTTP. */
export const SESSION_MINUTES = 20;

/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
 */

/**
 * Obtiene la sesión solicitada y aplica sus comprobaciones existentes.
 */
export const getSession = async sessionId => {
    const session = await AccountVerificationSession.findOne({
        sessionId
    });
    if (!session || session.portalClosedAt) {
        return null;
    }
    if (session.expiresAt.getTime() <= Date.now()) {
        if (session.status === "pending") {
            const now = getDateTimeParts();
            await AccountVerificationSession.updateOne({
                sessionId,
                status: "pending"
            }, {
                $set: {
                    status: "expired",
                    updatedDate: now.date,
                    updatedTime: now.time
                }
            });
        }
        return null;
    }
    return session;
};

/**
 * Obtiene el perfil asociado al contexto de la sesión.
 */
export const getProfile = async session => {
    return WithdrawalProfile.findOne({
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId
    });
};

/** Mantiene el vínculo exacto de una sesión de seguimiento dentro de su comercio y cliente. */
export const getLinkedVerification = async session => {
    const verification = await AccountVerification.findOne({
        _id: session.linkedVerificationId,
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId,
        trackingCode: session.trackingCode
    });
    return expireBankValidationIfOverdue(verification);
};

/** Recupera la validación del último depósito, incluso si reutilizó evidencia previa. */
export const getRecentDepositVerification = async (clientId, websiteUsernameId, session) => {
    const owner = { clientId, websiteUsernameId };
    const [deposit] = await DepositTransaction.find(owner)
        .sort({ recordedAt: -1, _id: -1 }).limit(1).session(session);
    if (!deposit) return null;

    const reference = deposit.bankVerificationId
        ? { _id: deposit.bankVerificationId }
        : { transactionId: deposit.transactionId };
    const verification = await AccountVerification.findOne({ ...owner, ...reference }).session(session);
    return verification?.trackingCode?.trim() ? verification : null;
};

/**
 * Busca una cuenta que ya cumple el estado de verificación requerido.
 */
export const findVerifiedAccount = async (profile, clabe) => {
    const account = (profile?.accounts || []).find(item => item.clabe === clabe);
    // Evidencia bancaria y elegibilidad son conceptos separados. Un bloqueo fiscal
    // o administrativo no se resuelve repitiendo una consulta al banco.
    const latest = await AccountVerification.findOne({
        clientId: profile.clientId,
        websiteUsernameId: profile.websiteUsernameId,
        clabe,
        source: { $ne: DEMO_VALIDATION_SOURCE }
    }).sort({
        createdAt: -1,
        _id: -1
    });
    if (!latest || latest.status !== "verified") {
        return null;
    }
    return {
        account,
        verification: latest,
        assessment: await assessAccount(profile, account)
    };
};

// Mostrar TODAS las cuentas registradas, incluso cuando todavía no son
// elegibles para retirar. Esta lista es informativa: nunca concede permisos.

/**
 * Obtiene las cuentas registradas que puede mostrar el portal.
 */

export const getRegisteredAccounts = async profile => {
    if (!profile) {
        return [];
    }
    return Promise.all((profile.accounts || []).map(async account => {
        const assessment = await assessAccount(profile, account);
        const evidence = assessment.evidence || {};
        const identityRequired = evidence.requiresIdentityConfirmation === true;
        return {
            beneficiaryName: account.beneficiaryName || null,
            customerName: getKycName(profile),
            bankName: account.bankName || null,
            clabe: account.clabe,
            rfc: profile.fiscalIdentity?.rfc || null,
            rfcSource: evidence.rfcSource || profile.fiscalIdentity?.rfcSource || "calculated",
            verificationStatus: account.verificationStatus || "unverified",
            verificationMethod: account.verificationMethod || null,
            canWithdraw: assessment.eligible && !identityRequired,
            eligibilityCode: assessment.code,
            matchRfc: evidence.matchRfc ?? account.matchRfc ?? null,
            matchRfcReason: evidence.matchRfcReason || null,
            requiresIdentityConfirmation: identityRequired,
            verifiedDate: account.verifiedDate || null,
            verifiedTime: account.verifiedTime || null
        };
    }));
};

/**
 * Consulta las verificaciones pendientes del perfil correspondiente.
 */
export const getPendingVerifications = async session => {
    const verifications = await AccountVerification.find({
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId,
        status: "pending"
    }).sort({
        createdAt: -1
    });
    const current = await Promise.all(verifications.map(expireBankValidationIfOverdue));
    return current.filter(verification => verification.status === "pending").map(verification => ({
        verificationId: String(verification._id),
        clabe: verification.clabe,
        beneficiaryName: verification.reportedBeneficiaryName || verification.expectedBeneficiaryName || null,
        bankName: verification.bankName || null,
        verificationStatus: "pending"
    }));
};

/**
 * Obtiene el código de seguimiento disponible en la operación.
 */
export const getTrackingCode = result => {
    return providerTrackingCode(result) || "";
};

/**
 * Abre una sesión para verificar una cuenta con los datos y permisos del cliente.
 */
