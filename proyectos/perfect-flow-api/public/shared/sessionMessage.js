const providerName = /\b(?:STP|Sumb?[\s_-]*sub|Mercado[\s_-]*Pago|Conekta|Verificamex|Stripe)\b/i;
const providerMethod = new RegExp("[ \\t]+mediante[ \\t]+" + providerName.source, "gi");
const providerReference = new RegExp(providerName.source, "gi");
const bankUnavailableMessage = "La verificación bancaria no está disponible por el momento.";

/** Devuelve el mensaje de la sesión con indicaciones comprensibles para el cliente. */
export function sessionMessage(value) {
    if (typeof value !== "string") return "";
    if (/(?:https?:\/\/|www\.|(?:\/withdrawal|\/account-verification)\/)[^\s]+/i.test(value)) {
        return "Consulta el estado de tu sesión. Si necesitas ayuda, contacta a Cuidado al Cliente.";
    }
    return value
        .replace(providerMethod, "")
        .replace(
            /\b(?:Depósito registrado\.\s*)?La verificación bancaria está deshabilitada(?:\.|$)/gi,
            (message) => /^Depósito/i.test(message) ? `El depósito se registró. ${bankUnavailableMessage}` : bankUnavailableMessage,
        )
        .replace(providerReference, (_name, position) => position === 0 ? "El servicio externo" : "el servicio externo");
}

/** Conserva el banco registrado y usa una etiqueta genérica cuando llega el nombre del proveedor. */
export function sessionBankName(value) {
    if (typeof value !== "string") return "";
    return providerName.test(value) ? "Institución bancaria" : value;
}
