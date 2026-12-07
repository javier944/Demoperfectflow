/** Emite aserciones HMAC-SHA256 de operador autenticado para decisiones sensibles hacia Perfect Flow API. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { BRIDGE_SECRET, JWT_SECRET } from "../config/index.js";

export const OPERATOR_ASSERTION_HEADER = "X-Backoffice-Operator-Assertion";
const SAFE_ID = /^[^\x00-\x1f\x7f]{1,120}$/;

const assertionError = (status, code, message) => Object.assign(new Error(message), { status, code });

const sameBytes = (a, b) => {
    const bufA = Buffer.from(String(a || ""), "utf8");
    const bufB = Buffer.from(String(b || ""), "utf8");
    return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
};

export const resolveOperatorAssertionSecret = (env = process.env) => {
    const secret = typeof env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET === "string"
        ? env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET.trim()
        : "";
    if (secret.length < 32) {
        throw assertionError(
            503,
            "OPERATOR_ASSERTION_NOT_CONFIGURED",
            "Configura PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET (secreto independiente) para firmar decisiones de operador."
        );
    }
    const disallowed = [
        env.BACKOFFICE_CLIENT_BRIDGE_SECRET,
        env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET,
        env.BACKOFFICE_JWT_SECRET,
        BRIDGE_SECRET,
        JWT_SECRET
    ].filter(value => typeof value === "string" && value.trim().length > 0);
    if (disallowed.some(other => sameBytes(secret, other.trim()))) {
        throw assertionError(
            503,
            "OPERATOR_ASSERTION_NOT_CONFIGURED",
            "El secreto de aserción de operador debe ser independiente del secreto de puente y del JWT."
        );
    }
    return secret;
};

export const signOperatorAssertion = ({
    clientId,
    operatorId,
    operatorRole,
    action,
    targetId,
    issuedAt = Math.floor(Date.now() / 1000),
    ttlSeconds = 120
}, env = process.env) => {
    const secret = resolveOperatorAssertionSecret(env);
    const cleanClientId = typeof clientId === "string" ? clientId.trim() : "";
    const cleanOperatorId = typeof operatorId === "string" ? operatorId.trim() : "";
    const cleanRole = typeof operatorRole === "string" ? operatorRole.trim().toLowerCase() : "";
    const cleanAction = typeof action === "string" ? action.trim() : "";
    const cleanTargetId = typeof targetId === "string" ? targetId.trim() : "";
    const iat = Math.floor(Number(issuedAt));
    const ttl = Math.floor(Number(ttlSeconds));
    if (!cleanClientId || !SAFE_ID.test(cleanOperatorId) || !cleanRole || !cleanAction || !cleanTargetId ||
        !Number.isFinite(iat) || !Number.isFinite(ttl) || ttl < 1 || ttl > 300) {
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
    const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
    return `${encoded}.${signature}`;
};
