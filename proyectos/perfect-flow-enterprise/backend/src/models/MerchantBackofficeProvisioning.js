import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Módulos y límites de consulta que Enterprise permite usar al Backoffice del comercio. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    enabled: {
        type: Boolean,
        default: true
    },
    modules: [
        {
            type: String,
            enum: [
                "dashboard",
                "validations",
                "accounts",
                "withdrawals",
                "deposits",
                "billing",
                "shared-clabes",
                "processors",
                "users",
            ]
        },
    ],
    maxReportDays: {
        type: Number,
        min: 1,
        max: 365
    },
    pageSize: {
        type: Number,
        min: 1,
        max: 100
    },
    updatedBy: String,
    updatedAt: Date,
    createdAt: Date
}, {
    collection: "merchantbackofficeprovisioning",
    versionKey: false,
    strict: "throw"
});
schema.index({
    clientId: 1
}, {
    unique: true
});

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("MerchantBackofficeProvisioning", schema);
