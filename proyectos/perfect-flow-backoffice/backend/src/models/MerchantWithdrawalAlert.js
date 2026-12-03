import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Configuración informativa de alertas de retiro por comercio. No autoriza ni rechaza retiros. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    enabled: Boolean,
    statuses: [
        {
            type: String,
            enum: ["pending", "approved", "rejected", "expired", "review", "canceled"]
        },
    ],
    message: String,
    minAmount: {
        type: Number,
        min: 0,
        default: null
    },
    currency: {
        type: String,
        enum: ["MXN", "USD"],
        default: "MXN"
    },
    updatedAt: Date,
    updatedBy: String
}, {
    collection: "merchantwithdrawalalerts",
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
export default adminConnection.model("MerchantWithdrawalAlert", schema);
