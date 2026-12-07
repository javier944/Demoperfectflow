/** Mensajes para el cliente. Los códigos originales permanecen en la API y la auditoría. */
export function accountStatus(status) {
    return ({
        verified: "Cuenta verificada", approved: "Cuenta aprobada",
        pending: "Verificación en proceso", initiating: "Iniciando verificación",
        review: "Cuenta en revisión", rejected: "Cuenta no disponible para retirar",
        error: "No pudimos completar la verificación", expired: "La verificación venció",
        blocked: "Cuenta no disponible para retirar"
    })[status] || "Cuenta pendiente de verificación";
}

export function isBankValidationTimeout(code, category) {
    return category === "time_out" ||
        ["BANK_VALIDATION_TIMEOUT_5M", "BANK_VALIDATION_TIMEOUT_10M"].includes(code);
}

export function accountIssue(account = {}) {
    const reason = account.reason || account.nameMatchReason || account.errorCode || account.eligibilityCode;
    const status = account.status || account.verificationStatus;
    if (reason === "BANK_ACCOUNT_DATA_CONFLICT") {
        return "Los datos de la cuenta necesitan una aclaración. Contacta al comercio antes de volver a validar.";
    }
    if (reason === "ACCOUNT_REJECTED_BY_REVIEW") {
        return "El comercio no autorizó esta cuenta tras revisarla. Contacta a Cuidado al Cliente para aclarar el resultado.";
    }
    if (["BANK_TAX_ID_INVALID", "PROCESSOR_TAX_ID_INVALID", "KYC_FISCAL_DATA_INVALID"].includes(reason)) {
        return "No pudimos confirmar la información fiscal. El comercio debe revisar los datos antes de continuar.";
    }
    if ((reason === "possible_spelling_difference" || reason === "MINOR_NAME_REVIEW_REQUIRED") && status === "review") {
        if (account.canCollectIdentityEvidence === true && account.reviewVerificationId) {
            return "Hay una diferencia de escritura en tu nombre. Confirma tu identidad aquí para que el comercio revise tus datos, sin validar otra cuenta.";
        }
        return "Hay una diferencia de escritura en tu nombre. El comercio debe revisar tus datos. No necesitas validar otra cuenta para solicitar la revisión.";
    }
    if (["conflicting_name_parts", "BANK_NAME_MISMATCH", "NAME_MISMATCH"].includes(reason)) {
        return "Esta cuenta no coincide con tu nombre. Para retirar, valida una cuenta a tu nombre.";
    }
    if (["BANK_RFC_KYC_MISMATCH", "BANK_RFC_KYC_PROVIDER_MISMATCH", "RFC_MISMATCH", "TAX_ID_MISMATCH", "NAME_FISCAL_CONTRADICTION"].includes(reason)) {
        return "Los datos fiscales de esta cuenta no coinciden con los tuyos. Contacta a Cuidado al Cliente.";
    }
    if (isBankValidationTimeout(account.errorCode || reason, account.errorCategory)) {
        return "El banco tardó más de lo esperado. Consulta el estado antes de volver a intentarlo.";
    }
    if (reason === "PROVIDER_ERROR" || status === "error") {
        return "No pudimos completar la consulta al banco. Consulta el estado o pide ayuda a Cuidado al Cliente.";
    }
    if (["pending", "initiating"].includes(status)) {
        return "Estamos verificando tu cuenta. Espera el resultado antes de volver a intentarlo.";
    }
    if (status === "expired") {
        return "La verificación venció. Abre una nueva sesión para continuar.";
    }
    if (status === "blocked") {
        return "Esta cuenta no está disponible para retirar. Contacta a Cuidado al Cliente.";
    }
    if (["exact_match", "same_words_different_order"].includes(reason) && ["verified", "approved"].includes(status)) {
        return "El nombre de esta cuenta coincide con tu identidad verificada.";
    }
    if (status === "rejected") {
        return "No pudimos validar esta cuenta. Valida otra a tu nombre o contacta a Cuidado al Cliente.";
    }
    if (status === "review") {
        return "Necesitamos confirmar los datos de esta cuenta. Pide al comercio revisar tu caso; no es necesario validar otra cuenta.";
    }
    return "Necesitamos confirmar los datos de esta cuenta. Valida una cuenta a tu nombre o contacta a Cuidado al Cliente.";
}
