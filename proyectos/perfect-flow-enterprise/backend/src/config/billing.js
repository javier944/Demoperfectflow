// La identidad PLD real es un concepto separado del KYC externo.
export const BILLING_EVENT_TYPES = [
    "rfc_calculation",
    "bank_account_verification",
    "manual_bank_account_verification",
    "withdrawal_management", "pld_identity_verification", "fiscal_rfc_validation"
];
export const BILLING_EVENT_LABELS = {
    rfc_calculation: "Cálculo de RFC",
    bank_account_verification: "Verificación bancaria automática",
    manual_bank_account_verification: "Verificación bancaria manual",
    withdrawal_management: "Gestión de retiro",
    pld_identity_verification: "Validación de identidad PLD",
    fiscal_rfc_validation: "Consulta de datos fiscales SAT"
};
export const BILLING_CURRENCY = "USD";
