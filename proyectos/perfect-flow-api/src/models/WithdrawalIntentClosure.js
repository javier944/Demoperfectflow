import { Schema, model } from "mongoose";

/** Recuerda referencias técnicas sustituidas para descartar un POST tardío aunque aún no exista su borrador. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    intentKey: {
        type: String,
        required: true
    },
    expiresAt: {
        type: Date,
        required: true,
        expires: 0
    }
}, {
    collection: "withdrawalintentclosures",
    versionKey: false
});
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    intentKey: 1
}, {
    unique: true
});
export default model("WithdrawalIntentClosure", schema);
