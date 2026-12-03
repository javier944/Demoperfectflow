import { Schema, Types } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Bitácora administrativa. Admite los ObjectId históricos y las claves de recuperación de cierres sin duplicar auditorías. */
const schema = new Schema({
    // La recuperación de facturación usa una clave compuesta de texto; los demás eventos usan ObjectId.
    _id: {
        type: Schema.Types.Mixed,
        default: () => new Types.ObjectId()
    },
    operatorId: String,
    operatorName: String,
    action: {
        type: String,
        required: true
    },
    target: String,
    result: String,
    requestId: String,
    date: String,
    time: String,
    // Cada acción registra atributos propios; no se almacenan contraseñas ni secretos en details.
    details: Schema.Types.Mixed,
    centralSyncedAt: {
        type: Date,
        default: null
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, {
    collection: "adminauditlogs",
    versionKey: false,
    strict: "throw"
});
schema.index({
    createdAt: -1
}, {});

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("AdminAuditLog", schema);
