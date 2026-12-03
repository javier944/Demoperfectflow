import {
    randomBytes,
    createCipheriv,
    createDecipheriv,
} from "node:crypto";

/** Lee los 32 bytes hexadecimales de la clave del backend. No genera ni cambia .env. */
const encryptionKey = () => {
    const value = process.env.MFA_ENCRYPTION_KEY || "";
    if (!/^[a-f0-9]{64}$/i.test(value)) {
        const mfaConfigurationRequiredError = new Error("El autenticador requiere configuración del administrador. Contacta a soporte.");
        mfaConfigurationRequiredError.status = 503;
        mfaConfigurationRequiredError.code = "MFA_CONFIGURATION_REQUIRED";
        throw mfaConfigurationRequiredError;
    }
    return Buffer.from(value, "hex");
};

/** Cifra Base32 en el mismo formato iv:tag:contenido utilizado por auth.service.js. */
export const encryptEnrollmentSecret = secret => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString("hex")).join(":");
};

/** Descifra y autentica el secreto pendiente; una alteración provoca un error. */
export const decryptEnrollmentSecret = value => {
    const parts = String(value || "").split(":");
    if (parts.length !== 3 ||
        !/^[a-f0-9]{24}$/i.test(parts[0]) ||
        !/^[a-f0-9]{32}$/i.test(parts[1]) ||
        !/^(?:[a-f0-9]{2})+$/i.test(parts[2])) {
        throw new Error("Secreto MFA cifrado inválido.");
    }
    const [iv, tag, encrypted] = parts.map(part => Buffer.from(part, "hex"));
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
};
