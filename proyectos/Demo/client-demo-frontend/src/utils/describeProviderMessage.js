export function describeProviderMessage(message) {
    return String(message ?? "")
        .replace(/dep\u00f3sito registrado\.\s*(?=la verificaci\u00f3n bancaria mediante)/gi, "El dep\u00f3sito se registr\u00f3. ")
        .replace(/la verificaci\u00f3n bancaria mediante (?:STP|Verificamex) est\u00e1 deshabilitada\.?/gi,
            "La verificaci\u00f3n bancaria no est\u00e1 disponible por el momento.")
        .replace(/\b(?:STP|Verificamex|Sum[\s_-]*sub|Sumbsub|Stripe|Mercado[\s_-]*Pago|Conekta|Truora)\b/gi, "el proveedor")
        .replace(/\bde el proveedor\b/gi, "del proveedor")
        .replace(/\ba el proveedor\b/gi, "al proveedor")
        .replace(/(^|[.!?]\s+)el proveedor\b/gi, "$1El proveedor");
}

export function describeUnstartedBankValidation(result) {
    const validation = result?.validation || result;
    if (validation?.trackingCode || result?.trackingCode) return "";

    const code = validation?.code || result?.code;
    if (code === "VERIFICAMEX_NOT_CONFIGURED") {
        return "Falta configurar la credencial bancaria en PerfectFlow API. La validación quedará disponible cuando se active la credencial.";
    }
    if (code === "STP_DISABLED" || code === "BANK_PROVIDER_DISABLED") {
        return "La verificación bancaria no se inició porque el conector está deshabilitado. No se generó un código de seguimiento.";
    }
    if (validation?.validationStarted === false) {
        return "La verificación bancaria no se inició. No se generó un código de seguimiento.";
    }
    return "";
}
