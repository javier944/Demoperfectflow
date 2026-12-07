import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import mongoose from "mongoose";
import BackofficeBridgeCredential from "../models/BackofficeBridgeCredential.js";
import { evidenceKey, sealEvidence, openEvidence } from "../services/pldEvidence.service.js";
import { standaloneEvidenceKeyValue } from "../services/standaloneIdentityPolicy.service.js";

export const OPERATOR_ASSERTION_HEADER = "x-backoffice-operator-assertion";
export const MAX_OPERATOR_ASSERTION_TTL_SECONDS = 300;
const CLOCK_SKEW_SECONDS = 30;
const SAFE_ID = /^[^\x00-\x1f\x7f]{1,120}$/;

const assertionError = (status, code, message) => Object.assign(new Error(message), { status, code });

const sameBytes = (a, b) => {
    const bufA = Buffer.from(String(a || ""), "utf8");
    const bufB = Buffer.from(String(b || ""), "utf8");
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

/** Obtiene y valida el secreto independiente para firmar aserciones de operador de Backoffice. */
export const resolveOperatorAssertionSecret = (env = process.env) => {
    const secret = typeof env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET === "string"
        ? env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET.trim()
        : "";
    if (secret.length < 32) {
        throw assertionError(
            503,
            "OPERATOR_ASSERTION_NOT_CONFIGURED",
            "La firma criptográfica de operadores del Backoffice no está configurada."
        );
    }
    const bridgeSecrets = [
        env.PERFECT_FLOW_INFRASTRUCTURE_SECRET,
        env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET
    ].filter(value => typeof value === "string" && value.trim().length > 0);
    if (bridgeSecrets.some(bridge => sameBytes(secret, bridge.trim()))) {
        throw assertionError(
            503,
            "OPERATOR_ASSERTION_NOT_CONFIGURED",
            "La clave de aserción de operadores debe ser independiente del secreto de infraestructura."
        );
    }
    return secret;
};

const operatorSecretAad = clientId => JSON.stringify([String(clientId || "").trim(), "operator_assertion_secret"]);

const resolveCredentialEncryptionKey = (env = process.env) => {
    const raw = standaloneEvidenceKeyValue(env);
    if (typeof raw === "string" && /^[a-f0-9]{64}$/i.test(raw.trim())) {
        return evidenceKey(raw.trim());
    }
    throw assertionError(
        503,
        "OPERATOR_ASSERTION_STORAGE_UNAVAILABLE",
        "Configura IDENTITY_SERVICE_EVIDENCE_KEY o PLD_EVIDENCE_KEY (64 hex) para custodiar el secreto de operador."
    );
};

/** Cifra el secreto independiente de aserción de operador para persistirlo por comercio. */
export const sealOperatorAssertionSecret = (clientId, secret, env = process.env) => {
    const cleanSecret = typeof secret === "string" ? secret.trim() : "";
    if (!clientId || cleanSecret.length < 32) {
        throw assertionError(400, "INVALID_OPERATOR_ASSERTION_SECRET", "El secreto independiente de operador debe tener al menos 32 caracteres.");
    }
    const key = resolveCredentialEncryptionKey(env);
    return sealEvidence(Buffer.from(cleanSecret, "utf8"), operatorSecretAad(clientId), key).toString("base64");
};

/** Descifra el secreto independiente de operador custodiado en BackofficeBridgeCredential. */
export const openOperatorAssertionSecret = (clientId, encrypted, env = process.env) => {
    if (!clientId || typeof encrypted !== "string" || !encrypted) return "";
    const key = resolveCredentialEncryptionKey(env);
    return openEvidence(Buffer.from(encrypted, "base64"), operatorSecretAad(clientId), key).toString("utf8").trim();
};

/** Resuelve el secreto independiente de operador provisionado por comercio o por entorno, exigiendo separación y fallo cerrado ante errores técnicos. */
export const resolveOperatorAssertionCredentialForClient = async (clientId, env = process.env, store = BackofficeBridgeCredential) => {
    if (clientId && store?.findOne) {
        let row;
        try {
            row = await store.findOne({ clientId, active: true })
                .select("+operatorAssertionSecretEncrypted +operatorAssertionConfigured +secretHash")
                .lean();
        } catch {
            throw assertionError(
                503,
                "OPERATOR_ASSERTION_CREDENTIAL_UNAVAILABLE",
                "No fue posible consultar la credencial de aserción de operador del comercio."
            );
        }
        if (row?.operatorAssertionConfigured === true && !row?.operatorAssertionSecretEncrypted) {
            throw assertionError(
                503,
                "OPERATOR_ASSERTION_CREDENTIAL_CORRUPT",
                "La credencial provisionada de aserción de operador está incompleta; reprovisiónala desde Enterprise."
            );
        }
        if (row?.operatorAssertionSecretEncrypted) {
            let decrypted;
            try {
                decrypted = openOperatorAssertionSecret(clientId, row.operatorAssertionSecretEncrypted, env);
            } catch (error) {
                if (error?.code === "OPERATOR_ASSERTION_STORAGE_UNAVAILABLE") throw error;
                throw assertionError(
                    503,
                    "OPERATOR_ASSERTION_DECRYPT_FAILED",
                    "No fue posible descifrar la credencial provisionada de aserción de operador."
                );
            }
            if (typeof decrypted !== "string" || decrypted.length < 32) {
                throw assertionError(
                    503,
                    "OPERATOR_ASSERTION_CREDENTIAL_CORRUPT",
                    "La credencial provisionada de aserción de operador es inválida."
                );
            }
            const decryptedHash = createHash("sha256").update(decrypted).digest("hex");
            if (row.secretHash && sameBytes(decryptedHash, row.secretHash)) {
                throw assertionError(
                    503,
                    "OPERATOR_ASSERTION_NOT_CONFIGURED",
                    "El secreto de operador no puede coincidir con el secreto del puente del comercio."
                );
            }
            const infraSecrets = [env.PERFECT_FLOW_INFRASTRUCTURE_SECRET, env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET]
                .filter(value => typeof value === "string" && value.trim().length > 0);
            if (infraSecrets.some(bridge => sameBytes(decrypted, bridge.trim()))) {
                throw assertionError(
                    503,
                    "OPERATOR_ASSERTION_NOT_CONFIGURED",
                    "La clave de aserción de operadores debe ser independiente del secreto de infraestructura."
                );
            }
            return { secret: decrypted, source: "merchant_provisioned", clientId };
        }
    }
    return { secret: resolveOperatorAssertionSecret(env), source: "legacy_env", clientId: clientId || null };
};

export const resolveOperatorAssertionSecretForClient = async (clientId, env = process.env, store = BackofficeBridgeCredential) => {
    const resolved = await resolveOperatorAssertionCredentialForClient(clientId, env, store);
    return resolved.secret;
};

/** Emite un token compacto firmado con HMAC-SHA256 que acredita operador, rol, comercio y acción. */
export const signBackofficeOperatorAssertion = ({
    clientId,
    operatorId,
    operatorRole,
    action,
    targetId,
    issuedAt = Math.floor(Date.now() / 1000),
    ttlSeconds = 120
}, secret) => {
    if (typeof secret !== "string" || secret.trim().length < 32) {
        throw assertionError(500, "OPERATOR_ASSERTION_SECRET_INVALID", "Secreto de aserción inválido.");
    }
    const cleanClientId = typeof clientId === "string" ? clientId.trim() : "";
    const cleanOperatorId = typeof operatorId === "string" ? operatorId.trim() : "";
    const cleanRole = typeof operatorRole === "string" ? operatorRole.trim().toLowerCase() : "";
    const cleanAction = typeof action === "string" ? action.trim() : "";
    const cleanTargetId = typeof targetId === "string" ? targetId.trim() : "";
    const iat = Math.floor(Number(issuedAt));
    const ttl = Math.floor(Number(ttlSeconds));

    if (!cleanClientId || !SAFE_ID.test(cleanOperatorId) || !cleanRole || !cleanAction || !cleanTargetId ||
        !Number.isFinite(iat) || !Number.isFinite(ttl) || ttl < 1 || ttl > MAX_OPERATOR_ASSERTION_TTL_SECONDS) {
        throw assertionError(400, "INVALID_OPERATOR_ASSERTION_INPUT", "Parámetros de aserción de operador inválidos.");
    }

    const payload = {
        v: 1,
        clientId: cleanClientId,
        operatorId: cleanOperatorId,
        operatorRole: cleanRole,
        action: cleanAction,
        targetId: cleanTargetId,
        iat,
        exp: iat + ttl
    };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const signature = createHmac("sha256", secret.trim()).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
};

/** Verifica criptográficamente la aserción de operador para un comercio, acción y recurso específicos. */
export const verifyBackofficeOperatorAssertion = (token, {
    expectedClientId,
    expectedAction,
    expectedTargetId,
    nowMs = Date.now(),
    env = process.env,
    secret = null
} = {}) => {
    const signingSecret = secret ? String(secret).trim() : resolveOperatorAssertionSecret(env);
    if (typeof token !== "string" || !token.trim()) {
        throw assertionError(403, "OPERATOR_ASSERTION_REQUIRED", "Se requiere la firma criptográfica del operador autorizado.");
    }
    const parts = token.trim().split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) {
        throw assertionError(403, "INVALID_OPERATOR_ASSERTION", "La aserción criptográfica del operador es inválida.");
    }
    const [encoded, providedSignature] = parts;
    const expectedSignature = createHmac("sha256", signingSecret).update(encoded).digest("base64url");
    if (!sameBytes(providedSignature, expectedSignature)) {
        throw assertionError(403, "INVALID_OPERATOR_ASSERTION", "La firma del operador no es válida.");
    }

    let payload;
    try {
        payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch {
        throw assertionError(403, "INVALID_OPERATOR_ASSERTION", "La aserción criptográfica del operador no es legible.");
    }

    if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.v !== 1) {
        throw assertionError(403, "INVALID_OPERATOR_ASSERTION", "Formato de aserción de operador no soportado.");
    }
    const nowSec = Math.floor(nowMs / 1000);
    if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) ||
        payload.exp <= payload.iat ||
        payload.exp - payload.iat > MAX_OPERATOR_ASSERTION_TTL_SECONDS ||
        payload.iat > nowSec + CLOCK_SKEW_SECONDS ||
        payload.exp < nowSec - CLOCK_SKEW_SECONDS) {
        throw assertionError(403, "OPERATOR_ASSERTION_EXPIRED", "La aserción del operador expiró o tiene vigencia inválida.");
    }

    const operatorId = typeof payload.operatorId === "string" ? payload.operatorId.trim() : "";
    const operatorRole = typeof payload.operatorRole === "string" ? payload.operatorRole.trim().toLowerCase() : "";
    const clientId = typeof payload.clientId === "string" ? payload.clientId.trim() : "";
    const action = typeof payload.action === "string" ? payload.action.trim() : "";
    const targetId = typeof payload.targetId === "string" ? payload.targetId.trim() : "";

    if (!operatorId || !SAFE_ID.test(operatorId) || !operatorRole || !clientId || !action || !targetId) {
        throw assertionError(403, "INVALID_OPERATOR_ASSERTION", "La aserción del operador está incompleta.");
    }
    if (expectedClientId && clientId !== String(expectedClientId).trim()) {
        throw assertionError(403, "OPERATOR_ASSERTION_SCOPE_MISMATCH", "La aserción no corresponde al comercio autenticado.");
    }
    if (expectedAction && action !== String(expectedAction).trim()) {
        throw assertionError(403, "OPERATOR_ASSERTION_SCOPE_MISMATCH", "La aserción no corresponde a esta operación.");
    }
    if (expectedTargetId && targetId !== String(expectedTargetId).trim()) {
        throw assertionError(403, "OPERATOR_ASSERTION_SCOPE_MISMATCH", "La aserción no corresponde a la propuesta indicada.");
    }

    return {
        clientId,
        operatorId,
        operatorRole,
        action,
        targetId,
        iat: payload.iat,
        exp: payload.exp
    };
};
