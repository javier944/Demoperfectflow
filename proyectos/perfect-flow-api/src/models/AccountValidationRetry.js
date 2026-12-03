/** Historial de reintentos de verificación. Vincula la referencia anterior y la nueva para conciliar consultas pendientes. */
import mongoose from "mongoose";

// Historial técnico de reintentos. Nunca contiene CLABE, token ni nombres.
const accountValidationRetrySchema = new mongoose.Schema({
    verificationId: {
        type: mongoose.Schema.Types.ObjectId,
        required: true,
        index: true
    },
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true
    },
    transactionId: {
        type: String,
        required: true
    },
    previousTrackingCode: {
        type: String,
        required: true
    },
    newTrackingCode: {
        type: String,
        default: null
    },
    previousProviderStatus: {
        type: String,
        required: true
    },
    status: {
        type: String,
        enum: ["initiating", "uncertain", "created", "linked"],
        required: true
    }
}, {
    timestamps: true
});
export default mongoose.models.AccountValidationRetry || mongoose.model("AccountValidationRetry", accountValidationRetrySchema);
