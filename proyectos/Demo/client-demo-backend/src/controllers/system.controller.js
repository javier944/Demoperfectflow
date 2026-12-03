import path from "path";
import { existsSync } from "node:fs";

export function showDemoHealth(_req, res) {
    res.set("Cache-Control", "no-store");
    const apiReady = [process.env.PERFECT_FLOW_API_URL, process.env.PERFECT_FLOW_CLIENT_ID,
        process.env.PERFECT_FLOW_API_KEY].every(value => Boolean(value?.trim()));
    const portalReady = !process.env.K_SERVICE || Boolean(process.env.DEMO_PORTAL_API_URL?.trim());
    if (!apiReady || !portalReady) {
        return res.status(503).json({ success: false, code: "DEMO_NOT_CONFIGURED" });
    }
    return res.json({ success: true, code: "DEMO_READY" });
}

/**
 * Sirve la página correspondiente desde el directorio configurado.
 * @param {string|Set<string>} publicPath Rutas o archivos resueltos por la aplicación.
 * @returns {Function} Controlador Express que utiliza esa configuración.
 */
export const showClientHome = publicPath => (req, res) => {
    const landing = path.join(publicPath, "index.html");
    if (existsSync(landing)) {
        return res.sendFile(landing);
    }
    let response = {
        service: "client-demo-backend",
        status: "running",
        message: "La interfaz se inicia por separado en el Client Demo Frontend."
    };
    if (res.locals?.demoTrace) {
        res.setHeader("Cache-Control", "no-store");
        response = {
            ...response,
            demoTrace: {
                ...res.locals.demoTrace,
                redacted: false
            }
        };
    }
    return res.status(200).json(response);
};
