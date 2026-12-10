import { MongoClient } from "mongodb";
import { formatEnvironment, randomSecret } from "./environmentFiles.service.js";

const invalid = message => Object.assign(new Error(message), { status: 400, code: "INSTALLATION_CONFIG_INVALID" });
const text = value => typeof value === "string" ? value.trim() : "";
export const installationOrigin = (value, environment) => {
    try {
        const url = new URL(text(value));
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
            environment === "production" && url.protocol !== "https:" || url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error();
        return url.origin;
    } catch { throw invalid("Indica URLs válidas del entorno seleccionado."); }
};
const database = value => {
    try {
        const uri = text(value);
        if (!/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?]+/.test(uri)) throw new Error();
        const options = new MongoClient(uri).options;
        if (!options.dbName || !options.credentials?.username) throw new Error();
        const host = options.srvHost || options.hosts.map(String).sort().join(",");
        return { uri, name: options.dbName, host: host.toLowerCase(), identity: host.toLowerCase() + "/" + options.dbName, username: options.credentials.username };
    } catch { throw invalid("Configura una URI MongoDB con usuario y base explícita."); }
};

/** AWS se prepara explícitamente en Virginia; nunca se habilita desde la descarga de .env. */
export function validateAwsLivenessInstallation(input, environment, previous = {}) {
    const value = (key, fallback = "") => {
        const supplied = input[key] === undefined ? previous[key] : input[key];
        if (supplied == null || supplied === "") return fallback;
        if (typeof supplied !== "string" || /[\r\n\0]/.test(supplied)) throw invalid("AWS: configuración no válida.");
        return supplied.trim() || fallback;
    };
    const awsRegion = value("awsRegion", "us-east-1");
    const awsLivenessRegion = value("awsLivenessRegion", "us-east-1");
    if (awsRegion !== "us-east-1" || awsLivenessRegion !== "us-east-1") {
        throw invalid("AWS: utiliza Virginia (us-east-1), la región autorizada para esta instalación.");
    }
    const awsLivenessStreamRoleArn = value("awsLivenessStreamRoleArn");
    if (awsLivenessStreamRoleArn && (awsLivenessStreamRoleArn.length > 600 || !/^arn:aws:iam::\d{12}:role\/(?:[A-Za-z0-9_+=,.@-]+\/)*[A-Za-z0-9_+=,.@-]{1,64}$/.test(awsLivenessStreamRoleArn))) {
        throw invalid("AWS: indica el ARN del rol IAM de captura, no sus credenciales.");
    }
    const awsProfile = value("awsProfile");
    if (awsProfile && (environment !== "development" || !/^[A-Za-z0-9_.@+-]{1,100}$/.test(awsProfile))) {
        throw invalid("AWS: el nombre de perfil local es válido únicamente en desarrollo.");
    }
    if (input.awsLivenessCaptureEnabled !== undefined && input.awsLivenessCaptureEnabled !== false && input.awsLivenessCaptureEnabled !== "false") {
        throw invalid("AWS: el aprovisionamiento no habilita captura real. Completa las verificaciones antes de activarla.");
    }
    return { awsRegion, awsLivenessRegion, awsLivenessStreamRoleArn, awsProfile, awsLivenessCaptureEnabled: false };
}

const DEFAULT_LOCAL_OCR_URL = "http://127.0.0.1:4020";
const DEFAULT_LOCAL_LIVENESS_URL = "http://127.0.0.1:4022";

function validateOptionalHexSecret(value, label) {
    if (value === undefined || value === null || value === "") return "";
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value.trim())) {
        throw invalid(`${label}: indica un secreto hexadecimal de 64 caracteres o déjalo vacío para generarlo automáticamente.`);
    }
    return value.trim().toLowerCase();
}

/** Valida URLs de los microservicios internos propios (OCR y Prueba de vida). Nunca guarda secretos aquí. */
export function validateInternalServicesInstallation(input = {}, environment, previous = {}) {
    const resolveUrl = (key, localDefault) => {
        const supplied = input[key];
        const fallback = previous[key] !== undefined && previous[key] !== null
            ? previous[key]
            : (environment === "development" ? localDefault : "");
        const candidate = supplied === undefined ? fallback : supplied;
        if (candidate === null || candidate === "") return "";
        if (typeof candidate !== "string" || /[\r\n\0]/.test(candidate)) {
            throw invalid(`URL inválida para ${key}.`);
        }
        const trimmed = candidate.trim();
        if (!trimmed) return "";
        return installationOrigin(trimmed, environment);
    };

    const internalOcrUrl = resolveUrl("internalOcrUrl", DEFAULT_LOCAL_OCR_URL);
    const internalLivenessUrl = resolveUrl("internalLivenessUrl", DEFAULT_LOCAL_LIVENESS_URL);
    return { internalOcrUrl, internalLivenessUrl };
}

function buildInternalServiceEnv(url, secret, { portVar, hostVar, secretVar, defaultPort }) {
    const parsed = new URL(url);
    const port = parsed.port || (parsed.protocol === "https:" ? "443" : String(defaultPort));
    const host = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) ? "127.0.0.1" : "0.0.0.0";
    return formatEnvironment({
        [portVar]: port,
        [hostVar]: host,
        [secretVar]: secret
    });
}

export function validateInstallation(input, environment, previous = {}) {
    const api = database(input.apiMongoUri);
    const reports = database(input.reportingUri);
    const backoffice = database(input.backofficeMongoUri);
    if (api.identity !== reports.identity || api.username === reports.username || api.identity === backoffice.identity || api.host !== backoffice.host) {
        throw invalid("API y reportes requieren la misma base con usuarios distintos; Backoffice requiere otra base del mismo clúster.");
    }
    for (const corporate of [process.env.ENTERPRISE_MONGO_URI, process.env.LANDING_READONLY_MONGO_URI].filter(Boolean)) {
        if ([api.identity, backoffice.identity].includes(database(corporate).identity)) throw invalid("Las bases operativas deben ser independientes de Enterprise y Landing.");
    }
    if (input.includeDemo === true) throw invalid("Configura Demo exclusivamente en su apartado del cliente 1.");
    const webhookUrl = text(input.webhookUrl);
    const webhookSecret = text(input.webhookSecret);
    if (webhookSecret && !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(webhookSecret)) {
        throw invalid("La clave de firma de Verificamex debe tener el prefijo whsec_.");
    }
    if (webhookUrl) {
        try {
            const webhook = new URL(webhookUrl);
            if (webhook.protocol !== "https:" || webhook.username || webhook.password || webhook.hash) throw new Error();
        } catch {
            throw invalid("La URL del webhook de Verificamex debe ser una dirección HTTPS válida.");
        }
        if (!webhookSecret) throw invalid("Para activar el webhook, agrega la clave de firma de Verificamex.");
    }
    if (environment === "production" && text(input.verificamexApiKey) && (!webhookUrl || !webhookSecret)) {
        throw invalid("Verificamex en producción requiere URL HTTPS y clave de firma del webhook.");
    }
    const apiUrl = installationOrigin(input.apiUrl, environment);
    const apiPublicUrl = installationOrigin(input.apiPublicUrl || apiUrl, environment);
    const backofficeUrl = installationOrigin(input.backofficeUrl, environment);
    const backofficeOrigin = installationOrigin(input.backofficeOrigin, environment);
    const enterpriseUrl = installationOrigin(input.enterpriseUrl, environment);
    return { api, reports, backoffice, apiUrl, apiPublicUrl, backofficeUrl, backofficeOrigin,
        enterpriseUrl, verificamexApiKey: text(input.verificamexApiKey), webhookUrl, webhookSecret,
        awsLiveness: validateAwsLivenessInstallation(input, environment, previous),
        internalServices: validateInternalServicesInstallation(input, environment, previous) };
}

export function prepareInstallation(clientId, environment, input, pldEvidenceKey = randomSecret(), previous = {}) {
    if (!["development", "production"].includes(environment)) throw invalid("Entorno inválido.");
    const config = validateInstallation(input, environment, previous);
    const aws = config.awsLiveness;
    const internalServices = config.internalServices;
    const infrastructureSecret = randomSecret();
    const billingSecret = randomSecret();
    const suppliedOcrSecret = validateOptionalHexSecret(input.internalOcrSecret, "PERFECT_FLOW_OCR_SECRET");
    const suppliedLivenessSecret = validateOptionalHexSecret(input.internalLivenessSecret, "PERFECT_FLOW_LIVENESS_SECRET");
    const ocrSecret = internalServices.internalOcrUrl ? (suppliedOcrSecret || randomSecret()) : "";
    const livenessSecret = internalServices.internalLivenessUrl ? (suppliedLivenessSecret || randomSecret()) : "";

    const variables = {
        NODE_ENV: environment, PORT: new URL(config.apiUrl).port || "4000", MONGO_URI: config.api.uri,
        PERFECT_FLOW_DEPLOYMENT_CLIENT_ID: clientId,
        PERFECT_FLOW_INFRASTRUCTURE_SECRET: infrastructureSecret,
        PERFECT_FLOW_COMMERCIAL_BILLING_SECRET: billingSecret, PLD_EVIDENCE_KEY: pldEvidenceKey, PLD_IDENTITY_ENABLED: input.pldIdentityEnabled === false || input.pldIdentityEnabled === "false" ? "false" : "true", STP_ENABLED: "false",
        PERFECT_FLOW_PUBLIC_URL: config.apiPublicUrl,
        VERIFICAMEX_API_KEY: config.verificamexApiKey,
        VERIFICAMEX_WEBHOOK_URL: config.webhookUrl, VERIFICAMEX_WEBHOOK_SECRET: config.webhookSecret,
        PERFECT_FLOW_PORTAL_EMBED_ORIGINS: config.backofficeOrigin,
        AWS_REGION: aws.awsRegion,
        AWS_REKOGNITION_LIVENESS_REGION: aws.awsLivenessRegion,
        AWS_LIVENESS_CAPTURE_ENABLED: "false",
        ...(aws.awsLivenessStreamRoleArn ? { AWS_LIVENESS_STREAM_ROLE_ARN: aws.awsLivenessStreamRoleArn } : {}),
        ...(aws.awsProfile ? { AWS_PROFILE: aws.awsProfile } : {}),
        ...(internalServices.internalOcrUrl ? {
            PERFECT_FLOW_OCR_URL: internalServices.internalOcrUrl,
            PERFECT_FLOW_OCR_SECRET: ocrSecret
        } : {}),
        ...(internalServices.internalLivenessUrl ? {
            PERFECT_FLOW_LIVENESS_URL: internalServices.internalLivenessUrl,
            PERFECT_FLOW_LIVENESS_SECRET: livenessSecret
        } : {})
    };
    const files = {
        "perfect-flow-api": formatEnvironment(variables),
        ...(internalServices.internalOcrUrl ? {
            "perfect-flow-ocr": buildInternalServiceEnv(internalServices.internalOcrUrl, ocrSecret, {
                portVar: "PERFECT_FLOW_OCR_PORT",
                hostVar: "PERFECT_FLOW_OCR_HOST",
                secretVar: "PERFECT_FLOW_OCR_SECRET",
                defaultPort: 4020
            })
        } : {}),
        ...(internalServices.internalLivenessUrl ? {
            "perfect-flow-liveness": buildInternalServiceEnv(internalServices.internalLivenessUrl, livenessSecret, {
                portVar: "PERFECT_FLOW_LIVENESS_PORT",
                hostVar: "PERFECT_FLOW_LIVENESS_HOST",
                secretVar: "PERFECT_FLOW_LIVENESS_SECRET",
                defaultPort: 4022
            })
        } : {})
    };
    return { clientId, environment, infrastructureSecret, awsLiveness: aws, internalServices, files };
}

export function finishInstallation(clientId, environment, input, credentials) {
    const config = validateInstallation(input, environment);
    const mfaKey = credentials.MFA_ENCRYPTION_KEY || text(input.backofficeMfaKey);
    if (!/^[a-f0-9]{64}$/i.test(mfaKey)) throw invalid("Para conservar los autenticadores de Backoffice, proporciona su clave MFA actual.");
    const files = {
        "perfect-flow-backoffice": formatEnvironment({
            NODE_ENV: environment, PORT: new URL(config.backofficeUrl).port || "4001", FRONTEND_ORIGIN: config.backofficeOrigin,
            BACKOFFICE_CLIENT_ID: clientId, BACKOFFICE_MONGO_URI: config.backoffice.uri,
            PERFECT_FLOW_READONLY_MONGO_URI: config.reports.uri, PERFECT_FLOW_INTERNAL_URL: config.apiUrl,
            BACKOFFICE_JWT_SECRET: credentials.BACKOFFICE_JWT_SECRET,
            BACKOFFICE_CLIENT_BRIDGE_SECRET: credentials.BACKOFFICE_CLIENT_BRIDGE_SECRET,
            ...(credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET ? { PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: credentials.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET } : {}),
            ENTERPRISE_REPORTING_URL: config.enterpriseUrl, ENTERPRISE_REPORTING_SECRET: credentials.ENTERPRISE_REPORTING_SECRET,
            MFA_ENCRYPTION_KEY: mfaKey
        }),
        "perfect-flow-backoffice-frontend": formatEnvironment({ PORT: new URL(config.backofficeOrigin).port || "8081", BACKOFFICE_BACKEND_URL: config.backofficeUrl })
    };
    return { ...files, ...(credentials.PERFECT_FLOW_API_KEY ? buildIntegrationFiles(clientId, environment, input, credentials.PERFECT_FLOW_API_KEY) : {}) };
}

export function buildIntegrationFiles(clientId, environment, input, apiKey) {
    const config = validateInstallation(input, environment);
    if (!apiKey) return {};
    return { "client-integration": formatEnvironment({
        PERFECT_FLOW_CLIENT_ID: clientId, PERFECT_FLOW_API_KEY: apiKey, PERFECT_FLOW_API_URL: config.apiPublicUrl
    }) };
}