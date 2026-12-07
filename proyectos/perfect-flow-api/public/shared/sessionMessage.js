const providerName = /\b(?:(?:Amazon(?:[\s_-]+(?:Web[\s_-]+Services|AWS))?|AWS)(?:[\s_-]+(?:Rekognition|Textract))?|Rekognition|Textract|Face[\s_-]*Liveness|STP|Sumb?[\s_-]*sub|Mercado[\s_-]*Pago|Conekta|Verificamex|Safe[\s_-]*Onboarding|Stripe)\b/i;
const providerMethod = new RegExp("[ \\t]+mediante[ \\t]+" + providerName.source, "gi");
const providerReference = new RegExp(providerName.source, "gi");
const providerCode = /\b(?:AWS|AMAZON|VERIFICAMEX|STP|REKOGNITION|TEXTRACT)_[A-Z\d_]+\b/gi;
const bankUnavailableMessage = "La verificación bancaria no está disponible por el momento.";

/** Devuelve el mensaje de la sesión con indicaciones comprensibles para el cliente. */
export function sessionMessage(value) {
    if (typeof value !== "string") return "";
    if (/(?:https?:\/\/|www\.|(?:\/withdrawal|\/account-verification)\/)[^\s]+/i.test(value) ||
        /\b(?:[a-z\d-]+\.)*(?:verificamex\.com|validacionidentidad\.com|amazonaws\.com|aws\.amazon\.com)\b/i.test(value)) {
        return "Consulta el estado de tu sesión. Si necesitas ayuda, contacta a Cuidado al Cliente.";
    }
    return value
        .replace(providerCode, "comprobación externa")
        .replace(providerMethod, "")
        .replace(
            /\b(?:Depósito registrado\.\s*)?La verificación bancaria está deshabilitada(?:\.|$)/gi,
            (message) => /^Depósito/i.test(message) ? `El depósito se registró. ${bankUnavailableMessage}` : bankUnavailableMessage,
        )
        .replace(providerReference, (_name, position) => position === 0 ? "El servicio externo" : "el servicio externo");
}

/** Conserva el mensaje utilizable sin identificar al proveedor ni exponer enlaces técnicos. */
export function sessionErrorMessage(error) {
    return sessionMessage(error?.message) || "No fue posible confirmar la operación.";
}

/** Conserva el banco registrado y usa una etiqueta genérica cuando llega el nombre del proveedor. */
export function sessionBankName(value) {
    if (typeof value !== "string") return "";
    return providerName.test(value) ? "Institución bancaria" : value;
}
