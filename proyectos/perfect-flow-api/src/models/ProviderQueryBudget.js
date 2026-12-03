import { Schema, model } from "mongoose";

/** Control compartido por las réplicas. Una reserva separa consultas al proveedor por al menos 37 segundos. */
const schema = new Schema({
    _id: {
        type: String
    },
    nextAllowedAt: {
        type: Date,
        required: true
    }
}, {
    versionKey: false,
    collection: "providerquerybudgets"
});
export default model("ProviderQueryBudget", schema);
