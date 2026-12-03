import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";
import { BILLING_EVENT_TYPES } from "../config/billing.js";

// Una tarifa vigente por comercio y servicio. Se congela una copia al cerrar el mes.
const billingRateSchema = new Schema({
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
        min: 0,
        max: 1000000
    },
    currency: {
        type: String,
        required: true,
        enum: ["USD"],
        default: "USD"
    },
    active: {
        type: Boolean,
        required: true,
        default: true
    },
    date: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    },
    updatedBy: {
        type: String,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "billingusdrates"
});
billingRateSchema.index({
    clientId: 1,
    eventType: 1
}, {
    unique: true
});
export default adminConnection.model("BillingRate", billingRateSchema);
