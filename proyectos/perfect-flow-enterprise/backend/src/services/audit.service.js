import AdminAuditLog from "../models/AdminAuditLog.js";
/** Registra acciones administrativas con su operador y referencia, sin incluir secretos. */

/**
 * Registra el actor, la acción y los detalles de la operación administrativa.
 */
export const recordAudit = async ({
    req,
    action,
    target,
    details = {},
    result = "success"
}) => {
    // La auditoría nunca debe almacenar claves, contraseñas ni cuerpos bancarios completos.
    await AdminAuditLog.create({
        operatorId: req.user?.id || "system",
        operatorName: req.user?.username || "system",
        action,
        target,
        result,
        details,
        requestId: req.requestId,
        createdAt: new Date()
    });
};
