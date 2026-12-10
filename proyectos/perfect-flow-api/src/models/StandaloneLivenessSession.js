import { Schema, model } from "mongoose";

/** Prueba de vida independiente. No crea un expediente ni una sesión de retiro. */
const schema = new Schema({
    clientId: { type: String, required: true, index: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true, unique: true },
    idempotencyKey: { type: String, required: true },
    requestHash: { type: String, required: true },
    activeKey: { type: String },
    provider: { type: String, enum: ["aws", "perfect_flow_liveness"], default: "aws" },
    policyVersion: { type: Number, required: true },
    timeoutSeconds: { type: Number, required: true },
    status: { type: String, enum: ["prepared", "opening", "capturing", "confirming", "verified", "rejected", "review", "reconciliation", "expired", "cancelled"], default: "prepared", index: true },
    tokenHash: { type: String, select: false, required: true },
    sealedToken: { type: String, select: false, required: true },
    expiresAt: { type: Date, required: true },
    captureExpiresAt: Date,
    consentAt: Date,
    consentVersion: String,
    providerAttemptedAt: Date,
    providerSessionId: { type: String, select: false },
    challengeSteps: { type: [String], default: [] },
    challengeTokenHash: { type: String, select: false, default: null },
    fallbackUsed: { type: Boolean, default: false },
    billingEventType: { type: String, default: null },
    region: String,
    providerStatus: String,
    resultObservedAt: Date,
    billingRecordedAt: Date,
    lastQueryAt: Date,
    evidenceCount: { type: Number, default: 0 },
    sealedEvidence: { type: String, select: false },
    sessionReference: { type: String, default: null },
    billingMode: { type: String, enum: ["per_service", "package_step"], default: "per_service" },
    profileIdentityVersion: { type: Number, default: null },
    profileSnapshotAt: { type: Date, default: null }
}, { timestamps: true, versionKey: false });

schema.index({ clientId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ clientId: 1, activeKey: 1 }, { unique: true, partialFilterExpression: { activeKey: { $type: "string" } } });
schema.index({ clientId: 1, websiteUsernameId: 1, createdAt: -1 });
export default model("StandaloneLivenessSession", schema);
