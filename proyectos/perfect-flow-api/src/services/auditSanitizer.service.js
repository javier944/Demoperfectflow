/** Copia detalles administrativos excluyendo credenciales y datos bancarios completos. */
export const sanitizeAuditDetails = (value, key = "", depth = 0) => {
    if (depth > 8) return "[profundidad limitada]";
    if (/password|secret|token|hash|private|credential|qr|firma|sello/i.test(key)) return "[protegido]";
    if (value instanceof Array) return value.slice(0, 100).map(item => sanitizeAuditDetails(item, key, depth + 1));
    if (value && typeof value === "object") {
        const result = {};
        for (const [field, item] of Object.entries(value)) result[field] = sanitizeAuditDetails(item, field, depth + 1);
        return result;
    }
    if (typeof value === "string") return value.slice(0, 1000);
    return value;
};
