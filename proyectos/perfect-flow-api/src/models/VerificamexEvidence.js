import { Schema, model } from "mongoose";

/** Evidencia obtenida por GET autenticado al UUID reservado. Un webhook o el comercio no escriben este modelo. */
const verificamexEvidenceSchema = new Schema({
    attemptId: {
        type: String,
        required: true,
        unique: true
    },
    clientId: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    trackingCode: {
        type: String,
        required: true,
        index: true
    },
    source: {
        type: String,
        enum: ["authenticated_provider_query"],
        required: true
    },
    status: {
        type: String,
        required: true
    },
    clabe: {
        type: String,
        default: null
    },
    beneficiaryName: {
        type: String,
        default: null
    },
    taxId: {
        type: String,
        default: null
    },
    bankName: {
        type: String,
        default: null
    },
    receivedAt: {
        type: Date,
        required: true
    }
}, {
    collection: "verificamexevidences",
    versionKey: false
});
export default model("VerificamexEvidence", verificamexEvidenceSchema);
