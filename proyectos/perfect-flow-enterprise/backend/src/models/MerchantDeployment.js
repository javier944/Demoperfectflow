import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";

const encrypted = new Schema({ algorithm: String, iv: String, tag: String, ciphertext: String }, { _id: false });
const schema = new Schema({
    clientId: { type: String, required: true },
    environment: { type: String, enum: ["development", "production"], required: true },
    apiUrl: { type: String, required: true },
    apiPublicUrl: String,
    backofficeUrl: String,
    backofficeOrigin: String,
    addressKeys: { type: [String], default: undefined },
    reportDatabase: { type: String, required: true },
    reportIdentity: { type: String, required: true },
    backofficeDatabase: String,
    backofficeIdentity: String,
    reportingUri: { type: encrypted, required: true },
    infrastructureSecret: { type: encrypted, required: true },
    awsRegion: String,
    awsLivenessRegion: String,
    awsLivenessStreamRoleArn: String,
    awsProfile: String,
    awsLivenessCaptureEnabled: { type: Boolean, default: false, validate: value => value === false },
    internalOcrUrl: String,
    internalLivenessUrl: String,
    updatedBy: String,
    createdAt: Date,
    updatedAt: Date
}, { collection: "merchantdeployments", versionKey: false, strict: "throw" });
schema.index({ clientId: 1, environment: 1 }, { unique: true });
schema.index({ environment: 1, apiUrl: 1 }, { unique: true });
schema.index({ environment: 1, reportIdentity: 1 }, { unique: true });
schema.index({ environment: 1, backofficeIdentity: 1 }, { unique: true, partialFilterExpression: { backofficeIdentity: { $type: "string" } } });
schema.index({ environment: 1, backofficeUrl: 1 }, { unique: true, partialFilterExpression: { backofficeUrl: { $type: "string" } } });
schema.index({ environment: 1, addressKeys: 1 }, { unique: true, partialFilterExpression: { addressKeys: { $exists: true } } });
export default adminConnection.model("MerchantDeployment", schema);
