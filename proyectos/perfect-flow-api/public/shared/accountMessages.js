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
    if (["conflicting_name_parts", "BANK_NAME_MISMATCH", "NAME_MISMATCH"].includes(reason)) {
        return "Esta cuenta no coincide con tu nombre. Para retirar, valida una cuenta a tu nombre.";
    }
    if (["BANK_RFC_KYC_MISMATCH", "BANK_RFC_KYC_PROVIDER_MISMATCH", "RFC_MISMATCH"].includes(reason)) {
        return "Los datos fiscales de esta cuenta no coinciden con los tuyos. Contacta a Cuidado al Cliente.";
    }
    if (isBankValidationTimeout(account.errorCode || reason, account.errorCategory)) {
        return "El banco tardó más de lo esperado. Consulta el estado antes de volver a intentarlo.";
    }
    if (reason === "PROVIDER_ERROR" || account.status === "error") {
        return "No pudimos completar la consulta al banco. Consulta el estado o pide ayuda a Cuidado al Cliente.";
    }
    if (["pending", "initiating"].includes(account.status)) {
        return "Estamos verificando tu cuenta. Espera el resultado antes de volver a intentarlo.";
    }
    if (account.status === "expired") {
        return "La verificación venció. Abre una nueva sesión para continuar.";
    }
    if (account.status === "blocked") {
        return "Esta cuenta no está disponible para retirar. Contacta a Cuidado al Cliente.";
    }
    if (["exact_match", "same_words_different_order"].includes(reason) && ["verified", "approved"].includes(account.status)) {
        return "El nombre de esta cuenta coincide con tu identidad verificada.";
    }
    if (account.status === "rejected") {
        return "No pudimos validar esta cuenta. Valida otra a tu nombre o contacta a Cuidado al Cliente.";
    }
    return "Necesitamos confirmar los datos de esta cuenta. Valida una cuenta a tu nombre o contacta a Cuidado al Cliente.";
}
