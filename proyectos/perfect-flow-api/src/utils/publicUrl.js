/**
 * Obtiene una URL pública válida para construir las direcciones del portal.
  */
export const publicBaseUrl = req => {
    const configured = process.env.PERFECT_FLOW_PUBLIC_URL?.trim();
    if (!configured) {
        const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.exec(req.get("Host") || "");
        const localSocket = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        if (configured === undefined && localHost && localSocket && !process.env.K_SERVICE &&
            !req.get("Forwarded") && !req.get("X-Forwarded-For")) {
            return `http://${localHost[1]}:${req.socket.localPort}`;
        }
        throw Object.assign(new Error("Configura la dirección pública del portal."), {
            status: 503,
            code: "PUBLIC_URL_NOT_CONFIGURED"
        });
    }
    try {
        const url = new URL(configured);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
            throw new Error();
        }
        if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
            throw new Error();
        }
        return url.origin;
    } catch {
        const error = new Error("La dirección pública del portal no está configurada correctamente.");
        error.status = 503;
        error.code = "PUBLIC_URL_INVALID";
        throw error;
    }
};
