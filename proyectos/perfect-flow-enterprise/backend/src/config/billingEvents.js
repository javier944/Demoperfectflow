// Catálogo de servicios que realiza Perfect Flow. Recibir el KYC externo no es un cargo.
export const BILLING_EVENT_TYPES = [
    "rfc_calculation",
    "bank_account_verification",
    "manual_bank_account_verification",
    "withdrawal_management", "pld_identity_verification", "fiscal_rfc_validation"
];

/** Selecciona un único concepto bancario según el proceso que envió la consulta. */
export const bankBillingEventType = source => {
    return source === "manual" ? "manual_bank_account_verification" : "bank_account_verification";
};
