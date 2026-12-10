import { Schema, model } from "mongoose";

// Cada version pertenece al comercio y es inmutable: no modifica politica PLD.
const schema = new Schema({
    clientId: { type: String, required: true, immutable: true },
    version: { type: Number, required: true, immutable: true },
    services: { type: Schema.Types.Mixed, required: true, immutable: true },
    allowTrustedOcrAutoReplace: { type: Boolean, default: false, immutable: true },
    changeId: { type: String, required: true, immutable: true },
    payloadHash: { type: String, required: true, immutable: true },
    actor: { type: Schema.Types.Mixed, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 500, immutable: true },
    requestId: { type: String, default: null, immutable: true },
    changedAt: { type: Date, required: true, immutable: true }
}, { versionKey: false });
schema.index({ clientId: 1, version: -1 }, { unique: true });
schema.index({ clientId: 1, changeId: 1 }, { unique: true });
export default model("StandaloneIdentityServicePolicy", schema);
