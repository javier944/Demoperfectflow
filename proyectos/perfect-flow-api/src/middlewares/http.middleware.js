import { AWS_FACE_LIVENESS_REGIONS } from "../utils/identityProviderConfiguration.js";

/**
 * Aplica las cabeceras de seguridad antes de servir respuestas.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const securityHeaders = (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    // Los portales sólo cargan scripts, estilos y consultas del mismo origen.
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    next();
};
/** Devuelve los orígenes exactos autorizados para enmarcar portales (sin comodines). */
export const authorizedEmbedOrigins = () => {
    const setting = [process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS,
        process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID === "1" ? process.env.DEMO_PORTAL_EMBED_ORIGIN : ""].filter(Boolean).join(",");
    const origins = new Set();
    for (const item of (setting || "").split(",")) {
        const value = item.trim();
        if (!value) continue;
        try {
            const url = new URL(value);
            const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
            const schemeAllowed = url.protocol === "https:" || url.protocol === "http:" && local;
            if (schemeAllowed && !url.hostname.includes("*") && value === url.origin) origins.add(url.origin);
        } catch {
            // Un valor mal formado no recibe permiso para enmarcar una sesión.
        }
    }
    return Array.from(origins);
};
/** Limita la presentación de páginas de sesión a los sitios configurados por el operador. */
export const allowSessionFraming = (req, res, next) => {
    const origins = authorizedEmbedOrigins();
    if (origins.length) {
        const policy = res.getHeader("Content-Security-Policy");
        res.setHeader("Content-Security-Policy", policy.replace("frame-ancestors 'none'", "frame-ancestors " + origins.join(" ")));
        res.removeHeader("X-Frame-Options");
    }
    next();
};
/** La captura biometrica se presenta solo dentro del portal de retiro. */
export const allowWithdrawalCapture = (req, res, next) => {
    let policy = res.getHeader("Content-Security-Policy").replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'") + "; worker-src 'self'";
    const region = process.env.AWS_REKOGNITION_LIVENESS_REGION?.trim();
    if (AWS_FACE_LIVENESS_REGIONS.includes(region)) {
        const streaming = "streaming-rekognition." + region + ".amazonaws.com";
        // El detector oficial carga exclusivamente los modelos publicados por AWS y su conexión de streaming.
        // WebAssembly y estilos de posición del video están permitidos solo en esta página, no JavaScript eval.
        policy = policy.replace("img-src 'self' data:", "img-src 'self' data: blob:")
            .replace("connect-src 'self'", "connect-src 'self' https://cdn.liveness.rekognition.amazonaws.com https://" + streaming + " wss://" + streaming);
        policy = policy.replace("worker-src 'self'", "worker-src 'self' blob:") + "; media-src 'self' blob:; style-src-attr 'unsafe-inline'";
    }
    res.setHeader("Content-Security-Policy", policy + "; frame-src https://validacionidentidad.com https://kyc.verificamex.com");
    res.setHeader("Permissions-Policy", 'camera=(self "https://validacionidentidad.com" "https://kyc.verificamex.com"), microphone=(self "https://validacionidentidad.com" "https://kyc.verificamex.com")');
    next();
};
/** Portal compuesto de identidad: misma política de cámara/WASM y permite incrustar prueba de vida del mismo origen. */
export const allowIdentitySessionCapture = (req, res, next) => allowWithdrawalCapture(req, res, () => {
    const policy = String(res.getHeader("Content-Security-Policy") || "");
    res.setHeader("Content-Security-Policy", policy.replace("; frame-src ", "; frame-src 'self' "));
    next();
});
/** El worker OCR sólo carga JavaScript, WASM y modelo español del mismo origen. */
export const allowDocumentOcrAssets = (req, res, next) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    next();
};
/** El worker de detección facial YuNet sólo carga JavaScript, WASM y modelo ONNX del mismo origen. */
export const allowLivenessDetectorAssets = (req, res, next) => {
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    next();
};
/**
 * Rechaza cuerpos con un tipo distinto de JSON antes de entrar al controlador.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const requireJsonBody = (req, res, next) => {
    const hasBody = Number(req.get("Content-Length")) > 0 || Boolean(req.get("Transfer-Encoding"));
    if (hasBody && !req.is("application/json")) {
        const response = {
            code: "UNSUPPORTED_MEDIA_TYPE",
            message: "El cuerpo de la solicitud debe usar Content-Type: application/json.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(415).json(response);
    }
    next();
};
