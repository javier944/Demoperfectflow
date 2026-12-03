import { Schema, model } from "mongoose";

/** Plan acotado de borrado del monitor. La auditoría permanente está en MerchantAction. */
const schema = new Schema({
    id: { type: String, required: true, unique: true },
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    operatorId: { type: String, required: true },
    operator: { type: String, required: true },
    operatorRole: { type: String, required: true },
    startDate: { type: String, required: true },
    endDate: { type: String, required: true },
    reason: { type: String, required: true },
    eventIds: [{ type: Schema.Types.ObjectId }],
    protectedErrors: { type: Number, required: true },
    expiresAt: { type: Date, required: true },
    completedAt: { type: Date, default: null },
    deletedCount: { type: Number, default: null },
    requestId: { type: String, default: null }
}, { collection: "monitordeletions", timestamps: true, versionKey: false, strict: "throw" });
schema.index({ clientId: 1, websiteUsernameId: 1, createdAt: -1 });
export default model("MonitorDeletion", schema);
