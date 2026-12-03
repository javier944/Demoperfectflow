import { Schema, model } from "mongoose";
const schema = new Schema({
    clientId: { type: String, required: true },
    websiteUsernameId: { type: String, required: true },
    identitySessionId: String,
    identityVerifiedAt: Date,
    profile: { type: Schema.Types.Mixed, select: false },
    domicile: { type: Schema.Types.Mixed, select: false },
    declarations: { type: Schema.Types.Mixed, select: false },
    declarationsReview: { type: Schema.Types.Mixed, select: false },
    updatedBy: String
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, websiteUsernameId: 1 }, { unique: true });
export default model("PldCase", schema);
