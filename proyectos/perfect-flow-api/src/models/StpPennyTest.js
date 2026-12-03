import { Schema, model } from "mongoose";
const stpPennyTestSchema = new Schema({
    validationPolicy: { type: Schema.Types.Mixed, default: null },
    validationParameters: { type: Schema.Types.Mixed, default: null },
    observationUntil: { type: Date, default: null },
    clientId: {
        type: String,
        required: true,
        trim: true
    },
    websiteUsernameId: {
        type: String
    },
    accountVerificationId: {
        ref: "AccountVerification",
        type: Schema.Types.ObjectId,
        default: null
    },
    clabe: {
        type: String,
        required: true,
        trim: true,
        match: /^\d{18}$/
    },
    idempotencyKey: {
        required: true,
        type: String
    },
    claveRastreo: {
        type: String,
        required: true,
        trim: true,
        match: /^[A-Za-z0-9]{8,30}$/
    },
    stpOrderId: {
        type: String,
        default: null
    },
    // Alias de STP utilizado al enviar esta orden.
    empresa: {
        type: String,
        trim: true,
        maxlength: 15,
        default: null
    },
    amountCents: {
        type: Number,
        required: true,
        default: 1,
        enum: [1]
    },
    status: {
        type: String,
        default: "created",
        enum: ["created", "sending", "registered", "liquidated", "rejected", "returned", "cancelled", "uncertain"]
    },
    // Conciliación persistente: las consultas no dependen del navegador ni de la sesión.
    nextQueryAt: {
        type: Date,
        default: Date.now
    },
    queryLeaseUntil: {
        type: Date,
        default: null
    },
    queryLeaseToken: {
        type: String,
        default: null
    },
    queryCount: {
        type: Number,
        default: 0
    },
    lastQueryAt: {
        type: Date,
        default: null
    },
    lastErrorCode: {
        type: String,
        default: null
    },
    evidenceAppliedAt: {
        type: Date,
        default: null
    },
    dateAttemptPenny: {
        type: String,
        default: null
    },
    timeAttemptPenny: {
        type: String,
        default: null
    },
    // Mantiene bloqueado otro intento para el mismo usuario y CLABE
    // mientras todavía no conocemos el resultado del intento actual.
    activeAttempt: {
        type: Boolean,
        default: true
    }
}, {
    timestamps: true,
    versionKey: false,
    collection: "stppennytests"
});

// Una solicitud del comercio conserva un único intento.
stpPennyTestSchema.index({
    clientId: 1,
    idempotencyKey: 1
}, {
    unique: true
});

// Evita reutilizar el rastreo en otro intento.
stpPennyTestSchema.index({
    claveRastreo: 1
}, {
    unique: true
});

// Solo permite un intento activo por comercio, usuario y CLABE.
stpPennyTestSchema.index({
    clientId: 1,
    websiteUsernameId: 1,
    clabe: 1
}, {
    unique: true,
    partialFilterExpression: {
        activeAttempt: true
    }
});
export default model("StpPennyTest", stpPennyTestSchema);
