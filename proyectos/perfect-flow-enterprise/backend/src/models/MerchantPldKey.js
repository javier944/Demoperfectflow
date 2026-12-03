import { Schema } from "mongoose";
import { adminConnection } from "../database/connections.js";
const schema = new Schema({
    clientId: { type: String, required: true },
    environment: { type: String, enum: ["development", "production"], required: true },
    encrypted: { type: new Schema({ algorithm: String, iv: String, tag: String, ciphertext: String }, { _id: false }), required: true }
}, { timestamps: true, versionKey: false });
schema.index({ clientId: 1, environment: 1 }, { unique: true });
export default adminConnection.model("MerchantPldKey", schema);
