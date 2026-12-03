import { Schema, model } from "mongoose";

/** Eventos técnicos y de negocio seguros para supervisión. No admite bodies, claves, tokens ni secretos bancarios. */
const schema = new Schema({
    eventId: {
        type: String,
        required: true,
        unique: true
    },
    occurredAt: {
        type: Date,
        default: Date.now,
        index: true
    },
    clientId: {
        type: String,
        default: null
    },
    websiteUsernameId: {
        type: String,
        default: null
    },
    requestId: {
        type: String,
        default: null
    },
    operationId: {
        type: String,
        default: null
    },
    sessionId: {
        type: String,
        default: null
    },
    process: {
        type: String,
        required: true
    },
    phase: {
        type: String,
        required: true
    },
    status: {
        type: String,
        required: true
    },
    code: {
        type: String,
        required: true
    },
    message: {
        type: String,
        required: true
    },
    provider: {
        type: String,
        default: null
    },
    httpStatus: {
        type: Number,
        default: null
    },
    severity: {
        type: String,
        enum: ["info", "error"],
        default: "info"
    },
    durationMs: {
        type: Number,
        default: null
    },
    // Atención administrativa independiente de la conciliación y el estado bancario.
    acknowledgedBy: { type: String, default: null },
    acknowledgedAt: { type: Date, default: null },
    attendedBy: { type: String, default: null },
    attendedAt: { type: Date, default: null }
}, {
    versionKey: false,
    collection: "processevents"
});
schema.index({
    clientId: 1,
    occurredAt: -1,
    _id: -1
});
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    occurredAt: -1
});
schema.index({
    severity: 1,
    occurredAt: -1
});
export default model("ProcessEvent", schema);
