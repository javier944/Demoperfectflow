import { latestFiscalAttempt, isDeferredFiscalFailure } from "./fiscalRfcValidation.service.js";
import { assessAccount, isAccountReadyForWithdrawal } from "./accountEligibility.service.js";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { findPldFiscalEvidence } from "./pldFiscal.service.js";
import { decryptJson, evidenceContext } from "./pldEvidence.service.js";
import { compareNames } from "../utils/nameComparison.js";
import { getDomicileStatus } from "./pldDomicile.service.js";
import { getPldProfileRequirements } from "./pldWithdrawalProfile.service.js";
import { declarationStatus } from "./pldDeclarations.service.js";
import MerchantProductPolicy from "../models/MerchantProductPolicy.js";

const readExplicitPldContract = async (clientId, mongoSession) => {
    const query = MerchantProductPolicy.findOne({ clientId }).sort({ version: -1 });
    const stored = await (mongoSession ? query.session(mongoSession) : query).lean();
    if (!stored) return null;
    const entry = stored.sessions?.pld_expedient;
    return {
        contracted: entry?.contracted === true,
        enabled: entry?.contracted === true && entry?.enabled === true
    };
};

const evaluatePldActivation = async (clientId, mongoSession, { requireEnv = true } = {}) => {
    if (requireEnv && !withdrawalPldEnabled()) return { active: false, settings: {} };
    const settings = await getPldPolicy(clientId, mongoSession);
    if (settings.pldEnabled === false) return { active: false, settings };
    const contract = await readExplicitPldContract(clientId, mongoSession);
    if (contract && !contract.enabled) {
        // Si Reglas de riesgo exige PLD explícitamente (pldEnabled === true), nunca degradar silenciosamente el control de seguridad.
        if (settings.pldEnabled === true) {
            throw Object.assign(
                new Error("La política de riesgo exige PLD pero la sesión pld_expedient no está contratada o habilitada."),
                { status: 403, code: contract.contracted ? "SESSION_DISABLED" : "SESSION_NOT_CONTRACTED" }
            );
        }
        return { active: false, settings };
    }
    return { active: true, settings };
};

/** La política pertenece al comercio, no al entorno ni a los datos enviados por el jugador. */
export const withdrawalPldEnabled = () => process.env.PLD_IDENTITY_ENABLED === "true";

export async function getPldPolicy(clientId, mongoSession) {
    const query = MerchantRiskPolicy.findOne({ clientId }).select("settings.pldEnabled settings.pldWithdrawalNumber settings.pldAccumulatedAmount settings.currency settings.pldPrivacyNoticeVersion");
    const record = await (mongoSession ? query.session(mongoSession) : query).lean();
    return record?.settings || {};
}

export async function getWithdrawalPldStatus(clientId, websiteUsernameId, profile, mongoSession, input) {
    const { active } = await evaluatePldActivation(clientId, mongoSession);
    if (!active) return { required: false, ready: true, pending: [] };
    const owner = { clientId, websiteUsernameId };
    const read = query => (mongoSession ? query.session(mongoSession) : query).lean();
    if (profile === undefined) profile = await read(WithdrawalProfile.findOne(owner));
    const dossier = await read(PldCase.findOne(owner).select("+profile +declarations +domicile +declarationsReview"));
    const pending = [];
    const row = dossier?.identitySessionId && await read(PldIdentitySession.findOne({ ...owner,
        sessionId: dossier.identitySessionId, status: "verified", providerMode: { $ne: "aws_only" } }).select("+identity"));
    const identity = row?.identity && decryptJson(row.identity, evidenceContext(row, "identity"));
    const identityReady = Boolean(identity && row.providerId && profile?.webSiteKycStatus === "verified" &&
        profile.kycReferenceId === row.providerId && Number(identity.expiryYear) >= new Date().getUTCFullYear() &&
        compareNames(identity.legalName, profile.customerName).decision === "match");
    if (!identityReady) pending.push("identity");
    if (identityReady) {
        const domicile = await getDomicileStatus(owner, dossier, row, identity, profile, mongoSession);
        if (!["confirmed_ine", "accepted"].includes(domicile.status)) pending.push(["pending_review", "awaiting_evidence"].includes(domicile.status) ? "domicile_review" : "domicile");
    }
    const fiscal = identityReady && await findPldFiscalEvidence(owner, profile, mongoSession, identity);
    const latestFiscal = !fiscal && identityReady ? await latestFiscalAttempt(owner, profile, mongoSession, undefined, input?.status === "approved" ? input.approvedAt : null) : null;
    const fiscalPending = latestFiscal && latestFiscal.status !== "verified";
    const providerDeferred = isDeferredFiscalFailure(latestFiscal);
    const sameWithdrawal = providerDeferred && input?.sessionId === latestFiscal.sessionId;
    // Sólo se difiere el paso fiscal adicional cuando la cuenta ya está autorizada
    // por evidencia independiente. No sustituye una confirmación bancaria exigida.
    const boundClabe = input?.pendingPldAccount?.clabe || (input?.status === "approved" ? input.selectedAccount?.clabe : null);
    const account = sameWithdrawal && boundClabe && profile?.accounts?.find(item => item.clabe === boundClabe);
    const fiscalDeferred = Boolean(account && isAccountReadyForWithdrawal(await assessAccount(profile, account)));
    if (!fiscal && (input?.identityConfirmation?.rfcCorrectionRequestedAt || fiscalPending) && !fiscalDeferred) pending.push("rfc");
    const profileRequirements = identityReady ? await getPldProfileRequirements({ owner, dossier, row, identity, profile, mongoSession }) : null;
    if (profileRequirements?.merchantContactRequired) pending.push("merchant_contact_required");
    else if (profileRequirements ? !profileRequirements.complete : !dossier?.profile) pending.push("profile");
    const declarationsStatus = await declarationStatus(owner, dossier);
    if (["missing", "review_rejected"].includes(declarationsStatus)) pending.push("declarations");
    else if (declarationsStatus === "review_pending") pending.push("declarations_review");
    return { required: true, ready: pending.length === 0, pending, ...(fiscalPending && { fiscalPending: true }), ...(providerDeferred && { fiscalProviderDeferred: true }), ...(fiscalDeferred && { fiscalDeferred: true }), ...(profileRequirements && { profileRequirements }), declarationsStatus };
}

/** Cuenta operaciones autorizadas, pagadas o devueltas; no cuenta borradores ni reintentos. */
export async function withdrawalPldThreshold(clientId, websiteUsernameId, input = {}, mongoSession) {
    const { active, settings } = await evaluatePldActivation(clientId, mongoSession, { requireEnv: false });
    if (!active || settings.pldEnabled === false) return false;
    const from = settings.pldWithdrawalNumber ?? 1;
    const amount = settings.pldAccumulatedAmount ?? 0;
    if (from === 1) return true;
    const owner = { clientId, websiteUsernameId, status: { $in: ["approved", "paid", "returned"] },
        ...(input.sessionId ? { sessionId: { $ne: input.sessionId } } : {}) };
    const count = WithdrawalTransaction.countDocuments(owner);
    const completed = await (mongoSession ? count.session(mongoSession) : count);
    if (completed + 1 >= from) return true;
    if (amount === 0) return false;
    const currency = settings.currency || "MXN";
    const current = input.withdrawalAmount;
    if (typeof current !== "number" || !Number.isFinite(current) || current <= 0 || (input.currency || "MXN") !== currency) return true;
    const aggregate = WithdrawalTransaction.aggregate([
        { $match: owner },
        { $group: { _id: { unit: "$currency", status: "$status" }, count: { $sum: 1 },
            total: { $sum: "$amountCents" }, missing: { $sum: { $cond: [{ $eq: ["$amountCents", null] }, 1, 0] } } } }
    ]);
    const history = await (mongoSession ? aggregate.session(mongoSession) : aggregate);
    // No sumar monedas diferentes ni interpretar montos desconocidos como cero.
    if (history.some(row => row._id.unit !== currency || row.missing > 0)) return true;
    const total = history.reduce((sum, row) => sum + row.total, 0);
    return total + Math.round(current * 100) >= Math.round(amount * 100);
}

export async function requireWithdrawalPld(clientId, websiteUsernameId, profile, input = {}, mongoSession) {
    if (!withdrawalPldEnabled() || !await withdrawalPldThreshold(clientId, websiteUsernameId, input, mongoSession)) return;
    const state = await getWithdrawalPldStatus(clientId, websiteUsernameId, profile, mongoSession, input);
    if (!state.ready) throw Object.assign(new Error("Antes de retirar, completa tu identificación y expediente PLD."), {
        status: 403, code: "PLD_WITHDRAWAL_REQUIRED", details: state
    });
    return state;
}
