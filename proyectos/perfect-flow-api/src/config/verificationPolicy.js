/*
 * Solo Perfect Flow decide qué estado persistir. Un comercio no puede enviar
 * 'verified' en el body para saltarse estas reglas.
 *
 * Una diferencia nominal ambigua siempre queda en revisión. La política del
 * comercio decide qué comprobaciones permiten resolverla, no si debe convertirse
 * en un rechazo. El antiguo override por entorno ya no participa en la decisión.
 */
export const DEMO_VALIDATION_SOURCE = "demo_validation";

/** Convierte la comparación nominal en un estado, sin autorizar por similitud. */
export const nameDecisionToStatus = comparison => {
    if (comparison.decision === "match") {
        return "verified";
    }
    if (comparison.decision === "review") {
        return "review";
    }
    return "rejected";
};
/**
 * Obtiene el mensaje que corresponde al estado recibido.
 */
export const statusMessage = status => {
    return {
        verified: "La cuenta fue verificada correctamente.",
        review: "La cuenta requiere revisión de identidad por Perfect Flow.",
        rejected: "El titular bancario no coincide con la identidad verificada.",
        pending: "La consulta bancaria está en proceso.",
        error: "No se pudo completar la consulta bancaria.",
        expired: "La sesión expiró."
    }[status] || "No fue posible determinar el estado de la verificación.";
};
