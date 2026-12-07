export const DEMO_VALIDATION_MESSAGE = "Registro histórico de prueba; no acredita titularidad ni permite retirar. Solicita una comprobación bancaria real.";

// La bandera histórica nunca habilita simulación ni altera el proveedor bancario real.
export const demoBankValidationMode = () => null;

export const presentDemoBankValidation = verification => ({
    accountVerificationId: String(verification._id),
    transactionId: verification.transactionId,
    trackingCode: verification.trackingCode,
    validationStartedAt: verification.createdAt,
    status: "review",
    historicalStatus: verification.status || null,
    historicalNonProduction: true,
    bankProvider: verification.bankProvider || null,
    simulation: true,
    bankEvidenceConfirmed: false,
    canWithdraw: false,
    billable: false,
    retryAllowed: false,
    reconciliationRequired: verification.reconciliationRequired === true,
    message: DEMO_VALIDATION_MESSAGE,
});

