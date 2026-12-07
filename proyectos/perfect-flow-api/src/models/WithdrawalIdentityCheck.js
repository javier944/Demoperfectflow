import { Schema, model } from "mongoose";

/** Evidencia adicional separada de PLD, vinculada a una cuenta y sesión de retiro. */
const schema = new Schema({
    checkId: { type: String, required: true, unique: true },
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true },
    subjectFingerprint: { type: String, required: true },
    nameReviewOnly: { type: Boolean, default: false },
    policyFingerprint: { type: String, required: true },
    clabe: { type: String, default: null },
    verificationId: { type: String, default: null },
    correctionId: { type: String, default: null },
    correctionStatus: {
        type: String,
        enum: ["none", "collecting", "pending_review", "applied", "rejected"],
        default: "none"
    },
    ocrCompleted: { type: [String], default: [] },
    correctedSubjectFingerprint: { type: String, default: null },
    correctedPolicyFingerprint: { type: String, default: null },
    identityCoreFingerprint: { type: String, default: null },
    services: [String],
    completed: [String],
    operationRefs: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["pending", "processing", "verified", "review", "unavailable"], required: true },
    expiryYear: Number,
    verifiedAt: Date,
    processingSince: Date,
    livenessSessionId: String,
    consentAt: Date,
    consentVersion: String,
    reason: String,
    frontEvidence: { type: String, select: false },
    backEvidence: { type: String, select: false },
    frontOriginalEvidence: { type: String, select: false },
    backOriginalEvidence: { type: String, select: false }
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1, subjectFingerprint: 1, policyFingerprint: 1, verifiedAt: -1 });
schema.index({ clientId: 1, sessionId: 1 });
schema.index({ clientId: 1, sessionId: 1, status: 1, verifiedAt: -1 });
export default model("WithdrawalIdentityCheck", schema);