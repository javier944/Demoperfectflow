/**
 * Lee un contrato JSON de otro servidor. Un HTML/JSON roto con 200 nunca es éxito.
 * Conserva la correlación del servicio y no expone cuerpos, tokens o encabezados privados.
 * No reintenta la solicitud, especialmente si modifica datos.
 */
export const readUpstreamResponse = async (response, resource) => {
    let body;
    const upstreamRequestId = response.headers?.get("x-request-id") || null;
    try {
        const type = response.headers?.get("content-type") || "";
        if (!type.toLowerCase().includes("json")) {
            throw new Error("Content-Type inválido");
        }
        body = await response.json();
        if (!body || typeof body !== "object" || body instanceof Array || response.ok && body.success !== true) {
            throw new Error("Contrato inválido");
        }
    } catch {
        const error = new Error(`El servicio de ${resource} devolvió una respuesta no válida. No se confirmó el resultado.`);
        error.status = 502;
        error.code = "UPSTREAM_INVALID_RESPONSE";
        error.upstreamRequestId = upstreamRequestId;
        throw error;
    }
    if (!response.ok) {
        const error = new Error(body.message || `El servicio de ${resource} rechazó la solicitud.`);
        error.status = response.status;
        error.code = body.code || "UPSTREAM_ERROR";
        error.upstreamRequestId = body.requestId || upstreamRequestId;
        throw error;
    }
    return body;
};
