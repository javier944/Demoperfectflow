// La identidad PLD real es un concepto separado del KYC externo.
export const BILLING_EVENT_TYPES = [
    "rfc_calculation",
    "bank_account_verification",
    "manual_bank_account_verification",
    "withdrawal_management",
    "pld_identity_verification",
    "pld_identity_verification_aws",
    "fiscal_rfc_validation",
    "identity_ocr_front",
    "identity_ocr_back",
    "identity_ocr_front_internal",
    "identity_ocr_back_internal",
    "identity_ocr_front_aws",
    "identity_ocr_back_aws",
    "identity_face_comparison",
    "identity_face_liveness",
    "identity_ine_nominal",
    "identity_curp_renapo",
    "identity_fiscal_rfc_validation",
    "identity_verification_session"
];
export const BILLING_EVENT_LABELS = {
    rfc_calculation: "Cálculo de RFC",
    bank_account_verification: "Verificación bancaria automática",
    manual_bank_account_verification: "Verificación bancaria manual",
    withdrawal_management: "Gestión de retiro",
    pld_identity_verification: "Validación de identidad PLD",
    pld_identity_verification_aws: "Validación de identidad PLD (AWS)",
    fiscal_rfc_validation: "Consulta de datos fiscales SAT",
    identity_ocr_front: "OCR frontal INE (independiente)",
    identity_ocr_back: "OCR reverso INE (independiente)",
    identity_ocr_front_internal: "OCR frontal INE (motor interno)",
    identity_ocr_back_internal: "OCR reverso INE (motor interno)",
    identity_ocr_front_aws: "OCR frontal INE (respaldo Amazon AWS)",
    identity_ocr_back_aws: "OCR reverso INE (respaldo Amazon AWS)",
    identity_face_comparison: "Comparación facial (independiente)",
    identity_face_liveness: "Prueba de vida (independiente)",
    identity_ine_nominal: "Consulta INE Lista Nominal (independiente)",
    identity_curp_renapo: "Consulta CURP RENAPO (independiente)",
    identity_fiscal_rfc_validation: "Consulta SAT (independiente)",
    identity_verification_session: "Sesión compuesta de identidad (paquete)"
};
export const BILLING_CURRENCY = "USD";
