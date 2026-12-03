/** Prepara y consulta la identidad fiscal persistida para las operaciones del comercio. */
// Campos normalizados de cualquier proveedor de identidad autorizado.

/**
 * Selecciona los datos de identidad del cuerpo de la solicitud.
 */

/** Reglas y operaciones compartidas de identity. Los controladores conservan el contrato HTTP. */
import { humanUpper } from "./profileContact.service.js";
export const fields = body => {
    return {
        nombres: humanUpper(body?.nombres),
        apellidoPaterno: humanUpper(body?.apellidoPaterno),
        apellidoMaterno: humanUpper(body?.apellidoMaterno) ?? null,
        fechaNacimiento: body?.fechaNacimiento
    };
};

// Repetir una solicitud con la MISMA clave devuelve el resultado sin volver a cobrar.
// Sin clave continúa el comportamiento anterior por compatibilidad.

/**
 * Calcula el RFC con los datos recibidos y conserva la regla de idempotencia del endpoint.
 */
