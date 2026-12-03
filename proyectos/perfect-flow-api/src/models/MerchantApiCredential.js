/** Huella de la clave API y estado de acceso del comercio. La autenticación contrasta la clave recibida con este registro. */
import { Schema, model } from "mongoose";

// La clave operativa se almacena solamente como hash SHA-256.
// El valor original tiene 256 bits aleatorios y se entrega una sola vez.
const schema = new Schema({
    // Comercio al que pertenece el registro; mantiene el aislamiento entre empresas.
    clientId: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    keyHash: {
        type: String,
        required: true
    },
    lastFour: {
        type: String,
        required: true
    },
    active: {
        type: Boolean,
        default: true
    },
    version: {
        type: Number,
        default: 1
    },
    updatedBy: {
        type: String,
        required: true
    },
    updatedAt: {
        type: Date,
        default: Date.now
    }
}, {
    versionKey: false
});
export default model("MerchantApiCredential", schema);
