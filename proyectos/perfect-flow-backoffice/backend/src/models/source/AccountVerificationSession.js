/** Modelo de consulta. Sesión de verificación de cuenta. Conserva el usuario, su vigencia y los intentos bancarios consumidos. */
import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";
const accountVerificationSessionSchema = new Schema({
    // Identificador público de la sesión utilizado en las consultas del portal.
    sessionId: {
        type: String,
        required: true,
        unique: true,
        index: true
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
    customerName: {
        type: String,
        required: true
    },
    status: {
        type: String,
        default: "pending"
    },
    // Evidencia técnica independiente del resultado bancario. Un error no rechaza la cuenta.
    providerBillingAttemptId: {
        type: String,
        default: null
    },
    lastErrorCode: {
        type: String,
        default: null
    },
    lastErrorMessage: {
        type: String,
        default: null
    },
    lastErrorDate: {
        type: String,
        default: null
    },
    lastErrorTime: {
        type: String,
        default: null
    },
    lastErrorRequestId: {
        type: String,
        default: null
    },
    providerHttpStatus: {
        type: Number,
        default: null
    },
    reconciliationRequired: {
        type: Boolean,
        default: false
    },
    // Identificador del proveedor para consultar la validación existente.
    trackingCode: {
        type: String,
        default: null
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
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
    updatedDate: {
        type: String,
        default: null
    },
    updatedTime: {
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
    // Instante técnico de vencimiento. Se conserva Date; este modelo no declara borrado TTL.
    expiresAt: {
        type: Date,
        required: true
    }
}, {
    timestamps: true,
    versionKey: false
});
// Proyección de lectura del esquema operativo; sus índices se administran en Perfect Flow API.
accountVerificationSessionSchema.plugin(readOnly);
export default sourceConnection.model(
    "AccountVerificationSession",
    accountVerificationSessionSchema,
    "accountverificationsessions",
);
