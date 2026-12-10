import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";

const operation = new Schema({
    clientId: String, operationId: String, serviceId: String, fallbackUsed: Boolean,
    sessionReference: String, billingMode: String,
    providerSteps: [{
        _id: false, provider: String, service: String, status: String, occurredAt: Date, quantity: Number,
        engine: String, modelId: String, attemptRole: String,
        usage: { _id: false, inputTokens: Number, outputTokens: Number, totalTokens: Number }
    }]
}, { collection: "standaloneidentityoperations", versionKey: false });
const liveness = new Schema({
    clientId: String, sessionId: String, provider: String, providerAttemptedAt: Date,
    sessionReference: String, billingMode: String
}, { collection: "standalonelivenesssessions", versionKey: false });
operation.plugin(readOnly);
liveness.plugin(readOnly);
export const StandaloneIdentityBillingAttempt = sourceConnection.model("StandaloneIdentityBillingAttempt", operation);
export const StandaloneLivenessBillingAttempt = sourceConnection.model("StandaloneLivenessBillingAttempt", liveness);