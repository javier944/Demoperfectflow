import {
    randomBytes,
    createCipheriv,
    createDecipheriv,
} from "node:crypto";
import { callPerfectFlow } from "./perfectFlow.service.js";
// Esta clave maestra se administra en un gestor de secretos o entorno del SERVIDOR.
// Nunca se devuelve por HTTP ni se persiste en MongoDB.

/**
 * Obtiene y valida la clave utilizada para cifrar los secretos administrativos.
 */
const getEncryptionKey = (keyValue = process.env.ENTERPRISE_SECRETS_MASTER_KEY) => {
    const value = String(keyValue ?? "").trim();
    if (!/^[a-fA-F0-9]{64}$/.test(value)) {
        const secretsStorageNotConfiguredError = new Error("Configura ENTERPRISE_SECRETS_MASTER_KEY (64 caracteres hexadecimales) en el servidor.");
        secretsStorageNotConfiguredError.status = 503;
        secretsStorageNotConfiguredError.code = "SECRETS_STORAGE_NOT_CONFIGURED";
        throw secretsStorageNotConfiguredError;
    }
    return Buffer.from(value, "hex");
};

/**
 * Cifra el valor con el algoritmo y la configuración existentes.
 */
export const encryptBackofficeSecret = (plainText, keyValue) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(keyValue), iv);
    const ciphertext = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
    return {
        algorithm: "aes-256-gcm",
        iv: iv.toString("base64"),
        tag: cipher.getAuthTag().toString("base64"),
        ciphertext: ciphertext.toString("base64")
    };
};

/**
 * Descifra el valor almacenado usando la configuración existente.
 */
export const decryptBackofficeSecret = (payload, keyValue) => {
    const decipher = createDecipheriv("aes-256-gcm", getEncryptionKey(keyValue), Buffer.from(payload.iv, "base64"));
    decipher.setAuthTag(Buffer.from(payload.tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(payload.ciphertext, "base64")), decipher.final()]).toString("utf8");
};

// Uso interno exclusivo del backend Enterprise para aprovisionar el Backoffice.
// Nunca exponer este método ni su resultado directamente en una respuesta HTTP.

/**
 * Solicita activar el enlace autenticado entre los servidores.
 */
export const activateBackofficeBridge = async (clientId, encryptedSecret, encryptedOperatorSecret = null, operatorAssertionVersion = undefined) => {
    const secret = decryptBackofficeSecret(encryptedSecret);
    const operatorAssertionSecret = encryptedOperatorSecret?.ciphertext
        ? decryptBackofficeSecret(encryptedOperatorSecret)
        : undefined;
    return callPerfectFlow(
        `/bridge-credentials/${encodeURIComponent(clientId)}`,
        {
            method: "PUT",
            body: {
                secret,
                ...(operatorAssertionSecret ? {
                    operatorAssertionSecret,
                    ...(Number.isInteger(operatorAssertionVersion) && operatorAssertionVersion >= 1 ? { operatorAssertionVersion } : {})
                } : {})
            }
        },
    );
};

/**
 * Registra o rota únicamente el secreto independiente de aserción de operador en Perfect Flow API sin modificar el puente vigente.
 */
export const activateOperatorAssertionCredential = async (clientId, encryptedOperatorSecret, operatorAssertionVersion = undefined) => {
    const operatorAssertionSecret = decryptBackofficeSecret(encryptedOperatorSecret);
    return callPerfectFlow(
        `/bridge-credentials/${encodeURIComponent(clientId)}/operator-assertion`,
        {
            method: "PUT",
            body: {
                operatorAssertionSecret,
                ...(Number.isInteger(operatorAssertionVersion) && operatorAssertionVersion >= 1 ? { operatorAssertionVersion } : {})
            }
        },
    );
};
