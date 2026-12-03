import { Schema, model } from "mongoose";

/** Documento de coordinación por comercio y usuario. Su escritura serializa retiros concurrentes en una transacción MongoDB. */
const schema = new Schema({
    _id: {
        type: String,
        required: true
    },
    revision: {
        type: Number,
        default: 0
    }
}, {
    collection: "withdrawalrisklocks",
    versionKey: false
});
export default model("WithdrawalRiskLock", schema);
