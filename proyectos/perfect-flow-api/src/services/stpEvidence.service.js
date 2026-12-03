/** Normaliza el valor recibido del proveedor antes de comparar la evidencia. */
const clean = value => typeof value === "string" || typeof value === "number" ? String(value).trim() : "";

/**
 * Correlaciona una respuesta consultada directamente a STP con la orden guardada.
 * El nombre enviado al banco nunca sustituye a nombreCep; estado externo 0 solo indica consulta correcta.
 * @returns {Object|null} Evidencia correlacionada o null si STP aún no localiza la orden.
  */
export const normalizeStpEvidence = (attempt, payload) => {
    if (payload?.estado !== 0) return null;
    const data = payload?.datos;
    if (!data || typeof data !== "object" || data instanceof Array) {
        const error = new Error("La respuesta bancaria requiere conciliación. Contacta a Cuidado al Cliente.");
        error.status = 502;
        error.code = "STP_QUERY_DATA_INVALID";
        throw error;
    }
    const orderId = clean(data.idEF || data.id);
    const clabe = clean(data.cuentaBeneficiario);
    if (!/^[1-9][0-9]*$/.test(orderId) || clean(data.empresa) !== attempt.empresa || clean(data.claveRastreo) !== attempt.claveRastreo || clabe !== attempt.clabe || Number(data.monto) !== 0.01 || attempt.stpOrderId && orderId !== attempt.stpOrderId) {
        const error = new Error("La respuesta bancaria no corresponde a la cuenta solicitada. Contacta a Cuidado al Cliente.");
        error.status = 502;
        error.code = "STP_EVIDENCE_CONFLICT";
        throw error;
    }
    const states = {
        LQ: "liquidated",
        LIQUIDADO: "liquidated",
        LIQUIDADA: "liquidated",
        D: "returned",
        DEVUELTO: "returned",
        DEVUELTA: "returned",
        CN: "cancelled",
        CANCELADO: "cancelled",
        CANCELADA: "cancelled"
    };
    const state = states[clean(data.estado).toUpperCase()] || "registered";
    const rawRfc = clean(data.rfcCep).toUpperCase();
    const rfc = /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(rawRfc) && !["XAXX010101000", "XEXX010101000"].includes(rawRfc) ? rawRfc : null;
    return {
        attemptId: attempt._id,
        clientId: attempt.clientId,
        websiteUsernameId: attempt.websiteUsernameId,
        empresa: attempt.empresa,
        claveRastreo: attempt.claveRastreo,
        stpOrderId: orderId,
        clabe,
        amountCents: 1,
        transferStatus: state,
        nombreCep: clean(data.nombreCep) || null,
        rfcCep: rfc,
        sello: clean(data.sello) || null,
        urlCep: clean(data.urlCep || data.urlCEP) || null,
        source: "signed_order_query",
        confirmedAt: new Date()
    };
};
