import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Empresa y estado de su credencial operativa. La API de Perfect Flow sigue siendo responsable de activar o revocar la credencial. */
const schema = new Schema({
    clientId: {
        type: String,
        required: true
    },
    legalName: {
        type: String,
        required: true
    },
    tradeName: String,
    contactEmail: {
        type: String,
        required: true
    },
    active: {
        type: Boolean,
        default: true
    },
    credentialStatus: {
        type: String,
        enum: ["not_issued", "active", "revoked"],
        default: "not_issued"
    },
    credentialHash: String,
    credentialLastFour: String,
    credentialCreatedAt: Date,
    createdBy: String,
    createdAt: {
        type: Date,
        default: Date.now
    },
    updatedAt: Date
}, {
    collection: "merchantcompanies",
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
export default adminConnection.model("MerchantCompany", schema);
