import { Schema, model } from "mongoose";

/** Historial inmutable de cambios de proveedores de identidad PLD. */
const identityProviderPolicyChangeSchema = new Schema({
    changeId: { type: String, required: true, unique: true, immutable: true },
    version: { type: Number, required: true, unique: true, immutable: true },
    previousVersion: { type: Number, required: true, immutable: true },
    payloadHash: { type: String, required: true, immutable: true },
    operatorId: { type: String, required: true, immutable: true },
    operatorName: { type: String, required: true, immutable: true },
    operatorRole: { type: String, required: true, immutable: true },
    changedAt: { type: Date, required: true, immutable: true },
    date: { type: String, required: true, immutable: true },
    time: { type: String, required: true, immutable: true },
    timeZone: { type: String, required: true, default: "America/Monterrey", immutable: true },
    reason: { type: String, required: true, maxlength: 500, immutable: true },
    requestId: { type: String, default: null, immutable: true },
    enterpriseRequestId: { type: String, default: null, immutable: true },
    ip: { type: String, default: null, immutable: true },
    userAgent: { type: String, default: null, immutable: true },
    before: { type: Schema.Types.Mixed, required: true, immutable: true },
    after: { type: Schema.Types.Mixed, required: true, immutable: true },
    changes: {
        type: [{
            field: { type: String, required: true },
            before: { type: Schema.Types.Mixed },
            after: { type: Schema.Types.Mixed }
        }],
        required: true,
        immutable: true
    }
}, { versionKey: false });

export default model("IdentityProviderPolicyChange", identityProviderPolicyChangeSchema);
