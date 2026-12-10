// Identidad PLD real facturable; KYC externo, simulado, depositos y consultas de estado no generan cargos.
export const BILLING_EVENT_TYPES = [
    "rfc_calculation",
    "bank_account_verification",
    "manual_bank_account_verification",
    "withdrawal_management",
    "pld_identity_verification",
    "pld_identity_verification_aws",
    "pld_identity_verification_internal",
    "fiscal_rfc_validation",
    "identity_ocr_front",
    "identity_ocr_back",
    "identity_ocr_front_internal",
    "identity_ocr_back_internal",
    "identity_ocr_front_aws",
    "identity_ocr_back_aws",
    "identity_face_comparison",
    "identity_face_liveness",
    "identity_face_comparison_internal",
    "identity_face_liveness_internal",
    "identity_face_comparison_aws",
    "identity_face_liveness_aws",
    "identity_ine_nominal",
    "identity_curp_renapo",
    "identity_fiscal_rfc_validation",
    "identity_verification_session",
    "name_matching",
    "ine_document_math"
];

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
