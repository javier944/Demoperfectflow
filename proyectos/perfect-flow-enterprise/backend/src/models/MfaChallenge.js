// models/MfaChallenge.js

import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/**
 * Conserva un reto temporal para completar el acceso mediante MFA.
 * Guarda el hash del token, su propietario, intentos y vencimiento.
 */
const mfaChallengeSchema = new Schema({
    // Huella del token enviado al usuario.
    tokenHash: {
        type: String,
        required: true,
        unique: true
    },
    // Usuario al que pertenece el reto.
    user: {
        type: Schema.Types.ObjectId,
        ref: "AdminUser",
        required: true
    },
    // Permite invalidar el reto si se revocan las sesiones del usuario.
    tokenVersion: {
        type: Number,
        required: true
    },
    // Cantidad de intentos realizados para verificar el código.
    attempts: {
        type: Number,
        default: 0
    },
    // Fecha de consumo; null indica que todavía no se ha utilizado.
    consumedAt: {
        type: Date,
        default: null
    },
    // MongoDB elimina los retos vencidos mediante un índice TTL.
    expiresAt: {
        type: Date,
        required: true,
        expires: 0
    }
}, {
    timestamps: true
});

// Utiliza la misma conexión que AdminUser para las transacciones.
export default adminConnection.model("MfaChallenge", mfaChallengeSchema);
