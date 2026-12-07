import { endpoints } from "./guides/endpoints.js";

/** Ejemplos de respuestas que verifican las pruebas del contrato bancario. */
const bankSessionExamples = [
    {
        "id": "cuenta-sesion-creada",
        "endpointId": "banco-crear",
        "request": {
            "websiteUsernameId": "{{websiteUsernameId}}",
            "customerName": "{{customerName}}"
        },
        "response": {
            "sessionId": "a111ca93-e07c-4dc4-8133-1f63bf9e9245",
            "status": "pending",
            "verificationUrl": "http://localhost:4000/account-verification/a111ca93-e07c-4dc4-8133-1f63bf9e9245",
            "expiresAt": "2026-10-31T18:00:00.000Z",
            "identityPending": true,
            "canWithdraw": false,
            "message": "Sesión de verificación creada. Puedes consultar la cuenta; la aprobación final requiere completar la identidad.",
            "success": true,
            "code": "OK",
            "requestId": "ejemplo-requestId",
            "source": "perfect-flow"
        },
        "httpStatus": 201
    },
    {
        "id": "validacion-tiempo-agotado",
        "endpointId": "cuenta-consultar",
        "request": null,
        "response": {
            "bankProvider": "verificamex",
            "evidenceProvider": null,
            "decisionEngine": "perfectflow",
            "providerPolicyVersion": 0,
            "primaryProvider": "verificamex",
            "fallbackUsed": false,
            "trackingCode": "ejemplo-trackingCode",
            "validationStartedAt": "2026-10-31T17:40:00.000Z",
            "accountVerificationId": "507f1f77bcf86cd799439011",
            "providerBillingAttemptId": "ejemplo-providerBillingAttemptId",
            "transactionId": "{{transactionId}}",
            "status": "error",
            "errorCode": "BANK_VALIDATION_TIMEOUT_5M",
            "errorCategory": "time_out",
            "errorMessage": "La validación bancaria no obtuvo un resultado definitivo en cinco minutos.",
            "retryAllowed": true,
            "billable": false,
            "errorDate": "2026-10-31",
            "errorTime": "11:45:00",
            "reconciliationRequired": true,
            "rfcEvidence": {
                "source": null,
                "externalRfcAvailable": false,
                "customerConfirmed": false,
                "confirmationReferenceId": null,
                "confirmationDate": null,
                "confirmationTime": null
            },
            "matchRfc": null,
            "matchRfcReason": null,
            "nameMatch": null,
            "nameMatchStatus": null,
            "nameMatchScore": null,
            "nameMatchReason": null,
            "canWithdraw": false,
            "requiresIdentityConfirmation": false,
            "eligibilityCode": "ACCOUNT_NOT_FOUND",
            "message": "La validación bancaria no obtuvo un resultado definitivo en cinco minutos.",
            "success": true,
            "code": "OK",
            "requestId": "ejemplo-requestId",
            "source": "perfect-flow"
        },
        "httpStatus": 200
    }
];

export const guide = { endpoints, bankSessionExamples };
