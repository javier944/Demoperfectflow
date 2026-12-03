/*
 * Solo Perfect Flow decide qué estado persistir. Un comercio no puede enviar
 * 'verified' en el body para saltarse estas reglas.
 *
 * Si el nombre es ambiguo, se requiere una resolución de backoffice.
 * Para instalaciones que todavía no cuentan con backoffice, se puede elegir
 * NAME_MATCH_REVIEW_STATUS=rejected. Nunca se interpreta como 'verified'.
 */
export const DEMO_VALIDATION_SOURCE = "demo_validation";

const REVIEW_STATES = new Set(["review", "rejected"]);

/**
 * Obtiene el estado configurado para los resultados que requieren revisión.
 */
export const reviewStatus = () => {
    const configured = String(process.env.NAME_MATCH_REVIEW_STATUS || "review").toLowerCase().trim();
    return REVIEW_STATES.has(configured) ? configured : "review";
};

/**
 * Convierte la decisión de nombres al estado previsto por la política actual.
 */
export const nameDecisionToStatus = comparison => {
    if (comparison.decision === "match") {
        return "verified";
    }
    if (comparison.decision === "review") {
        return reviewStatus();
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
