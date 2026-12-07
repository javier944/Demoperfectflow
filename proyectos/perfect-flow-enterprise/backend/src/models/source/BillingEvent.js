/** Modelo de consulta. Evento facturable con su referencia de origen. Los índices de unicidad protegen contra cargos repetidos. */
import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";
import { BILLING_EVENT_TYPES } from "../../config/billingEvents.js";
const billingEventSchema = new Schema({
    providerExecution: { type: Schema.Types.Mixed, default: null },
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
    // Procesador relacionado con la operación, cuando la respuesta lo proporciona.
    paymentProcessor: {
        type: String,
        default: null,
        index: true
    },
    // Cuenta bancaria asociada al registro; conserva su representación como texto.
    clabe: {
        type: String,
        default: null
    },
    // Clave de identificación utilizada por las reglas de facturación existentes.
    billingKey: {
        type: String,
        default: null
    },
    // Huella de los datos recibidos para detectar solicitudes incompatibles.
    requestHash: {
        type: String,
        default: null
    },
    // Referencia a la evidencia de verificación bancaria relacionada.
    accountVerificationId: {
        type: Schema.Types.ObjectId,
        ref: "AccountVerification",
        default: null
    },
    // Referencia a la sesión de retiro relacionada con la operación.
    withdrawalSessionId: {
        type: Schema.Types.ObjectId,
        ref: "WithdrawalSession",
        default: null
    },
    // Concepto que identifica el evento comercial según el catálogo actual.
    eventType: {
        type: String,
        required: true,
        enum: BILLING_EVENT_TYPES
    },
    // Tipo de proceso al que corresponde la referencia del evento.
    referenceType: {
        type: String,
        required: true
    },
    // Referencia del proceso de origen; participa en el control de duplicados.
    referenceId: {
        type: String,
        required: true
    },
    // Cantidad registrada por el proceso que genera el evento.
    quantity: {
        type: Number,
        default: 1,
        min: 1,
        validate: Number.isSafeInteger
    },
    status: {
        type: String,
        default: "billable"
    },
    // Fecha y hora operativas como texto. Los campos createdDate/createdTime se
    // mantienen como compatibilidad con los reportes existentes, no como Date.
    date: {
        type: String
    },
    time: {
        type: String
    },
    providerAttemptId: {
        type: String,
        default: null
    },
    providerStatus: {
        type: String,
        default: null
    },
    providerHttpStatus: {
        type: Number,
        default: null
    },
    verificationSource: {
        type: String,
        default: null
    },
    // Fecha operativa almacenada por separado en el formato del proyecto.
    createdDate: {
        type: String,
        required: true
    },
    // Hora operativa almacenada por separado en el formato del proyecto.
    createdTime: {
        type: String,
        required: true
    },
    // Fecha en la que el flujo comercial marcó el evento como facturado.
    billedDate: {
        type: String,
        default: null
    },
    // Hora en la que el flujo comercial marcó el evento como facturado.
    billedTime: {
        type: String,
        default: null
    },
    // Referencias administrativas: no alteran el estado financiero ni crean cargos.
    commercialClosingId: {
        type: String,
        default: null
    },
    // Identificador del documento comercial asociado al evento.
    commercialStatementId: {
        type: String,
        default: null
    }
}, {
    timestamps: true,
    versionKey: false
});
billingEventSchema.index({
    clientId: 1,
    eventType: 1,
    referenceId: 1
}, {
    unique: true
});
billingEventSchema.index(
    {
        clientId: 1,
        billingKey: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            billingKey: {
                $type: "string"
            }
        }
    },
);
// Proyección de lectura del esquema operativo; sus índices se administran en Perfect Flow API.
billingEventSchema.plugin(readOnly);
export default sourceConnection.model("BillingEvent", billingEventSchema, "billingevents");
