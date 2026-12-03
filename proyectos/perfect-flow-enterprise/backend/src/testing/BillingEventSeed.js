import mongoose, { Schema } from "mongoose";
import { BILLING_EVENT_TYPES } from "../config/billing.js";

// Conexión exclusiva de la semilla. El comando verifica NODE_ENV, confirmación y prefijo pf_test_.
export const seedConnection = mongoose.createConnection();
/** Evento sintético para probar cierres. No permite modificar estados bancarios ni perfiles. */
const schema = new Schema(
    {
        clientId: { type: String, required: true },
        websiteUsernameId: String,
        eventType: { type: String, enum: BILLING_EVENT_TYPES, required: true },
        referenceType: { type: String, enum: ["synthetic_billing_test"] },
        referenceId: String,
        billingKey: { type: String, required: true },
        quantity: { type: Number, min: 1 },
        status: { type: String, enum: ["billable"] },
        date: String,
        time: String,
        createdDate: String,
        createdTime: String,
        billedDate: String,
        billedTime: String,
        commercialStatementId: String,
        commercialClosingId: String,
        createdAt: Date,
        updatedAt: Date,
    },
    { collection: "billingevents", versionKey: false, strict: "throw" },
);
schema.index(
    { clientId: 1, billingKey: 1 },
    {
        unique: true,
        partialFilterExpression: { billingKey: { $type: "string" } },
    },
);
export const BillingEventSeed = seedConnection.model("BillingEventSeed", schema);
