import { tokenDurationSeconds } from "../utils/tokenDuration.js";
import { validateServiceUrl } from "../utils/serviceUrl.js";
import "dotenv/config";
export const PORT = Number(process.env.PORT || 4001);
export const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "http://localhost:8081";
export const ADMIN_URI = process.env.BACKOFFICE_MONGO_URI;
export const SOURCE_URI = process.env.PERFECT_FLOW_READONLY_MONGO_URI;
export const JWT_SECRET = process.env.BACKOFFICE_JWT_SECRET;
export const PERFECT_FLOW_URL = (process.env.PERFECT_FLOW_INTERNAL_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
export const BRIDGE_SECRET = process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET || process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;

/**
 * Comprueba las variables requeridas antes de iniciar la aplicación.
 */
export const validateConfiguration = () => {
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(process.env.BACKOFFICE_CLIENT_ID || "")) {
        throw new Error("Configura BACKOFFICE_CLIENT_ID para proteger los datos del comercio.");
    }
    if (!ADMIN_URI ||
        !JWT_SECRET ||
        JWT_SECRET.length < 32 ||
        !BRIDGE_SECRET ||
        BRIDGE_SECRET.length < 32) {
        throw new Error("Configura BACKOFFICE_MONGO_URI y dos secretos de 32 caracteres o más.");
    }
    if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535) {
        throw new Error("PORT debe ser un puerto válido.");
    }
    validateServiceUrl(PERFECT_FLOW_URL, "PERFECT_FLOW_INTERNAL_URL");
};

// Se aplica a los tokens emitidos después de reiniciar e iniciar sesión nuevamente.
export const JWT_DURATION_SECONDS = tokenDurationSeconds(process.env.BACKOFFICE_JWT_EXPIRES_IN || process.env.JWT_EXPIRES_IN || "12h");
