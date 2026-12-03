import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";
import { BILLING_EVENT_TYPES } from "../config/billing.js";

// El detalle conserva precio y cantidad utilizados. Cambiar una tarifa no altera un cierre.
const detailSchema = new Schema({
    eventType: {
        type: String,
        required: true,
        enum: BILLING_EVENT_TYPES
    },
    quantity: {
        type: Number,
        required: true,
        min: 0
    },
    eventCount: {
        type: Number,
        required: true,
        min: 0
    },
    unitPrice: {
        type: Number,
        required: true,
        min: 0
    },
    amountCents: {
        type: Number,
        required: true,
        min: 0
    },
    amountUsd: {
        type: Number,
        required: true,
        min: 0
    }
}, {
    _id: false
});
const billingClosingSchema = new Schema({
    id: {
        type: String,
        required: true
    },
    clientId: {
        type: String,
        required: true
    },
    month: {
        type: String,
        required: true
    },
    startDate: {
        type: String,
        required: true
    },
    endDate: {
        type: String,
        required: true
    },
    currency: {
        type: String,
        required: true,
        enum: ["USD"],
        default: "USD"
    },
    details: {
        type: [detailSchema],
        required: true
    },
    eventCount: {
        type: Number,
        required: true,
        min: 0
    },
    amountCents: {
        type: Number,
        required: true,
        min: 0
    },
    amountUsd: {
        type: Number,
        required: true,
        min: 0
    },
    status: {
        type: String,
        required: true,
        enum: ["closed", "paid"],
        default: "closed"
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
    },
    // Estas referencias describen una confirmación administrativa, no ejecutan una transferencia.
    paidDate: {
        type: String,
        default: null
    },
    paidTime: {
        type: String,
        default: null
    },
    paidBy: {
        type: String,
        default: null
    },
    paymentReference: {
        type: String,
        default: null,
        maxlength: 120
    },
    eventHash: {
        type: String,
        required: true
    },
    sha256: {
        type: String,
        required: true
    },
    // Pendientes durables guardados con la operación, no después de haber respondido.
    closingAuditPending: {
        type: Boolean,
        default: true
    },
    paymentAuditPending: {
        type: Boolean,
        default: false
    },
    closingRequestId: {
        type: String,
        default: null
    },
    paymentRequestId: {
        type: String,
        default: null
    },
    version: {
        type: Number,
        default: 3,
        enum: [3]
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "billingusdclosings"
});
billingClosingSchema.index({
    clientId: 1,
    month: 1
}, {
    unique: true
});
billingClosingSchema.index({
    id: 1
}, {
    unique: true
});
export default adminConnection.model("BillingClosing", billingClosingSchema);
