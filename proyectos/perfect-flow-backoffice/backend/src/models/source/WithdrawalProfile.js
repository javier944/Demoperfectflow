/** Modelo de consulta. Perfil del usuario dentro del comercio. Reúne identidad KYC, cuentas registradas y referencia del primer depósito. */
import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";
const accountSchema = new Schema({
    beneficiaryName: {
        type: String,
        default: null
    },
    taxId: {
        type: String,
        default: null
    },
    matchRfc: {
        type: Boolean,
        default: null
    },
    bankName: {
        type: String,
        default: null
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
        type: String,
        required: true
    },
    transactionId: {
        type: String,
        default: null
    },
    // Procesador relacionado con la operación, cuando la respuesta lo proporciona.
    paymentProcessor: {
        type: String,
        default: null
    },
    paymentReferenceId: {
        type: String,
        default: null
    },
    // Referencia a la evidencia de verificación bancaria relacionada.
    accountVerificationId: {
        type: String,
        default: null
    },
    // Identificador del proveedor para consultar la validación existente.
    trackingCode: {
        type: String,
        default: null
    },
    // Origen del registro utilizado para clasificar su evidencia.
    source: {
        type: String,
        default: null
    },
    verificationMethod: {
        type: String,
        default: null
    },
    verificationStatus: {
        type: String,
        default: "pending"
    },
    // Elegibilidad almacenada; el servidor conserva sus comprobaciones antes del retiro.
    canWithdraw: {
        type: Boolean,
        default: false
    },
    withdrawalBlocked: {
        type: Boolean,
        default: false
    },
    withdrawalBlockReason: {
        type: String,
        default: null
    },
    // Copia de la resolución administrativa; la auditoría principal permanece
    // en AccountVerification junto con su historial de decisiones.
    authorizationReason: {
        type: String,
        default: null
    },
    authorizedBy: {
        type: String,
        default: null
    },
    authorizedDate: {
        type: String,
        default: null
    },
    authorizedTime: {
        type: String,
        default: null
    },
    verifiedDate: {
        type: String,
        default: null
    },
    verifiedTime: {
        type: String,
        default: null
    }
}, {
    _id: false
});
const withdrawalProfileSchema = new Schema({
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        index: true
    },
    // Identificador del cliente dentro del comercio que envió la operación.
    websiteUsernameId: {
        type: String,
        required: true,
        index: true
    },
    customerRiskScore: Number,
    customerRiskRawScore: Number,
    customerRiskEffectiveScore: Number,
    customerRiskEvaluation: Schema.Types.Mixed,
    lastActivityAt: Date,
    customerRiskCoverage: String,
    riskEvaluatedAt: Date,
    customerName: {
        type: String,
        required: true,
        trim: true
    },
    // Estado de identidad informado dentro del contexto del cliente.
    webSiteKycStatus: {
        type: String,
        enum: ["not_verified", "pending", "verified", "rejected"],
        default: "not_verified"
    },
    kycProvider: {
        type: String,
        default: null
    },
    // Referencia de la evidencia de identidad que recibió Perfect Flow.
    kycReferenceId: {
        type: String,
        default: null
    },
    kycVerifiedDate: {
        type: String,
        default: null
    },
    kycVerifiedTime: {
        type: String,
        default: null
    },
    // Datos fiscales recibidos o calculados por el flujo de identidad.
    fiscalIdentity: {
        satValidationId: String,
        satVerifiedAt: Date,
        nombres: {
            type: String,
            default: null
        },
        apellidoPaterno: {
            type: String,
            default: null
        },
        apellidoMaterno: {
            type: String,
            default: null
        },
        fechaNacimiento: {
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
        suppliedRfc: {
            type: String,
            default: null
        },
        status: {
            type: String,
            enum: ["pending", "generated", "confirmed"],
            default: "pending"
        },
        createdDate: {
            type: String,
            default: null
        },
        createdTime: {
            type: String,
            default: null
        },
        updatedDate: {
            type: String,
            default: null
        },
        updatedTime: {
            type: String,
            default: null
        },
        confirmedDate: {
            type: String,
            default: null
        },
        confirmedTime: {
            type: String,
            default: null
        },
        confirmationSource: {
            type: String,
            default: null
        },
        confirmationReferenceId: {
            type: String,
            default: null
        }
    },
    accounts: {
        type: [accountSchema],
        default: []
    },
    manualVerificationAttempts: {
        type: Number,
        default: 0,
        min: 0
    },
    requiresCustomerService: {
        type: Boolean,
        default: false
    }
}, {
    timestamps: true,
    versionKey: false
});
withdrawalProfileSchema.index({
    clientId: 1,
    websiteUsernameId: 1
}, {
    unique: true
});
// Análisis de CLABEs compartidas: filtrar por cliente y fecha de verificación.
withdrawalProfileSchema.index({
    clientId: 1,
    "accounts.verifiedDate": 1
});
// Proyección de lectura del esquema operativo; sus índices se administran en Perfect Flow API.
withdrawalProfileSchema.plugin(readOnly);
export default sourceConnection.model("WithdrawalProfile", withdrawalProfileSchema, "withdrawalprofiles");
