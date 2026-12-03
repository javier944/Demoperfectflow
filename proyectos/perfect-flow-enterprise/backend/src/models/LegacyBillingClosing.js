import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

/** Consulta de cierres anteriores a la facturación USD. Se conserva la colección histórica para impedir volver a cobrar sus periodos. */
const schema = new Schema({
    clientId: String,
    id: String,
    startDate: String,
    endDate: String,
    status: String,
    createdAt: Date,
    updatedAt: Date
}, {
    collection: "merchantbillingclosings",
    versionKey: false,
    strict: "throw"
});
schema.index({
    clientId: 1,
    startDate: 1,
    endDate: 1
}, {
    unique: true
});
schema.index(
    {
        clientId: 1,
        id: 1
    },
    {
        unique: true,
        partialFilterExpression: {
            id: {
                $type: "string"
            }
        }
    },
);

// Validar las modificaciones sin exigir campos históricos que esta operación no cambia.
schema.pre(
    ["updateOne", "updateMany", "findOneAndUpdate"],
    function validateChanges() {
        this.setOptions({
            runValidators: true
        });
    },
);
export default adminConnection.model("LegacyBillingClosing", schema);
