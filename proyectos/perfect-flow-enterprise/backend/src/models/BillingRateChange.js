import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";
import { BILLING_EVENT_TYPES } from "../config/billing.js";

// Historial administrativo: documenta cambios, no inventa vigencias históricas.
const billingRateChangeSchema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    eventType: {
        type: String,
        required: true,
        enum: BILLING_EVENT_TYPES
    },
    unitPrice: {
        type: Number,
        required: true,
        min: 0
    },
    previousPrice: {
        type: Number,
        default: null
    },
    currency: {
        type: String,
        required: true,
        enum: ["USD"]
    },
    active: {
        type: Boolean,
        required: true
    },
    date: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    },
    createdBy: {
        type: String,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "billingusdratechanges"
});
billingRateChangeSchema.index({
    clientId: 1,
    date: -1,
    time: -1
});
export default adminConnection.model("BillingRateChange", billingRateChangeSchema);
