import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";

/** Evidencia registrada por el motor: se consulta, no se recalcula desde el panel. */
const evaluationSchema = new Schema({
    evaluatedAt: Date,
    policyVersion: Number,
    score: Number,
    rawScore: Number,
    effectiveScore: Number,
    rawAction: String,
    authorizationIds: [String],
    status: String,
    action: String,
    evaluatedRules: Number,
    totalRules: Number,
    rules: [{
        _id: false,
        code: String,
        label: String,
        state: String,
        points: Number,
        explanation: String,
        rawState: String,
        rawPoints: Number,
        rawAction: String,
        authorizationId: String,
        authorization: Schema.Types.Mixed,
        action: String
    }]
}, { _id: false });

/** Movimiento permanente. Incluye estados no pagados y la última evaluación del retiro. */
const schema = new Schema({
    clientId: String,
    websiteUsernameId: String,
    sessionId: String,
    customerName: String,
    clabe: String,
    approvedAt: Date,
    expiresAt: Date,
    paymentMethod: String,
    review: Schema.Types.Mixed,
    payment: Schema.Types.Mixed,
    riskHistory: [evaluationSchema],
    currency: String,
    amountCents: Number,
    status: String,
    createdAt: Date,
    updatedAt: Date,
    risk: evaluationSchema
});
schema.plugin(readOnly);
export default sourceConnection.model("FinancialWithdrawal", schema, "withdrawaltransactions");
