import {
    randomBytes,
    createCipheriv,
    createDecipheriv,
} from "node:crypto";

/** Lee los 32 bytes hexadecimales de la clave del backend. No genera ni cambia .env. */
const encryptionKey = (keyValue = process.env.MFA_ENCRYPTION_KEY) => {
    const value = keyValue || "";
    if (!/^[a-f0-9]{64}$/i.test(value)) {
        const mfaConfigurationRequiredError = new Error("El autenticador requiere configuración del administrador. Contacta a soporte.");
        mfaConfigurationRequiredError.status = 503;
        mfaConfigurationRequiredError.code = "MFA_CONFIGURATION_REQUIRED";
        throw mfaConfigurationRequiredError;
    }
    return Buffer.from(value, "hex");
};

/** Cifra Base32 en el mismo formato iv:tag:contenido utilizado por auth.service.js. */
export const encryptEnrollmentSecret = (secret, keyValue) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey(keyValue), iv);
    const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("hex")).join(":");
};

/** Descifra y autentica el secreto pendiente; una alteración impide el acceso. */
const unavailableSecret = () => {
    const error = new Error("No se puede validar el autenticador con la configuración actual. Contacta al administrador.");
    error.status = 503;
    error.code = "MFA_SECRET_UNAVAILABLE";
    return error;
};

export const decryptEnrollmentSecret = (value, keyValue) => {
    const parts = String(value || "").split(":");
    if (parts.length !== 3 ||
        !/^[a-f0-9]{24}$/i.test(parts[0]) ||
        !/^[a-f0-9]{32}$/i.test(parts[1]) ||
        !/^(?:[a-f0-9]{2})+$/i.test(parts[2])) {
        throw unavailableSecret();
    }
    const key = encryptionKey(keyValue);
    const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, "hex"));
    try {
        const decipher = createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    } catch {
        // Una clave distinta o un contenido alterado no permiten validar el segundo factor.
        throw unavailableSecret();
    }
};
