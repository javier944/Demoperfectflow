import { Schema } from "mongoose";
import { sourceConnection } from "../../database/connections.js";
import { readOnly } from "../readOnly.js";

// Fuente exclusiva del reporte de costos, sin datos del titular, secretos ni documentos.
const schema = new Schema({
    clientId: String,
    sessionId: String,
    awsCaptureStartedAt: Date,
    fallbackUsed: Boolean,
    providerSteps: [{
        _id: false, step: String, provider: String, status: String, at: Date,
        engine: String, modelId: String, attemptRole: String, usage: Schema.Types.Mixed
    }]
}, { collection: "pldidentitysessions", versionKey: false });
schema.plugin(readOnly);
export default sourceConnection.model("PldIdentityBillingAttempt", schema);
