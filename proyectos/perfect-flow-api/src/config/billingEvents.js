// Identidad PLD real facturable; KYC externo, simulado, depositos y consultas de estado no generan cargos.
export const BILLING_EVENT_TYPES = ["rfc_calculation", "bank_account_verification", "manual_bank_account_verification", "withdrawal_management", "pld_identity_verification", "fiscal_rfc_validation"];

/**
 * Identifica el servicio que envió la CLABE a validate.
 * @param {string} source Origen persistido de la consulta: manual, external_validation o withdrawal.
 * @returns {string|null} Concepto bancario; null para evidencia del procesador u origen desconocido.
 * Importar un depósito con certeza nunca constituye una consulta bancaria facturable.
 */
export const bankBillingEventType = source => {
    if (source === "manual") return "manual_bank_account_verification";
    if (["external_validation", "withdrawal"].includes(source)) return "bank_account_verification";
    return null;
};
