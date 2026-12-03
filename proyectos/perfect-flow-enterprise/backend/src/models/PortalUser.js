import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Solicitud de acceso a documentación. La aprobación vincula el correo con un comercio y conserva quién la revisó. */
const schema = new Schema({
    email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true
    },
    companyName: {
        type: String,
        required: true
    },
    passwordHash: {
        type: String,
        required: true
    },
    status: {
        type: String,
        enum: ["pending", "approved", "rejected", "suspended"],
        default: "pending"
    },
    clientId: String,
    createdAt: {
        type: Date,
        default: Date.now
    },
    reviewedAt: Date,
    reviewedBy: String
}, {
    collection: "portalusers",
    versionKey: false,
    strict: "throw"
});
schema.index({
    email: 1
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
export default adminConnection.model("PortalUser", schema);
