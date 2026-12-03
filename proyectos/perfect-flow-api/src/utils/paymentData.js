/** Solo interpretamos campos conocidos. Una CLABE receptora no demuestra quién depositó. */
export const extractDepositAccount = deposit => {
    const processor = typeof deposit.paymentProcessor === "string" ? deposit.paymentProcessor.trim().toLowerCase() : "";
    const conekta = processor === "conekta" ? deposit.paymentData?.data?.object?.payment_method : null;
    const belvo = processor === "belvo" ? deposit.paymentData?.paymentMethod : null;
    const candidates = [];
    if (typeof deposit.clabe === "string" && /^\d{18}$/.test(deposit.clabe.trim())) {
        candidates.push({ clabe: deposit.clabe.trim(), source: "deposit" });
    }
    if (conekta?.type === "spei" && typeof conekta.issuing_account_number === "string" && /^\d{18}$/.test(conekta.issuing_account_number.trim())) {
        candidates.push({ clabe: conekta.issuing_account_number.trim(), source: "processor_metadata" });
    }
    if (belvo?.type === "bank_account" && typeof belvo.details?.accountNumber === "string" && /^\d{18}$/.test(belvo.details.accountNumber.trim())) {
        candidates.push({ clabe: belvo.details.accountNumber.trim(), source: "processor_metadata" });
    }
    const numbers = new Set(candidates.map(candidate => candidate.clabe));
    if (numbers.size > 1) {
        return { clabe: null, source: null, beneficiaryName: null, conflict: true };
    }
    const declaredName = typeof deposit.beneficiaryName === "string" ? deposit.beneficiaryName.trim() : "";
    let processorName = "";
    if (conekta?.type === "spei" && typeof conekta.issuing_account_holder_name === "string") {
        processorName = conekta.issuing_account_holder_name.trim();
    }
    if (belvo?.type === "bank_account" && typeof belvo.details?.accountHolderName === "string") {
        processorName = belvo.details.accountHolderName.trim();
    }
    return {
        clabe: candidates[0]?.clabe || null,
        source: candidates[0]?.source || null,
        conflict: false,
        beneficiaryName: declaredName || processorName || null,
    };
};

// Metadata opcional: evitar persistir credenciales o datos de tarjeta innecesarios.
const sensitiveKeys = /^(authorization|api[-_]?key|secret|access[-_]?token|refresh[-_]?token|password|cvv|cvc|pan|card[-_]?number|client[-_]?secret)$/i;

/** Oculta datos de pago sensibles antes de exponer la información. */
export const redactPaymentData = value => {
    if (Array.isArray(value)) return value.map(redactPaymentData);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value)
            .filter(([key]) => !sensitiveKeys.test(key))
            .map(([key, child]) => [key, redactPaymentData(child)]));
    }
    return value;
};
