/** Modelo de consulta. Sesión de retiro del usuario. Vincula su vigencia y las cuentas que pueden evaluarse durante la operación. */
import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";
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
    // Identificador público de la sesión utilizado en las consultas del portal.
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
        attempts: {
            type: Number,
            default: 0
        }
    },
    // Importe opcional que PerfectFlow recibió al crear la sesión.
    withdrawalAmount: {
        type: Number,
        default: null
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
// Proyección de lectura del esquema operativo; sus índices se administran en Perfect Flow API.
withdrawalSessionSchema.plugin(readOnly);
export default sourceConnection.model("WithdrawalSession", withdrawalSessionSchema, "withdrawalsessions");
