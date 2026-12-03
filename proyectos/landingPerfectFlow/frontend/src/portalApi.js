/**
 * Operaciones del portal de documentación.
 * Cada función muestra su solicitud y valida su respuesta.
 * La sesión permanece en una cookie HttpOnly administrada por el backend.
 */

/** Obtiene el origen configurado; una cadena vacía conserva el proxy del mismo sitio. */
export const getPortalBaseUrl = () => {
    const configuredOrigin = typeof __LANDING_PUBLIC_API_ORIGIN__ === "string" ? __LANDING_PUBLIC_API_ORIGIN__ : "";
    return String(window.LEADS_API_URL || configuredOrigin).trim().replace(/\/+$/, "");
};

/** Valida el cuerpo, estados y códigos de las operaciones del portal. */
const readPortalResponse = async response => {
    let data;

    try {
        data = await response.json();

        if (!data || typeof data !== "object" || Array.isArray(data) || (response.ok && data.success !== true)) {
            throw new Error("Contrato inválido.");
        }
    } catch {
        const error = new Error("No se recibió una respuesta válida del portal.");
        error.code = "PORTAL_INVALID_RESPONSE";
        error.status = 502;
        error.requestId = response.headers.get("x-request-id") || null;
        throw error;
    }

    if (!response.ok) {
        const error = new Error(data.message || "No se pudo completar la solicitud.");
        error.status = response.status;
        error.code = data.code || "PORTAL_REQUEST_FAILED";
        error.requestId = data.requestId || response.headers.get("x-request-id") || null;
        throw error;
    }

    return data;
};

/** Conserva los errores de negocio y distingue la espera agotada. */
const portalError = error => {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
        const timeoutError = new Error("El portal está tardando en responder. Comprueba el estado antes de repetir la operación.");
        timeoutError.code = "PORTAL_TIMEOUT";
        timeoutError.status = 504;
        return timeoutError;
    }

    return error;
};

/** Inicia sesión con las credenciales capturadas en el formulario. */
export const loginToPortal = async ({ email, password }) => {
    try {
        const response = await fetch(getPortalBaseUrl() + "/portal-api/login", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ email, password }),
        });

        return await readPortalResponse(response);
    } catch (error) {
        throw portalError(error);
    }
};

/** Solicita el alta del comercio; Enterprise decide su aprobación. */
export const requestPortalAccount = async ({ companyName, email, password }) => {
    try {
        const response = await fetch(getPortalBaseUrl() + "/portal-api/register", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ companyName, email, password }),
        });

        return await readPortalResponse(response);
    } catch (error) {
        throw portalError(error);
    }
};

/** Consulta la sesión actual sin leer ni exponer el contenido de la cookie. */
export const getPortalSession = async () => {
    try {
        const response = await fetch(getPortalBaseUrl() + "/portal-api/me", {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
        });

        return await readPortalResponse(response);
    } catch (error) {
        throw portalError(error);
    }
};

/** Cierra la sesión del portal en el servidor. */
export const closePortalSession = async () => {
    try {
        const response = await fetch(getPortalBaseUrl() + "/portal-api/logout", {
            method: "POST",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(20000),
        });

        return await readPortalResponse(response);
    } catch (error) {
        throw portalError(error);
    }
};


