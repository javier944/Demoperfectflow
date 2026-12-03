import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

// Reserva y valoración inmutables de cada evento incluido en un cierre.
const billingClosingEventSchema = new Schema({
    eventId: {
        type: String,
        required: true
    },
    clientId: {
        type: String,
        required: true
    },
    closingId: {
        type: String,
        required: true
    },
    eventType: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    quantity: {
        type: Number,
        required: true,
        min: 1
    },
    unitPrice: {
        type: Number,
        required: true,
        min: 0
    },
    currency: {
        type: String,
        required: true,
        enum: ["USD"]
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
    date: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "billingusdclosingevents"
});
billingClosingEventSchema.index({
    clientId: 1,
    eventId: 1
}, {
    unique: true
});
billingClosingEventSchema.index({
    clientId: 1,
    closingId: 1
});
export default adminConnection.model("BillingClosingEvent", billingClosingEventSchema);
