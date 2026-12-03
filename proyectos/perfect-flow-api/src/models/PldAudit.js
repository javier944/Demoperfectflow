import { Schema, model } from "mongoose";
const schema = new Schema({
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    sessionId: { type: String, required: true },
    withdrawalSessionId: String,
    action: { type: String, required: true },
    operator: String,
    requestId: String,
    evidenceId: String,
    snapshot: { type: String, select: false }
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1, createdAt: -1 });
export default model("PldAudit", schema);
