import { Schema, model } from "mongoose";

/** Autorización administrativa de una condición. No es dinero disponible ni evidencia de pago. */
const schema = new Schema({
    id: { type: String, required: true, unique: true },
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    ruleCode: { type: String, required: true },
    ruleSignature: { type: String, required: true },
    identitySignature: { type: String, required: true },
    clabe: { type: String, required: true },
    currency: { type: String, required: true, enum: ["MXN", "USD"] },
    maxAmountCents: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    sourceSessionId: { type: String, required: true },
    sourceFingerprint: { type: String, required: true },
    policyVersion: Number,
    operator: { type: String, required: true },
    userId: { type: String, default: null },
    role: { type: String, default: null },
    reason: { type: String, required: true },
    approvedAt: { type: Date, required: true },
    expiresAt: { type: Date, default: null },
    active: { type: Boolean, default: true },
    revokedAt: { type: Date, default: null },
    revokedBy: { type: String, default: null },
    revokedReason: { type: String, default: null },
    metricLimits: { type: new Schema({ rfcFingerprint: String, sharedRfcFingerprint: String, sharedClabeFingerprint: String, sharedDeviceFingerprint: String, sharedIpFingerprint: String, sharedMacFingerprint: String, exposureCents: Number, ratio: Number, sharedPlayers: Number, sharedRfcProfiles: Number, sharedDeviceProfiles: Number, sharedIpProfiles: Number, sharedMacProfiles: Number, recentRequests: Number, recentDepositsCount: Number, recentDepositCents: Number, minutesSinceDeposit: Number }, { _id: false }), default: () => ({}) }
}, { collection: "riskauthorizations", timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1, active: 1, clabe: 1, currency: 1 });
export default model("RiskAuthorization", schema);
