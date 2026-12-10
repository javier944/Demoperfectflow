/**
 * Servicio HTTP independiente de prueba de vida y comparación facial 1:1 (Perfect Flow Liveness).
 * 100% JavaScript en Node.js (node:http + onnxruntime-node + sharp, sin Python).
 * Rutas directas:
 *   - GET  /health
 *   - POST /internal/liveness/verify
 *   - POST /internal/face/compare
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { OnnxFaceLivenessEngine } from "./onnxEngine.js";
import { decodeImageInput, readJsonBody } from "./services/imageValidation.service.js";
import { getHealth, verifyLiveness, compareFaces } from "./controllers/liveness.controller.js";

export { decodeImageInput };

const JSON_HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
};

function constantEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || !a.length || a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Crea el servidor HTTP de Perfect Flow Liveness.
 * Permite inyectar `engine` personalizado en pruebas unitarias sin perder soporte ONNX real.
 */
export function createLivenessServer({ env = process.env, engine = null } = {}) {
    const faceEngine = engine || new OnnxFaceLivenessEngine();
    const sharedSecret = typeof env.PERFECT_FLOW_LIVENESS_SECRET === "string"
        ? env.PERFECT_FLOW_LIVENESS_SECRET.trim()
        : "";

    return http.createServer(async (req, res) => {
        const method = req.method || "GET";
        const urlPath = (req.url || "/").split("?")[0];

        if (method === "GET" && urlPath === "/health") {
            return getHealth(req, res, { faceEngine });
        }

        if (sharedSecret) {
            const provided = String(req.headers["x-internal-liveness-secret"] || "");
            if (!constantEqual(provided, sharedSecret)) {
                res.writeHead(401, JSON_HEADERS);
                return res.end(JSON.stringify({
                    success: false,
                    code: "UNAUTHORIZED",
                    message: "Credencial interna inválida."
                }));
            }
        }

        if (method !== "POST") {
            res.writeHead(404, JSON_HEADERS);
            return res.end(JSON.stringify({
                success: false,
                code: "NOT_FOUND",
                message: "Ruta no encontrada."
            }));
        }

        let body;
        try {
            body = await readJsonBody(req);
        } catch (error) {
            const status = Number.isInteger(error?.status) ? error.status : 400;
            res.writeHead(status, JSON_HEADERS);
            return res.end(JSON.stringify({
                success: false,
                code: error?.code || "INVALID_JSON",
                message: error?.message || "JSON inválido."
            }));
        }

        if (urlPath === "/internal/liveness/verify") {
            return verifyLiveness(req, res, { body, faceEngine, env });
        }

        if (urlPath === "/internal/face/compare") {
            return compareFaces(req, res, { body, faceEngine });
        }

        res.writeHead(404, JSON_HEADERS);
        return res.end(JSON.stringify({
            success: false,
            code: "NOT_FOUND",
            message: "Ruta no encontrada."
        }));
    });
}
