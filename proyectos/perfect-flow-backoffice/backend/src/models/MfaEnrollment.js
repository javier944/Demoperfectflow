import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Vinculación temporal. Una por usuario; el secreto nunca se guarda en texto claro. */
const schema = new Schema({
    user: {
        type: Schema.Types.ObjectId,
        ref: "AdminUser",
        required: true
    },
    enrollmentId: {
        type: String,
        required: true
    },
    secretEncrypted: {
        type: String,
        required: true,
        select: false
    },
    tokenVersion: {
        type: Number,
        required: true
    },
    attempts: {
        type: Number,
        default: 0,
        min: 0
    },
    expiresAt: {
        type: Date,
        required: true
    }
}, {
    collection: "mfaenrollments",
    timestamps: true,
    versionKey: false
});

// El índice único arbitra solicitudes simultáneas; TTL solo limpia documentos vencidos.
schema.index({
    user: 1
}, {
    unique: true
});
schema.index({
    expiresAt: 1
}, {
    expireAfterSeconds: 0
});
export default adminConnection.model("MfaEnrollment", schema);
