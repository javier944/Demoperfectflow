import { Schema, model } from "mongoose";

/** Evidencia obtenida por consulta firmada a STP. El acuse recibido nunca llena este modelo directamente. */
const stpCepSchema = new Schema({
    attemptId: {
        type: Schema.Types.ObjectId,
        ref: "StpPennyTest",
        required: true,
        unique: true
    },
    clientId: {
        type: String,
        required: true,
        index: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    empresa: {
        type: String,
        required: true
    },
    claveRastreo: {
        type: String,
        required: true,
        unique: true
    },
    stpOrderId: {
        type: String,
        required: true
    },
    clabe: {
        type: String,
        required: true
    },
    amountCents: {
        type: Number,
        required: true,
        enum: [1]
    },
    transferStatus: {
        type: String,
        required: true,
        enum: ["registered", "liquidated", "returned", "cancelled"]
    },
    nombreCep: {
        type: String,
        default: null
    },
    rfcCep: {
        type: String,
        default: null
    },
    urlCep: {
        type: String,
        default: null,
        select: false
    },
    sello: {
        type: String,
        default: null,
        select: false
    },
    source: {
        type: String,
        enum: ["signed_order_query"],
        required: true
    },
    confirmedAt: {
        type: Date,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "stpceps"
});
export default model("StpCep", stpCepSchema);
