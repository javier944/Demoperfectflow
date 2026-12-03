/** Oculta credenciales, URLs de sesión y datos personales innecesarios en el detalle técnico de la demostración. */
export const redactDemoDetails = (value, key = "") => {
    if (
        /password|secret|token|authorization|api.?key|firma|sello|sessionId|Url|sessionContext/i.test(
            key,
        )
    )
        return "[protegido]";
    if (key === "path" && typeof value === "string")
        return value.split("?")[0].replace(/[a-f0-9-]{24,}/gi, "[referencia]");
    if (value instanceof Array) return value.map((item) => redactDemoDetails(item));
    if (value && typeof value === "object") {
        const result = {};
        for (const [name, child] of Object.entries(value)) {
            if (/currency|moneda|divisa/i.test(name)) continue;
            result[name] = redactDemoDetails(child, name);
        }
        return result;
    }
    if (typeof value === "string" && /clabe|cuenta/i.test(key)) return "•••• " + value.slice(-4);
    if (
        typeof value === "string" &&
        /email|phone|telephone|telefono|teléfono|registrationDeviceMac|deviceMac|registrationIp|gameIp|clientIp|rfc|curp|customerName|beneficiaryName|nombre|titular|apellido|fechaNacimiento/i.test(
            key,
        )
    )
        return "[dato personal]";
    return value;
};
