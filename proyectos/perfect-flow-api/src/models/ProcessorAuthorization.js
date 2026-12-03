/** Permiso de un comercio para declarar evidencia con certeza mediante un procesador de pagos determinado. */
import { Schema, model } from "mongoose";

// Una regla por comercio y procesador. Las revocaciones prevalecen sobre .env.
const processorAuthorizationSchema = new Schema({
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        trim: true
    },
    // Procesador relacionado con la operación, cuando la respuesta lo proporciona.
    paymentProcessor: {
        type: String,
        required: true,
        lowercase: true,
        trim: true
    },
    status: {
        type: String,
        enum: ["active", "suspended", "revoked"],
        required: true
    },
    reason: {
        type: String,
        required: true
    },
    updatedBy: {
        type: String,
        required: true
    },
    history: [{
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
        changedAt: {
            type: Date,
            default: Date.now
        }
    }]
}, {
    timestamps: true,
    versionKey: false
});
processorAuthorizationSchema.index({
    clientId: 1,
    paymentProcessor: 1
}, {
    unique: true
});
export default model("ProcessorAuthorization", processorAuthorizationSchema);
