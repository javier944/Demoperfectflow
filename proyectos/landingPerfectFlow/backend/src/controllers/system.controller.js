import path from "node:path";
import { protectedDocuments } from "../middlewares/portalAccess.middleware.js";
/**
 * Indica disponibilidad HTTP del proceso; no declara que MongoDB esté saludable.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
    */
export const getHealth = (req, res) => {
    return res.status(200).json({
        success: true,
        code: "LANDING_API",
        message: "Perfect Flow: solicitudes de contacto.",
        requestId: res.locals.requestId,
        source: "perfect-flow-landing"
    });
};
/**
 * Sirve documentación únicamente después de comprobar la sesión de Enterprise.
 * @param {string|Set<string>} publicFilesPath, protectedFiles Rutas o archivos resueltos por la aplicación.
 * @returns {Function} Controlador Express que utiliza esa configuración.
    */
export const serveProtectedDocument = (publicFilesPath, protectedFiles) => (req, res, next) => {
    const requestedFile = Array.from(protectedFiles).find(file => file.toLowerCase() === req.params.file.toLowerCase());
    if (!requestedFile) {
        return next();
    }
    return protectedDocuments(req, res, () => {
        res.setHeader("Cache-Control", "no-store");
        return res.sendFile(path.join(publicFilesPath, requestedFile), error => {
            if (!error) return;
            if (res.headersSent) return next(error);
            const missing = error.status === 404 || error.code === "ENOENT";
            if (!missing) console.error("DOCUMENT_SEND_ERROR", {
                requestId: res.locals.requestId,
                type: error.name || "Error"
            });
            return res.status(missing ? 404 : 500).json({
                success: false,
                code: missing ? "ROUTE_NOT_FOUND" : "INTERNAL_ERROR",
                message: missing ? "La ruta no existe." : "No fue posible completar la operación.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        });
    });
};
/**
 * Responde 404 con el contrato del servicio.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
    */
export const notFound = (req, res) => {
    return res.status(404).json({
        success: false,
        code: "ROUTE_NOT_FOUND",
        message: "La ruta no existe.",
        requestId: res.locals.requestId,
        source: "perfect-flow-landing"
    });
};
