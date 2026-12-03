/** Directorio de servicios. Únicamente GET, contratos JSON conocidos y sin credenciales en informes. */
export function listServiceChecks(env = process.env) {
    return {
        api: {
            base: env.PF_CHECK_API_URL || "http://127.0.0.1:4000",
            path: "/health/ready",
            valid: (data) => data.code === "API_READY",
        },
        enterprise: {
            base: env.PF_CHECK_ENTERPRISE_URL || "http://127.0.0.1:4010",
            path: "/api/health",
            valid: (data) => data.code === "HEALTH_OK",
        },
        backoffice: {
            base: env.PF_CHECK_BACKOFFICE_URL || "http://127.0.0.1:4001",
            path: "/api/health",
            valid: (data) => data.code === "HEALTH_OK",
        },
        landing: {
            base: env.PF_CHECK_LANDING_URL || "http://127.0.0.1:3001",
            path: "/api/health",
            valid: (data) => data.code === "LANDING_API",
        },
        demo: {
            base: env.PF_CHECK_DEMO_URL || "http://127.0.0.1:3000",
            path: "/healthz",
            valid: (data) => data.code === "DEMO_READY",
        },
    };
}

/** Comprueba el contrato real, incluido un rechazo HTTP o una página HTML en el puerto equivocado. */
export async function checkService(name, service, request = fetch) {
    const url = new URL(service.path, service.base);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
        throw new Error("URL inválida para " + name);
    if (
        service.headers &&
        url.protocol === "http:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
        throw new Error("Usa HTTPS para las comprobaciones autenticadas fuera de localhost.");
    const response = await request(url, {
        headers: service.headers,
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(name + ": HTTP " + response.status);
    const body = await response.json();
    if (!body?.success || !service.valid(body))
        throw new Error(name + ": respuesta de salud inesperada.");
}

