import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Tarifa interna estimada por operación observada; cada cambio empieza a regir al guardarse. */
const schema = new Schema({
    clientId: { type: String, required: true },
    environment: { type: String, enum: ["development", "production"], required: true },
    provider: { type: String, enum: ["aws", "verificamex", "stp", "perfect_flow_ocr", "perfect_flow_liveness", "apimarket"], required: true },
    service: { type: String, required: true },
    version: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    unitCostMicros: { type: Number, required: true, min: 0, validate: Number.isSafeInteger },
    active: { type: Boolean, required: true },
    effectiveAt: { type: Date, required: true },
    reason: { type: String, required: true, minlength: 10, maxlength: 500 },
    createdBy: { type: String, required: true }
}, { timestamps: true, versionKey: false, collection: "billingproviderrates" });

schema.index({ clientId: 1, environment: 1, provider: 1, service: 1, version: 1 }, { unique: true });
schema.index({ clientId: 1, environment: 1, provider: 1, service: 1, effectiveAt: -1 });

export default adminConnection.model("BillingProviderRate", schema);
