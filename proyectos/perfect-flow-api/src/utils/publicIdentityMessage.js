// Mensajes de portales para titulares. Los codigos y registros internos conservan al proveedor.
const providerReference = /\b(?:Amazon(?:[ \t]+Web[ \t]+Services|[ \t]+AWS)?|AWS|Textract|Rekognition|Face[ \t]+Liveness|Verificamex|STP)\b|\b(?:AWS|VERIFICAMEX|STP)_[A-Z0-9_]+\b|\b(?:[a-z0-9-]+\.)*(?:amazonaws\.com|aws\.amazon\.com|verificamex\.com|validacionidentidad\.com)\b/i;
const configurationCodes = new Set(["AWS_IDENTITY_DISABLED", "AWS_NOT_CONFIGURED", "AWS_LIVENESS_CAPTURE_UNAVAILABLE",
    "AWS_STREAM_CREDENTIALS_INVALID", "PLD_WEBHOOK_INVALID", "PLD_NOT_AWS_SESSION"]);

/** Conserva mensajes accionables y evita exponer nombres o detalles de infraestructura al titular. */
export function publicIdentityMessage(error, fallback = "No fue posible completar la comprobación de identidad.") {
    const message = typeof error?.message === "string" ? error.message.trim() : "";
    if (!message || /(?:https?:\/\/|www\.)\S+/i.test(message)) return fallback;
    if (!providerReference.test(message)) return message;
    if (configurationCodes.has(error.code)) return "La comprobación de identidad no está disponible por el momento. Contacta al comercio.";
    if (error.code === "AWS_TIMEOUT") return "Se agotó el tiempo de comunicación. Consulta el estado antes de repetir la comprobación.";
    if (error.code === "AWS_CONNECTION_NOT_SENT") return "No fue posible iniciar la comunicación con el servicio de identidad.";
    if (error.code === "AWS_WITHDRAWAL_PORTAL_REQUIRED") return "Completa la identidad dentro de la sesión de retiro de Perfect Flow.";
    return fallback;
}
