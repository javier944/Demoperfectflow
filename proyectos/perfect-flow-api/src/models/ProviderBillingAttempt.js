import { Schema, model } from "mongoose";

// Registra un intento antes del POST externo. Permite recuperar el cargo sin repetir
// la consulta y distingue un error real del proveedor de un resultado de red incierto.
const providerBillingAttemptSchema = new Schema({
    // Una operación conserva el plan y ambos intentos técnicos sin crear un cargo por cada proveedor.
    providerPolicy: { type: Schema.Types.Mixed, default: null },
    fallbackUsed: { type: Boolean, default: false },
    providerAttempts: [{
        _id: false,
        id: { type: String, required: true }, provider: { type: String, enum: ["stp", "verificamex"], required: true },
        status: { type: String, enum: ["sending", "accepted", "not_sent", "failed", "uncertain"], required: true },
        startedAt: Date, finishedAt: Date, requestId: String, trackingCode: String,
        code: String, message: String, httpStatus: Number, notSentConfirmed: Boolean
    }],
    providerNextQueryAt: { type: Date, default: Date.now },
    providerObservationUntil: { type: Date, default: null },
    providerQueryLeaseUntil: { type: Date, default: null },
    providerQueryLeaseToken: { type: String, default: null },
    providerEvidenceAppliedAt: { type: Date, default: null },
    providerQueryLastError: { type: String, default: null },

    // Un HTTP recibido no demuestra aceptación de una orden ni autoriza cobro.
    bankProvider: {
        type: String,
        default: null
    },
    orderAccepted: {
        type: Boolean,
        default: false
    },
    id: {
        type: String,
        required: true
    },
    clientId: {
        type: String,
        required: true
    },
    websiteUsernameId: {
        type: String,
        required: true
    },
    clabe: {
        type: String,
        required: true
    },
    source: {
        type: String,
        required: true
    },
    operationReference: {
        type: String,
        default: null
    },
    // Clave estable de la operación. Reenviar la misma sesión no crea otro intento.
    operationKey: {
        type: String,
        default: null
    },
    requestId: {
        type: String,
        default: null
    },
    errorCode: {
        type: String,
        default: null
    },
    errorMessage: {
        type: String,
        default: null
    },
    errorHttpStatus: {
        type: Number,
        default: null
    },
    errorDate: {
        type: String,
        default: null
    },
    errorTime: {
        type: String,
        default: null
    },
    // Solo datos necesarios para recuperar asociaciones; nunca credenciales del proveedor.
    expectedBeneficiaryName: {
        type: String,
        default: null
    },
    // Procesador del depósito que originó la consulta; null si el flujo no proviene de un depósito.
    paymentProcessor: {
        type: String,
        default: null
    },
    transactionId: {
        type: String,
        default: null
    },
    verificationId: {
        type: Schema.Types.ObjectId,
        default: null
    },
    trackingCode: {
        type: String,
        default: null
    },
    providerResponded: {
        type: Boolean,
        default: false
    },
    providerHttpStatus: {
        type: Number,
        default: null
    },
    providerStatus: {
        type: String,
        default: null
    },
    status: {
        type: String,
        enum: ["sending", "accepted", "failed", "uncertain", "completed"],
        default: "sending"
    },
    billingState: {
        type: String,
        enum: ["pending", "registered", "uncertain", "not_billable"],
        default: "pending"
    },
    activeClaim: {
        type: Boolean,
        default: true
    },
    date: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "providerbillingattempts"
});
providerBillingAttemptSchema.index({
    id: 1
}, {
    unique: true
});
providerBillingAttemptSchema.index({
    clientId: 1,
    websiteUsernameId: 1,
    clabe: 1
}, {
    unique: true,
    partialFilterExpression: {
        activeClaim: true
    }
});
providerBillingAttemptSchema.index({
    clientId: 1,
    trackingCode: 1
});
providerBillingAttemptSchema.index({
    billingState: 1,
    date: 1
});
providerBillingAttemptSchema.index({
    clientId: 1,
    operationKey: 1
}, {
    name: "one_provider_attempt_per_operation",
    unique: true,
    partialFilterExpression: {
        operationKey: {
            $type: "string"
        }
    }
});
providerBillingAttemptSchema.index({
    clientId: 1,
    websiteUsernameId: 1,
    bankProvider: 1,
    createdAt: -1
});
providerBillingAttemptSchema.index({ bankProvider: 1, orderAccepted: 1, providerEvidenceAppliedAt: 1, providerNextQueryAt: 1 });
export default model("ProviderBillingAttempt", providerBillingAttemptSchema);
