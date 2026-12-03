import { Schema, model } from "mongoose";
import { riskPolicySchema } from "./schemas/WithdrawalRiskSchema.js";

/** Política vigente por comercio. La versión evita sobrescribir cambios administrativos concurrentes. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true,
        unique: true
    },
    version: {
        type: Number,
        required: true,
        default: 1
    },
    settings: {
        type: riskPolicySchema,
        required: true
    },
    updatedBy: {
        type: String,
        required: true
    }
}, {
    collection: "merchantriskpolicies",
    timestamps: true,
    versionKey: false
});
export default model("MerchantRiskPolicy", schema);
