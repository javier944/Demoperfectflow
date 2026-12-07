import { identityFallbackProvider, pickIdentityProviderPolicy } from "./identityProviderPolicy.js";

/** Regiones oficiales donde Amazon Rekognition Face Liveness está disponible (us-east-2 NO está soportada). */
export const AWS_FACE_LIVENESS_REGIONS = [
    "us-east-1",
    "us-west-2",
    "eu-west-1",
    "ap-northeast-1",
    "ap-south-1",
    "sa-east-1",
    "ap-southeast-5",
    "ap-southeast-7"
];

// El portal integra la captura oficial y requiere credenciales de streaming restringidas.
// Cada despliegue exige autorización explícita mediante AWS_LIVENESS_CAPTURE_ENABLED, rol válido y clave de evidencia.
export const AWS_LIVENESS_CAPTURE_INTEGRATED = true;

const validRegion = value => typeof value === "string" && /^[a-z]{2}-[a-z-]+-\d$/.test(value.trim());

/** Comprueba únicamente presencia y formato local de configuración AWS y Verificamex; no hace llamadas remotas. */
export const getIdentityProviderConfiguration = (env = process.env) => {
    const awsRegion = (env.AWS_REGION || "us-east-2").trim();
    const awsLivenessRegion = (env.AWS_REKOGNITION_LIVENESS_REGION || "").trim();
    const hasStaticKeys = Boolean(env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim());
    const hasInstanceRole = env.AWS_USE_INSTANCE_ROLE === "true";
    const awsProfileConfigured = typeof env.AWS_PROFILE === "string" && Boolean(env.AWS_PROFILE.trim());
    // La cadena estándar del SDK resolverá el perfil en tiempo de ejecución; no se consulta ni se anuncia su validez remota.
    const awsCredentialsConfigured = hasStaticKeys || hasInstanceRole || awsProfileConfigured;
    const awsRegionValid = validRegion(awsRegion);
    const awsLivenessRegionSupported = AWS_FACE_LIVENESS_REGIONS.includes(awsLivenessRegion);
    const awsStreamRoleConfigured = Boolean(
        env.AWS_LIVENESS_STREAM_ROLE_ARN?.trim() &&
        /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@_/-]{1,512}$/.test(env.AWS_LIVENESS_STREAM_ROLE_ARN.trim())
    );
    const awsCaptureEnabled = env.AWS_LIVENESS_CAPTURE_ENABLED === "true";
    const awsEnabled = env.AWS_IDENTITY_ENABLED !== "false";
    const awsConfigured = awsEnabled && awsCredentialsConfigured && awsRegionValid && awsLivenessRegionSupported && awsStreamRoleConfigured;
    const rawEngine = typeof env.AWS_INE_OCR_ENGINE === "string" ? env.AWS_INE_OCR_ENGINE.trim().toLowerCase() : "";
    const awsBedrockApproved = typeof env.AWS_BEDROCK_OCR_APPROVED === "string" && env.AWS_BEDROCK_OCR_APPROVED.trim().toLowerCase() === "true";
    // Bedrock es opcional: permanece desactivado salvo motor explícito y aprobación; nunca se activa por AWS_BEDROCK_OCR_MODEL_ID.
    const awsOcrEngine = ["bedrock", "textract_bedrock_fallback"].includes(rawEngine) && awsBedrockApproved
        ? rawEngine
        : "textract";
    const awsBedrockRegion = (env.AWS_BEDROCK_REGION || awsRegion).trim();
    const awsBedrockRegionValid = validRegion(awsBedrockRegion);
    const awsBedrockModelId = (env.AWS_BEDROCK_OCR_MODEL_ID || "us.amazon.nova-pro-v1:0").trim();
    const awsBedrockModelIdValid = /^[a-z0-9][a-z0-9._:/-]{2,127}$/i.test(awsBedrockModelId);
    const awsOcrReady = awsEnabled && awsCredentialsConfigured && awsRegionValid &&
        (awsOcrEngine === "textract" || (awsBedrockApproved && awsBedrockRegionValid && awsBedrockModelIdValid));

    const verificamexConfigured = Boolean(env.VERIFICAMEX_API_KEY?.trim());
    const evidenceConfigured = typeof env.PLD_EVIDENCE_KEY === "string" && /^[a-f0-9]{64}$/i.test(env.PLD_EVIDENCE_KEY);

    return {
        aws: awsConfigured,
        awsLivenessCaptureIntegrated: AWS_LIVENESS_CAPTURE_INTEGRATED,
        awsCaptureReady: awsConfigured && AWS_LIVENESS_CAPTURE_INTEGRATED && awsCaptureEnabled && evidenceConfigured,
        awsCaptureEnabled,
        awsEnabled,
        awsRegion,
        awsRegionValid,
        awsOcrEngine,
        awsBedrockRegion,
        awsBedrockRegionValid,
        awsBedrockModelId,
        awsBedrockModelIdValid,
        awsOcrReady,
        awsLivenessRegion: awsLivenessRegion || null,
        awsLivenessRegionSupported,
        awsCredentialsConfigured,
        awsProfileConfigured,
        awsStreamRoleConfigured,
        verificamex: verificamexConfigured,
        evidenceConfigured
    };
};

export const identityProviderConfigured = (provider, config) => {
    if (provider === "aws") return config.awsCaptureReady === true;
    if (provider === "verificamex") return config.verificamex === true;
    return false;
};

/** Valida que los proveedores activos y el complemento oficial tengan configuración local válida. */
export const validateIdentityProviderActivation = (policy, config = getIdentityProviderConfiguration()) => {
    const clean = pickIdentityProviderPolicy(policy);
    const errors = [];

    if (clean.providers.aws.enabled) {
        if (!config.awsEnabled) {
            errors.push("Amazon AWS está deshabilitado en el entorno (AWS_IDENTITY_ENABLED=false).");
        } else if (!config.awsLivenessRegionSupported) {
            errors.push(
                `Amazon Rekognition Face Liveness no es compatible con ${config.awsLivenessRegion || config.awsRegion}. La región de captura debe estar disponible y autorizada para este proyecto.`
            );
        } else if (!config.awsCredentialsConfigured) {
            errors.push("Faltan credenciales locales de Amazon AWS (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, AWS_PROFILE o AWS_USE_INSTANCE_ROLE=true).");
        } else if (!config.awsStreamRoleConfigured) {
            errors.push("Falta AWS_LIVENESS_STREAM_ROLE_ARN válido para emitir credenciales temporales de captura.");
        } else if (config.awsOcrEngine !== "textract" && (!config.awsBedrockRegionValid || !config.awsBedrockModelIdValid)) {
            errors.push("La configuración local de Amazon Bedrock OCR (región o modelo) no tiene un formato válido.");
        }
        if (!config.evidenceConfigured) {
            errors.push("Falta PLD_EVIDENCE_KEY válida para conservar la evidencia de identidad cifrada.");
        }
        if (!config.awsLivenessCaptureIntegrated) {
            errors.push("Amazon AWS no puede activarse hasta comprobar la captura oficial de Face Liveness en el portal de retiro.");
        } else if (!config.awsCaptureEnabled) {
            errors.push("Amazon AWS no está autorizado para nuevas capturas de Face Liveness en este despliegue.");
        }
    }

    const needsVerificamex =
        clean.providers.verificamex.enabled ||
        (clean.primaryProvider === "aws" && clean.officialComplement === "verificamex") ||
        identityFallbackProvider(clean) === "verificamex";

    if (needsVerificamex && !config.verificamex) {
        errors.push("Falta VERIFICAMEX_API_KEY en el entorno para usar Verificamex como conector, complemento oficial o respaldo.");
    }

    return errors;
};
