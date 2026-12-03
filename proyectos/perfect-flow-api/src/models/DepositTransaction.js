/** Movimiento declarado por el comercio. La referencia única permite recuperar el depósito, su evidencia y el aviso de primer depósito. */
import { Schema, model } from "mongoose";
const schema = new Schema({
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        index: true
    },
    // Identificador del cliente dentro del comercio que envió la operación.
    isFirstDeposit: {
        type: Boolean,
        default: null
    },
    riskEvaluatedAt: {
        type: Date,
        default: null
    },
    websiteUsernameId: {
        type: String,
        required: true,
        index: true
    },
    transactionId: {
        type: String,
        required: true
    },
    // Procesador relacionado con la operación, cuando la respuesta lo proporciona.
    paymentProcessor: {
        type: String,
        required: true
    },
    paymentReferenceId: {
        type: String,
        default: null
    },
    amount: {
        type: Number,
        required: true,
        min: 0.01
    },
    currency: {
        type: String,
        required: true
    },
    customerName: {
        type: String,
        required: true
    },
    beneficiaryName: {
        type: String,
        default: null
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
        type: String,
        default: null
    },
    email: {
        type: String,
        default: null
    },
    rfc: {
        type: String,
        default: null
    },
    deviceId: { type: String, default: null, select: false },
    deviceMac: { type: String, default: null, select: false },
    clientIp: { type: String, default: null, select: false },
    confirmedData: {
        type: Boolean,
        default: null
    },
    evidenceTrust: {
        type: String,
        enum: ["unverified", "provider_metadata", "merchant_attested"],
        default: "unverified"
    },
    paymentData: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Huella de los datos recibidos para detectar solicitudes incompatibles.
    recordedAt: {
        type: Date,
        default: Date.now,
        immutable: true
    },
    requestHash: {
        type: String,
        default: null
    },
    // Referencia a la verificación original. No clonamos el trackingCode.
    bankVerificationId: {
        type: Schema.Types.ObjectId,
        ref: "AccountVerification",
        default: null
    },
    bankVerificationReused: {
        type: Boolean,
        default: false
    },
    bankVerificationLinkedAt: {
        type: Date,
        default: null
    },
    // Fecha operativa almacenada por separado en el formato del proyecto.
    createdDate: {
        type: String,
        required: true
    },
    // Hora operativa almacenada por separado en el formato del proyecto.
    createdTime: {
        type: String,
        required: true
    },
    updatedDate: {
        type: String,
        required: true
    },
    updatedTime: {
        type: String,
        required: true
    }
}, {
    versionKey: false
});
schema.index({
    clientId: 1,
    transactionId: 1
}, {
    unique: true
});
// Consultas de riesgo por usuario y coincidencias de CLABE dentro del mismo comercio.
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    createdDate: 1,
    createdTime: 1
});
schema.index({
    clientId: 1,
    clabe: 1,
    createdDate: 1,
    createdTime: 1
});
schema.index({ clientId: 1, deviceId: 1, recordedAt: 1 });
schema.index({ clientId: 1, deviceMac: 1, recordedAt: 1 });
schema.index({ clientId: 1, clientIp: 1, recordedAt: 1 });
export default model("DepositTransaction", schema);
