/** Una excepción pertenece a la verificación y exige decisión, operador y motivo. */
export const hasManualBankAuthorization = verification =>
    verification?.status === "verified" &&
    verification.decisionSource === "backoffice" &&
    verification.manuallyAuthorized === true &&
    Boolean(String(verification.authorizedBy ?? "").trim()) &&
    String(verification.authorizationReason ?? "").trim().length >= 12;
