import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Reserva persistente de la creación del primer administrador. Un fallo posterior conserva la reserva para investigar y recuperar el alta. */
const schema = new Schema({
    _id: {
        type: String,
        required: true
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, {
    collection: "bootstraplocks",
    versionKey: false,
    strict: "throw"
});

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("BootstrapLock", schema);
