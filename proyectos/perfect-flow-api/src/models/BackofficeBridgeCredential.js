/** Credencial individual del comercio que autentica su canal de Backoffice con PerfectFlow. */
import mongoose from "mongoose";
const backofficeBridgeCredentialSchema = new mongoose.Schema({
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        unique: true,
        index: true,
        trim: true
    },
    secretHash: {
        type: String,
        required: true,
        select: false
    },
    // Secreto independiente cifrado AES-256-GCM para verificar X-Backoffice-Operator-Assertion por comercio.
    operatorAssertionSecretEncrypted: {
        type: String,
        default: null,
        select: false
    },
    operatorAssertionSecretHash: {
        type: String,
        default: null,
        select: false
    },
    operatorAssertionConfigured: {
        type: Boolean,
        default: false
    },
    operatorAssertionVersion: {
        type: Number,
        default: 0
    },
    active: {
        type: Boolean,
        default: true
    },
    version: {
        type: Number,
        default: 1
    },
    revokedAt: {
        type: Date,
        default: null
    }
}, {
    timestamps: true,
    collection: "backofficebridgecredentials"
});
export default mongoose.models.BackofficeBridgeCredential || mongoose.model("BackofficeBridgeCredential", backofficeBridgeCredentialSchema);
