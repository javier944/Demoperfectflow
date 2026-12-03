import { Schema, model } from "mongoose";

/** Bandeja de avisos STP. Un aviso sin autenticación documental solo solicita conciliación; no autoriza cuentas. */
const schema = new Schema({
    fingerprint: {
        type: String,
        required: true,
        unique: true
    },
    attemptId: {
        type: Schema.Types.ObjectId,
        ref: "StpPennyTest",
        required: true
    },
    kind: {
        type: String,
        enum: ["state", "cep"],
        required: true
    },
    receivedAt: {
        type: Date,
        default: Date.now
    },
    state: {
        type: String,
        default: null
    }
}, {
    versionKey: false,
    collection: "stpcallbacks"
});
export default model("StpCallback", schema);
