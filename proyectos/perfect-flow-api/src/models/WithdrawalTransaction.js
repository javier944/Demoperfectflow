import { Schema, model } from "mongoose";
import { riskEvaluationSchema } from "./schemas/WithdrawalRiskSchema.js";

/** Historial permanente del retiro. La caducidad de la sesión no elimina solicitudes, pagos ni evaluaciones. */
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
        required: true,
        unique: true
    },
    idempotencyKey: {
        type: String,
        required: true
    },
    requestHash: {
        type: String,
        required: true
    },
    customerName: {
        type: String,
        required: true
    },
    approvedAt: Date,
    paymentMethod: {
        type: String,
        enum: ["bank_transfer"],
        default: "bank_transfer"
    },
    amountCents: {
        type: Number,
        default: null,
        min: 1,
        validate: value => value === null || Number.isSafeInteger(value)
    },
    currency: {
        type: String,
        enum: ["MXN", "USD", null],
        default: null
    },
    status: {
        type: String,
        enum: ["pending", "review", "rejected", "approved", "paid", "failed", "canceled", "returned"],
        required: true
    },
    clabe: {
        type: String,
        default: null
    },
    clientIp: {
        type: String,
        default: null,
        select: false
    },
    expiresAt: {
        type: Date,
        required: true
    },
    risk: {
        type: riskEvaluationSchema,
        required: true
    },
    riskHistory: {
        type: [riskEvaluationSchema],
        default: []
    },
    review: {
        decision: {
            type: String,
            enum: ["approved", "rejected", null],
            default: null
        },
        fingerprint: String,
        operator: String,
        userId: String,
        role: String,
        reason: String,
        decidedAt: Date
    },
    payment: {
        reference: String,
        occurredAt: Date,
        notifiedAt: Date,
        events: [{
            _id: false,
            status: String,
            reference: String,
            occurredAt: Date,
            notifiedAt: Date,
            eventHash: String
        }]
    }
}, {
    collection: "withdrawaltransactions",
    timestamps: true,
    versionKey: false
});
schema.index({
    clientId: 1,
    idempotencyKey: 1
}, {
    unique: true
});
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    createdAt: -1
});
schema.index({
    clientId: 1,
    "payment.reference": 1
}, {
    unique: true,
    partialFilterExpression: {
        "payment.reference": {
            $type: "string"
        }
    }
});
schema.index({ clientId: 1, clientIp: 1, createdAt: 1 });
export default model("WithdrawalTransaction", schema);
