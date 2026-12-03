import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parse } from "dotenv";
import { ensureAdministrator } from "../services/initialAdmin.service.js";
import { adminConnection } from "../database/connections.js";
import AdminUser from "../models/AdminUser.js";
import MfaEnrollment from "../models/MfaEnrollment.js";
import MerchantBackofficeSecret from "../models/MerchantBackofficeSecret.js";
import MerchantDeployment from "../models/MerchantDeployment.js";
import { prepareEnterpriseEnvironment, formatEnvironment, buildLandingEnvironment } from "../services/environmentFiles.service.js";

let readline;
const ask = async (label, optional = false) => {
    if (!process.stdin.isTTY) {
        if (optional) return "";
        throw new Error("Proporciona ENTERPRISE_MONGO_URI en el entorno o ejecuta el comando en PowerShell.");
    }
    readline ||= createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await readline.question(label)).trim();
    if (!answer && !optional) throw new Error("La conexión de Enterprise es requerida.");
    return answer;
};

/** En una instalación nueva prepara la configuración y crea el primer administrador una sola vez. */
try {
    const values = existsSync(".env") ? parse(readFileSync(".env")) : {};
    const initial = !values.ENTERPRISE_JWT_SECRET;
    values.ENTERPRISE_MONGO_URI ||= process.env.ENTERPRISE_MONGO_URI || await ask("URI MongoDB de Enterprise: ");
    if (initial) {
        const mode = (await ask("Entorno (development/production, Enter = development): ", true)) || "development";
        if (!["development", "production"].includes(mode)) throw new Error("Entorno inválido.");
        values.NODE_ENV = mode;
        if (mode === "production") {
            values.FRONTEND_ORIGIN = await ask("URL pública de Enterprise: ");
            values.LANDING_ORIGIN = await ask("URL pública de Landing: ");
        }
        const landingRead = values.LANDING_READONLY_MONGO_URI || await ask("URI MongoDB Landing de solo lectura (opcional): ", true);
        if (landingRead) values.LANDING_READONLY_MONGO_URI = landingRead;
    }
    const preferredName = (values.INITIAL_ADMIN_USERNAME || process.env.INITIAL_ADMIN_USERNAME || "admin").trim().toLowerCase();
    const password = values.INITIAL_ADMIN_PASSWORD || process.env.INITIAL_ADMIN_PASSWORD || undefined;
    if (!/^[a-z0-9._-]{3,55}$/.test(preferredName) || password && password.length < 14) throw new Error("Revisa el usuario inicial y la longitud de su contraseña.");

    await adminConnection.openUri(values.ENTERPRISE_MONGO_URI, { serverSelectionTimeoutMS: 6000 });
    const protectedData = {
        ENTERPRISE_SECRETS_MASTER_KEY: Boolean(await MerchantBackofficeSecret.exists({}) || await MerchantDeployment.exists({})),
        MFA_ENCRYPTION_KEY: Boolean(await AdminUser.exists({ mfaSecretEncrypted: { $exists: true, $ne: null } }) || await MfaEnrollment.exists({}))
    };
    const configuration = prepareEnterpriseEnvironment(values, protectedData);
    writeFileSync(".env", formatEnvironment(configuration), { encoding: "utf8", mode: 0o600 });
    await ensureAdministrator({ preferredName, initialPassword: password });
    console.log("Enterprise: archivo .env preparado. Las claves existentes se conservaron.");

    if (initial) {
        const enterpriseUrl = configuration.NODE_ENV === "production" ? await ask("URL privada de Enterprise: ") : "http://127.0.0.1:4010";
        const frontendFile = "../frontend/.env";
        if (!existsSync(frontendFile) || !readFileSync(frontendFile, "utf8").trim()) writeFileSync(frontendFile, formatEnvironment({ PORT: "8090", ENTERPRISE_BACKEND_URL: enterpriseUrl }), { encoding: "utf8", mode: 0o600 });
        const destination = "../../landingPerfectFlow/backend/.env";
        const landingValues = existsSync(destination) ? parse(readFileSync(destination)) : {};
        const landingWrite = landingValues.LANDING_MONGO_URI || await ask("URI MongoDB Landing de lectura y escritura (opcional): ", true);
        if (landingWrite) {
            const landingEnv = buildLandingEnvironment({ mongoUri: landingWrite, enterpriseUrl, frontendUrl: configuration.LANDING_ORIGIN, environment: configuration.NODE_ENV });
            if (existsSync(destination) && Object.keys(landingValues).every(key => key === "LANDING_MONGO_URI")) {
                writeFileSync(destination, landingEnv, { encoding: "utf8", mode: 0o600 });
                console.log("Landing: archivo .env preparado.");
            } else {
                writeFileSync("landing.env", landingEnv, { encoding: "utf8", mode: 0o600, flag: "wx" });
                console.log("Landing: archivo landing.env preparado.");
            }
        }
    }
} catch (error) {
    console.error("No fue posible preparar Enterprise:", error.name?.startsWith("Mongo") || error.message?.includes("mongodb") ? "Revisa la conexión MongoDB." : error.message);
    process.exitCode = 1;
} finally {
    readline?.close();
    await adminConnection.close();
}