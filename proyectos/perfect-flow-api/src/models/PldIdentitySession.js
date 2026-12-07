import { Schema, model } from "mongoose";

const schema = new Schema({
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true, unique: true },
    idempotencyKey: { type: String, required: true },
    customerName: { type: String, required: true },
    providerId: String,
    providerMode: { type: String, enum: ["verificamex_v3", "aws_verificamex_hybrid", "aws_only"], default: "verificamex_v3" },
    policySnapshot: { type: Schema.Types.Mixed, default: undefined },
    fallbackUsed: { type: Boolean, default: false },
    uncoveredServices: { type: [String], default: [] },
    providerSteps: [new Schema({
        step: { type: String, required: true },
        provider: { type: String, required: true },
        status: { type: String, required: true },
        at: { type: Date, default: Date.now },
        detail: String,
        engine: { type: String, default: null },
        modelId: { type: String, default: null },
        attemptRole: { type: String, default: null },
        usage: { type: Schema.Types.Mixed, default: null }
    }, { _id: false })],
    awsLivenessSessionId: String,
    awsLivenessRegion: String,
    // Captura de un solo retiro, autorización temporal no persistida.
    awsWithdrawalSessionId: String,
    awsPreparationExpiresAt: Date,
    awsCaptureStartedAt: Date,
    awsLivenessExpiresAt: Date,
    awsCredentialsIssuedAt: Date,
    awsConfidence: Number,
    activeKey: { type: String, unique: true, sparse: true },
    verificationUrl: { type: String, select: false },
    status: { type: String, enum: ["creating", "open", "verifying", "verified", "review", "failed", "unavailable"], required: true },
    providerStatus: String,
    // El proveedor confirmó todas las comprobaciones, pero todavía falta archivar evidencia.
    providerValidated: Boolean,
    result: Number,
    faceMatch: Number,
    reason: String,
    correctionId: { type: String, default: null },
    correctionStatus: { type: String, enum: ["none", "collecting", "pending_review", "applied", "rejected"], default: "none" },
    curpDigest: { type: String, select: false },
    identity: { type: Schema.Types.Mixed, select: false },
    consent: { type: Schema.Types.Mixed, required: true, select: false },
    files: [new Schema({ providerFileId: String, type: { type: String }, mimeType: String, size: Number, digest: String, storageId: String }, { _id: false })],
    evidenceStatus: { type: String, enum: ["pending", "complete", "not_available"], default: "pending" },
    evidenceCheckedAt: Date,
    evidenceNextCheckAt: Date,
    evidenceAttempts: { type: Number, default: 0 },
    checkedAt: Date,
    nextCheckAt: Date,
    processingUntil: Date
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ providerId: 1 }, { unique: true, sparse: true });
schema.index({ clientId: 1, websiteUsernameId: 1, createdAt: -1 });
schema.index({ clientId: 1, curpDigest: 1, status: 1 });
schema.index({ providerStatus: 1, evidenceStatus: 1, evidenceNextCheckAt: 1 });
schema.index({ status: 1, nextCheckAt: 1 });
schema.index({ clientId: 1, websiteUsernameId: 1, awsCaptureStartedAt: -1 });
// Reportes de intentos sin evento comercial: lectura por comercio y periodo.
schema.index({ clientId: 1, awsCaptureStartedAt: 1 });
schema.index({ clientId: 1, "providerSteps.at": 1 });
export default model("PldIdentitySession", schema);
