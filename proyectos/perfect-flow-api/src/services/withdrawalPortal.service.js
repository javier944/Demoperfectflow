/** Determina el estado de la sesión de retiro según la evidencia de identidad y de sus cuentas. */
/** Resuelve el estado de la sesión y las cuentas elegibles para el portal de retiro. */

import { withdrawalSession } from "../services/session.service.js";
import AccountVerification from "../models/AccountVerification.js";
import { expireBankValidationIfOverdue } from "./bankValidationTimeout.service.js";
import { providerTrackingCode } from "../services/bankBilling.service.js";
import { getEligibleAccounts } from "../services/accountEligibility.service.js";
/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
  */

/** Reglas y operaciones compartidas de withdrawalPortal. Los controladores conservan el contrato HTTP. */

/** Recupera la sesión y distingue entre inexistente (404) y expirada (410). */
export const getSession = withdrawalSession;

/** Conserva el error de sesión sin convertirlo en un fallo interno del servidor. */

/**
 * Busca la cuenta correspondiente dentro del perfil recibido.
  */
export const findAccount = (profile, clabe) => {
    if (!profile || !profile.accounts) {
        return null;
    }
    return profile.accounts.find(account => account.clabe === clabe) || null;
};

// Solo mostrar cuentas que pasan las verificaciones de identidad y evidencia.

export const getVerifiedAccounts = getEligibleAccounts;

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
        verificationStatus: "pending",
        canWithdraw: false
    }));
};

/**
 * Obtiene el código de seguimiento disponible en la operación.
  */
export const getTrackingCode = result => {
    return providerTrackingCode(result) || "";
};

/**
 * Obtiene el estado de la sesión y las opciones disponibles para el portal de retiro.
  */
