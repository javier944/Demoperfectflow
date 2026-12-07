/** Sesión compuesta de verificación de identidad independiente de PLD (orquesta servicios individuales). */
import { Schema, model } from "mongoose";

const stepSchema = new Schema({
    serviceId: { type: String, required: true },
    required: { type: Boolean, default: true },
    conditionState: {
        type: String,
        enum: ["required", "pending_evaluation", "applicable", "not_applicable"],
        default: "required"
    },
    status: {
        type: String,
        enum: ["pending", "in_progress", "completed", "review", "rejected", "unavailable", "not_applicable"],
        default: "pending"
    },
    operationId: { type: String, default: null },
    livenessSessionId: { type: String, default: null },
    reusedFromOperationId: { type: String, default: null },
    reuseSkippedReason: { type: String, default: null },
    provider: { type: String, default: null },
    fallbackUsed: { type: Boolean, default: false },
    evidenceRef: { type: String, default: null },
    resultSummary: { type: Schema.Types.Mixed, default: null },
    subjectDigest: { type: String, default: null },
    technicalSteps: { type: [Schema.Types.Mixed], default: [] },
    completedAtUtc: { type: String, default: null }
}, { _id: false });

const identityVerificationSessionSchema = new Schema({
    sessionId: { type: String, required: true, unique: true, index: true },
    sessionVersion: { type: Number, required: true, default: 1 },
    clientId: { type: String, required: true, index: true },
    websiteUsernameId: { type: String, required: true, index: true },
    externalReference: { type: String, default: null },
    idempotencyKey: { type: String, required: true },
    payloadHash: { type: String, required: true },
    policyVersion: { type: Number, required: true, default: 0 },
    policyHash: { type: String, required: true },
    policySnapshot: { type: Schema.Types.Mixed, default: null },
    billingMode: { type: String, enum: ["per_service", "package"], default: "per_service" },
    billingReference: { type: String, default: null },
    billingSyncedVersion: { type: Number, default: 0 },
    profileIdentityVersion: { type: Number, default: null },
    createsPldExpedient: { type: Boolean, default: false, immutable: true },
    requiredServices: { type: [String], required: true },
    conditionalServices: { type: [String], default: [] },
    conditionalRules: { type: [Schema.Types.Mixed], default: [] },
    steps: { type: [stepSchema], default: [] },
    status: {
        type: String,
        enum: ["open", "in_progress", "completed", "review", "rejected", "expired", "closed"],
        default: "open",
        index: true
    },
    evidences: { type: [Schema.Types.Mixed], default: [] },
    outcomeSummary: { type: Schema.Types.Mixed, default: null },
    webhookUrl: { type: String, default: null },
    notificationStatus: {
        type: String,
        enum: ["not_ready", "pending", "delivered", "failed"],
        default: "not_ready"
    },
    notificationAttempts: { type: Number, default: 0 },
    notificationLastError: { type: String, default: null },
    notificationEmittedAt: { type: Date, default: null },
    notificationEventId: { type: String, default: null },
    notificationLeaseUntil: { type: Date, default: null },
    notificationClaimToken: { type: String, default: null },
    webhookDeliveryStatus: {
        type: String,
        enum: ["not_configured", "pending", "delivered", "failed"],
        default: "not_configured"
    },
    portalTokenHash: { type: String, select: false, default: null },
    portalSealedToken: { type: String, select: false, default: null },
    createdAtUtc: { type: String, required: true },
    completedAtUtc: { type: String, default: null },
    expiresAt: { type: Date, required: true },
    expiresAtUtc: { type: String, required: true }
}, {
    timestamps: true,
    versionKey: false
});

identityVerificationSessionSchema.index({ clientId: 1, idempotencyKey: 1 }, { unique: true });

export default model("IdentityVerificationSession", identityVerificationSessionSchema);
