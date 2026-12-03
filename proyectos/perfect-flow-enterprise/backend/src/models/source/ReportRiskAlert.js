import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";

/** La lectura o resolución no elimina la evidencia histórica del score. */
const evaluationSchema = new Schema({
    evaluatedAt: Date,
    policyVersion: Number,
    score: Number,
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
        action: String
    }]
}, { _id: false });

/** Avisos asociados únicamente a su comercio, perfil y retiro. */
const schema = new Schema({
    clientId: String,
    websiteUsernameId: String,
    sessionId: String,
    operationType: String,
    noticeType: String,
    state: String,
    createdAt: Date,
    evaluation: evaluationSchema
});
schema.plugin(readOnly);
export default sourceConnection.model("ReportRiskAlert", schema, "riskalerts");
