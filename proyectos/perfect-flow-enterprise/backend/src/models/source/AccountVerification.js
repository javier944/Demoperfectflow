/** Modelo de consulta. Evidencia de verificación bancaria por operación. Conserva CLABE, titular, procedencia, coincidencia y decisión. */
import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";
const accountVerificationSchema = new Schema({
    providerPolicy: { type: Schema.Types.Mixed, default: null },
    fallbackUsed: { type: Boolean, default: false },
    bankProvider: { type: String, default: null },
    bankEvidenceConfirmed: { type: Boolean, default: false },

    // Vincula el intento comercial sin alterar el estado ni la elegibilidad bancaria.
    providerBillingAttemptId: {
        type: String,
        default: null
    },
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
    // Referencia a la sesión de retiro relacionada con la operación.
    withdrawalSessionId: {
        type: String,
        default: null
    },
    // Procesador relacionado con la operación, cuando la respuesta lo proporciona.
    paymentProcessor: {
        type: String,
        default: null,
        index: true
    },
    paymentReferenceId: {
        type: String,
        default: null
    },
    transactionId: {
        type: String,
        default: null
    },
    // Origen del registro utilizado para clasificar su evidencia.
    source: {
        type: String,
        required: true
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
        type: String,
        required: true
    },
    // Solo la primera consulta nueva de cada CLABE reserva el POST al proveedor.
    clabeClaim: {
        type: Boolean,
        default: false
    },
    expectedBeneficiaryName: {
        type: String,
        required: true
    },
    reportedBeneficiaryName: {
        type: String,
        default: null
    },
    verifiedBeneficiaryName: {
        type: String,
        default: null
    },
    nameMatch: {
        type: Boolean,
        default: null
    },
    matchRfc: {
        type: Boolean,
        default: null
    },
    matchRfcReason: {
        type: String,
        default: null
    },
    nameMatchScore: {
        type: Number,
        default: null
    },
    nameMatchReason: {
        type: String,
        default: null
    },
    nameMatchStatus: {
        type: String,
        enum: ["match", "review", "no_match", null],
        default: null
    },
    nameMatchDetails: {
        type: Schema.Types.Mixed,
        default: null
    },
    matchAlgorithmVersion: {
        type: String,
        default: null
    },
    // La reevaluación de sesión usa evidencia local, sin consultar al banco.
    matchEvaluationHash: {
        type: String,
        default: null
    },
    matchLastEvaluatedAt: {
        type: Date,
        default: null
    },
    matchEvaluationHistory: [
        {
            evaluatedAt: {
                type: Date,
                required: true
            },
            source: {
                type: String,
                required: true
            },
            previousStatus: {
                type: String,
                required: true
            },
            resultStatus: {
                type: String,
                required: true
            },
            nameMatchStatus: {
                type: String,
                required: true
            },
            nameMatchReason: {
                type: String,
                required: true
            },
            evidenceReason: {
                type: String,
                required: true
            },
            algorithmVersion: {
                type: String,
                required: true
            }
        },
    ],
    decisionSource: {
        type: String,
        default: "automatic"
    },
    previousStatus: {
        type: String,
        default: null
    },
    decisionHistory: [
        {
            previousStatus: {
                type: String,
                required: true
            },
            status: {
                type: String,
                required: true
            },
            reason: {
                type: String,
                required: true
            },
            operatorId: {
                type: String,
                required: true
            },
            decidedAt: {
                type: Date,
                default: Date.now
            }
        },
    ],
    // Snapshot explicativo: la declaración del cliente no es coincidencia fiscal bancaria.
    rfcEvidence: {
        satVerified: Boolean,
        satValidationId: String,
        source: {
            type: String,
            default: null
        },
        externalRfcAvailable: {
            type: Boolean,
            default: false
        },
        customerConfirmed: {
            type: Boolean,
            default: false
        },
        confirmationReferenceId: {
            type: String,
            default: null
        },
        confirmationDate: {
            type: String,
            default: null
        },
        confirmationTime: {
            type: String,
            default: null
        }
    },
    // Se guarda junto con el resultado bancario y se recupera sin otro POST financiero.
    billingRecoveryPending: {
        type: Boolean,
        default: false
    },
    // false conserva una contradicción de CLABE; una revisión no puede borrarla.
    // null identifica registros anteriores o evidencia aún no recibida.
    bankDataMatchesClabe: {
        type: Boolean,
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
    // Identificador del proveedor para consultar la validación existente.
    trackingCode: {
        type: String,
        default: null,
        index: true
    },
    status: {
        type: String,
        default: "pending"
    },
    // Error de transporte/persistencia del intento; no representa un rechazo bancario.
    errorCode: {
        type: String,
        default: null
    },
    errorRequestId: {
        type: String,
        default: null
    },
    reconciliationRequired: {
        type: Boolean,
        default: false
    },
    errorMessage: {
        type: String,
        default: null
    },
    manuallyAuthorized: {
        type: Boolean,
        default: false
    },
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
    // Fecha operativa almacenada por separado en el formato del proyecto.
    createdDate: {
        type: String,
        default: null
    },
    // Hora operativa almacenada por separado en el formato del proyecto.
    createdTime: {
        type: String,
        default: null
    },
    completedDate: {
        type: String,
        default: null
    },
    completedTime: {
        type: String,
        default: null
    },
    errorDate: {
        type: String,
        default: null
    },
    errorTime: {
        type: String,
        default: null
    }
}, {
    timestamps: true,
    versionKey: false
});
accountVerificationSchema.index(
    {
        clientId: 1,
        transactionId: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            transactionId: {
                $type: "string"
            }
        }
    },
);
accountVerificationSchema.index({
    clientId: 1,
    websiteUsernameId: 1,
    clabe: 1,
    createdAt: -1
});
accountVerificationSchema.index(
    {
        clientId: 1,
        websiteUsernameId: 1,
        clabe: 1
    },
    {
        name: "one_clabe_claim_per_customer",
        unique: true,
        partialFilterExpression: {
            clabeClaim: true
        }
    },
);
accountVerificationSchema.index(
    {
        clientId: 1,
        providerBillingAttemptId: 1
    },
    {
        name: "one_verification_per_provider_attempt",
        unique: true,
        partialFilterExpression: {
            providerBillingAttemptId: {
                $type: "string"
            }
        }
    },
);
// Proyección de lectura del esquema operativo; sus índices se administran en Perfect Flow API.
accountVerificationSchema.plugin(readOnly);
export default sourceConnection.model("AccountVerification", accountVerificationSchema, "accountverifications");
