import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Secretos cifrados por comercio. iv y tag permiten verificar el cifrado AES-GCM antes de activar el puente interno. */
// Objeto cifrado persistido, nunca una clave en texto plano.
const encryptedSecretSchema = new Schema({
    algorithm: String,
    iv: String,
    tag: String,
    ciphertext: String
}, {
    _id: false
});
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    jwtSecret: encryptedSecretSchema,
    bridgeSecret: encryptedSecretSchema,
    operatorAssertionSecret: encryptedSecretSchema,
    reportingSecretHash: String,
    bridgeStatus: {
        type: String,
        enum: ["pending_activation", "active", "revoked"]
    },
    operatorAssertionStatus: {
        type: String,
        enum: ["not_configured", "pending_activation", "active", "revoked"],
        default: "not_configured"
    },
    operatorAssertionVersion: {
        type: Number,
        default: 0
    },
    updatedBy: String,
    updatedAt: Date,
    createdAt: Date,
    activatedAt: Date
}, {
    collection: "merchantbackofficesecrets",
    versionKey: false,
    strict: "throw"
});
schema.index({
    clientId: 1
}, {
    unique: true
});

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("MerchantBackofficeSecret", schema);
