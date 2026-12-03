import { Schema, model } from "mongoose";

/**
 * Historial central de acciones del Backoffice. Enterprise solo consulta estos registros.
 * before y after contienen únicamente datos administrativos permitidos; nunca credenciales.
 */
const schema = new Schema({
    actionId: {
        type: String,
        required: true,
        unique: true
    },
    clientId: {
        type: String,
        required: true,
        index: true
    },
    websiteUsernameId: {
        type: String,
        default: null
    },
    action: {
        type: String,
        required: true
    },
    operator: {
        type: String,
        required: true
    },
    reason: {
        type: String,
        required: true
    },
    origin: {
        type: String,
        default: "client_backoffice",
        immutable: true
    },
    entityType: {
        type: String,
        required: true
    },
    entityId: {
        type: String,
        required: true
    },
    sessionId: {
        type: String,
        default: null
    },
    clabe: {
        type: String,
        default: null
    },
    before: {
        type: Schema.Types.Mixed,
        default: null
    },
    after: {
        type: Schema.Types.Mixed,
        default: null
    }
}, {
    collection: "merchantactions",
    timestamps: true,
    versionKey: false
});
schema.index({
    clientId: 1,
    createdAt: -1
});
schema.index({
    clientId: 1,
    websiteUsernameId: 1,
    createdAt: -1
});
export default model("MerchantAction", schema);
