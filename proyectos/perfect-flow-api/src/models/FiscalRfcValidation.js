import { Schema, model } from "mongoose";

/** Evidencia fiscal mínima para el expediente; el cuerpo completo del proveedor no se conserva. */
const schema = new Schema({
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true },
    kycReferenceId: { type: String, required: true },
    identityVersion: { type: Number, default: 0 },
    verificationId: String,
    rfc: { type: String, required: true },
    status: { type: String, enum: ["pending", "verified", "review", "unavailable"], required: true },
    provider: { type: String, default: "verificamex_sat" },
    satValid: Boolean,
    nameMatch: Boolean,
    birthDateMatch: Boolean,
    registeredName: String,
    requestId: String,
    attempts: { type: Number, default: 1, min: 1 },
    diagnostic: { reason: String, httpStatus: Number, elapsedMs: Number },
    checkedAt: Date
}, { collection: "fiscalrfcvalidations", timestamps: true, versionKey: false });
schema.index({ clientId: 1, sessionId: 1, rfc: 1 }, { unique: true });
schema.index({ clientId: 1, websiteUsernameId: 1, checkedAt: -1 });
schema.index({ clientId: 1, websiteUsernameId: 1, kycReferenceId: 1, createdAt: -1 });
export default model("FiscalRfcValidation", schema);
