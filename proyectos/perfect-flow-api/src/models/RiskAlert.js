import { Schema, model } from "mongoose";
import { riskEvaluationSchema } from "./schemas/WithdrawalRiskSchema.js";

/** Notificación persistente de riesgo: mantiene la explicación original y la resolución por operador. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    sessionId: {
        type: String,
        default: null
    },
    customerName: String,
    relatedDepositId: {
        type: String,
        default: null
    },
    isFirstDeposit: {
        type: Boolean,
        default: null
    },
    depositContext: {
        type: String,
        default: "history_unavailable"
    },
    // Identifica los avisos operativos que pueden mostrarse sin evaluación de riesgo.
    noticeType: {
        type: String,
        default: null
    },
    operationType: {
        type: String,
        default: "withdrawal"
    },
    relatedProfiles: [{
        type: String
    }],
    evidenceSource: {
        type: String,
        default: null
    },
    fingerprint: {
        type: String,
        required: true
    },
    evaluation: {
        type: riskEvaluationSchema,
        required: true
    },
    state: {
        type: String,
        enum: ["open", "acknowledged", "resolved"],
        default: "open"
    },
    reads: [{
        _id: false,
        userId: String,
        username: String,
        readAt: Date
    }],
    resolution: String,
    resolvedBy: String,
    resolvedAt: Date
}, {
    collection: "riskalerts",
    timestamps: true,
    versionKey: false
});
schema.index({
    clientId: 1,
    sessionId: 1,
    fingerprint: 1
}, {
    unique: true
});
schema.index({
    clientId: 1,
    state: 1,
    createdAt: -1
});
export default model("RiskAlert", schema);
