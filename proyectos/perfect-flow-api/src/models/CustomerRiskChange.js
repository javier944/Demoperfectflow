import { Schema, model } from "mongoose";
import { riskEvaluationSchema } from "./schemas/WithdrawalRiskSchema.js";

/** Foto inmutable del riesgo del usuario. La revisión distingue dos visitas al mismo score. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    revision: {
        type: Number,
        required: true
    },
    previousScore: {
        type: Number,
        default: null
    },
    score: {
        type: Number,
        default: null
    },
    delta: {
        type: Number,
        default: null
    },
    trigger: String,
    eventId: String,
    evaluatedAt: Date,
    evaluation: riskEvaluationSchema
}, {
    collection: "customerriskchanges",
    versionKey: false
});
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    revision: -1
}, {
    unique: true
});
export default model("CustomerRiskChange", schema);
