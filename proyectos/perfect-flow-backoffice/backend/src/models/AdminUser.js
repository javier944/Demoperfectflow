import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Cuenta de acceso administrativo. El hash se consulta únicamente para autenticar; las respuestas públicas lo excluyen. */
const schema = new Schema({
    username: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        match: /^[a-z0-9._-]{3,60}$/
    },
    passwordHash: {
        type: String,
        required: true
    },
    role: {
        type: String,
        required: true
    },
    active: {
        type: Boolean,
        default: false
    },
    tokenVersion: {
        type: Number,
        default: 0,
        min: 0
    },
    registrationStatus: {
        type: String,
        enum: ["pending", "approved", "inactive"]
    },
    provisionedBy: String,
    mfaEnabled: {
        type: Boolean,
        default: false
    },
    // Material cifrado; nunca devolverlo en listados o respuestas de acceso.
    mfaSecretEncrypted: {
        type: String,
        select: false
    },
    mfaLastAcceptedStep: {
        type: Number,
        default: -1
    },
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: Date
}, {
    collection: "adminusers",
    versionKey: false,
    strict: "throw"
});
schema.index({
    username: 1
}, {
    unique: true
});
schema.index(
    {
        role: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            role: "superadmin"
        },
        name: "unique_backoffice_superadmin"
    },
);

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("AdminUser", schema);
