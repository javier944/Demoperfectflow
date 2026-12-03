/**
 * Confirma que el proceso HTTP está disponible; no sustituye una comprobación de MongoDB.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 */
export const getHealth = (req, res) => {
    return res.status(200).json({
        success: true,
        code: "HEALTH_OK",
        message: "Perfect Flow Enterprise iniciado.",
        data: null,
        requestId: req.requestId
    });
};
/**
 * Devuelve el contrato 404 para rutas no registradas.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 */
export const notFound = (req, res) => {
    return res.status(404).json({
        success: false,
        code: "ROUTE_NOT_FOUND",
        message: "La ruta no existe.",
        data: null,
        requestId: req.requestId
    });
};
