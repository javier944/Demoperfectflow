import { Schema, model } from "mongoose";

const schema = new Schema({
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true, default: "documents" },
    documentId: { type: String, required: true },
    category: { type: String, enum: ["address_proof", "fiscal_certificate", "other_identification", "curp_certificate", "beneficial_owner_declaration", "beneficial_owner_identification", "representation_document", "privacy_notice_evidence"], required: true },
    reference: { type: new Schema({ providerFileId: String, type: { type: String }, mimeType: String, size: Number, digest: String, storageId: String }, { _id: false }), required: true },
    status: { type: String, enum: ["pending_review", "accepted", "rejected"], default: "pending_review" },
    uploadedAt: Date,
    reviewedAt: Date,
    reviewedBy: String,
    reviewReason: { type: String, select: false }
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1, documentId: 1 }, { unique: true });
schema.index({ clientId: 1, websiteUsernameId: 1, "reference.storageId": 1 });
export default model("PldDocument", schema);
