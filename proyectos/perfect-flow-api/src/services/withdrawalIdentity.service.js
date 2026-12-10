import { createHash, createHmac } from "node:crypto";
import mongoose from "mongoose";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import WithdrawalIdentityCheck from "../models/WithdrawalIdentityCheck.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import IdentityCorrection from "../models/IdentityCorrection.js";
import AccountVerification from "../models/AccountVerification.js";
import StandaloneLivenessSession from "../models/StandaloneLivenessSession.js";
import StandaloneIdentityOperation from "../models/StandaloneIdentityOperation.js";
import StandaloneIdentityServicePolicy from "../models/StandaloneIdentityServicePolicy.js";
import RiskAlert from "../models/RiskAlert.js";
import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import { assessAccount, getKycName, getNameReviewCandidate } from "./accountEligibility.service.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { hasNonProductionKyc } from "../config/realEvidence.js";
import { resolveIdentityMatchMode } from "./risk/identityMatchPolicy.js";
import { compareNames, normalizeName, isMinorNameDifference } from "../utils/nameComparison.js";
import { generarRfc } from "./rfc.service.js";
import { evidenceKey, sealEvidence, openEvidence, evidenceContext } from "./pldEvidence.service.js";
import { readStandaloneIdentityPolicy, standaloneEvidenceKeyValue } from "./standaloneIdentityPolicy.service.js";
import { runStandaloneIdentityOperation, getStandaloneIdentityOperation } from "./standaloneIdentityOperation.service.js";
import { decodeStandaloneIdentityImage } from "./standaloneIdentityProvider.service.js";
import { StandaloneLivenessService } from "./standaloneLiveness.service.js";
import { ineBirthConsistency } from "../utils/ineDocumentConsistency.js";
import { crossValidateIneSides, buildStructuredOcrPayload } from "../utils/ineOcrValidation.js";
import { trustedNameBankEvidence } from "./nameIdentityCorroboration.service.js";
import {
    openProfileCurp,
    loadVerifiedPldCurp,
    inspectIneFrontObservation,
    classifyDocumentDiscrepancy,
    evaluateCorrectionEligibility,
    nameCorrectionBankCorroborated,
    upsertIdentityCorrectionProposal,
    applyProfileCorrectionAtomic,
    computeSubjectFingerprint,
    computeIdentityCoreFingerprint
} from "./identityCorrection.service.js";

const serviceIds = ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo", "face_liveness", "face_comparison"];
const consentVersion = "withdrawal-identity-v1";
const operationScope = session => ({ clientId: session.clientId, websiteUsernameId: session.websiteUsernameId });
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const safeError = (status, code, message) => Object.assign(new Error(message), { status, code });
const text = value => typeof value === "string" ? value.trim().toUpperCase() : "";
const dateText = value => text(value).replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const curpValid = value => /^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/.test(value);
const keyOf = env => evidenceKey(standaloneEvidenceKeyValue(env));
const digest = (key, value) => createHmac("sha256", key).update(JSON.stringify(value)).digest("hex");
const read = (query, mongoSession) => mongoSession ? query.session(mongoSession) : query;
const reviewReasons = new Set(["DOCUMENT_NAME_UNREADABLE", "NAME_REVIEW", "BIRTH_DATE_REVIEW", "CURP_REVIEW", "DOCUMENT_EXPIRY_REVIEW",
    "RFC_REVIEW", "DOCUMENT_BACK_REVIEW", "DOCUMENT_SIDES_REVIEW", "DOCUMENT_OCR_VALIDATION_FAILED", "INE_NOMINAL_REVIEW", "CURP_RENAPO_REVIEW", "FACE_COMPARISON_REVIEW",
    "LIVENESS_REVIEW", "NAME_REVIEW_EVIDENCE_READY", "PROVIDER_RESULT_UNCERTAIN", "LIVENESS_CAPTURE_UNCERTAIN", "LIVENESS_RESULT_UNCERTAIN",
    "IDENTITY_CORRECTION_PENDING_REVIEW", "IDENTITY_CORRECTION_REJECTED", "ACCOUNT_CORROBORATION_REQUIRED",
    "DEMO_SIMULATION_NOT_ELIGIBLE", "OFFICIAL_VALIDATION_REQUIRED", "OFFICIAL_CITIZEN_DATA_INCONCLUSIVE", "IDENTITY_REVIEW_PLAN_CHANGED"]);
const officialCorrectionServices = ["ine_ocr_back", "ine_nominal", "curp_renapo"];
const requiresRealIdentityEnrollment = hasNonProductionKyc;
const contractReady = (contracts, id) => Boolean(contracts.policy.services[id]?.enabled &&
    (contracts.configured[id]?.[contracts.policy.services[id].primaryProvider] ||
        contracts.configured[id]?.[contracts.policy.services[id].fallbackProvider]));
const correctionReviewReason = reason => ({
    BANK_HOLDER_CORROBORATION_REQUIRED: "ACCOUNT_CORROBORATION_REQUIRED",
    BANK_FISCAL_CONFLICT_REVIEW: "ACCOUNT_CORROBORATION_REQUIRED",
    DOCUMENT_BACK_EVIDENCE_REQUIRED: "OFFICIAL_VALIDATION_REQUIRED"
})[reason] || (reviewReasons.has(reason) ? reason : null);
const reviewActions = {
    DEMO_SIMULATION_NOT_ELIGIBLE: { nextAction: "COMPLETE_REAL_IDENTITY", message: "La lectura de la identificación está registrada. Para sustituir un perfil sin identidad real comprobada faltan validaciones oficiales, prueba de vida, coincidencia facial y titularidad bancaria." },
    OFFICIAL_VALIDATION_REQUIRED: { nextAction: "VERIFY_OFFICIAL_IDENTITY", message: "Leímos los documentos. Faltan las comprobaciones oficiales de INE y CURP; el comercio debe completarlas antes de corregir el perfil." },
    OFFICIAL_CITIZEN_DATA_INCONCLUSIVE: { nextAction: "VERIFY_OFFICIAL_IDENTITY", message: "La respuesta oficial no permite confirmar los datos del titular. El comercio debe revisar la identidad." },
    ACCOUNT_CORROBORATION_REQUIRED: { nextAction: "VERIFY_BANK_ACCOUNT", message: "La identidad no basta para acreditar la titularidad bancaria. El comercio debe confirmar que la cuenta pertenece al titular." },
    DOCUMENT_OCR_VALIDATION_FAILED: { nextAction: "MERCHANT_REVIEW", message: "No se pudieron confirmar automáticamente todas las validaciones matemáticas entre CURP, MRZ y ambos lados del INE. El comercio debe revisar la identificación." },
    IDENTITY_REVIEW_PLAN_CHANGED: { nextAction: "MERCHANT_REVIEW", message: "La configuración cambió durante la verificación. El comercio debe revisar la sesión; no vuelvas a capturar tus documentos." }
};
const safeProvider = value => ["aws", "verificamex"].includes(value) ? value : null;
const statusResponse = (status, services = [], completed = [], extra = {}) => {
    const pending = services.filter(id => !completed.includes(id));
    const ready = status === "verified" || status === "not_required";
    const processing = status === "pending" && extra.processing === true;
    const livenessStarted = status === "pending" && extra.livenessStarted === true;
    let nextStep = ready ? "ready" : ["review", "unavailable"].includes(status) ? "review" :
        processing || livenessStarted && pending.includes("face_liveness") ? "processing" :
            pending.some(id => id === "ine_ocr_front" || id === "ine_ocr_back") ? "document" :
                pending.includes("face_liveness") ? "liveness" : "processing";
    const message = ready ? "Comprobaciones requeridas completadas." : status === "review"
        ? "La identificación requiere revisión del comercio." : status === "unavailable"
            ? "No se pudo confirmar la comprobación. Contacta al comercio." : "Completa las comprobaciones adicionales de identidad.";
    const serviceProgress = services.map(serviceId => ({ serviceId,
        state: completed.includes(serviceId) ? "completed" : "waiting", provider: null }));
    return { required: status !== "not_required", ready, status, pending, completed, nextStep, message,
        serviceProgress, reviewReason: null, ...extra, processing, livenessStarted };
};

async function settingsFor(clientId, mongoSession, deps = {}) {
    if (deps.settings) return deps.settings(clientId, mongoSession);
    const query = MerchantRiskPolicy.findOne({ clientId }).select("settings");
    return (await read(query, mongoSession).lean())?.settings || {};
}
export const withdrawalIdentityEnabledForClient = async (clientId, mongoSession) => (await settingsFor(clientId, mongoSession)).withdrawalIdentityEnabled === true;

/** El actual se incluye una sola vez, aún cuando ya está autorizado. No se mezclan monedas. */
export async function withdrawalIdentityThreshold(session, settings, mongoSession, deps = {}) {
    const from = settings.withdrawalIdentityNumber ?? 1;
    const amount = settings.withdrawalIdentityAccumulatedAmount ?? 0;
    if (from === 1) return true;
    const owner = { ...operationScope(session), sessionId: { $ne: session.sessionId }, status: { $in: ["approved", "paid", "returned"] } };
    const source = deps.transactions || WithdrawalTransaction;
    const count = await read(source.countDocuments(owner), mongoSession);
    if (count + 1 >= from) return true;
    if (!amount) return false;
    const currency = settings.currency || "MXN";
    if (!Number.isFinite(session.withdrawalAmount) || session.withdrawalAmount <= 0 || (session.currency || "MXN") !== currency) return true;
    const rows = await read(source.aggregate([
        { $match: owner },
        { $group: { _id: "$currency", total: { $sum: "$amountCents" }, missing: { $sum: { $cond: [{ $eq: ["$amountCents", null] }, 1, 0] } } } }
    ]), mongoSession);
    if (rows.some(row => row._id !== currency || row.missing > 0)) return true;
    return rows.reduce((sum, row) => sum + row.total, 0) + Math.round(session.withdrawalAmount * 100) >= Math.round(amount * 100);
}

const validServices = ids => ids.includes("ine_ocr_front") &&
    (!ids.includes("face_comparison") || ids.includes("face_liveness")) &&
    (!ids.includes("ine_nominal") || ids.includes("ine_ocr_back"));

/** El nombre se contrasta con la identidad registrada Y la evidencia bancaria del titular. */
export function evaluateWithdrawalDocument(fields, profile, bank, now = new Date(), options = {}) {
    const matchesProfile = (registered, legalName) => {
        const comparison = compareNames(registered, legalName);
        return comparison.decision === "match" || options.allowMinorName === true && isMinorNameDifference(comparison);
    };
    const names = [fields?.nombres, fields?.primer_apellido, fields?.segundo_apellido].map(text).filter(Boolean);
    const legalName = names.join(" ");
    const registeredName = getKycName(profile);
    const fiscal = profile?.fiscalIdentity || {};
    const birthDate = dateText(fields?.fecha_nacimiento);
    const curp = text(fields?.curp);
    const expiry = Number(fields?.vigencia);
    // Una lectura incompleta no prueba que dos titulares sean distintos.
    if (!text(fields?.nombres) || !text(fields?.primer_apellido)) return { match: false, reason: "DOCUMENT_NAME_UNREADABLE" };
    if (!registeredName ||
        !matchesProfile(registeredName, legalName) ||
        !matchesProfile(profile.customerName, legalName) ||
        compareNames(bank?.verifiedBeneficiaryName, legalName).decision !== "match") return { match: false, reason: "NAME_REVIEW" };
    if (!validDate(birthDate) || !validDate(dateText(fiscal.fechaNacimiento)) || birthDate !== dateText(fiscal.fechaNacimiento)) {
        return { match: false, reason: "BIRTH_DATE_REVIEW" };
    }
    const knownCurp = text(options.storedCurp || fiscal.curp || profile.curp);
    if (!curpValid(curp) || curp.slice(4, 10) !== birthDate.slice(2).replaceAll("-", "") ||
        (knownCurp && knownCurp !== curp) || (curpValid(text(bank?.taxId)) && text(bank.taxId) !== curp)) return { match: false, reason: "CURP_REVIEW" };
    if (!Number.isInteger(expiry) || expiry < now.getUTCFullYear() || expiry > now.getUTCFullYear() + 20) return { match: false, reason: "DOCUMENT_EXPIRY_REVIEW" };
    try {
        const calculated = generarRfc({ nombres: text(fields.nombres), apellidoPaterno: text(fields.primer_apellido),
            apellidoMaterno: text(fields.segundo_apellido), fechaNacimiento: birthDate }).rfcBase;
        // Sólo la parte de identidad; el OCR de INE no valida una homoclave ante el SAT.
        const registeredRfc = text(fiscal.rfc);
        const bankRfc = text(bank.taxId);
        const externalRfc = ["sat_provider", "kyc_provider"].includes(fiscal.rfcSource) ? text(fiscal.suppliedRfc) : "";
        const personalRfc = value => /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value) && !["XAXX010101000", "XEXX010101000"].includes(value);
        if (personalRfc(externalRfc) && personalRfc(bankRfc) && externalRfc !== bankRfc) return { match: false, reason: "RFC_REVIEW" };
        const satVerifiedBirthMatches = fiscal.rfcSource === "sat_provider" &&
            personalRfc(registeredRfc) && registeredRfc.slice(4, 10) === calculated.slice(4, 10);
        if (!/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(registeredRfc) ||
            (!satVerifiedBirthMatches && registeredRfc.slice(0, 10) !== calculated) ||
            (/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(bankRfc) && !["XAXX010101000", "XEXX010101000"].includes(bankRfc) &&
                bankRfc.slice(0, 10) !== calculated && !(satVerifiedBirthMatches && bankRfc === registeredRfc))) {
            return { match: false, reason: "RFC_REVIEW" };
        }
    } catch { return { match: false, reason: "RFC_REVIEW" }; }
    return { match: true, expiryYear: expiry };
}

function accountVerificationId(session, account) {
    return String(account?.accountVerificationId || (session.pendingPldAccount?.clabe === account?.clabe && session.pendingPldAccount.verificationId) ||
        (session.selectedAccount?.clabe === account?.clabe && session.selectedAccount.accountVerificationId) || "");
}
async function loadBankEvidence(session, account, mongoSession, deps = {}) {
    const id = accountVerificationId(session, account);
    if (!/^[a-f0-9]{24}$/i.test(id) || !/^\d{18}$/.test(account?.clabe || "")) return null;
    const model = deps.bank || AccountVerification;
    return read(model.findOne({ ...operationScope(session), _id: id, clabe: account.clabe, status: deps.nameReviewOnly === true ? "review" : "verified", source: { $ne: DEMO_VALIDATION_SOURCE } })
        .select("clientId websiteUsernameId clabe status verifiedBeneficiaryName taxId source bankProvider bankEvidenceConfirmed bankDataMatchesClabe trackingCode reconciliationRequired errorCode decisionSource manuallyAuthorized updatedAt"), mongoSession).lean();
}
async function loadStoredCurp(profile, key, mongoSession, deps = {}) {
    if (!profile) return "";
    if (profile.curpEncrypted) return openProfileCurp(profile, key);
    const direct = text(profile.fiscalIdentity?.curp || profile.curp);
    if (direct) return direct;
    if (!profile._id || (deps.store && mongoose.connection.readyState !== 1)) return "";
    try {
        const doc = await read(WithdrawalProfile.findById(profile._id).select("clientId websiteUsernameId +curpEncrypted"), mongoSession).lean();
        return openProfileCurp(doc, key);
    } catch {
        return "";
    }
}
const fingerprint = (session, profile, account, bank, key, storedCurp = "") => computeSubjectFingerprint({
    session, profile, account, bank, verificationId: accountVerificationId(session, account), key, storedCurp
});

const yearValid = (row, now) => Number.isInteger(row?.expiryYear) && row.expiryYear >= now.getUTCFullYear();
const allCompleted = (services, row) => services.every(id => (row.completed || []).includes(id));

/** Sólo reutiliza PLD integral confirmado, con evidencias archivadas y vigente para esta comprobación. */
async function reusablePld(session, profile, bank, services, days, mongoSession, deps = {}) {
    if (deps.reusablePld) return deps.reusablePld(session, profile, bank, services, days, mongoSession);
    const owner = operationScope(session);
    const dossier = await read((deps.pldCases || PldCase).findOne(owner).select("identitySessionId identityVerifiedAt"), mongoSession).lean();
    if (!dossier?.identitySessionId) return false;
    const row = await read((deps.pldSessions || PldIdentitySession).findOne({ ...owner, sessionId: dossier.identitySessionId, status: "verified",
        providerMode: { $in: ["verificamex_v3", "aws_verificamex_hybrid"] } }).select("+identity"), mongoSession).lean();
    if (!row?.identity || row.evidenceStatus !== "complete" || row.providerValidated !== true || row.result !== 100 ||
        row.providerStatus !== "FINISHED" || profile.kycReferenceId !== row.providerId) return false;
    const now = deps.now?.() || new Date();
    const at = new Date(dossier.identityVerifiedAt || row.checkedAt).getTime();
    if (!Number.isFinite(at) || at > now.getTime()) return false;
    const bound = row.awsWithdrawalSessionId === session.sessionId || session.pendingPldAccount?.identitySessionId === row.sessionId || session.withdrawalIdentityPldSessionId === row.sessionId;
    const sessionCreatedAt = new Date(session.createdAt).getTime();
    if (days === 0 ? !bound || !Number.isFinite(sessionCreatedAt) || at < sessionCreatedAt : at < now.getTime() - days * 86400000) return false;
    const types = new Set((row.files || []).filter(file => file.storageId && file.digest).map(file => file.type));
    if (!types.has("INE_FRONT") || !types.has("INE_BACK")) return false;
    if (services.some(id => ["face_liveness", "face_comparison"].includes(id)) &&
        (!Number.isFinite(row.faceMatch) || row.faceMatch < 90 || row.faceMatch > 100 ||
            !(types.has("CROP_LIVE_PORTRAIT") || row.providerMode === "verificamex_v3" && types.has("VIDEO")))) return false;
    if (row.providerMode === "aws_verificamex_hybrid" && serviceIds.some(id => !(row.providerSteps || []).some(step => step.step === id && step.status === "ok"))) return false;
    // Verificamex integral sólo se marca verified con INE, CURP, liveness y coincidencia >=90; no aceptar AWS-only.
    try {
        const identity = JSON.parse(openEvidence(Buffer.from(row.identity, "base64"), evidenceContext(row, "identity"), evidenceKey((deps.env || process.env).PLD_EVIDENCE_KEY)).toString("utf8"));
        return evaluateWithdrawalDocument({ nombres: identity.nombres, primer_apellido: identity.apellidoPaterno,
            segundo_apellido: identity.apellidoMaterno, fecha_nacimiento: identity.fechaNacimiento, curp: identity.curp,
            vigencia: identity.expiryYear }, profile, bank, now).match;
    } catch { return false; }
}

async function storedEvidenceAvailable(row, services, mongoSession, deps) {
    if (deps.evidenceAvailable) return deps.evidenceAvailable(row, services, mongoSession);
    const owner = { clientId: row.clientId, websiteUsernameId: row.websiteUsernameId };
    for (const id of services.filter(id => id !== "face_liveness")) {
        if (!row.operationRefs?.[id] || !await read(StandaloneIdentityOperation.exists({
            ...owner, operationId: row.operationRefs[id], serviceId: id, status: "completed", encryptedResult: { $type: "string" }
        }), mongoSession)) return false;
    }
    if (services.includes("face_liveness") && (!row.livenessSessionId || !await read(StandaloneLivenessSession.exists({
        ...owner, sessionId: row.livenessSessionId, status: "verified", sealedEvidence: { $type: "string" },
        billingRecordedAt: { $exists: true, $ne: null }, evidenceCount: { $gt: 0 }
    }), mongoSession))) return false;
    return true;
}

async function contextFor(session, profile, account, mongoSession, deps = {}, includeImages = false) {
    const settings = await settingsFor(session.clientId, mongoSession, deps);
    const nameReviewOnly = deps.nameReviewOnly === true;
    if (nameReviewOnly) {
        // Una comprobación de revisión requiere selección persistida y consentimiento, y jamás aprueba.
        if (!["balanced", "flexible"].includes(resolveIdentityMatchMode(settings.identityMatchMode)) || settings.withdrawalIdentityEnabled !== true ||
            session.status !== "pending" || !session.pendingNameReview ||
            session.pendingNameReview.verificationId !== accountVerificationId(session, account) ||
            session.pendingNameReview.clabe !== account?.clabe) return { state: statusResponse("unavailable") };
    } else if (settings.withdrawalIdentityEnabled !== true || !await withdrawalIdentityThreshold(session, settings, mongoSession, deps)) {
        return { state: statusResponse("not_required") };
    }
    let services = serviceIds.filter(id => settings.withdrawalIdentityServices?.[id] === true);
    if (!validServices(services)) return { state: statusResponse("unavailable", services) };
    const env = deps.env || process.env;
    let key;
    try { key = keyOf(env); } catch { return { state: statusResponse("unavailable", services) }; }
    if (!profile || !account || profile.clientId !== session.clientId || profile.websiteUsernameId !== session.websiteUsernameId ||
        !getKycName(profile) || profile.withdrawalBlocked === true || profile.requiresCustomerService === true) {
        return { state: statusResponse("review", services) };
    }
    const bank = await loadBankEvidence(session, account, mongoSession, deps);
    if (!bank?.verifiedBeneficiaryName || bank.bankDataMatchesClabe === false ||
        (bank.source !== "payment_processor" && (bank.bankEvidenceConfirmed !== true || bank.bankProvider !== "verificamex")) ||
        compareNames(bank.verifiedBeneficiaryName, account.beneficiaryName).decision !== "match")
        return { state: statusResponse("review", services) };
    const legacyEnrollment = nameReviewOnly && requiresRealIdentityEnrollment(profile);
    const legacyBankReady = !legacyEnrollment || (["manual", "external_validation", "withdrawal"].includes(bank.source) &&
        ["verified", "review"].includes(bank.status) && bank.decisionSource !== "backoffice" &&
        bank.manuallyAuthorized !== true && Boolean(trustedNameBankEvidence(profile, bank)));
    const contractStore = mongoSession ? { findOne: filter => StandaloneIdentityServicePolicy.findOne(filter).session(mongoSession) } : StandaloneIdentityServicePolicy;
    const contracts = await (deps.contracts || readStandaloneIdentityPolicy)(session.clientId, env, contractStore);
    if (!nameReviewOnly && services.some(id => !contractReady(contracts, id))) {
        return { state: statusResponse("unavailable", services) };
    }
    const storedCurp = await loadStoredCurp(profile, key, mongoSession, deps);
    const verificationId = accountVerificationId(session, account);
    const subjectFingerprint = fingerprint(session, profile, account, bank, key, storedCurp);
    const store = deps.store || WithdrawalIdentityCheck;
    // Para una diferencia nominal menor, el OCR no acredita la identidad. Si el comercio ya
    // tiene contratados y habilitados los padrones, se incluyen antes de solicitar consentimiento.
    // No se amplía una comprobación iniciada ni se repite una operación por cambiar la política.
    if (nameReviewOnly) {
        const existingPlan = await read(store.findOne({
            ...operationScope(session), sessionId: session.sessionId, subjectFingerprint, nameReviewOnly: true
        }), mongoSession).lean();
        if (existingPlan) {
            const planned = existingPlan.services || [];
            const plannedFingerprint = hash([planned, planned.map(id => contracts.policy.services[id]), "name_review_only"]);
            const permitted = planned.every(id => services.includes(id) ||
                (legacyEnrollment ? serviceIds : officialCorrectionServices).includes(id));
            if (!validServices(planned) || !permitted || services.some(id => !planned.includes(id)) ||
                planned.some(id => !contractReady(contracts, id)) || plannedFingerprint !== existingPlan.policyFingerprint) {
                return { state: statusResponse("unavailable", planned, existingPlan.completed || [], { reviewReason: "IDENTITY_REVIEW_PLAN_CHANGED" }) };
            }
            services = planned;
        } else if (legacyEnrollment && legacyBankReady && serviceIds.every(id => contractReady(contracts, id))) {
            // Identidad histórica no comprobada: sólo un flujo real completo puede sustituirla.
            // El plan visible se congela antes del consentimiento. No activa ni contrata servicios.
            services = [...serviceIds];
        } else if (!legacyEnrollment && contracts.policy?.allowTrustedOcrAutoReplace === true) {
            // Enterprise autorizó reemplazo automático con OCR confiable: incluir reverso si está disponible sin exigir padrones oficiales.
            if (contractReady(contracts, "ine_ocr_back") && !services.includes("ine_ocr_back")) {
                services = serviceIds.filter(id => services.includes(id) || id === "ine_ocr_back");
            }
        } else if (!legacyEnrollment && officialCorrectionServices.every(id => contractReady(contracts, id))) {
            services = serviceIds.filter(id => services.includes(id) || officialCorrectionServices.includes(id));
        }
    }
    if (services.some(id => !contractReady(contracts, id))) return { state: statusResponse("unavailable", services) };
    const corePolicyFingerprint = hash([services, services.map(id => contracts.policy.services[id])]);
    const policyFingerprint = nameReviewOnly
        ? hash([services, services.map(id => contracts.policy.services[id]), "name_review_only"])
        : corePolicyFingerprint;
    const identityCoreFingerprint = computeIdentityCoreFingerprint({
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId,
        sessionId: session.sessionId,
        profile,
        clabe: account.clabe,
        verificationId,
        bankName: bank?.verifiedBeneficiaryName,
        policyFingerprint: corePolicyFingerprint,
        key,
        storedCurp
    });
    const checkId = digest(key, [session.clientId, session.websiteUsernameId, session.sessionId, subjectFingerprint, policyFingerprint]);
    const scope = { ...operationScope(session), checkId, sessionId: session.sessionId };
    const days = nameReviewOnly ? 0 : (settings.withdrawalIdentityValidityDays ?? 0);
    const query = store.findOne(scope);
    const row = await read(includeImages ? query.select("+frontEvidence +backEvidence") : query, mongoSession).lean();
    const now = deps.now?.() || new Date();
    const result = {
        session, profile, account, bank, services, scope, checkId, store, key, row,
        subjectFingerprint, policyFingerprint, corePolicyFingerprint, identityCoreFingerprint,
        storedCurp, verificationId, now, deps, nameReviewOnly, legacyBankReady, settings,
        enterpriseAutoReplaceAllowed: contracts.policy?.allowTrustedOcrAutoReplace === true,
        livenessMode: contracts.policy?.services?.face_liveness?.primaryProvider === "perfect_flow_liveness" ? "guided" : null
    };
    if (row) {
        const completed = (row.completed || []).filter(id => services.includes(id));
        const correctionExtra = row.correctionStatus && row.correctionStatus !== "none" ? { correctionStatus: row.correctionStatus } : {};
        if (row.status === "verified") {
            const verifiedOk = !nameReviewOnly && allCompleted(services, row) && yearValid(row, now) && await storedEvidenceAvailable(row, services, mongoSession, deps);
            result.state = statusResponse(verifiedOk ? "verified" : "review", services, completed, correctionExtra);
        } else if (row.status === "processing" && (!row.processingSince || !Number.isFinite(new Date(row.processingSince).getTime()) ||
            now.getTime() - new Date(row.processingSince).getTime() > 300000 || new Date(row.processingSince).getTime() > now.getTime())) {
            result.state = statusResponse("unavailable", services, completed, correctionExtra);
        } else {
            result.state = statusResponse(row.status === "processing" ? "pending" : row.status, services, completed,
                { ...correctionExtra, processing: row.status === "processing", livenessStarted: Boolean(row.livenessSessionId) && !completed.includes("face_liveness") });
        }
        return result;
    }
    if (!nameReviewOnly) {
        // Reutilización segura dentro de la MISMA sesión tras corrección de perfil o validación SAT del RFC nuevo (sin repetir OCR).
        const sameSession = await read(store.findOne({
            ...operationScope(session), sessionId: session.sessionId, status: "verified", identityCoreFingerprint
        }).sort({ verifiedAt: -1 }), mongoSession).lean();
        if (sameSession && yearValid(sameSession, now) && allCompleted(services, sameSession) &&
            await storedEvidenceAvailable(sameSession, services, mongoSession, deps)) {
            let documentStillMatches = true;
            if (sameSession.operationRefs?.ine_ocr_front) {
                try {
                    const frontOp = await (deps.getOperation || getStandaloneIdentityOperation)(session.clientId, sameSession.operationRefs.ine_ocr_front);
                    documentStillMatches = Boolean(
                        frontOp?.status === "completed" &&
                        frontOp.websiteUsernameId === session.websiteUsernameId &&
                        frontOp.serviceId === "ine_ocr_front" &&
                        evaluateWithdrawalDocument(frontOp.result?.fields, profile, bank, now, { storedCurp }).match
                    );
                } catch {
                    documentStillMatches = false;
                }
            }
            if (documentStillMatches) {
                result.row = sameSession;
                result.state = statusResponse("verified", services, services, {
                    reused: true,
                    ...(sameSession.correctionStatus && sameSession.correctionStatus !== "none" ? { correctionStatus: sameSession.correctionStatus } : {})
                });
                return result;
            }
        }
    }
    if (days > 0) {
        const windowFilter = { $gte: new Date(now.getTime() - days * 86400000), $lte: now };
        let previous = await read(store.findOne({ ...operationScope(session), subjectFingerprint, policyFingerprint,
            status: "verified", verifiedAt: windowFilter }).sort({ verifiedAt: -1 }), mongoSession).lean();
        if (!previous) {
            previous = await read(store.findOne({ ...operationScope(session), correctedSubjectFingerprint: subjectFingerprint,
                correctedPolicyFingerprint: policyFingerprint, status: "verified", verifiedAt: windowFilter }).sort({ verifiedAt: -1 }), mongoSession).lean();
        }
        if (previous && yearValid(previous, now) && allCompleted(services, previous) && await storedEvidenceAvailable(previous, services, mongoSession, deps)) {
            result.state = statusResponse("verified", services, services, { reused: true });
            return result;
        }
    }
    if (!nameReviewOnly && await reusablePld(session, profile, bank, services, days, mongoSession, deps)) {
        result.state = statusResponse("verified", services, services, { reused: true, source: "pld" });
        return result;
    }
    result.state = statusResponse("pending", services);
    return result;
}

/** Avance de las operaciones persistidas, nunca de tarifas ni proveedores configurados.
 * Sólo se consultan metadatos del mismo titular, sesión y comprobación. */
async function serviceProgressFor(ctx, mongoSession) {
    const { state, row, deps = {} } = ctx;
    if (!row) return state.serviceProgress;
    const firstPending = state.pending[0];
    const selected = ctx.services.filter(id => state.completed.includes(id) || row.operationRefs?.[id] ||
        id === "face_liveness" && row.livenessSessionId ||
        id === firstPending && (state.processing || state.status === "unavailable" || state.status === "review"));
    const operations = new Map();
    const model = mongoSession ? null : deps.operationModel || (deps.runOperation ? null : StandaloneIdentityOperation);
    const documentSteps = selected.filter(id => id !== "face_liveness");
    if (model && documentSteps.length) {
        try {
            const rows = await read(model.find({ ...operationScope(ctx.session),
                $or: documentSteps.map(serviceId => ({ serviceId, idempotencyKey: referenceKey(ctx, serviceId) }))
            }).select("serviceId provider status -_id"), mongoSession).lean();
            for (const operation of rows) operations.set(operation.serviceId, operation);
        } catch {
            // La falta de telemetría nunca concede una aprobación ni bloquea más la comprobación.
        }
    }
    let capture = null;
    const livenessModel = mongoSession ? null : deps.livenessModel || (deps.liveness ? null : StandaloneLivenessSession);
    if (livenessModel && selected.includes("face_liveness")) {
        try {
            capture = await read(livenessModel.findOne({ ...operationScope(ctx.session),
                idempotencyKey: referenceKey(ctx, "face_liveness"),
                ...(row.livenessSessionId ? { sessionId: row.livenessSessionId } : {})
            }).select("provider status providerAttemptedAt resultObservedAt -_id"), mongoSession).lean();
        } catch {}
    }
    return state.serviceProgress.map(step => {
        const { serviceId } = step;
        const isLiveness = serviceId === "face_liveness";
        const op = isLiveness ? capture : operations.get(serviceId);
        const provider = safeProvider(isLiveness ? (capture?.providerAttemptedAt || capture?.resultObservedAt ? capture.provider : null) : op?.provider);
        if (state.completed.includes(serviceId)) return { ...step, state: "completed", provider };
        const received = isLiveness ? Boolean(op?.resultObservedAt) : op?.status === "completed" || !op && Boolean(row.operationRefs?.[serviceId]);
        if (received) return { ...step, state: "received", provider };
        const uncertain = isLiveness ? ["reconciliation", "expired", "cancelled"].includes(op?.status) :
            op?.status === "unavailable" || op?.status === "pending" && ["review", "unavailable"].includes(state.status);
        if (uncertain || state.status === "unavailable" && serviceId === firstPending)
            return { ...step, state: "unavailable", provider };
        if (state.processing && (serviceId === firstPending || !isLiveness && op?.status === "pending"))
            return { ...step, state: "processing", provider };
        return { ...step, provider };
    });
}

// Proyección mínima de la lectura del documento presentado en esta sesión. No confirma identidad.
const publicDocumentName = value => {
    const clean = text(value).replace(/\s+/gu, " ");
    return clean.length <= 120 && /^[\p{L}\p{M} .'-]+$/u.test(clean) ? clean : null;
};
const maskedDocumentIdentifier = (value, pattern) => {
    const clean = text(value);
    return pattern.test(clean) ? "•••• " + clean.slice(-4) : null;
};

async function publicDocumentReadings(ctx) {
    const { row, session, services = [] } = ctx;
    if (!row || !session || row.clientId !== session.clientId ||
        row.websiteUsernameId !== session.websiteUsernameId || row.sessionId !== session.sessionId) return null;
    const readings = {};
    let frontRaw = null;
    let backRaw = null;
    for (const [serviceId, side] of [["ine_ocr_front", "front"], ["ine_ocr_back", "back"]]) {
        if (!services.includes(serviceId) || !row.operationRefs?.[serviceId]) continue;
        try {
            const result = await readOperation(ctx, row, serviceId);
            const fields = result?.fields;
            if (!fields || typeof fields !== "object" || Array.isArray(fields)) continue;
            if (side === "front") {
                frontRaw = result;
                const birthDate = dateText(fields.fecha_nacimiento);
                const year = String(fields.vigencia ?? "").trim();
                readings.front = {
                    nombres: publicDocumentName(fields.nombres),
                    apellidoPaterno: publicDocumentName(fields.primer_apellido),
                    apellidoMaterno: publicDocumentName(fields.segundo_apellido),
                    fechaNacimiento: validDate(birthDate) ? birthDate : null,
                    vigencia: /^(?:19|20)\d{2}$/.test(year) ? year : null,
                    curp: maskedDocumentIdentifier(fields.curp, /^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/)
                };
            } else {
                backRaw = result;
                readings.back = {
                    cic: maskedDocumentIdentifier(fields.cic, /^\d{8,9}$/),
                    idCiudadano: maskedDocumentIdentifier(fields.id_ciudadano, /^\d{8,9}$/)
                };
            }
        } catch {
            // Una lectura ausente o no accesible no permite inferir campos ni cambia la decisión.
        }
    }
    if (!Object.keys(readings).length) return null;
    const validations = frontRaw || backRaw
        ? crossValidateIneSides({ front: frontRaw?.fields || null, back: backRaw || null, now: ctx.now })
        : null;
    const structured = frontRaw || backRaw
        ? buildStructuredOcrPayload({
            side: frontRaw ? "front" : "back",
            fields: frontRaw?.fields || backRaw?.fields || {},
            confidenceByField: {
                ...(frontRaw?.ocrData?.confianzaPorCampo || {}),
                ...(backRaw?.ocrData?.confianzaPorCampo || {})
            },
            validations: validations || {},
            profile: ctx.profile,
            bank: ctx.bank
        })
        : null;
    const documentReadings = {
        status: "read_not_confirmed",
        ...readings
    };
    const ocrData = structured ? {
        datos: { ...(readings.front || {}), ...(readings.back || {}) },
        confianzaPorCampo: structured.confianzaPorCampo,
        validaciones: structured.validaciones,
        camposConInconsistencia: structured.camposConInconsistencia,
        rfcRecalculado: structured.rfcRecalculado
    } : null;
    return { documentReadings, ocrData };
}

async function publicIdentityState(ctx, mongoSession, deps = {}) {
    const { state, row } = ctx;
    const terminal = ["review", "unavailable"].includes(state.status);
    let reason = terminal ? (reviewReasons.has(row?.reason) ? row.reason : state.reviewReason) : null;
    // Los expedientes anteriores conservaban una razón genérica; mostrar el impedimento
    // acreditado por la propuesta sin consultar proveedores ni modificar su evidencia.
    if (terminal && row?.correctionId && reason === "NAME_REVIEW_EVIDENCE_READY" &&
        (!deps.store || deps.correctionStore || mongoose.connection.readyState === 1)) {
        const proposal = await read((deps.correctionStore || IdentityCorrection).findOne({
            clientId: row.clientId, websiteUsernameId: row.websiteUsernameId, correctionId: row.correctionId
        }).select("reason"), mongoSession).lean();
        reason = correctionReviewReason(proposal?.reason) || reason;
    }
    const publicState = { ...state, serviceProgress: await serviceProgressFor(ctx, mongoSession),
        reviewReason: reason || null, ...(reviewActions[reason] || {}),
        ...(ctx.livenessMode ? { livenessMode: ctx.livenessMode } : {}),
        ...(deps.nameReviewOnly === true ? { officialChecksIncluded: ["ine_nominal", "curp_renapo"].every(id =>
            state.pending.includes(id) || state.completed.includes(id)),
            trustedOcrAutoReplaceIncluded: ctx.enterpriseAutoReplaceAllowed === true,
            ...(requiresRealIdentityEnrollment(ctx.profile) ? {
                realEnrollmentRequired: true,
                realEnrollmentIncluded: serviceIds.every(id => state.pending.includes(id) || state.completed.includes(id)),
                realBankConfirmationRequired: ctx.legacyBankReady === false
            } : {})
        } : {}) };
    if (deps.includeDocumentReadings === true) {
        const bundle = await publicDocumentReadings(ctx);
        if (bundle?.documentReadings) publicState.documentReadings = bundle.documentReadings;
        if (bundle?.ocrData) publicState.ocrData = bundle.ocrData;
    }
    if (deps.nameReviewOnly !== true || (state.correctionStatus === "applied" && state.ready === true)) return publicState;
    return { ...publicState, nameReviewOnly: true, ready: false,
        ...(state.status === "review" && state.pending.length === 0 && !reviewActions[reason] ?
            { message: "Recibimos las comprobaciones. El comercio debe revisar tus datos antes de autorizar el retiro." } : {}) };
}

export const getWithdrawalIdentityStatus = async (session, profile, account, mongoSession, deps = {}) =>
    publicIdentityState(await contextFor(session, profile, account, mongoSession, deps), mongoSession, deps);
export async function requireWithdrawalIdentity(session, profile, account, mongoSession, deps = {}) {
    const state = await getWithdrawalIdentityStatus(session, profile, account, mongoSession, deps);
    if (!state.ready) throw Object.assign(safeError(403, "WITHDRAWAL_IDENTITY_REQUIRED", state.message), { details: state });
    return state;
}

const imageContext = (ctx, purpose) => JSON.stringify([ctx.scope.clientId, ctx.scope.websiteUsernameId, ctx.scope.sessionId, ctx.checkId, purpose]);
const sealImage = (ctx, image, purpose) => sealEvidence(Buffer.from(JSON.stringify(image)), imageContext(ctx, purpose), ctx.key).toString("base64");
const openImage = (ctx, sealed, purpose) => JSON.parse(openEvidence(Buffer.from(sealed, "base64"), imageContext(ctx, purpose), ctx.key).toString("utf8"));
const referenceKey = (ctx, serviceId) => "wd-id-" + digest(ctx.key, [ctx.checkId, serviceId]);

async function ensureRow(ctx) {
    if (ctx.row) return ctx.row;
    try {
        await ctx.store.create({ ...ctx.scope, subjectFingerprint: ctx.subjectFingerprint, policyFingerprint: ctx.policyFingerprint,
            clabe: ctx.account?.clabe || null, verificationId: ctx.verificationId || null,
            services: ctx.services, completed: [], ocrCompleted: [], correctionStatus: "none",
            status: "pending", operationRefs: {}, consentAt: ctx.now, consentVersion, nameReviewOnly: ctx.nameReviewOnly });
    } catch (error) { if (error.code !== 11000) throw error; }
    return ctx.store.findOne(ctx.scope).select("+frontEvidence +backEvidence").lean();
}

async function markProposalOutcome(ctx, row, status, reason, extraRefs = {}) {
    if (!row?.correctionId || (ctx.deps.store && !ctx.deps.correctionStore && mongoose.connection.readyState !== 1)) return;
    const store = ctx.deps.correctionStore || IdentityCorrection;
    const existing = await store.findOne({ clientId: ctx.scope.clientId, correctionId: row.correctionId }).lean();
    if (!existing || ["applied", "rejected"].includes(existing.status)) return;
    const updated = await store.updateOne(
        { clientId: ctx.scope.clientId, correctionId: row.correctionId, status: { $in: ["collecting", "pending_review"] } },
        { $set: { status, reason, evidenceRefs: { ...(existing.evidenceRefs || {}), ...(row.operationRefs || {}), ...extraRefs } } }
    );
    if (updated.matchedCount !== 1) {
        throw safeError(409, "IDENTITY_CORRECTION_CONCURRENT_CHANGE", "La propuesta de corrección cambió durante la verificación.");
    }
}

async function alertReview(ctx, reason) {
    const source = ctx.deps.alerts || RiskAlert;
    const fingerprint = hash([ctx.scope.clientId, ctx.checkId, reason]);
    await source.updateOne({ clientId: ctx.scope.clientId, sessionId: ctx.scope.sessionId, fingerprint }, {
        $setOnInsert: { websiteUsernameId: ctx.scope.websiteUsernameId, customerName: getKycName(ctx.profile), operationType: "identity",
            evidenceSource: "withdrawal_identity", noticeType: "withdrawal_identity_review", state: "open",
            evaluation: { status: "complete", action: "review", score: null, evaluatedAt: new Date(),
                customerMessage: reason === "NAME_REVIEW_EVIDENCE_READY" ? "Se recibieron las comprobaciones. El comercio debe revisar la corrección de identidad antes de autorizar." : "La verificación adicional de identidad requiere revisión." } }
    }, { upsert: true });
}
async function rejectCheck(ctx, reason, unavailable = false) {
    await ctx.store.updateOne({ ...ctx.scope, status: "processing" }, { $set: { status: unavailable ? "unavailable" : "review", reason }, $unset: { processingSince: 1 } });
    await alertReview(ctx, reason);
    return (await getWithdrawalIdentityStatus(ctx.session, ctx.profile, ctx.account, null, ctx.deps));
}
async function saveProgress(ctx, row, patch = {}) {
    const updated = await ctx.store.updateOne({ ...ctx.scope, status: "processing" }, {
        $set: { completed: row.completed, operationRefs: row.operationRefs, ...patch }
    });
    if (updated.matchedCount !== 1) throw safeError(409, "WITHDRAWAL_IDENTITY_CHANGED", "Consulta el estado actual.");
}
async function operation(ctx, row, id, body) {
    const result = await (ctx.deps.runOperation || runStandaloneIdentityOperation)({
        clientId: ctx.scope.clientId, serviceId: id, idempotencyKey: referenceKey(ctx, id),
        body: { ...body, websiteUsernameId: ctx.scope.websiteUsernameId, consent: true }
    });
    if (result.status !== "completed" || result.websiteUsernameId !== ctx.scope.websiteUsernameId || result.serviceId !== id || !result.operationId || !result.result) throw safeError(503, "WITHDRAWAL_IDENTITY_UNCERTAIN", "No se confirmó la comprobación.");
    row.operationRefs ||= {};
    row.operationRefs[id] = result.operationId;
    if (result.billingEventType) row.operationRefs[id + "_eventType"] = result.billingEventType;
    await saveProgress(ctx, row);
    return result.result;
}
async function readOperation(ctx, row, id) {
    const result = await (ctx.deps.getOperation || getStandaloneIdentityOperation)(ctx.scope.clientId, row.operationRefs[id]);
    if (result?.status !== "completed" || result.operationId !== row.operationRefs[id] ||
        result.websiteUsernameId !== ctx.scope.websiteUsernameId || result.serviceId !== id || !result.result)
        throw safeError(503, "WITHDRAWAL_IDENTITY_UNCERTAIN", "No se confirmó la evidencia.");
    return result.result;
}
async function resumeOrFinish(ctx, row) {
    const docsDone = ["ine_ocr_front", "ine_ocr_back"].filter(id => ctx.services.includes(id)).every(id => row.completed.includes(id));
    if (docsDone) {
        if (ctx.services.includes("ine_nominal") && !row.completed.includes("ine_nominal")) {
            const fields = (await readOperation(ctx, row, "ine_ocr_back")).fields || {};
            const nominal = await operation(ctx, row, "ine_nominal", { cic: fields.cic, idCiudadano: fields.id_ciudadano });
            if (nominal.checked !== true || nominal.valid !== true) {
                if (row.correctionStatus === "collecting") {
                    await markProposalOutcome(ctx, row, "pending_review", "INE_NOMINAL_NOT_CONFIRMED", { officialIneValid: false });
                    await saveProgress(ctx, row, { correctionStatus: "pending_review" });
                }
                return rejectCheck(ctx, "INE_NOMINAL_REVIEW");
            }
            row.completed.push("ine_nominal");
            await saveProgress(ctx, row);
            if (row.correctionStatus === "collecting") {
                await markProposalOutcome(ctx, row, "collecting", "INE_NOMINAL_CONFIRMED", { officialIneValid: true });
            }
        }
        if (ctx.services.includes("curp_renapo") && !row.completed.includes("curp_renapo")) {
            const fields = (await readOperation(ctx, row, "ine_ocr_front")).fields || {};
            const renapo = await operation(ctx, row, "curp_renapo", { curp: fields.curp });
            if (renapo.checked !== true || renapo.valid !== true) {
                if (row.correctionStatus === "collecting") {
                    await markProposalOutcome(ctx, row, "pending_review", "CURP_RENAPO_NOT_CONFIRMED", { officialCurpValid: false });
                    await saveProgress(ctx, row, { correctionStatus: "pending_review" });
                }
                return rejectCheck(ctx, "CURP_RENAPO_REVIEW");
            }
            row.completed.push("curp_renapo");
            await saveProgress(ctx, row);
            if (row.correctionStatus === "collecting") {
                await markProposalOutcome(ctx, row, "collecting", "CURP_RENAPO_CONFIRMED", { officialCurpValid: true });
            }
        }
    }
    const complete = allCompleted(ctx.services, row);
    if (complete && row.correctionStatus === "collecting") {
        const frontOp = await readOperation(ctx, row, "ine_ocr_front");
        const backOp = row.completed.includes("ine_ocr_back") && row.operationRefs?.ine_ocr_back ? await readOperation(ctx, row, "ine_ocr_back") : null;
        const nominalOp = row.completed.includes("ine_nominal") && row.operationRefs?.ine_nominal ? await readOperation(ctx, row, "ine_nominal") : null;
        const renapoOp = row.completed.includes("curp_renapo") && row.operationRefs?.curp_renapo ? await readOperation(ctx, row, "curp_renapo") : null;
        const inspection = inspectIneFrontObservation(frontOp.fields || {}, ctx.now);
        if (!inspection.ok) {
            await markProposalOutcome(ctx, row, "rejected", inspection.reason);
            await saveProgress(ctx, row, { correctionStatus: "rejected" });
            return rejectCheck(ctx, inspection.reason);
        }
        const pldCurp = await loadVerifiedPldCurp(ctx.scope.clientId, ctx.scope.websiteUsernameId, ctx.deps.env || process.env, null, ctx.deps);
        const classification = classifyDocumentDiscrepancy(inspection.observed, ctx.profile, ctx.bank, ctx.storedCurp, pldCurp);
        if (classification.status === "grave_mismatch") {
            await markProposalOutcome(ctx, row, "rejected", classification.reason);
            await saveProgress(ctx, row, { correctionStatus: "rejected" });
            return rejectCheck(ctx, classification.reason);
        }
        const backFields = backOp?.fields || {};
        const backEvidenceValid = Boolean(
            row.completed.includes("ine_ocr_back") &&
            /^\d{8,9}$/.test(backFields.cic || "") &&
            /^\d{8,9}$/.test(backFields.id_ciudadano || "")
        );
        const backConsistencyResult = backOp?.documentConsistency
            ? ineBirthConsistency(frontOp.fields?.fecha_nacimiento, backOp.documentConsistency)
            : "unknown";
        const candidate = ctx.nameReviewOnly ? await (ctx.deps.nameReviewCandidate || getNameReviewCandidate)(ctx.profile, ctx.verificationId) : null;
        const bankCorroborated = ctx.nameReviewOnly ? nameCorrectionBankCorroborated(candidate, ctx.account.clabe, inspection.observed) : null;
        const legacyEnrollment = requiresRealIdentityEnrollment(ctx.profile);
        // Estas comprobaciones sólo leen evidencia vinculada a la misma sesión, nunca crean otra operación.
        let livenessEvidenceVerified = false;
        let faceComparisonResult = null;
        if (legacyEnrollment && row.completed.includes("face_liveness") && row.completed.includes("face_comparison")) {
            try {
                livenessEvidenceVerified = Boolean(await livenessReference(ctx, row));
                faceComparisonResult = await readOperation(ctx, row, "face_comparison");
            } catch {
                livenessEvidenceVerified = false;
            }
        }
        const trustedOcrValidations = crossValidateIneSides({
            front: frontOp.fields || null,
            back: backOp || null,
            now: ctx.now
        });
        const trustedOcrAutoReplace = ctx.enterpriseAutoReplaceAllowed === true;
        const eligibility = evaluateCorrectionEligibility({
            profile: ctx.profile,
            bankCorroborated,
            bank: ctx.bank,
            observed: inspection.observed,
            classification,
            backEvidenceValid,
            backConsistencyResult,
            ineNominalResult: nominalOp,
            curpRenapoResult: renapoOp,
            faceComparisonResult,
            livenessEvidenceVerified,
            requiredServices: ctx.services,
            completedServices: row.completed,
            trustedOcrAutoReplace,
            trustedOcrValidations
        });
        const officialRequired = Boolean(ctx.services.includes("ine_nominal") || ctx.services.includes("curp_renapo"));
        const triggerEventType = row.operationRefs?.ine_ocr_front_eventType || "identity_ocr_front";
        const evidenceRefs = {
            ...(row.operationRefs || {}),
            triggerEventType,
            ...(row.livenessSessionId ? { face_liveness: row.livenessSessionId } : {}),
            backEvidenceValid,
            officialRequired,
            ...(ctx.services.includes("ine_nominal") ? { officialIneValid: nominalOp?.checked === true && nominalOp?.valid === true } : {}),
            ...(ctx.services.includes("curp_renapo") ? { officialCurpValid: renapoOp?.checked === true && renapoOp?.valid === true } : {}),
            backConsistency: backConsistencyResult
        };
        const proposal = await upsertIdentityCorrectionProposal({
            session: ctx.session,
            profile: ctx.profile,
            account: ctx.account,
            bank: ctx.bank,
            checkId: ctx.checkId,
            observed: inspection.observed,
            classification,
            storedCurp: ctx.storedCurp,
            status: eligibility.decision === "auto_apply" ? "collecting" : "pending_review",
            reason: eligibility.reason,
            evidenceRefs,
            officialCitizen: renapoOp?.officialCitizen || null,
            key: ctx.key,
            deps: ctx.deps
        });
        if (eligibility.decision === "auto_apply" && proposal?.correctionId) {
            const applied = await applyProfileCorrectionAtomic({
                clientId: ctx.scope.clientId,
                correctionId: proposal.correctionId,
                authorizationType: eligibility.authorizationType || "official_corroborated",
                triggerEventType,
                triggerOperationId: row.operationRefs?.ine_ocr_front || proposal.correctionId,
                env: ctx.deps.env || process.env,
                deps: ctx.deps
            });
            const readingsBundle = ctx.deps?.includeDocumentReadings === true
                ? await publicDocumentReadings({ ...ctx, row })
                : null;
            if (applied.accountEligible && applied.checkStatus === "verified") {
                const verifiedState = statusResponse("verified", ctx.services, row.completed, {
                    nameReviewOnly: false,
                    profileCorrected: true,
                    correctionStatus: "applied",
                    rfcConfirmationRequired: applied.rfcConfirmationRequired === true,
                    clabe: applied.clabe,
                    ...(applied.rfcRecalculado ? { rfcRecalculado: applied.rfcRecalculado } : {}),
                    ...(applied.replacementAudit ? {
                        replacementAudit: {
                            correctionId: applied.replacementAudit.correctionId,
                            replacedFields: applied.replacementAudit.replacedFields,
                            replacedDate: applied.replacementAudit.replacedDate,
                            replacedTime: applied.replacementAudit.replacedTime
                        }
                    } : {}),
                    ...(readingsBundle?.documentReadings ? { documentReadings: readingsBundle.documentReadings } : {}),
                    ...(readingsBundle?.ocrData ? { ocrData: readingsBundle.ocrData } : {})
                });
                return {
                    ...verifiedState,
                    serviceProgress: await serviceProgressFor({ ...ctx, state: verifiedState, row: { ...row, status: "verified", correctionStatus: "applied" } }, null)
                };
            }
            const reviewState = statusResponse("review", ctx.services, row.completed, {
                nameReviewOnly: ctx.nameReviewOnly,
                profileCorrected: true,
                correctionStatus: "applied",
                reviewReason: "ACCOUNT_CORROBORATION_REQUIRED",
                nextAction: "VERIFY_BANK_ACCOUNT",
                message: "Tus datos se actualizaron, pero la cuenta bancaria aún requiere corroboración antes de autorizar el retiro.",
                ...(readingsBundle?.documentReadings ? { documentReadings: readingsBundle.documentReadings } : {}),
                ...(readingsBundle?.ocrData ? { ocrData: readingsBundle.ocrData } : {})
            });
            return {
                ...reviewState,
                serviceProgress: await serviceProgressFor({ ...ctx, state: reviewState, row: { ...row, status: "review", correctionStatus: "applied", reason: "ACCOUNT_CORROBORATION_REQUIRED" } }, null)
            };
        }
        const reviewReason = ctx.nameReviewOnly ? correctionReviewReason(eligibility.reason) || "NAME_REVIEW_EVIDENCE_READY" : "IDENTITY_CORRECTION_PENDING_REVIEW";
        await saveProgress(ctx, row, {
            status: "review",
            correctionStatus: "pending_review",
            ...(proposal?.correctionId ? { correctionId: proposal.correctionId } : {}),
            reason: reviewReason
        });
        await alertReview(ctx, reviewReason);
        return getWithdrawalIdentityStatus(ctx.session, ctx.profile, ctx.account, null, ctx.deps);
    }
    if (complete && ctx.nameReviewOnly) {
        await saveProgress(ctx, row, { status: "review", reason: "NAME_REVIEW_EVIDENCE_READY" });
        await alertReview(ctx, "NAME_REVIEW_EVIDENCE_READY");
        return getWithdrawalIdentityStatus(ctx.session, ctx.profile, ctx.account, null, ctx.deps);
    }
    await saveProgress(ctx, row, {
        status: complete ? "verified" : "pending",
        ...(complete ? {
            verifiedAt: new Date(),
            clabe: ctx.account?.clabe || null,
            verificationId: ctx.verificationId || null,
            identityCoreFingerprint: ctx.identityCoreFingerprint
        } : {})
    });
    return getWithdrawalIdentityStatus(ctx.session, ctx.profile, ctx.account, null, ctx.deps);
}

function checkRequest(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !allowed.includes(key)))
        throw safeError(400, "WITHDRAWAL_IDENTITY_INVALID_BODY", "Solicitud de identidad no válida.");
}

export async function submitWithdrawalIdentityDocument(session, profile, account, body, deps = {}) {
    checkRequest(body, ["side", "image", "originalImage", "consent"]);
    if (!["front", "back"].includes(body.side) || body.consent !== true) throw safeError(400, "WITHDRAWAL_IDENTITY_CONSENT_REQUIRED", "Confirma tu autorización y captura el documento.");
    const readDocument = image => {
        if (!image || typeof image !== "object" || Array.isArray(image) || Object.keys(image).length !== 2 ||
            !Object.keys(image).every(key => ["mimeType", "base64"].includes(key))) {
            throw safeError(400, "INVALID_IDENTITY_IMAGE", "Adjunta una imagen JPEG o PNG valida de hasta 2 MB.");
        }
        return decodeStandaloneIdentityImage(image);
    };
    const optimized = readDocument(body.image);
    const original = Object.hasOwn(body, "originalImage") ? readDocument(body.originalImage) : null;
    const ctx = await contextFor(session, profile, account, null, deps, true);
    if (ctx.state.ready || ctx.state.status !== "pending" || ctx.state.nextStep !== "document") return publicIdentityState(ctx, null, deps);
    const id = body.side === "front" ? "ine_ocr_front" : "ine_ocr_back";
    const firstPending = ctx.state.pending.find(service => ["ine_ocr_front", "ine_ocr_back"].includes(service));
    if (id !== firstPending) throw safeError(409, "WITHDRAWAL_IDENTITY_STAGE_REQUIRED", "Completa el lado del documento que se solicita.");
    const row = await ensureRow(ctx);
    if (row.status !== "pending" || row.completed.includes(id)) return getWithdrawalIdentityStatus(session, profile, account, null, deps);
    const field = body.side === "front" ? "frontEvidence" : "backEvidence";
    const originalField = body.side === "front" ? "frontOriginalEvidence" : "backOriginalEvidence";
    // La captura sin rectificar se conserva cifrada; solo la imagen optimizada se usa para OCR.
    const originalEvidence = original && (original.mimeType !== optimized.mimeType || !original.bytes.equals(optimized.bytes)) ?
        { [originalField]: sealImage(ctx, body.originalImage, originalField) } : {};
    const claim = await ctx.store.updateOne({ ...ctx.scope, status: "pending", completed: { $ne: id } },
        { $set: { status: "processing", processingSince: new Date(), [field]: sealImage(ctx, body.image, field), ...originalEvidence } });
    if (claim.matchedCount !== 1) return getWithdrawalIdentityStatus(session, profile, account, null, deps);
    try {
        const result = await operation(ctx, row, id, { image: body.image });
        const fields = result.fields || {};
        if (id === "ine_ocr_front") {
            const inspection = inspectIneFrontObservation(fields, ctx.now);
            if (!inspection.ok) return rejectCheck(ctx, inspection.reason);
            const comparison = compareNames(getKycName(profile), ctx.bank.verifiedBeneficiaryName);
            let nameAlreadyCorroborated = false;
            if (!ctx.nameReviewOnly && isMinorNameDifference(comparison)) {
                const assessment = await assessAccount(profile, account);
                nameAlreadyCorroborated = assessment.eligible === true && assessment.evidence?.nameCorroborated === true;
            }
            const pldCurp = await loadVerifiedPldCurp(ctx.scope.clientId, ctx.scope.websiteUsernameId, ctx.deps.env || process.env, null, ctx.deps);
            const classification = classifyDocumentDiscrepancy(inspection.observed, profile, ctx.bank, ctx.storedCurp, pldCurp);
            const ocrCompleted = [...new Set([...(row.ocrCompleted || []), id])];
            if (classification.status === "grave_mismatch") {
                return rejectCheck(ctx, classification.reason);
            }
            if (!(ctx.nameReviewOnly && requiresRealIdentityEnrollment(profile)) &&
                (classification.status === "match" ||
                (nameAlreadyCorroborated && classification.discrepancyTypes.length === 1 && classification.discrepancyTypes[0] === "name_minor"))) {
                const match = evaluateWithdrawalDocument(fields, profile, ctx.bank, ctx.now, {
                    allowMinorName: nameAlreadyCorroborated,
                    storedCurp: ctx.storedCurp
                });
                if (!match.match) return rejectCheck(ctx, match.reason);
                row.ocrCompleted = ocrCompleted;
                await saveProgress(ctx, row, {
                    expiryYear: match.expiryYear,
                    ocrCompleted,
                    clabe: account.clabe,
                    verificationId: ctx.verificationId
                });
            } else {
                // Discrepancia susceptible de corrección: conservar lectura OCR y completar reverso/padrones sin autorizar.
                row.correctionStatus = "collecting";
                row.ocrCompleted = ocrCompleted;
                const proposal = await upsertIdentityCorrectionProposal({
                    session,
                    profile,
                    account,
                    bank: ctx.bank,
                    checkId: ctx.checkId,
                    observed: inspection.observed,
                    classification,
                    storedCurp: ctx.storedCurp,
                    status: "collecting",
                    reason: "OCR_FRONT_CORRECTION_CANDIDATE",
                    evidenceRefs: {
                        ...(row.operationRefs || {}),
                        backEvidenceValid: false,
                        officialRequired: Boolean(ctx.services.includes("ine_nominal") || ctx.services.includes("curp_renapo"))
                    },
                    key: ctx.key,
                    deps: ctx.deps
                });
                row.correctionId = proposal?.correctionId || row.correctionId || null;
                await saveProgress(ctx, row, {
                    expiryYear: inspection.observed.vigencia,
                    ocrCompleted,
                    correctionStatus: "collecting",
                    ...(row.correctionId ? { correctionId: row.correctionId } : {}),
                    clabe: account.clabe,
                    verificationId: ctx.verificationId
                });
            }
        } else {
            if (!/^\d{8,9}$/.test(fields.cic || "") || !/^\d{8,9}$/.test(fields.id_ciudadano || "")) {
                if (row.correctionStatus === "collecting") {
                    await markProposalOutcome(ctx, row, "pending_review", "DOCUMENT_BACK_UNREADABLE", { backEvidenceValid: false });
                    await saveProgress(ctx, row, { correctionStatus: "pending_review" });
                }
                return rejectCheck(ctx, "DOCUMENT_BACK_REVIEW");
            }
            let backConsistencyOutcome = "unknown";
            if (result.documentConsistency) {
                const front = result.documentConsistency.birthDateYYMMDD ? await readOperation(ctx, row, "ine_ocr_front") : null;
                backConsistencyOutcome = ineBirthConsistency(front?.fields?.fecha_nacimiento, result.documentConsistency);
                if (backConsistencyOutcome === "untrusted") {
                    if (row.correctionStatus === "collecting") {
                        await markProposalOutcome(ctx, row, "pending_review", "DOCUMENT_BACK_UNTRUSTED", {
                            backEvidenceValid: false, backConsistency: "untrusted"
                        });
                        await saveProgress(ctx, row, { correctionStatus: "pending_review" });
                    }
                    return rejectCheck(ctx, "DOCUMENT_BACK_REVIEW");
                }
                if (backConsistencyOutcome === "mismatch") {
                    if (row.correctionStatus === "collecting") {
                        await markProposalOutcome(ctx, row, "rejected", "DOCUMENT_SIDES_MISMATCH", {
                            backEvidenceValid: false, backConsistency: "mismatch"
                        });
                        await saveProgress(ctx, row, { correctionStatus: "rejected" });
                    }
                    return rejectCheck(ctx, "DOCUMENT_SIDES_REVIEW");
                }
            }
            const ocrCompleted = [...new Set([...(row.ocrCompleted || []), id])];
            row.ocrCompleted = ocrCompleted;
            await saveProgress(ctx, row, { ocrCompleted });
            if (row.correctionStatus === "collecting") {
                await markProposalOutcome(ctx, row, "collecting", "DOCUMENT_BACK_CONFIRMED", {
                    backEvidenceValid: true, backConsistency: backConsistencyOutcome
                });
            }
        }
        row.completed.push(id);
        await saveProgress(ctx, row);
        return await resumeOrFinish(ctx, row);
    } catch (error) {
        if (error.code === "ACCOUNT_CORROBORATION_REQUIRED") {
            await markProposalOutcome(ctx, row, "pending_review", "BANK_HOLDER_CORROBORATION_REQUIRED");
            await saveProgress(ctx, row, { correctionStatus: "pending_review" });
            return rejectCheck(ctx, "ACCOUNT_CORROBORATION_REQUIRED");
        }
        if (row.correctionStatus === "collecting") {
            await markProposalOutcome(ctx, row, "pending_review", "OFFICIAL_PROVIDER_UNAVAILABLE");
        }
        console.error("WITHDRAWAL_IDENTITY_DOCUMENT_UNAVAILABLE", { errorType: error.name, code: error.code || null });
        return rejectCheck(ctx, "PROVIDER_RESULT_UNCERTAIN", true);
    }
}

const livenessFor = deps => deps.liveness || new StandaloneLivenessService();
export async function startWithdrawalIdentityLiveness(session, profile, account, body, deps = {}) {
    checkRequest(body, ["consent"]);
    if (body.consent !== true) throw safeError(400, "WITHDRAWAL_IDENTITY_CONSENT_REQUIRED", "Confirma tu autorización para la prueba de vida.");
    const ctx = await contextFor(session, profile, account, null, deps, true);
    if (ctx.state.ready || ctx.state.status !== "pending" || ctx.state.nextStep !== "liveness") return publicIdentityState(ctx, null, deps);
    const row = await ensureRow(ctx);
    const claim = await ctx.store.updateOne({ ...ctx.scope, status: "pending", livenessSessionId: { $in: [null, ""] } },
        { $set: { status: "processing", processingSince: new Date() } });
    if (claim.matchedCount !== 1) return getWithdrawalIdentityStatus(session, profile, account, null, deps);
    try {
        const client = livenessFor(deps);
        let capture;
        try {
            capture = await client.create({
                clientId: session.clientId,
                body: { websiteUsernameId: session.websiteUsernameId },
                idempotencyKey: referenceKey(ctx, "face_liveness"),
                baseUrl: ""
            });
        } catch (error) {
            if (
                error?.code === "LIVENESS_SESSION_ACTIVE" &&
                error?.data?.status === "prepared" &&
                typeof error?.data?.sessionId === "string" &&
                typeof client.close === "function"
            ) {
                const closed = await client.close(session.clientId, error.data.sessionId, {
                    websiteUsernameId: session.websiteUsernameId
                });
                if (closed?.closed === true) {
                    capture = await client.create({
                        clientId: session.clientId,
                        body: { websiteUsernameId: session.websiteUsernameId },
                        idempotencyKey: referenceKey(ctx, "face_liveness"),
                        baseUrl: ""
                    });
                } else {
                    throw error;
                }
            } else {
                throw error;
            }
        }
        if (!capture.sessionId || capture.websiteUsernameId !== session.websiteUsernameId || !capture.portalUrl)
            throw safeError(503, "WITHDRAWAL_IDENTITY_CAPTURE_UNAVAILABLE", "No se confirmó la sesión.");
        const token = capture.portalUrl.split("#token=")[1];
        if (!/^[a-f0-9]{64}$/.test(token || "")) throw safeError(503, "WITHDRAWAL_IDENTITY_CAPTURE_UNAVAILABLE", "No se confirmó la sesión.");
        await saveProgress(ctx, row, { livenessSessionId: capture.sessionId });
        const opened = await client.start(capture.sessionId, token, { consent: true });
        const hasAws = Boolean(opened?.awsLiveness && opened?.credentials);
        const hasInternal = Boolean(opened?.internalLiveness?.challengeToken && Array.isArray(opened?.internalLiveness?.steps));
        if (!hasAws && !hasInternal) throw safeError(503, "WITHDRAWAL_IDENTITY_CAPTURE_UNAVAILABLE", "No se confirmó la sesión.");
        await saveProgress(ctx, row, { status: "pending" });
        const state = await getWithdrawalIdentityStatus(session, profile, account, null, deps);
        return hasInternal
            ? { ...state, internalLiveness: opened.internalLiveness }
            : { ...state, awsLiveness: opened.awsLiveness, credentials: opened.credentials };
    } catch { return rejectCheck(ctx, "LIVENESS_CAPTURE_UNCERTAIN", true); }
}
async function livenessReference(ctx, row) {
    const model = ctx.deps.livenessModel || StandaloneLivenessSession;
    const capture = await model.findOne({ ...operationScope(ctx.session), sessionId: row.livenessSessionId, status: "verified" }).select("+sealedEvidence").lean();
    if (!capture?.sealedEvidence || !capture.billingRecordedAt || !capture.evidenceCount) throw new Error("Falta evidencia biométrica.");
    const context = JSON.stringify([capture.clientId, capture.websiteUsernameId, capture.sessionId, "capture"]);
    const evidence = JSON.parse(openEvidence(Buffer.from(capture.sealedEvidence, "base64"), context, ctx.key).toString("utf8"));
    const bytes = Buffer.from(evidence.referenceImage || "", "base64");
    const image = { mimeType: bytes[0] === 255 ? "image/jpeg" : "image/png", base64: evidence.referenceImage };
    decodeStandaloneIdentityImage(image);
    return image;
}
export async function completeWithdrawalIdentityLiveness(session, profile, account, body, deps = {}) {
    const hasPayload = Boolean(body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length > 0);
    if (hasPayload) checkRequest(body, ["challengeToken", "frames", "mirrored"]);
    else checkRequest(body, []);
    const ctx = await contextFor(session, profile, account, null, deps, true);
    const row = ctx.row;
    if (ctx.state.ready || ctx.state.status !== "pending" || !row?.livenessSessionId || row.status !== "pending" || row.completed.includes("face_liveness"))
        return publicIdentityState(ctx, null, deps);
    let capture;
    try {
        const client = livenessFor(deps);
        capture = hasPayload && typeof client.submitForClient === "function"
            ? await client.submitForClient(session.clientId, row.livenessSessionId, body)
            : await client.status(session.clientId, row.livenessSessionId);
    } catch (error) {
        if (error?.status === 400) throw error;
        return publicIdentityState(ctx, null, deps);
    } // La consulta de la misma sesión se puede repetir; nunca crea otra captura.
    if (capture.websiteUsernameId !== session.websiteUsernameId) throw safeError(503, "WITHDRAWAL_IDENTITY_CAPTURE_UNAVAILABLE", "No se confirmó la sesión.");
    if (["prepared", "opening", "capturing", "confirming"].includes(capture.status)) return publicIdentityState(ctx, null, deps);
    const claim = await ctx.store.updateOne({ ...ctx.scope, status: "pending", livenessSessionId: row.livenessSessionId,
        completed: { $ne: "face_liveness" } }, { $set: { status: "processing", processingSince: new Date() } });
    if (claim.matchedCount !== 1) return getWithdrawalIdentityStatus(session, profile, account, null, deps);
    try {
        if (capture.status !== "verified") return rejectCheck(ctx, "LIVENESS_REVIEW", capture.status === "reconciliation");
        const image = await livenessReference(ctx, row);
        row.completed.push("face_liveness");
        await saveProgress(ctx, row);
        if (ctx.services.includes("face_comparison")) {
            const sourceImage = openImage(ctx, row.frontEvidence, "frontEvidence");
            const comparison = await operation(ctx, row, "face_comparison", { sourceImage, targetImage: image });
            if (comparison.match !== true) return rejectCheck(ctx, "FACE_COMPARISON_REVIEW");
            row.completed.push("face_comparison");
            await saveProgress(ctx, row);
        }
        return await resumeOrFinish(ctx, row);
    } catch { return rejectCheck(ctx, "LIVENESS_RESULT_UNCERTAIN", true); }
}
