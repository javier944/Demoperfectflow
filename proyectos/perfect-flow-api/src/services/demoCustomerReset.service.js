import mongoose from "mongoose";
import ConnectionString from "mongodb-connection-string-url";
import PldDocument from "../models/PldDocument.js";
import PldAudit from "../models/PldAudit.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldCase from "../models/PldCase.js";
import FiscalRfcValidation from "../models/FiscalRfcValidation.js";
import { createHash } from "node:crypto";
import { demoLabTargetMatches, registeredDemoUsers, isDedicatedDemoLab } from "../config/demoLab.js";
import { prepareRiskLock, acquireRiskLock } from "./risk/withdrawalRisk.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import AccountValidationRetry from "../models/AccountValidationRetry.js";
import DepositTransaction from "../models/DepositTransaction.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import WithdrawalIntentClosure from "../models/WithdrawalIntentClosure.js";
import WithdrawalRiskLock from "../models/WithdrawalRiskLock.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import StpPennyTest from "../models/StpPennyTest.js";
import StpCep from "../models/StpCep.js";
import StpCallback from "../models/StpCallback.js";
import VerificamexEvidence from "../models/VerificamexEvidence.js";
import BillingEvent from "../models/BillingEvent.js";
import RiskAlert from "../models/RiskAlert.js";
import RiskAuthorization from "../models/RiskAuthorization.js";
import CustomerRiskChange from "../models/CustomerRiskChange.js";
import ProcessEvent from "../models/ProcessEvent.js";
import MerchantAction from "../models/MerchantAction.js";
import MonitorDeletion from "../models/MonitorDeletion.js";
import DemoResetAudit from "../models/DemoResetAudit.js";
import StandaloneLivenessSession from "../models/StandaloneLivenessSession.js";
import IdentityVerificationSession from "../models/IdentityVerificationSession.js";
import StandaloneIdentityOperation from "../models/StandaloneIdentityOperation.js";

// Lista explícita: nunca borrar colecciones de configuración, reglas o credenciales.
export const demoCustomerDataModels = [
    AccountVerification, AccountVerificationSession,
    DepositTransaction, WithdrawalProfile, WithdrawalSession, WithdrawalTransaction,
    WithdrawalIntentClosure, ProviderBillingAttempt, StpPennyTest, StpCep,
    VerificamexEvidence, BillingEvent, RiskAlert, RiskAuthorization,
    CustomerRiskChange, MerchantAction, MonitorDeletion
];

function riskLockId(clientId, websiteUsernameId) {
    return createHash("sha256").update(JSON.stringify([clientId, websiteUsernameId])).digest("hex");
}

const bankValidationResetConflict = () => Object.assign(
    new Error("El reinicio está bloqueado para proteger las verificaciones bancarias reales y su historial."),
    { status: 409, code: "DEMO_RESET_BANK_VALIDATION_PROTECTED" }
);

export function readDemoLabResetScope(clientId) {
    if (!demoLabTargetMatches(clientId)) return null;
    const configured = process.env.DEMO_LAB_RESET_SCOPE;
    if (configured !== undefined) {
        return configured === "merchant_operational" ? "merchant_operational" : null;
    }
    const users = registeredDemoUsers(clientId);
    if (users?.length) return "registered_test_users";
    return !users && isDedicatedDemoLab(clientId) ? "dedicated_test_merchant" : null;
}

const protectBankValidationHistory = async (owner, session, stpOwner = owner) => {
    if (await PldIdentitySession.exists(owner).session(session) || await PldCase.exists(owner).session(session) || await FiscalRfcValidation.exists(owner).session(session)) throw bankValidationResetConflict();
    const attempt = await ProviderBillingAttempt.exists({
        ...owner, bankProvider: { $in: ["verificamex", "stp"] },
        $or: [{ orderAccepted: true }, { status: { $in: ["accepted", "sending", "uncertain", "completed"] } }]
    }).session(session);
    if (attempt) throw bankValidationResetConflict();

    const stp = await StpPennyTest.exists({
        $and: [stpOwner, {
            $or: [{ stpOrderId: { $type: "string", $ne: "" } },
                { status: { $in: ["sending", "uncertain", "registered", "liquidated", "returned", "cancelled"] } }]
        }]
    }).session(session);
    if (stp) throw bankValidationResetConflict();

    const closed = await BillingEvent.exists({ ...owner,
        $or: [{ billedDate: { $ne: null } }, { commercialStatementId: { $ne: null } }]
    }).session(session);
    if (closed) throw bankValidationResetConflict();
};

const merchantResetsInProgress = new Set();

async function withMerchantResetLock(clientId, reset) {
    if (merchantResetsInProgress.has(clientId)) {
        throw Object.assign(new Error("El reinicio de este comercio ya está en curso."),
            { status: 409, code: "DEMO_RESET_IN_PROGRESS" });
    }
    merchantResetsInProgress.add(clientId);
    try {
        return await reset();
    } finally {
        merchantResetsInProgress.delete(clientId);
    }
}

export const resetDemoLabData = async (clientId, scope) => {
    if (!scope || scope !== readDemoLabResetScope(clientId)) {
        throw Object.assign(new Error("El comercio, la base o el alcance de reinicio no coinciden con la configuración de PerfectFlow."),
            { status: 403, code: "DEMO_LAB_RESET_DISABLED" });
    }
    return withMerchantResetLock(clientId, () => scope === "registered_test_users"
        ? resetRegisteredDemoUsers(clientId, registeredDemoUsers(clientId))
        : resetMerchantRecords(clientId, scope));
};

async function resetMerchantRecords(clientId, scope) {
    const operational = scope === "merchant_operational";
    if (!operational && process.env.DEMO_BANK_VALIDATION_PROVIDER === "verificamex" && isDedicatedDemoLab(clientId)) throw bankValidationResetConflict();
    const owner = { clientId };
    return inTransaction(async session => {
        if (!operational) await protectBankValidationHistory(owner, session);
        const counts = {};
        const userIds = new Set();
        const attempts = await StpPennyTest.find(owner).select("_id").session(session).lean();
        counts[StpCallback.collection.name] = (await StpCallback.deleteMany(
            { attemptId: { $in: attempts.map(row => row._id) } }, { session }
        )).deletedCount;
        for (const Model of [...demoCustomerDataModels, StandaloneLivenessSession, IdentityVerificationSession, StandaloneIdentityOperation, AccountValidationRetry, ProcessEvent]) {
            const rows = await Model.find(owner).select("websiteUsernameId").session(session).lean();
            for (const { websiteUsernameId } of rows) {
                if (websiteUsernameId) userIds.add(websiteUsernameId);
            }
            counts[Model.collection.name] = (await Model.deleteMany(owner, { session })).deletedCount;
        }
        counts[WithdrawalRiskLock.collection.name] = (await WithdrawalRiskLock.deleteMany(
            { _id: { $in: [...userIds].map(id => riskLockId(clientId, id)) } }, { session }
        )).deletedCount;
        return { clientId, scope, counts, deletedCount: Object.values(counts).reduce((sum, count) => sum + count, 0) };
    });
}

/** Las referencias se resuelven dentro de la transacción y quedan acotadas al comercio. */
async function demoCustomerReferences(owner, session, sharedDatabase) {
    const { clientId, websiteUsernameId } = owner;
    const verifications = await AccountVerification.find(owner).select("_id").session(session).lean();
    const verificationIds = verifications.map(row => row._id);
    const unidentified = sharedDatabase ? { websiteUsernameId: null } : {};
    const stpOwner = { clientId, $or: [{ websiteUsernameId }, { ...unidentified, accountVerificationId: { $in: verificationIds } }] };
    const stpAttempts = await StpPennyTest.find(stpOwner).select("_id").session(session).lean();
    const stpAttemptIds = stpAttempts.map(row => row._id);
    const cepOwner = { clientId, $or: [{ websiteUsernameId }, { ...unidentified, attemptId: { $in: stpAttemptIds } }] };
    return { verificationIds, stpOwner, stpAttemptIds, cepOwner };
}

async function protectSharedDemoHistory(owner, session, { cepOwner }) {
    if (await AccountVerification.exists({ ...owner, $or: [
        { bankEvidenceConfirmed: true },
        { bankProvider: { $in: ["stp", "verificamex"] } }
    ] }).session(session) ||
        await VerificamexEvidence.exists(owner).session(session) ||
        await PldIdentitySession.exists(owner).session(session) ||
        await PldCase.exists(owner).session(session) ||
        await FiscalRfcValidation.exists(owner).session(session) ||
        await StpCep.exists(cepOwner).session(session) ||
        await BillingEvent.exists({ ...owner, commercialClosingId: { $ne: null } }).session(session) ||
        await WithdrawalTransaction.exists({ ...owner, $or: [
            { status: { $in: ["paid", "returned"] } },
            { "payment.reference": { $type: "string", $ne: "" } },
            { "payment.events.0": { $exists: true } }
        ] }).session(session)) {
        throw bankValidationResetConflict();
    }
}

// Solo la instalacion Atlas exclusiva del Demo puede eliminar evidencia real de sus usuarios registrados.
export function allowsCompleteDemoReset(owner) {
    if (owner.clientId !== "1" || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID !== "1" ||
        !registeredDemoUsers(owner.clientId)?.includes(owner.websiteUsernameId)) return false;
    try {
        const uri = new ConnectionString(process.env.MONGO_URI);
        return uri.hosts.length === 1 && uri.hosts[0] === "perfectflow-demo.lnhocnh.mongodb.net";
    } catch { return false; }
}

async function clearDemoEvidence(owner, session) {
    const identities = await PldIdentitySession.find(owner).select("sessionId files").session(session).lean();
    const documents = await PldDocument.find(owner).select("sessionId reference").session(session).lean();
    const ids = new Set();
    for (const row of [...identities, ...documents]) {
        for (const file of row.files || [row.reference]) {
            if (!file) continue;
            const id = createHash("sha256").update(JSON.stringify([owner.clientId, owner.websiteUsernameId, row.sessionId, file.providerFileId])).digest("hex");
            if (file.storageId === id) ids.add(id);
        }
    }
    const bucket = mongoose.connection.db;
    const stored = await bucket.collection("pld_evidence.files").find({ "metadata.clientId": owner.clientId, $or: [{ _id: { $in: [...ids] } }, { "metadata.websiteUsernameId": owner.websiteUsernameId }] }, { session }).project({ _id: 1 }).toArray();
    const storageIds = stored.map(row => row._id);
    const chunks = await bucket.collection("pld_evidence.chunks").deleteMany({ files_id: { $in: storageIds } }, { session });
    const files = await bucket.collection("pld_evidence.files").deleteMany({ _id: { $in: storageIds }, "metadata.clientId": owner.clientId }, { session });
    return { pld_evidence_files: files.deletedCount, pld_evidence_chunks: chunks.deletedCount };
}

async function clearDemoCustomerData(owner, session, { verificationIds, stpOwner, stpAttemptIds, cepOwner }, sharedDatabase) {
    const { clientId, websiteUsernameId } = owner;
    const counts = {};
    const operationIds = new Set(), requestIds = new Set(), sessionIds = new Set();
    const complete = allowsCompleteDemoReset(owner);
    const identityLabModels = [StandaloneLivenessSession, IdentityVerificationSession, StandaloneIdentityOperation];
    const models = complete
        ? [...demoCustomerDataModels, ...identityLabModels, PldIdentitySession, PldCase, PldDocument, PldAudit, FiscalRfcValidation]
        : sharedDatabase
            ? [...demoCustomerDataModels.filter(Model => Model !== BillingEvent), ...identityLabModels]
            : [...demoCustomerDataModels, ...identityLabModels];
    if (complete) Object.assign(counts, await clearDemoEvidence(owner, session));
    const modelFilter = Model => {
        if (Model === StpPennyTest) return stpOwner;
        if (Model === StpCep) return cepOwner;
        return owner;
    };
    for (const Model of models) {
        const rows = await Model.find(modelFilter(Model)).select("_id id requestId lastErrorRequestId sessionId trackingCode").session(session).lean();
        for (const row of rows) {
            for (const value of [row._id, row.id, row.trackingCode]) if (value) operationIds.add(String(value));
            for (const value of [row.requestId, row.lastErrorRequestId]) if (value) requestIds.add(String(value));
            if (row.sessionId) sessionIds.add(String(row.sessionId));
        }
    }
    counts[StpCallback.collection.name] = (await StpCallback.deleteMany({ attemptId: { $in: stpAttemptIds } }, { session })).deletedCount;
    counts[AccountValidationRetry.collection.name] = (await AccountValidationRetry.deleteMany({ clientId, verificationId: { $in: verificationIds } }, { session })).deletedCount;
    for (const Model of models) {
        counts[Model.collection.name] = (await Model.deleteMany(modelFilter(Model), { session })).deletedCount;
    }
    const references = [
        { operationId: { $in: [...operationIds] } },
        { requestId: { $in: [...requestIds] } },
        { sessionId: { $in: [...sessionIds] } }
    ];
    const relatedEvents = sharedDatabase ? [{ websiteUsernameId: null, $or: references }] : references;
    counts[ProcessEvent.collection.name] = (await ProcessEvent.deleteMany({
        clientId, $or: [{ websiteUsernameId }, ...relatedEvents]
    }, { session })).deletedCount;
    return counts;
}

async function resetRegisteredDemoUsers(clientId, users, audit) {
    for (const id of users) await prepareRiskLock(clientId, id);
    return inTransaction(async session => {
        for (const id of users) await acquireRiskLock(clientId, id, session);
        const counts = {};
        let skippedCount = 0;
        const resetWebsiteUsernameIds = [];
        for (const websiteUsernameId of users) {
            const owner = { clientId, websiteUsernameId };
            const related = await demoCustomerReferences(owner, session, true);
            try {
                if (!allowsCompleteDemoReset(owner)) {
                    await protectBankValidationHistory(owner, session, related.stpOwner);
                    await protectSharedDemoHistory(owner, session, related);
                }
            } catch (error) {
                if (error.code !== "DEMO_RESET_BANK_VALIDATION_PROTECTED") throw error;
                skippedCount += 1;
                continue;
            }
            const deleted = await clearDemoCustomerData(owner, session, related, true);
            resetWebsiteUsernameIds.push(websiteUsernameId);
            for (const [collection, count] of Object.entries(deleted)) {
                counts[collection] = (counts[collection] || 0) + count;
            }
        }
        if (skippedCount === users.length) throw bankValidationResetConflict();
        const result = { clientId, scope: "registered_test_users", counts, skippedCount,
            deletedCount: Object.values(counts).reduce((sum, count) => sum + count, 0) };
        if (!audit) return result;
        await recordPublicDemoReset(audit, result, session);
        return { ...result, resetWebsiteUsernameIds };
    });
}

export const resetDemoCustomerData = async (clientId, websiteUsernameId) => {
    const registeredUsers = registeredDemoUsers(clientId);
    if (registeredUsers ? !registeredUsers.includes(websiteUsernameId) : !isDedicatedDemoLab(clientId)) {
        throw Object.assign(new Error("El reinicio individual requiere un cliente incluido en el alcance de pruebas de PerfectFlow."),
            { status: 403, code: "DEMO_RESET_DISABLED" });
    }
    if (typeof clientId !== "string" || !clientId.trim() || typeof websiteUsernameId !== "string" ||
        !websiteUsernameId.trim() || websiteUsernameId.length > 128) {
        throw Object.assign(new Error("Indica el cliente de pruebas que quieres reiniciar."), { status: 400, code: "INVALID_DEMO_CUSTOMER" });
    }
    return resetCustomerRecords(clientId, websiteUsernameId, Boolean(registeredUsers));
};

function resetCustomerRecords(clientId, websiteUsernameId, sharedDatabase, audit) {
    const owner = { clientId, websiteUsernameId };
    return withMerchantResetLock(clientId, async () => {
        const lockId = await prepareRiskLock(clientId, websiteUsernameId);
        return inTransaction(async session => {
            await acquireRiskLock(clientId, websiteUsernameId, session);
            const related = await demoCustomerReferences(owner, session, sharedDatabase);
            if (!allowsCompleteDemoReset(owner)) {
                await protectBankValidationHistory(owner, session, related.stpOwner);
                if (sharedDatabase) await protectSharedDemoHistory(owner, session, related);
            }
            const counts = await clearDemoCustomerData(owner, session, related, sharedDatabase);
            if (!sharedDatabase) await WithdrawalRiskLock.deleteMany({ _id: lockId }, { session });
            const result = { ...owner, counts, deletedCount: Object.values(counts).reduce((sum, count) => sum + count, 0) };
            if (audit) await recordPublicDemoReset(audit, result, session);
            return result;
        });
    });
}

/** En la base compartida, el Demo público solo puede reiniciar usuarios de prueba registrados. */
export function readPublicDemoResetScope(clientId, websiteUsernameId) {
    const database = process.env.DEMO_LAB_RESET_DB_NAME?.trim();
    const users = registeredDemoUsers(clientId);
    if (!users?.length || (websiteUsernameId !== undefined && !users.includes(websiteUsernameId))) return null;
    return {
        database,
        clientId,
        scope: websiteUsernameId === undefined ? "registered_test_users" : "registered_test_customer",
        websiteUsernameIds: websiteUsernameId === undefined ? users : [websiteUsernameId]
    };
}

export function resetPublicDemoData(clientId, websiteUsernameId, scope, audit) {
    const current = readPublicDemoResetScope(clientId, websiteUsernameId);
    if (!current || JSON.stringify(current) !== JSON.stringify(scope)) {
        throw Object.assign(new Error("El alcance de reinicio cambió. Vuelve a consultarlo."),
            { status: 409, code: "DEMO_RESET_SCOPE_CHANGED" });
    }
    const operation = { ...audit, scope: current };
    if (websiteUsernameId !== undefined) {
        return resetCustomerRecords(clientId, websiteUsernameId, true, operation);
    }
    return withMerchantResetLock(clientId, () => resetRegisteredDemoUsers(clientId, current.websiteUsernameIds, operation));
}

async function recordPublicDemoReset(audit, result, session) {
    const alreadyConfirmed = () => Object.assign(new Error("Esta confirmación ya se utilizó. Consulta de nuevo el alcance."),
        { status: 409, code: "DEMO_RESET_ALREADY_CONFIRMED" });
    if (await DemoResetAudit.exists({
        $or: [{ _id: audit.operationId }, { operationId: audit.operationId }]
    }).session(session)) throw alreadyConfirmed();
    try {
        await DemoResetAudit.create([{
            _id: audit.operationId,
            operationId: audit.operationId,
            operatorId: audit.operatorId,
            operatorEmail: audit.operatorEmail,
            requestId: audit.requestId,
            ...audit.scope,
            counts: result.counts,
            deletedCount: result.deletedCount,
            skippedCount: result.skippedCount ?? 0
        }], { session });
    } catch (failure) {
        if (failure.code === 11000 &&
            (failure.keyValue?._id === audit.operationId || failure.keyValue?.operationId === audit.operationId)) {
            throw alreadyConfirmed();
        }
        throw failure;
    }
}
