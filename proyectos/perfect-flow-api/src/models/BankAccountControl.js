import { Schema, model } from "mongoose";

/** Bloqueo de una CLABE dentro de un comercio; la revisión técnica coordina decisiones concurrentes. */
const schema = new Schema({
    _id: {
        type: String,
        required: true
    },
    clientId: {
        type: String,
        required: true
    },
    clabe: {
        type: String,
        required: true
    },
    blocked: {
        type: Boolean,
        default: false
    },
    version: {
        type: Number,
        default: 0
    },
    revision: {
        type: Number,
        default: 0
    },
    reason: {
        type: String,
        default: null
    },
    updatedBy: {
        type: String,
        default: null
    },
    decidedAt: {
        type: Date,
        default: null
    }
}, {
    collection: "bankaccountcontrols",
    timestamps: true,
    versionKey: false
});
schema.index({
    clientId: 1,
    clabe: 1
}, {
    unique: true
});
schema.index({
    clientId: 1,
    blocked: 1,
    decidedAt: -1
});
export default model("BankAccountControl", schema);
