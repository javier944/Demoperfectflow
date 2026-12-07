import { Schema, model } from "mongoose";

const providerParametersSchema = new Schema({
    enabled: { type: Boolean, required: true },
    timeoutSeconds: { type: Number, required: true, min: 1, max: 45 }
}, { _id: false });

/** Política vigente de proveedores de identidad PLD en la instalación. */
const identityProviderPolicySchema = new Schema({
    _id: { type: String, default: "pld-identity" },
    version: { type: Number, required: true, min: 1 },
    primaryProvider: { type: String, enum: ["aws", "verificamex"], required: true },
    officialComplement: { type: String, enum: ["verificamex", "none"], required: true },
    fallbackEnabled: { type: Boolean, required: true },
    serviceAssignments: { type: Schema.Types.Mixed, default: undefined },
    providers: {
        aws: { type: providerParametersSchema, required: true },
        verificamex: { type: providerParametersSchema, required: true }
    },
    updatedBy: {
        userId: { type: String, required: true },
        username: { type: String, required: true },
        role: { type: String, required: true }
    },
    changedAt: { type: Date, required: true },
    changeId: { type: String, required: true }
}, { versionKey: false });

export default model("IdentityProviderPolicy", identityProviderPolicySchema);
