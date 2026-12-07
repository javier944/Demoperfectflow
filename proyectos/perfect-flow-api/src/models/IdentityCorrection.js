/** Propuesta y resolución auditable de corrección de identidad derivada de lectura INE y evidencia confiable. */
import { Schema, model } from "mongoose";

const identityCorrectionSchema = new Schema({
    correctionId: {
        type: String,
        required: true,
        unique: true
    },
    clientId: {
        type: String,
        required: true,
        index: true
    },
    websiteUsernameId: {
        type: String,
        required: true,
        index: true
    },
    sessionId: {
        type: String,
        required: true,
        index: true
    },
    checkId: {
        type: String,
        required: true
    },
    source: {
        type: String,
        enum: ["withdrawal_identity", "pld_integral"],
        default: "withdrawal_identity"
    },
    pldIdentitySessionId: {
        type: String,
        default: null
    },
    status: {
        type: String,
        enum: ["collecting", "pending_review", "applied", "rejected", "superseded"],
        required: true,
        default: "collecting"
    },
    authorizationType: {
        type: String,
        enum: ["official_corroborated", "trusted_ine_ocr", "merchant_operator", null],
        default: null
    },
    discrepancyTypes: {
        type: [String],
        default: []
    },
    changedFields: {
        type: [String],
        default: []
    },
    fieldOrigins: {
        type: Schema.Types.Mixed,
        default: {}
    },
    reason: {
        type: String,
        default: null
    },
    profileVersionBefore: {
        type: Number,
        default: 0
    },
    profileVersionAfter: {
        type: Number,
        default: null
    },
    profileFingerprintBefore: {
        type: String,
        required: true
    },
    profileFingerprintAfter: {
        type: String,
        default: null
    },
    rfcChanged: {
        type: Boolean,
        default: false
    },
    rfcConfirmationRequired: {
        type: Boolean,
        default: false
    },
    previousRfcSource: {
        type: String,
        default: null
    },
    preservedFiscalValidationId: {
        type: String,
        default: null
    },
    clabeLast4: {
        type: String,
        default: null
    },
    accountVerificationId: {
        type: String,
        default: null
    },
    // Sólo referencias de operaciones e indicadores no sensibles; jamás imágenes ni PII en claro.
    evidenceRefs: {
        type: Schema.Types.Mixed,
        default: {}
    },
    // Detalle cifrado AES-256-GCM con valores anteriores, propuestos y aplicados.
    encryptedPayload: {
        type: String,
        required: true,
        select: false
    },
    authorizedBy: {
        type: String,
        default: null
    },
    authorizedRole: {
        type: String,
        default: null
    },
    resolutionReason: {
        type: String,
        default: null
    },
    resolvedAt: {
        type: Date,
        default: null
    },
    // Trazabilidad exacta del reemplazo: evento disparador, campos reemplazados, RFC antes/despues y fecha/hora.
    replacementAudit: {
        triggerEventType: { type: String, default: null },
        triggerOperationId: { type: String, default: null },
        triggerProvider: { type: String, default: null, select: false },
        replacedFields: { type: [String], default: [] },
        rfcBefore: { type: String, default: null },
        rfcAfter: { type: String, default: null },
        replacedDate: { type: String, default: null },
        replacedTime: { type: String, default: null },
        replacedAtUtc: { type: String, default: null }
    },
    requestId: {
        type: String,
        default: null
    }
}, {
    timestamps: true,
    versionKey: false
});

identityCorrectionSchema.index({ clientId: 1, checkId: 1 }, { unique: true });
identityCorrectionSchema.index({ clientId: 1, status: 1, createdAt: -1 });
identityCorrectionSchema.index({ clientId: 1, websiteUsernameId: 1, createdAt: -1 });

export default model("IdentityCorrection", identityCorrectionSchema);
