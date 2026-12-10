/** Sesión de retiro del usuario. Vincula su vigencia y las cuentas que pueden evaluarse durante la operación. */
import { Schema, model } from "mongoose";
const selectedAccountSchema = new Schema({
    beneficiaryName: {
        type: String,
        default: null
    },
    bankName: {
        type: String,
        default: null
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
        type: String,
        default: null
    },
    customerName: {
        type: String,
        default: null
    },
    rfc: {
        type: String,
        default: null
    },
    rfcSource: {
        type: String,
        default: null
    },
    taxId: {
        type: String,
        default: null
    },
    // Referencia a la evidencia de verificación bancaria relacionada.
    accountVerificationId: {
        type: String,
        default: null
    },
    matchAlgorithmVersion: {
        type: String,
        default: null
    },
    matchRfc: {
        type: Boolean,
        default: null
    },
    identityConfirmationMethod: {
        type: String,
        default: null
    }
}, {
    _id: false
});
const withdrawalSessionSchema = new Schema({
    // Importe privado del backend comercial; el portal público nunca lo serializa.
    // Identifica el borrador del comercio. Confirmar la cuenta crea el retiro financiero.
    intentKey: String,
    requestHash: String,
    portalClosedAt: Date,
    portalKey: String,
    portalIntentKey: String,
    withdrawalAmount: {
        type: Number,
        default: null,
        min: 0.01
    },
    currency: {
        type: String,
        default: null
    },
    // El historial permanece aunque el TTL elimine esta sesión.
    withdrawalTransactionId: {
        type: Schema.Types.ObjectId,
        ref: "WithdrawalTransaction",
        default: null
    },
    // Identificador público de la sesión utilizado en las consultas del portal.
    bankAttempts: {
        type: Number,
        default: 0,
        min: 0
    },
    sessionId: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    // Identificador del cliente dentro del comercio que envió la operación.
    websiteUsernameId: {
        type: String,
        required: true,
        index: true
    },
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        index: true
    },
    customerName: {
        type: String,
        required: true
    },
    status: {
        type: String,
        default: "pending"
    },
    // Cuenta seleccionada y resultado disponible dentro de la sesión.
    selectedAccount: {
        type: selectedAccountSchema,
        default: null
    },
    matchEvaluation: {
        type: Schema.Types.Mixed,
        default: null
    },
    identityConfirmation: {
        rfcCorrectionRequestedAt: { type: Date, default: null },
        clabe: {
            type: String,
            default: null
        },
        verificationId: {
            type: String,
            default: null
        },
        verifiedAt: {
            type: Date,
            default: null
        },
        fingerprint: String,
        identityVersion: {
            type: Number,
            default: null
        },
        attempts: {
            type: Number,
            default: 0
        }
    },
    // Cuenta seleccionada antes del expediente. No autoriza ni crea un movimiento financiero.
    // Persiste sólo la referencia interna reutilizada, aun cuando se quite la selección pendiente.
    withdrawalIdentityPldSessionId: { type: String, default: null },
    // Selección para recopilar evidencia nominal. Nunca es una selección autorizada.
    pendingNameReview: {
        type: new Schema({
            verificationId: { type: String, required: true },
            clabe: { type: String, required: true },
            profileFingerprint: { type: String, required: true },
            requestedAt: { type: Date, required: true }
        }, { _id: false }),
        default: null
    },
    pendingPldAccount: {
        type: new Schema({
            clabe: { type: String, required: true },
            verificationId: { type: String, required: true },
            identityFingerprint: { type: String, required: true },
            confirmationFingerprint: String,
            requestedAt: { type: Date, required: true },
            identitySessionId: String,
            requiresRevalidation: { type: Boolean, default: false },
            identityVersion: { type: Number, default: null }
        }, { _id: false }),
        default: null
    },
    // IP de juego declarada por el backend autenticado del comercio.
    // Nunca se expone al portal público.
    clientIp: {
        type: String,
        default: null,
        select: false
    },
    approvedAt: {
        type: Date,
        default: null
    },
    // Instante técnico de vencimiento. Se conserva Date para el índice TTL existente.
    expiresAt: {
        type: Date,
        required: true,
        index: {
            expires: 0
        }
    }
}, {
    timestamps: true,
    versionKey: false
});
withdrawalSessionSchema.index({
    clientId: 1,
    intentKey: 1
}, {
    unique: true,
    partialFilterExpression: {
        intentKey: {
            $type: "string"
        }
    }
});
withdrawalSessionSchema.index({
    portalKey: 1
}, {
    unique: true,
    sparse: true
});
export default model("WithdrawalSession", withdrawalSessionSchema);
