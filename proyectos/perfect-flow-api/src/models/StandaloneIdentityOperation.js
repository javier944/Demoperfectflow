import { Schema, model } from "mongoose";

const schema = new Schema({
    clientId: { type: String, required: true, immutable: true },
    websiteUsernameId: { type: String, required: true, immutable: true },
    operationId: { type: String, required: true, immutable: true },
    serviceId: { type: String, required: true, immutable: true },
    idempotencyKey: { type: String, required: true, immutable: true },
    payloadHash: { type: String, required: true, immutable: true },
    policyVersion: { type: Number, required: true, immutable: true },
    status: { type: String, enum: ["pending", "completed", "unavailable"], default: "pending" },
    provider: { type: String, default: null },
    fallbackUsed: { type: Boolean, default: false },
    providerSteps: { type: [{
        provider: { type: String, required: true },
        service: { type: String, required: true },
        status: { type: String, enum: ["accepted", "not_sent", "failed", "uncertain"], required: true },
        providerReference: { type: String, default: undefined },
        quantity: { type: Number, default: 1 },
        occurredAt: { type: Date, required: true },
        engine: { type: String, default: undefined },
        modelId: { type: String, default: undefined },
        attemptRole: { type: String, enum: ["primary", "complement", "fallback", "rescue"], default: undefined },
        usage: { type: Schema.Types.Mixed, default: undefined }
    }], default: [] },
    sessionReference: { type: String, default: null },
    billingMode: { type: String, enum: ["per_service", "package_step"], default: "per_service" },
    profileIdentityVersion: { type: Number, default: null },
    encryptedResult: { type: String, default: null, select: false },
    encryptedOriginalEvidence: { type: String, default: null, select: false },
    originalImageDigest: { type: String, default: null },
    originalImageMimeType: { type: String, default: null },
    completedAt: { type: Date, default: null },
    consentAt: { type: Date, required: true, immutable: true }
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, serviceId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ clientId: 1, operationId: 1 }, { unique: true });
schema.index({ clientId: 1, createdAt: -1 });
export default model("StandaloneIdentityOperation", schema);
