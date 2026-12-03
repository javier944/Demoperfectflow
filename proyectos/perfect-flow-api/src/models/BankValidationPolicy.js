import { Schema, model } from "mongoose";
import { validateBankProviderPolicy } from "../utils/bankProviderPolicy.js";
const providerSettingsSchema = new Schema({
    enabled: {
        type: Boolean,
        required: true
    },
    timeoutSeconds: {
        type: Number,
        required: true,
        min: 1,
        max: 45
    },
    intervalSeconds: {
        type: Number,
        required: true,
        min: 5,
        max: 3600
    },
    observationMinutes: {
        type: Number,
        required: true,
        min: 1,
        max: 41760
    }
}, {
    _id: false
});

/** Configuración global para nuevas verificaciones; los intentos guardan su propia copia. */
const bankValidationPolicySchema = new Schema({
    _id: {
        type: String,
        default: "bank-validation"
    },
    version: {
        type: Number,
        required: true,
        min: 1
    },
    primaryProvider: {
        type: String,
        enum: ["stp", "verificamex"],
        required: true
    },
    fallbackEnabled: {
        type: Boolean,
        required: true
    },
    providers: {
        stp: {
            type: providerSettingsSchema,
            required: true
        },
        verificamex: {
            type: providerSettingsSchema,
            required: true
        }
    },
    updatedBy: {
        userId: {
            type: String,
            required: true
        },
        username: {
            type: String,
            required: true
        },
        role: {
            type: String,
            required: true
        }
    },
    changedAt: {
        type: Date,
        required: true
    },
    changeId: {
        type: String,
        required: true
    }
}, {
    collection: "bankvalidationpolicies",
    versionKey: false,
    strict: "throw"
});
bankValidationPolicySchema.pre("validate", function () {
    const errors = validateBankProviderPolicy(this.toObject());
    if (errors.length) this.invalidate("providers", errors[0]);
});
export default model("BankValidationPolicy", bankValidationPolicySchema);
