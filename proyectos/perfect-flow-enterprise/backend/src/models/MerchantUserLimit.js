import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Límite de usuarios activos autorizado para un comercio; null conserva el significado de cupo ilimitado. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    maxActiveUsers: {
        type: Number,
        min: 0,
        default: null
    },
    updatedBy: String,
    updatedAt: Date
}, {
    collection: "merchantuserlimits",
    versionKey: false,
    strict: "throw"
});
schema.index({
    clientId: 1
}, {
    unique: true
});

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("MerchantUserLimit", schema);
