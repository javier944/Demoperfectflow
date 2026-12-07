import { riskRuleCatalog } from "../../services/risk/riskRuleCatalog.js";
import { Schema } from "mongoose";

/** Límites inclusivos del score. El mínimo se deriva del máximo del rango anterior. */
export const riskRangeSchema = new Schema({
    maxScore: {
        type: Number,
        required: true,
        min: 0,
        max: 100
    },
    action: {
        type: String,
        enum: ["allow", "notify", "review", "reject"],
        required: true
    }
}, {
    _id: false
});

/** Esquema explícito para cada regla; sin acción elegida no se permite activarla. */
const ruleSettingSchema = new Schema({
    upperBounds: { type: new Schema({ minimumAmount: Number, ratioMedium: Number, sharedPlayers: Number, sharedRfcMinimum: Number, sharedDeviceMinimum: Number, sharedIpMinimum: Number, sharedMacMinimum: Number, velocityCount: Number, quickWithdrawalMinutes: Number, depositCount: Number, depositTotalMinimum: Number, historyMultiplier: Number, newAccountMinimum: Number }, { _id: false, strict: "throw" }), default: undefined },
    operators: { type: new Schema({ minimumAmount: String, ratioMedium: String, sharedPlayers: String, sharedRfcMinimum: String, sharedDeviceMinimum: String, sharedIpMinimum: String, sharedMacMinimum: String, velocityCount: String, quickWithdrawalMinutes: String, depositCount: String, depositTotalMinimum: String, historyMultiplier: String, newAccountMinimum: String }, { _id: false, strict: "throw" }), default: undefined },
    combination: { type: String, enum: ["and", "or"], default: "and" },
    enabled: {
        type: Boolean,
        default: false
    },
    action: {
        type: String,
        enum: ["allow", "notify", "review", "reject", null],
        default: null
    }
}, {
    _id: false,
    strict: "throw"
});
const ruleFields = {};
for (const rule of riskRuleCatalog()) ruleFields[rule.id] = {
    type: ruleSettingSchema,
    default: () => ({
        enabled: false,
        action: null
    })
};
const ruleSettingsSchema = new Schema(ruleFields, {
    _id: false,
    strict: "throw"
});

/** Configuración utilizada en una evaluación; se conserva para explicar decisiones históricas. */
export const riskPolicySchema = new Schema({
    enabled: {
        type: Boolean,
        required: true
    },
    engine: {
        type: String,
        enum: ["score", "rules"],
        default: "score"
    },
    rules: {
        type: ruleSettingsSchema,
        default: undefined
    },
    quickWithdrawalMinutes: {
        type: Number,
        default: 10
    },
    depositWindowMinutes: {
        type: Number,
        default: 20
    },
    depositCount: {
        type: Number,
        default: 6
    },
    depositTotalMinimum: {
        type: Number,
        default: 1000
    },
    newAccountMinimum: {
        type: Number,
        default: 10000
    },
    currency: {
        type: String,
        enum: ["MXN", "USD"],
        required: true
    },
    pldEnabled: { type: Boolean, default: true },
    pldWithdrawalNumber: { type: Number, min: 1, max: 1000000, default: 1 },
    pldAccumulatedAmount: { type: Number, min: 0, max: 100000000, default: 0 },
    pldPrivacyNoticeVersion: { type: String, maxlength: 128, default: "" },
    withdrawalIdentityEnabled: { type: Boolean, default: false },
    withdrawalIdentityServices: {
        type: new Schema({
            ine_ocr_front: { type: Boolean, default: false },
            ine_ocr_back: { type: Boolean, default: false },
            face_liveness: { type: Boolean, default: false },
            face_comparison: { type: Boolean, default: false },
            ine_nominal: { type: Boolean, default: false },
            curp_renapo: { type: Boolean, default: false }
        }, { _id: false, strict: "throw" }),
        default: () => ({})
    },
    withdrawalIdentityNumber: { type: Number, min: 1, max: 1000000, default: 1 },
    withdrawalIdentityAccumulatedAmount: { type: Number, min: 0, max: 100000000, default: 0 },
    withdrawalIdentityValidityDays: { type: Number, min: 0, max: 365, default: 0 },
    withdrawalIdentityAutoReplaceFromOcr: { type: Boolean, default: false },
    identityMatchMode: { type: String, enum: ["strict", "balanced", "flexible"], default: "balanced" },
    periodDays: {
        type: Number,
        required: true
    },
    minimumAmount: {
        type: Number,
        required: true
    },
    ratioMedium: {
        type: Number,
        required: true
    },
    ratioHigh: {
        type: Number,
        required: true
    },
    ratioCritical: {
        type: Number,
        required: true
    },
    sharedRfcMinimum: { type: Number, default: 1 },
    sharedDeviceMinimum: { type: Number, default: 1 },
    sharedIpMinimum: { type: Number, default: 2 },
    sharedMacMinimum: { type: Number, default: 1 },
    sharedPlayers: {
        type: Number,
        required: true
    },
    velocityMinutes: {
        type: Number,
        required: true
    },
    velocityCount: {
        type: Number,
        required: true
    },
    historyMinimum: {
        type: Number,
        required: true
    },
    historyMultiplier: {
        type: Number,
        required: true
    },
    ranges: {
        type: [riskRangeSchema],
        required: true
    }
}, {
    _id: false,
    strict: "throw"
});

/** Métricas explícitas: importes en centavos y cobertura de los datos aportados por el comercio. */
const metricsSchema = new Schema({
    amountCents: {
        type: Number,
        default: null
    },
    currency: {
        type: String,
        default: null
    },
    depositCents: Number,
    depositsCount: Number,
    pendingCents: Number,
    paidCents: Number,
    approvedCents: Number,
    historicalApprovedCount: Number,
    accountHasApprovedWithdrawal: Boolean,
    accountApprovedMaxCents: Number,
    lastActivityAt: Date,
    unknownWithdrawals: Number,
    recentRequests: Number,
    sharedPlayers: Number,
    clabesCount: Number,
    historicalPaidCount: Number,
    historicalMedianCents: {
        type: Number,
        default: null
    },
    periodStart: Date,
    periodEnd: Date,
    profileMode: Boolean,
    depositBasis: String,
    depositSources: {
        sandbox: Number,
        merchant: Number,
        provider: Number
    },
    recentDepositsCount: Number,
    recentDepositCents: Number,
    minutesSinceDeposit: {
        type: Number,
        default: null
    },
    rfcFingerprint: {type: String, default: null},
    sharedRfcFingerprint: {type: String, default: null},
    sharedClabeFingerprint: {type: String, default: null},
    trustedRfcAvailable: Boolean,
    sharedRfcProfiles: Number,
    sharedDeviceAvailable: Boolean,
    sharedIpAvailable: Boolean,
    sharedMacAvailable: Boolean,
    sharedDeviceProfiles: Number,
    sharedIpProfiles: Number,
    sharedMacProfiles: Number,
    sharedDeviceFingerprint: String,
    sharedIpFingerprint: String,
    sharedMacFingerprint: String,
    rfcSource: String,
    relatedProfiles: [String],
    accountHasPaidWithdrawal: {
        type: Boolean,
        default: null
    },
    relatedDepositId: {
        type: String,
        default: null
    },
    isFirstDeposit: {
        type: Boolean,
        default: null
    },
    depositHistoryCount: Number,
    depositContext: String
}, {
    _id: false,
    strict: "throw"
});

/** Resultado de una regla. Explica observaciones, puntos y datos que impidieron calcularla. */
const ruleSchema = new Schema({
    code: String,
    label: String,
    state: {
        type: String,
        enum: ["triggered", "clear", "not_evaluated", "disabled", "authorized"]
    },
    points: Number,
    explanation: String,
    operatorDescription: String,
    rawState: String,
    rawPoints: Number,
    rawAction: String,
    authorizationId: String,
    authorization: { type: new Schema({ id: String, sourceSessionId: String, operator: String, userId: String, role: String, approvedAt: Date, maxAmountCents: Number, reason: String }, { _id: false }), default: undefined },
    action: String
}, {
    _id: false
});

/** Foto de riesgo asociada a la sesión. Su fingerprint permite detectar cambios tras una revisión manual. */
export const riskEvaluationSchema = new Schema({
    rawScore: { type: Number, default: null },
    effectiveScore: { type: Number, default: null },
    rawAction: String,
    authorizationIds: [String],
    evaluatedAt: Date,
    policyVersion: Number,
    fingerprint: String,
    policy: riskPolicySchema,
    metrics: metricsSchema,
    status: {
        type: String,
        enum: ["disabled", "partial", "complete"]
    },
    score: {
        type: Number,
        default: null,
        min: 0,
        max: 100
    },
    action: {
        type: String,
        enum: ["allow", "notify", "review", "reject"]
    },
    range: {
        type: new Schema({
            minimum: Number,
            maximum: Number,
            action: String
        }, {
            _id: false
        }),
        default: null
    },
    customerMessage: String,
    evaluatedRules: Number,
    totalRules: Number,
    ratio: {
        type: Number,
        default: null
    },
    exposureCents: {
        type: Number,
        default: null
    },
    rules: [ruleSchema]
}, {
    _id: false,
    strict: "throw"
});
