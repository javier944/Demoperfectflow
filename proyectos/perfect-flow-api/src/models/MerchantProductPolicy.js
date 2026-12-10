/** Política comercial versionada por comercio: distingue servicios y sesiones contratados vs habilitados. */
import { Schema, model } from "mongoose";

const schema = new Schema({
    clientId: { type: String, required: true, immutable: true },
    version: { type: Number, required: true, immutable: true },
    services: { type: Schema.Types.Mixed, required: true, immutable: true },
    sessions: { type: Schema.Types.Mixed, required: true, immutable: true },
    sessionBillingModes: { type: Schema.Types.Mixed, default: undefined, immutable: true },
    sessionCompositions: { type: Schema.Types.Mixed, default: undefined, immutable: true },
    webhookPolicy: { type: Schema.Types.Mixed, default: undefined, immutable: true },
    changeId: { type: String, required: true, immutable: true },
    payloadHash: { type: String, required: true, immutable: true },
    actor: { type: Schema.Types.Mixed, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 500, immutable: true },
    requestId: { type: String, default: null, immutable: true },
    changedAt: { type: Date, required: true, immutable: true }
}, { versionKey: false });

schema.index({ clientId: 1, version: -1 }, { unique: true });
schema.index({ clientId: 1, changeId: 1 }, { unique: true });

export default model("MerchantProductPolicy", schema);
