import ProcessorAuthorization from "../models/ProcessorAuthorization.js";

// Fuente única: permisos aprobados mediante la API de administración.
// Fail closed: si no existe regla activa, el procesador no certifica titularidad.

/**
 * Consulta si el procesador está autorizado para el comercio indicado.
 */
export const isProcessorAuthorized = async ({
    clientId,
    paymentProcessor
}) => {
    const client = String(clientId ?? "").trim();
    const processor = String(paymentProcessor ?? "").trim().toLowerCase();
    if (!client || !processor) {
        return false;
    }
    const permission = await ProcessorAuthorization.findOne({
        clientId: client,
        paymentProcessor: processor
    }).lean();
    return permission?.status === "active";
};
