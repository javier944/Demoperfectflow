import mongoose from "mongoose";

/** Modelo de instalación para la cuenta de Enterprise, con el mismo formato de bcrypt del login. */
export function adminModel(connection) {
    const schema = new mongoose.Schema(
        {
            username: { type: String, required: true },
            passwordHash: { type: String, required: true, select: false },
            role: { type: String, required: true },
            active: Boolean,
            registrationStatus: String,
            tokenVersion: { type: Number, default: 0 },
            mfaEnabled: { type: Boolean, default: false },
            mfaSecretEncrypted: { type: String, select: false },
            mfaLastAcceptedStep: { type: Number, default: -1 },
        },
        { collection: "adminusers", timestamps: true, versionKey: false },
    );
    schema.index({ username: 1 }, { unique: true });
    return connection.model("InstallationAdmin", schema);
}

/** Modelo de inspección. exists() comprueba la presencia sin recuperar el texto cifrado. */
export function bridgeSecretsModel(connection) {
    const encrypted = new mongoose.Schema(
        { ciphertext: String, iv: String, tag: String },
        { _id: false },
    );
    const schema = new mongoose.Schema(
        { bridgeSecret: encrypted, jwtSecret: encrypted },
        { collection: "merchantbackofficesecrets" },
    );
    return connection.model("InstallationBridgeSecrets", schema);
}

/** Las vinculaciones MFA pendientes también pueden necesitar la clave anterior. */
export function enrollmentsModel(connection) {
    const schema = new mongoose.Schema(
        { secretEncrypted: { type: String, select: false } },
        { collection: "mfaenrollments" },
    );
    return connection.model("InstallationMfaEnrollment", schema);
}
