import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Cada cambio crea una versión; las tarifas anteriores nunca se reescriben. */
const providerCostRateSchema = new Schema({
    clientId: { type: String, required: true },
    environment: { type: String, enum: ["development", "production"], required: true },
    provider: { type: String, enum: ["stp", "verificamex"], required: true },
    service: { type: String, enum: ["bank_validation", "identity_pld", "fiscal_rfc_validation"], required: true },
    version: { type: Number, min: 1, required: true, validate: Number.isSafeInteger },
    currency: { type: String, enum: ["USD"], default: "USD", required: true },
    unitCostMicros: { type: Number, required: true, min: 0, max: 1000000000000, validate: Number.isSafeInteger },
    effectiveAt: { type: Date, required: true },
    updatedBy: { userId: { type: String, required: true }, username: { type: String, required: true } }
}, { timestamps: true, versionKey: false, collection: "providercostrates" });

providerCostRateSchema.index({ clientId: 1, environment: 1, provider: 1, service: 1, version: -1 }, { unique: true });
providerCostRateSchema.index({ clientId: 1, environment: 1, effectiveAt: -1 });

export default adminConnection.model("ProviderCostRate", providerCostRateSchema);
