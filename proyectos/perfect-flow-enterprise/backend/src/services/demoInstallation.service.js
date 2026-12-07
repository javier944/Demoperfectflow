import { formatEnvironment } from "./environmentFiles.service.js";
import { installationOrigin } from "./installationEnvironment.service.js";

export const DEMO_CLIENT_ID = "1";
const invalid = message => Object.assign(new Error(message), { status: 400, code: "DEMO_INSTALLATION_INVALID" });

export function validateDemoInstallation(environment, deployment, input) {
    if (!deployment || deployment.clientId !== DEMO_CLIENT_ID || !deployment.reportDatabase)
        throw invalid("Registra primero el despliegue independiente del cliente 1.");
    if (input.clientId !== undefined && input.clientId !== DEMO_CLIENT_ID)
        throw invalid("Demo está reservado para el cliente 1.");
    const apiUrl = installationOrigin(deployment.apiUrl, environment);
    const apiPublicUrl = installationOrigin(input.apiPublicUrl || apiUrl, environment);
    const demoOrigin = installationOrigin(input.demoOrigin, environment);
    const demoBackendUrl = installationOrigin(input.demoBackendUrl, environment);
    const portalUrl = process.env.LANDING_PORTAL_API_URL || process.env.LANDING_ORIGIN ||
        (environment === "development" ? "http://127.0.0.1:3001" : "");
    if (!portalUrl) throw invalid("Configura la URL corporativa del portal en Enterprise.");
    const portal = installationOrigin(portalUrl, environment);
    const processor = String(input.demoPaymentProcessor || "test").trim();
    if (!/^[A-Za-z0-9._:-]{1,120}$/.test(processor)) throw invalid("Procesador de Demo inválido.");
    return { environment, database: deployment.reportDatabase, apiUrl, apiPublicUrl, demoOrigin, demoBackendUrl, portal, processor };
}

/** Demo tiene archivos propios; nunca sustituye las claves o URI de la API instalada. */
export function buildDemoInstallation(config, apiKey) {
    return {
        "client-demo-backend": formatEnvironment({
            NODE_ENV: config.environment, PORT: new URL(config.demoBackendUrl).port || "3000",
            PERFECT_FLOW_CLIENT_ID: DEMO_CLIENT_ID, PERFECT_FLOW_API_KEY: apiKey, PERFECT_FLOW_API_URL: config.apiUrl,
            CLIENT_DEMO_ORIGINS: config.demoOrigin, DEMO_PORTAL_API_URL: config.portal,
            DEMO_LAB_PAYMENT_PROCESSOR: config.processor, DEMO_LAB_RISK_ENABLED: "true"
        }),
        "client-demo-frontend": formatEnvironment({
            PORT: new URL(config.demoOrigin).port || "5501",
            DEMO_BACKEND_URL: config.demoBackendUrl, PERFECT_FLOW_PORTAL_BACKEND_URL: config.apiPublicUrl
        }),
        "demo-api-config": formatEnvironment({
            DEMO_LAB_RESET_CLIENT_ID: DEMO_CLIENT_ID, DEMO_LAB_RESET_DB_NAME: config.database,
            DEMO_LAB_RESET_TEST_USER_IDS: "pf-lab-bank-validation", DEMO_LAB_DEDICATED: "false",
            DEMO_BANK_VALIDATION_PROVIDER: "verificamex", DEMO_LAB_RISK_ENABLED: "true",
            DEMO_PORTAL_EMBED_ORIGIN: config.demoOrigin
        })
    };
}
