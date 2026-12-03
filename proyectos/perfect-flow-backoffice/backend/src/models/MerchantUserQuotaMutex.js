import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Arrendamiento temporal por comercio para serializar altas y activaciones de usuarios y respetar su cupo. */
const schema = new Schema({
    _id: {
        type: String,
        required: true
    },
    leaseUntil: Date,
    token: String
}, {
    collection: "merchantuserquotamutex",
    versionKey: false,
    strict: "throw"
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
export default adminConnection.model("MerchantUserQuotaMutex", schema);
