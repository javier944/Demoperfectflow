import { tokenDurationSeconds } from "../utils/tokenDuration.js";
import "dotenv/config";
import { MongoClient } from "mongodb";
export const PORT = Number(process.env.PORT || 4010);
export const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "http://localhost:8090";
export const ADMIN_URI = process.env.ENTERPRISE_MONGO_URI;
export const SOURCE_URI = process.env.PERFECT_FLOW_GLOBAL_READONLY_MONGO_URI;
export const JWT_SECRET = process.env.ENTERPRISE_JWT_SECRET;
export const PERFECT_FLOW_URL = (process.env.PERFECT_FLOW_INTERNAL_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
export const BRIDGE_SECRET = process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET ||
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;

/**
 * Comprueba las variables requeridas antes de iniciar la aplicación.
 */
export const validateConfiguration = () => {
    const legacyConfigured = Boolean(process.env.PERFECT_FLOW_INTERNAL_URL || SOURCE_URI || process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON);
    if (!ADMIN_URI ||
        !JWT_SECRET ||
        JWT_SECRET.length < 32 ||
        legacyConfigured && (!BRIDGE_SECRET || BRIDGE_SECRET.length < 32)) {
        throw new Error("Configura ENTERPRISE_MONGO_URI y dos secretos independientes de 32 caracteres o más.");
    }
    if (!Number.isInteger(PORT) || PORT <= 0 || PORT > 65535) {
        throw new Error("PORT debe ser un puerto válido.");
    }
    const databaseUris = [ADMIN_URI, SOURCE_URI, LANDING_URI].filter(Boolean);
    const databaseNames = databaseUris.map(uri => {
        if (!/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?]+/.test(uri)) {
            throw new Error("Cada URI de MongoDB debe indicar la base de datos correspondiente.");
        }
        return new MongoClient(uri).options.dbName;
    });
    if (new Set(databaseNames).size !== databaseNames.length) {
        throw new Error("Enterprise, Perfect Flow API y Landing deben usar bases de datos distintas.");
    }
    const url = new URL(PERFECT_FLOW_URL);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("PERFECT_FLOW_INTERNAL_URL no es válida.");
    }
    if (url.protocol !== "https:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
        throw new Error("Usa HTTPS para el canal interno fuera de loopback.");
    }
};
export const LANDING_URI = process.env.LANDING_READONLY_MONGO_URI || "";
export const LANDING_ORIGIN = process.env.LANDING_ORIGIN || "http://localhost:8080";

// Se aplica a los tokens emitidos después de reiniciar e iniciar sesión nuevamente.
export const JWT_DURATION_SECONDS = tokenDurationSeconds(process.env.ENTERPRISE_JWT_EXPIRES_IN || process.env.JWT_EXPIRES_IN || "12h");
