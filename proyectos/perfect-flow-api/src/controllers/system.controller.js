import mongoose from "mongoose";
import path from "path";
/**
 * Indica disponibilidad HTTP del proceso; no declara que MongoDB esté saludable.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const getHealth = (req, res) => {
    const response = {
        message: "Perfect Flow API",
        success: true,
        code: "OK",
        requestId: req.requestId,
        source: "perfect-flow"
    };
    if (res.locals) {
        res.locals.processResult = response;
    }
    return res.status(200).json(response);
};
/**
 * Sirve la página correspondiente desde el directorio configurado.
 * @param {string|Set<string>} withdrawalPublic Rutas o archivos resueltos por la aplicación.
 * @returns {Function} Controlador Express que utiliza esa configuración.
  */
export const showWithdrawalPortal = withdrawalPublic => (req, res) => {
    return res.sendFile(path.join(withdrawalPublic, "index.html"));
};
/**
 * Sirve la página correspondiente desde el directorio configurado.
 * @param {string|Set<string>} accountVerificationPublic Rutas o archivos resueltos por la aplicación.
 * @returns {Function} Controlador Express que utiliza esa configuración.
  */
export const showAccountVerificationPortal = accountVerificationPublic => (req, res) => {
    return res.sendFile(path.join(accountVerificationPublic, "index.html"));
};
/**
 * Responde 404 con el contrato del servicio.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const notFound = (req, res) => {
    const response = {
        code: "ROUTE_NOT_FOUND",
        message: "La ruta solicitada no existe.",
        success: false,
        requestId: req.requestId,
        source: "perfect-flow"
    };
    if (res.locals) {
        res.locals.processResult = response;
    }
    return res.status(404).json(response);
};

/** Informa si la API puede atender consultas en su base operativa en este instante. */
export async function getReadiness(req, res) {
    try {
        if (mongoose.connection.readyState !== 1) throw new Error("disconnected");
        await mongoose.connection.db.command({
            ping: 1
        }, {
            timeoutMS: 2000
        });
        const response = {
            code: "API_READY",
            message: "PerfectFlow disponible.",
            success: true,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch {
        const response = {
            code: "DATABASE_UNAVAILABLE",
            message: "La base operativa no está disponible.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(503).json(response);
    }
}
