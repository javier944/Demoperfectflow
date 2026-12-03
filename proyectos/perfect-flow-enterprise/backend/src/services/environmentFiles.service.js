import { parse } from "dotenv";
import { randomBytes } from "node:crypto";

export const randomSecret = () => randomBytes(32).toString("hex");

/** Un archivo por proyecto, sin claves duplicadas ni interpolación de secretos. */
export const formatEnvironment = variables => {
    const lines = [];
    for (const [key, value] of Object.entries(variables)) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(key) || typeof value !== "string" || /[\r\n\0]/.test(value)) {
            throw new Error("Variable de entorno inválida: " + key);
        }
        const quote = ["'", '"', "`"].find(character => !value.includes(character));
        if (quote === undefined) throw new Error("No se pudo representar la variable " + key + ".");
        lines.push(key + "=" + quote + value + quote);
    }
    const content = lines.join("\n") + "\n";
    const parsed = parse(content);
    if (Object.entries(variables).some(([key, value]) => parsed[key] !== value)) throw new Error("No se pudo verificar el archivo de entorno.");
    return content;
};

export function prepareEnterpriseEnvironment(values, protectedData = {}) {
    const configuration = {
        NODE_ENV: "development", PORT: "4010", FRONTEND_ORIGIN: "http://localhost:8090",
        LANDING_ORIGIN: "http://localhost:3001", ...values
    };
    if (!configuration.ENTERPRISE_MONGO_URI?.trim()) throw new Error("Configura ENTERPRISE_MONGO_URI.");
    for (const key of ["ENTERPRISE_JWT_SECRET", "ENTERPRISE_REPORTING_SECRET", "ENTERPRISE_SECRETS_MASTER_KEY", "MFA_ENCRYPTION_KEY"]) {
        if (!configuration[key]) {
            if (protectedData[key]) throw new Error("La base existente requiere conservar su clave " + key + ".");
            configuration[key] = randomSecret();
        }
        if (!/^[a-f0-9]{64}$/i.test(configuration[key])) throw new Error("La clave " + key + " no es válida.");
    }
    return configuration;
}

export const buildLandingEnvironment = ({ mongoUri, enterpriseUrl, frontendUrl, environment = "development" }) => formatEnvironment({
    NODE_ENV: environment, PORT: "3001", LANDING_MONGO_URI: mongoUri,
    ENTERPRISE_API_URL: enterpriseUrl, FRONTEND_URL: frontendUrl
});