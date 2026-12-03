import { Schema, model } from "mongoose";

/** Guarda el resultado en la transacción de borrado y fuera de las colecciones reiniciables. */
const schema = new Schema({
    _id: { type: String, required: true },
    operationId: { type: String, required: true },
    operatorId: { type: String, required: true },
    operatorEmail: { type: String, required: true },
    requestId: String,
    database: { type: String, required: true },
    clientId: { type: String, required: true },
    scope: { type: String, required: true },
    websiteUsernameIds: [String],
    counts: { type: Map, of: Number, required: true },
    deletedCount: { type: Number, required: true },
    skippedCount: { type: Number, required: true }
}, { collection: "demoresetaudits", timestamps: true, versionKey: false });

export default model("DemoResetAudit", schema);
