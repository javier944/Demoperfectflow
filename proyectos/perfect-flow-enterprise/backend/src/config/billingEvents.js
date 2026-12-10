// Catálogo de servicios que realiza Perfect Flow. Recibir el KYC externo no es un cargo.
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

/** Selecciona un único concepto bancario según el proceso que envió la consulta. */
export const bankBillingEventType = source => {
    return source === "manual" ? "manual_bank_account_verification" : "bank_account_verification";
};
