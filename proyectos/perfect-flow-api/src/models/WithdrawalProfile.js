/** Perfil del usuario dentro del comercio. Reúne identidad KYC, cuentas registradas y referencia del primer depósito. */
import { Schema, model } from "mongoose";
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
    customerRiskRawScore: { type: Number, default: null },
    customerRiskEffectiveScore: { type: Number, default: null },
    customerRiskEvaluation: { type: Schema.Types.Mixed, default: null },
    lastActivityAt: { type: Date, default: null },
    customerRiskScore: {
        type: Number,
        default: null
    },
    customerRiskCoverage: {
        type: String,
        default: "pending"
    },
    riskEvaluatedAt: Date,
    riskRevision: {
        type: Number,
        default: 0
    },
    riskFingerprint: String,
    riskNextCheck: {
        type: Date,
        default: null,
        index: true
    },
    riskTrigger: String,
    riskTriggerId: String,
    firstDepositTransactionId: {
        type: String,
        default: null
    },
    recordedDepositCount: {
        type: Number,
        default: 0
    },
    websiteUsernameId: {
        type: String,
        required: true,
        index: true
    },
    customerName: {
        type: String,
        required: true,
        trim: true,
        uppercase: true
    },
    // Se exige en las rutas de registro del comercio; los perfiles preliminares de depósitos
    // pueden existir sin contacto hasta que el comercio complete su registro.
    phone: { type: String, default: null, select: false },
    email: { type: String, default: null, select: false },
    occupation: { type: String, default: null, select: false, uppercase: true },
    countryOfBirth: { type: String, default: null, select: false, uppercase: true },
    registrationIp: { type: String, default: null, select: false },
    registrationDeviceId: { type: String, default: null, select: false },
    registrationDeviceMac: { type: String, default: null, select: false },
    registrationDeviceMacEvidenceAt: { type: Date, default: null, select: false },
    registrationEvidenceAt: { type: Date, default: null, select: false },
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
        nombres: {
            type: String,
            uppercase: true,
            default: null
        },
        apellidoPaterno: {
            type: String,
            uppercase: true,
            default: null
        },
        apellidoMaterno: {
            type: String,
            uppercase: true,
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
        satValidationId: { type: String, default: null },
        satKycReferenceId: { type: String, default: null },
        satVerifiedAt: { type: Date, default: null },
        confirmationReferenceId: {
            type: String,
            default: null
        }
    },
    // Versión de identidad y custodia cifrada de CURP autoritativa (nunca en texto plano).
    identityVersion: {
        type: Number,
        default: 0,
        min: 0
    },
    curpEncrypted: {
        type: String,
        default: null,
        select: false
    },
    curpDigest: {
        type: String,
        default: null,
        select: false
    },
    curpReferenceId: {
        type: String,
        default: null
    },
    curpVerifiedAt: {
        type: Date,
        default: null
    },
    lastIdentityCorrectionId: {
        type: String,
        default: null
    },
    lastIdentityCorrectedAt: {
        type: Date,
        default: null
    },
    lastIdentityReplacement: {
        correctionId: { type: String, default: null },
        triggerEventType: { type: String, default: null },
        triggerOperationId: { type: String, default: null },
        replacedFields: { type: [String], default: [] },
        rfcBefore: { type: String, default: null },
        rfcAfter: { type: String, default: null },
        replacedDate: { type: String, default: null },
        replacedTime: { type: String, default: null },
        replacedAtUtc: { type: String, default: null }
    },
    identityReplacementHistory: {
        type: [{
            correctionId: { type: String, required: true },
            triggerEventType: { type: String, default: null },
            triggerOperationId: { type: String, default: null },
            replacedFields: { type: [String], default: [] },
            rfcBefore: { type: String, default: null },
            rfcAfter: { type: String, default: null },
            replacedDate: { type: String, default: null },
            replacedTime: { type: String, default: null },
            replacedAtUtc: { type: String, default: null }
        }],
        default: []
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
withdrawalProfileSchema.index({ clientId: 1, registrationIp: 1, registrationEvidenceAt: 1 });
withdrawalProfileSchema.index({ clientId: 1, registrationDeviceId: 1, registrationEvidenceAt: 1 });
withdrawalProfileSchema.index({ clientId: 1, registrationDeviceMac: 1, registrationDeviceMacEvidenceAt: 1 });
export default model("WithdrawalProfile", withdrawalProfileSchema);
