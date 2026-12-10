import { requireWithdrawalPld, withdrawalPldEnabled, getWithdrawalPldStatus, withdrawalPldThreshold } from "../services/withdrawalPld.service.js";
import { requireWithdrawalIdentity, getWithdrawalIdentityStatus, withdrawalIdentityEnabledForClient } from "../services/withdrawalIdentity.service.js";
import { createHash } from "node:crypto";
import { normalizeCapturedRfc, validateCapturedRfc, latestFiscalAttempt, isDeferredFiscalFailure } from "../services/fiscalRfcValidation.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { BANK_TIMEOUT_CODES, bankTimeoutResponse } from "../config/bankValidationDeadline.js";
import { expireBankValidationIfOverdue } from "../services/bankValidationTimeout.service.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
/** Resuelve las acciones del portal de retiro sobre la sesión, la identidad y la cuenta seleccionada. */

import { prepareBankAccountControl, assertBankAccountAvailable } from "../services/bankAccountControl.service.js";
import { riskSessionMessage } from "../services/risk/riskRuleCatalog.js";
import { evaluateBeforeAccountApproval, markWithdrawalAuthorized, prepareRiskLock, acquireRiskLock } from "../services/risk/withdrawalRisk.service.js";
import mongoose from "mongoose";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import AccountVerification from "../models/AccountVerification.js";
import BillingEvent from "../models/BillingEvent.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { countRecentBankAttempts, createBillableClabeValidation } from "../services/bankBilling.service.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { assessAccount, getKycName, getNameReviewCandidate } from "../services/accountEligibility.service.js";
import { reevaluateWithdrawalNames } from "../services/withdrawalNameReevaluation.service.js";
import { generarRfc } from "../services/rfc.service.js";

/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
    */
import { getSession, findAccount, getVerifiedAccounts, getPendingVerifications, getTrackingCode } from "../services/withdrawalPortal.service.js";
/**
 * Obtiene el estado de la sesión y las opciones disponibles para el portal de retiro.
    */
// El expediente puede actualizar la referencia KYC/RFC; la identidad legal y la evidencia bancaria
// elegida deben seguir siendo las mismas. No se expone esta huella al navegador.
const fingerprint = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
const normalizedName = value => String(value || "").normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase();
const identityFingerprint = profile => fingerprint([
    normalizedName(getKycName(profile)), String(profile?.fiscalIdentity?.fechaNacimiento || "")
]);
const confirmationFingerprint = (profile, clabe, verificationId, rfc = profile?.fiscalIdentity?.rfc) => fingerprint([
    identityFingerprint(profile), clabe, verificationId, String(rfc || "").trim().toUpperCase()
]);

export function pendingPldSelectionMatches(session, profile, eligibility, clabe = session.pendingPldAccount?.clabe) {
    const selection = session.pendingPldAccount;
    return Boolean(selection && clabe && selection.clabe === clabe && eligibility?.eligible === true &&
        eligibility.evidence?.verificationId && selection.verificationId === eligibility.evidence.verificationId &&
        getKycName(profile) && selection.identityFingerprint === identityFingerprint(profile));
}

export function hasRfcConfirmation(session, profile, evidence, clabe) {
    if (!evidence?.requiresIdentityConfirmation) return true;
    const confirmation = session.identityConfirmation;
    if (confirmation?.clabe !== clabe || confirmation?.verificationId !== evidence.verificationId || !confirmation.verifiedAt ||
        (confirmation.fingerprint && confirmation.fingerprint !== confirmationFingerprint(profile, clabe, evidence.verificationId))) return false;
    if (confirmation.identityVersion !== undefined && confirmation.identityVersion !== null &&
        Number(confirmation.identityVersion) !== Number(profile?.identityVersion || 0)) return false;
    const confirmedAt = new Date(confirmation.verifiedAt).getTime();
    const now = Date.now();
    if (!Number.isFinite(confirmedAt) || confirmedAt > now) return false;
    const correctedAt = profile?.lastIdentityCorrectedAt ? new Date(profile.lastIdentityCorrectedAt).getTime() : null;
    if (Number.isFinite(correctedAt) && confirmedAt < correctedAt) return false;
    if (now - confirmedAt < 5 * 60 * 1000) return true;
    // La comprobacion era vigente al comenzar el PLD de esta misma cuenta; no reinicia el reloj ni lo extiende
    // a otra identidad/RFC o fuera de la vigencia original del portal.
    const selection = session.pendingPldAccount;
    const requestedAt = new Date(selection?.requestedAt || 0).getTime();
    return Boolean(session.expiresAt > new Date(now) &&
        pendingPldSelectionMatches(session, profile, { eligible: true, evidence }, clabe) &&
        selection.confirmationFingerprint === confirmationFingerprint(profile, clabe, evidence.verificationId) &&
        requestedAt >= confirmedAt && requestedAt <= now && requestedAt - confirmedAt < 5 * 60 * 1000);
}

/** Exige completar lectura/identificación antes de confirmar o validar un RFC que podría cambiar al corregir identidad. */
async function identityCheckPendingBeforeRfc(session, profile, account) {
    if (withdrawalPldEnabled() && await withdrawalPldThreshold(session.clientId, session.websiteUsernameId, session)) {
        const pld = await getWithdrawalPldStatus(session.clientId, session.websiteUsernameId, profile, null, session);
        if (pld?.required && pld.pending?.includes("identity")) return true;
    }
    const idState = await getWithdrawalIdentityStatus(session, profile, account);
    if (idState?.required && !idState.ready) return true;
    return false;
}

function pldPortalResponse(req, profile, clabe, state) {
    return {
        scenario: "pld_required", code: "PLD_WITHDRAWAL_REQUIRED",
        success: state.ready === true, canWithdraw: false, data: state, clabe,
        customerName: getKycName(profile),
        message: state.ready ? "Tu expediente está completo. Confirma esta cuenta para continuar." :
            "Antes de retirar, completa tu identificación y expediente PLD.",
        requestId: req.requestId, source: "perfect-flow"
    };
}

function identityCheckPortalResponse(req, profile, clabe, state) {
    return {
        scenario: "identity_check_required", code: "WITHDRAWAL_IDENTITY_REQUIRED",
        success: state.ready === true, canWithdraw: false, data: state, identityCheck: state, clabe: state.nameReviewOnly ? null : clabe,
        customerName: getKycName(profile),
        message: state.nameReviewOnly ? ["review", "unavailable"].includes(state.status) ? state.message :
            state.officialChecksIncluded ? "Comprobaremos tus documentos y los padrones oficiales para resolver la diferencia. Esto no autoriza el retiro." :
                state.trustedOcrAutoReplaceIncluded ? "Comprobaremos tu identificación para validar la diferencia y continuar con el retiro." :
                    "Aporta evidencia para que el comercio revise la diferencia. Esto no autoriza el retiro." : state.ready ? "Comprobaciones completadas. Confirma la cuenta para continuar." :
            state.status === "review" ? "La comprobación de identidad requiere revisión por el comercio." :
            "Completa la comprobación de identidad para este retiro.",
        requestId: req.requestId, source: "perfect-flow"
    };
}

const nameReviewFingerprint = (profile, candidate) => fingerprint([
    profile.clientId, profile.websiteUsernameId, profile.kycReferenceId, identityFingerprint(profile),
    normalizedName(profile.customerName), String(profile.fiscalIdentity?.rfc || ""), String(candidate.evidence.verificationId),
    candidate.account.clabe, normalizedName(candidate.account.beneficiaryName), String(candidate.account.taxId || "")
]);
const reviewSelection = (profile, candidate, previous) => ({
    verificationId: String(candidate.evidence.verificationId), clabe: candidate.account.clabe,
    profileFingerprint: nameReviewFingerprint(profile, candidate),
    requestedAt: previous?.profileFingerprint === nameReviewFingerprint(profile, candidate) ? previous.requestedAt : new Date()
});
const reviewOnlyDeps = { nameReviewOnly: true };
export async function getPendingNameReviewContext(session, profile) {
    const selection = session.pendingNameReview;
    if (!selection || session.status !== "pending") return null;
    const candidate = await getNameReviewCandidate(profile, selection.verificationId);
    if (!candidate || candidate.account.clabe !== selection.clabe ||
        nameReviewFingerprint(profile, candidate) !== selection.profileFingerprint) return null;
    return { account: candidate.account, deps: reviewOnlyDeps };
}
async function availableNameReview(session, profile, verificationId) {
    if (!profile || !await withdrawalIdentityEnabledForClient(session.clientId)) return null;
    const candidate = await getNameReviewCandidate(profile, String(verificationId));
    if (!candidate) return null;
    const selection = reviewSelection(profile, candidate, session.pendingNameReview);
    const proposed = { ...(session.toObject ? session.toObject() : session), pendingNameReview: selection };
    const state = await getWithdrawalIdentityStatus(proposed, profile, candidate.account, null, reviewOnlyDeps);
    if (state.status === "unavailable" || state.required !== true) return null;
    return { selection, state, account: candidate.account };
}
/** Sólo abre comprobaciones para revisión: no selecciona una cuenta autorizada ni crea movimiento. */
export const startPortalNameReview = async (req, res) => {
    try {
        const body = req.body;
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 ||
            typeof body.verificationId !== "string" || !/^[a-f0-9]{24}$/i.test(body.verificationId)) {
            return res.status(400).json({ success: false, code: "INVALID_NAME_REVIEW_REQUEST",
                message: "Selecciona la cuenta que requiere revisión.", requestId: req.requestId, source: "perfect-flow" });
        }
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session || session.status !== "pending" || (process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID &&
            session.clientId !== process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID)) throw Object.assign(new Error("La sesión no permite esta comprobación."), { status: 409, code: "NAME_REVIEW_UNAVAILABLE" });
        const profile = await WithdrawalProfile.findOne({ clientId: session.clientId, websiteUsernameId: session.websiteUsernameId });
        const review = await availableNameReview(session, profile, body.verificationId);
        if (!review) throw Object.assign(new Error("La cuenta requiere revisión del comercio. No se iniciaron comprobaciones adicionales."), { status: 409, code: "NAME_REVIEW_UNAVAILABLE" });
        const selected = await WithdrawalSession.updateOne({ _id: session._id, status: "pending", portalClosedAt: null,
            expiresAt: { $gt: new Date() } },
            { $set: { pendingNameReview: review.selection }, $unset: { pendingPldAccount: 1 } });
        if (selected.matchedCount !== 1) throw Object.assign(new Error("La sesión cambió. Consulta tu retiro."), { status: 409, code: "NAME_REVIEW_UNAVAILABLE" });
        const response = identityCheckPortalResponse(req, profile, review.account.clabe, review.state);
        if (res.locals) res.locals.processResult = { success: true, code: response.code };
        return res.status(200).json(response);
    } catch (error) {
        const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status < 600;
        return res.status(controlled ? error.status : 503).json({ success: false, code: controlled ? error.code : "NAME_REVIEW_UNAVAILABLE",
            message: controlled ? error.message : "No fue posible confirmar la revisión de esta cuenta.", requestId: req.requestId, source: "perfect-flow" });
    }
};

/** Presentar únicamente la evaluación actual y el motivo que realmente impide retirar. */
const portalReviewReason = item => {
    if (item.bankDataMatchesClabe === false) return "BANK_ACCOUNT_DATA_CONFLICT";
    if (item.status === "rejected" && ["backoffice", "manual"].includes(item.decisionSource)) return "ACCOUNT_REJECTED_BY_REVIEW";
    if (item.matchRfc === false && item.matchRfcReason && item.matchRfcReason !== "BANK_NAME_MISMATCH") {
        return item.matchRfcReason;
    }
    return item.nameMatchReason || item.errorCode || "REVIEW_REQUIRED";
};

/** No presentar rechazos históricos como si correspondieran a la cuenta vigente. */
async function latestPortalReviews(session) {
    const owner = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
        source: { $ne: DEMO_VALIDATION_SOURCE } };
    const candidates = await AccountVerification.find({ ...owner, status: { $in: ["review", "rejected"] } })
        .sort({ createdAt: -1, _id: -1 }).limit(32);
    const unique = [...new Map(candidates.map(item => [item.clabe, item])).keys()].slice(0, 8);
    const latest = await Promise.all(unique.map(async clabe => {
        const [current] = await AccountVerification.find({ ...owner, clabe }).sort({ createdAt: -1, _id: -1 }).limit(1);
        return current;
    }));
    return latest.filter(item => item && ["review", "rejected"].includes(item.status));
}
/**
 * Determina en un solo lugar el siguiente paso obligatorio entre PLD e identidad independiente
 * para evitar dependencia circular tanto en GET /state (tras recarga) como en POST /select-account.
 */
async function resolvePendingPldAndIdentityStep(session, profile, account, { mongoSession = null, enforce = false } = {}) {
    let pldState = null;
    let pendingPld = null;
    let pendingPldError = null;
    try {
        pldState = await requireWithdrawalPld(session.clientId, session.websiteUsernameId, profile, session, mongoSession);
    } catch (pldErr) {
        if (pldErr.code !== "PLD_WITHDRAWAL_REQUIRED") throw pldErr;
        if (pldErr.details?.pending?.includes("identity")) {
            return { kind: "pld", details: pldErr.details, error: pldErr };
        }
        pendingPld = pldErr.details;
        pendingPldError = pldErr;
    }

    if (enforce) {
        try {
            await requireWithdrawalIdentity(session, profile, account, mongoSession);
        } catch (idErr) {
            if (idErr.code !== "WITHDRAWAL_IDENTITY_REQUIRED") throw idErr;
            return { kind: "identity", details: idErr.details, error: idErr };
        }
    } else {
        const additional = await getWithdrawalIdentityStatus(session, profile, account);
        if (additional?.required && additional?.ready !== true) {
            return { kind: "identity", details: additional, error: null };
        }
    }

    if (pendingPld) {
        return { kind: "pld", details: pendingPld, error: pendingPldError };
    }
    return { kind: "ready", pldState: pldState || { required: false, ready: true, pending: [] } };
}

export const getPortalState = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session) {
            const response = {
                scenario: "expired",
                message: "La sesión no existe o ya expiró.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        // Mensaje público mínimo: nunca publicar monto, score, reglas ni datos de otros usuarios.
        if (["review", "rejected", "completed", "failed", "canceled", "returned"].includes(session.status)) {
            const movement = session.withdrawalTransactionId ? await WithdrawalTransaction.findById(session.withdrawalTransactionId).select("risk.customerMessage").lean() : null;
            const response = {
                scenario: "customer_service",
                status: session.status,
                canWithdraw: false,
                message: session.status === "review" ? movement?.risk?.customerMessage || riskSessionMessage("review") : session.status === "rejected" ? movement?.risk?.customerMessage || riskSessionMessage("reject") : "Esta solicitud ya finalizó.",
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        });
        if (session.status === "approved") {
            try {
                await requireWithdrawalPld(session.clientId, session.websiteUsernameId, profile, session);
                await requireWithdrawalIdentity(session, profile, findAccount(profile, session.selectedAccount?.clabe));
            }
            catch (error) {
                if (!["PLD_WITHDRAWAL_REQUIRED", "WITHDRAWAL_IDENTITY_REQUIRED"].includes(error.code)) throw error;
                const response = { success: false, scenario: "customer_service", code: error.code, message: error.message,
                    canWithdraw: false, requestId: req.requestId, source: "perfect-flow" };
                if (res.locals) res.locals.processResult = response;
                return res.status(403).json(response);
            }
        }
        if (session.status === "pending" && profile && getKycName(profile)) {
            await reevaluateWithdrawalNames({
                clientId: session.clientId,
                websiteUsernameId: session.websiteUsernameId,
                profile
            });
        }
        if (session.status === "approved") {
            const approvedAccount = findAccount(profile, session.selectedAccount?.clabe);
            if (!(await assessAccount(profile, approvedAccount)).eligible) {
                const response = {
                    scenario: "customer_service",
                    message: "La cuenta requiere una nueva comprobación antes de continuar el retiro.",
                    success: false,
                    code: "REQUEST_ERROR",
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(409).json(response);
            }
            const response = {
                scenario: "approved",
                account: {
                    name: session.selectedAccount.beneficiaryName,
                    beneficiaryName: session.selectedAccount.beneficiaryName,
                    customerName: session.selectedAccount.customerName || getKycName(profile),
                    bankName: session.selectedAccount.bankName,
                    clabe: session.selectedAccount.clabe,
                    rfc: session.selectedAccount.rfc || profile?.fiscalIdentity?.rfc || null,
                    rfcSource: session.selectedAccount.rfcSource || profile?.fiscalIdentity?.rfcSource || null,
                    taxId: session.selectedAccount.taxId || null,
                    matchRfc: session.selectedAccount.matchRfc ?? null,
                    identityConfirmationMethod: session.selectedAccount.identityConfirmationMethod || null
                },
                message: "La cuenta fue autorizada. Puedes cerrar esta ventana.",
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (profile && profile.requiresCustomerService === true) {
            const response = {
                scenario: "customer_service",
                message: "La validación requiere revisión por Atención al Cliente.",
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (session.status === "pending" && session.pendingNameReview) {
            const review = await getPendingNameReviewContext(session, profile);
            if (review) {
                const state = await getWithdrawalIdentityStatus(session, profile, review.account, null, review.deps);
                if (state.status !== "unavailable") {
                    const response = identityCheckPortalResponse(req, profile, review.account.clabe, state);
                    if (res.locals) res.locals.processResult = { success: true, code: response.code };
                    return res.status(200).json(response);
                }
            }
            await WithdrawalSession.updateOne({ _id: session._id, status: "pending", "pendingNameReview.verificationId": session.pendingNameReview.verificationId },
                { $unset: { pendingNameReview: 1 } });
        }
        if (session.status === "pending" && session.pendingPldAccount) {
            const clabe = session.pendingPldAccount.clabe;
            const account = findAccount(profile, clabe);
            const eligibility = await assessAccount(profile, account);
            if (profile?.withdrawalBlocked !== true && pendingPldSelectionMatches(session, profile, eligibility, clabe)) {
                const nextStep = await resolvePendingPldAndIdentityStep(session, profile, account, { enforce: false });
                const response = nextStep.kind === "identity"
                    ? identityCheckPortalResponse(req, profile, clabe, nextStep.details)
                    : nextStep.kind === "pld"
                        ? pldPortalResponse(req, profile, clabe, nextStep.details)
                        : pldPortalResponse(req, profile, clabe, nextStep.pldState);
                if (res.locals) res.locals.processResult = response;
                return res.status(200).json(response);
            }
            await WithdrawalSession.updateOne({ _id: session._id, status: "pending",
                "pendingPldAccount.clabe": clabe, "pendingPldAccount.requestedAt": session.pendingPldAccount.requestedAt },
                { $unset: { pendingPldAccount: 1 } });
        }
        const accounts = await getVerifiedAccounts(profile);
        const pendingVerifications = await getPendingVerifications(session);
        if (accounts.length > 0) {
            const message = accounts.length > 1 ? "Selecciona la cuenta donde quieres recibir el retiro." : "Confirma la cuenta donde quieres recibir el retiro.";
            const response = {
                scenario: "select_account",
                message,
                accounts,
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (pendingVerifications.length > 0) {
            const response = {
                scenario: "verification_pending",
                message: "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
                pendingVerifications,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const timedOut = await AccountVerification.findOne({
            clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
            withdrawalSessionId: session.sessionId, status: "error", errorCode: { $in: BANK_TIMEOUT_CODES }
        }).sort({ createdAt: -1 });
        if (timedOut) {
            const response = {
                scenario: "request_clabe", status: "error", ...bankTimeoutResponse(timedOut.errorCode),
                message: timedOut.errorMessage, attempts: await countRecentBankAttempts(session), maximumAttempts: 5,
                success: true, code: "OK", requestId: req.requestId, source: "perfect-flow"
            };
            res.locals.processResult = response;
            return res.status(200).json(response);
        }
        const reviews = await latestPortalReviews(session);
        if (reviews.length > 0) {
            const response = {
                scenario: "identity_review",
                message: reviews.some(item => item.status === "review")
                    ? "Tu cuenta requiere una revisión de identidad. No necesitas repetir una comprobación bancaria por la misma diferencia."
                    : "Las cuentas conocidas no están autorizadas para retiro. Puedes verificar otra CLABE.",
                canWithdraw: false,
                reviews: await Promise.all(reviews.map(async item => {
                    const review = item.status === "review" ? await availableNameReview(session, profile, item._id) : null;
                    const reason = portalReviewReason(item);
                    return {
                        clabeLast4: item.clabe.slice(-4), status: item.status, reason,
                        ...(review ? { reviewVerificationId: review.selection.verificationId, canCollectIdentityEvidence: true } : {})
                    };
                })),
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const response = {
            scenario: "request_clabe",
            message: "Ingresa una CLABE para verificarla.",
            attempts: await countRecentBankAttempts(session),
            maximumAttempts: 5,
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (["SESSION_NOT_FOUND", "SESSION_EXPIRED", "SESSION_CLOSED"].includes(error.code)) {
            const sessionErrorResponse = {
                success: false,
                scenario: "expired",
                code: error.code,
                message: error.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = sessionErrorResponse;
            return res.status(error.status).json(sessionErrorResponse);
        }
        console.error("GET PORTAL STATE ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            scenario: "server_error",
            message: "No fue posible cargar la verificación del retiro.",
            success: false,
            code: "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

/**
 * Procesa la CLABE enviada en la sesión sin omitir las validaciones del servidor.
    */

/**
 * Procesa la CLABE enviada en la sesión sin omitir las validaciones del servidor.
    */
export const verifyPortalClabe = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        const clabe = String(req.body?.clabe || "").trim();
        if (!session) {
            const response = {
                scenario: "expired",
                message: "La sesión no existe o ya expiró.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        // Una sesión completada no puede iniciar otro consumo bancario.
        if (session.status !== "pending") {
            const response = {
                code: "SESSION_ALREADY_COMPLETED",
                message: "La sesión ya terminó. Inicia una nueva para otra operación.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        if (!/^\d{18}$/.test(clabe)) {
            const response = {
                scenario: "request_clabe",
                message: "La CLABE debe contener exactamente 18 números.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const profile = await ensureWithdrawalProfile(session.clientId, session.websiteUsernameId, session.customerName);
        const account = findAccount(profile, clabe);
        if (!getKycName(profile)) {
            const response = {
                scenario: "customer_service",
                code: "KYC_EVIDENCE_REQUIRED",
                message: "Se requiere KYC aprobado antes de verificar la CLABE.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(403).json(response);
        }
        if (account && (await assessAccount(profile, account)).eligible) {
            const response = {
                scenario: "select_account",
                message: "La CLABE ya se encuentra verificada.",
                accounts: await getVerifiedAccounts(profile),
                pendingVerifications: await getPendingVerifications(session),
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        if (profile.requiresCustomerService === true) {
            const response = {
                scenario: "customer_service",
                message: "La validación requiere revisión por Atención al Cliente.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        // Una cuenta comprobada pero no elegible requiere revisión, no otro consumo bancario.
        const knownVerification = await AccountVerification.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            clabe,
            source: { $ne: DEMO_VALIDATION_SOURCE }
        }).sort({
            createdAt: -1,
            _id: -1
        });
        if (account?.withdrawalBlocked === true || profile.withdrawalBlocked === true || knownVerification?.status === "verified") {
            const response = {
                scenario: "customer_service",
                code: "ACCOUNT_NOT_ELIGIBLE",
                message: "La cuenta requiere resolver su elegibilidad. No se envió otra consulta bancaria.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        const pendingVerification = await expireBankValidationIfOverdue(await AccountVerification.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            clabe,
            status: "pending"
        }));
        if (pendingVerification?.status === "pending") {
            const response = {
                scenario: "verification_pending",
                message: "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
                pendingVerifications: await getPendingVerifications(session),
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(202).json(response);
        }
        const verificationStartedAt = new Date();
        const created = await createBillableClabeValidation(clabe, {
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            source: "withdrawal",
            operationReference: session.sessionId,
            requestId: req.requestId,
            expectedBeneficiaryName: profile.customerName
        });
        const trackingCode = getTrackingCode(created);
        if (!trackingCode) {
            throw new Error("El servicio de validación no devolvió un identificador de seguimiento.");
        }
        const now = getDateTimeParts();
        await AccountVerification.create({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            withdrawalSessionId: session.sessionId,
            transactionId: null,
            source: "withdrawal",
            clabe,
            expectedBeneficiaryName: profile.customerName,
            reportedBeneficiaryName: null,
            trackingCode,
            bankProvider: created.data.provider,
            fallbackUsed: created.data.fallbackUsed === true,
            providerBillingAttemptId: created.billingAttemptId || null,
            status: "pending",
            createdAt: verificationStartedAt,
            createdDate: now.date,
            createdTime: now.time
        });
        const response = {
            scenario: "verification_pending",
            message: "La verificación bancaria está en proceso. Esta pantalla se actualizará automáticamente.",
            pendingVerifications: await getPendingVerifications(session),
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(202).json(response);
    } catch (error) {
        if (["SESSION_NOT_FOUND", "SESSION_EXPIRED", "SESSION_CLOSED"].includes(error.code)) {
            const sessionErrorResponse = {
                success: false,
                scenario: "expired",
                code: error.code,
                message: error.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = sessionErrorResponse;
            return res.status(error.status).json(sessionErrorResponse);
        }
        console.error("VERIFY PORTAL CLABE ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const providerError = String(error.code || "").startsWith("STP_");
        const knownBankError = typeof error.code === "string" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        const bankStatus = knownBankError ? error.status : providerError ? 502 : 500;
        const bankCode = knownBankError || providerError ? error.code : "BANK_OPERATION_FAILED";
        const bankMessage = knownBankError || providerError ? error.message : "No fue posible guardar o consultar la operación bancaria.";
        const response = {
            scenario: error.reconciliationRequired ? "verification_pending" : "server_error",
            providerAttemptId: error.attemptId || null,
            trackingCode: error.trackingCode || null,
            providerHttpStatus: error.providerHttpStatus || null,
            reconciliationRequired: error.reconciliationRequired === true,
            success: false,
            code: bankCode,
            message: bankMessage,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(bankStatus).json(response);
    }
};

/** Valida el RFC capturado cuando el cliente no reconoce el cálculo. No autoriza ni paga el retiro. */
export const validateWithdrawalRfc = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session || session.status !== "pending") {
            const response = {
                success: false,
                code: "SESSION_NOT_AVAILABLE",
                message: "Sesión no disponible.",
                scenario: "expired",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }

        const owner = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId };
        const clabe = typeof req.body?.clabe === "string" ? req.body.clabe.trim() : "";
        const profile = await WithdrawalProfile.findOne(owner);
        const account = findAccount(profile, clabe);
        const eligibility = await assessAccount(profile, account);
        if (!profile?.kycReferenceId || !eligibility.eligible || !eligibility.evidence?.requiresIdentityConfirmation) {
            const response = {
                success: false,
                code: "RFC_VALIDATION_NOT_APPLICABLE",
                message: "La cuenta no requiere una corrección fiscal en este momento.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        if (await identityCheckPendingBeforeRfc(session, profile, account)) {
            const response = {
                success: false,
                code: "IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC",
                message: "Completa primero la verificación de tu identificación oficial antes de validar tu RFC.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        const expectedIdentityVersion = Number(profile.identityVersion || 0);
        const expectedIdentityFp = identityFingerprint(profile);
        const expectedPriorRfc = profile.fiscalIdentity?.rfc || null;

        const previous = req.body?.rfc === undefined ? await latestFiscalAttempt(owner, profile) : null;
        if (req.body?.rfc === undefined && (!isDeferredFiscalFailure(previous) || previous.sessionId === session.sessionId)) {
            const response = {
                success: false,
                code: "RFC_CORRECTION_REQUIRED",
                message: "Captura tu RFC personal para continuar.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }

        const rfc = normalizeCapturedRfc(req.body?.rfc === undefined ? previous.rfc : req.body.rfc);
        const requested = await WithdrawalSession.updateOne(
            { _id: session._id, status: "pending", portalClosedAt: null, expiresAt: { $gt: new Date() } },
            { $set: { "identityConfirmation.rfcCorrectionRequestedAt": new Date() } }
        );
        if (requested.matchedCount !== 1) {
            const response = {
                success: false,
                code: "SESSION_NOT_AVAILABLE",
                message: "La sesión ya no está disponible.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }

        const evidence = await validateCapturedRfc({
            session,
            profile,
            verificationId: eligibility.evidence.verificationId,
            rfc,
            requestId: req.requestId
        });
        if (evidence.status !== "verified") {
            const response = {
                success: false,
                code: "RFC_VALIDATION_REVIEW",
                message: "No pudimos confirmar que el RFC corresponda a tu identidad. Revisa la captura o contacta a Atención al Cliente.",
                scenario: "identity_required",
                satVerified: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }

        const now = getDateTimeParts();
        await prepareRiskLock(session.clientId, session.websiteUsernameId);
        await inTransaction(async mongoSession => {
            await acquireRiskLock(session.clientId, session.websiteUsernameId, mongoSession);
            const freshProfile = await WithdrawalProfile.findOne(owner).session(mongoSession).lean();
            if (!freshProfile ||
                freshProfile.webSiteKycStatus !== "verified" ||
                freshProfile.kycReferenceId !== profile.kycReferenceId ||
                Number(freshProfile.identityVersion || 0) !== expectedIdentityVersion ||
                identityFingerprint(freshProfile) !== expectedIdentityFp ||
                freshProfile.fiscalIdentity?.rfcSource !== "calculated" ||
                freshProfile.fiscalIdentity?.suppliedRfc != null ||
                freshProfile.fiscalIdentity?.rfc !== expectedPriorRfc) {
                throw Object.assign(new Error("La identidad cambió durante la consulta fiscal; actualiza la sesión."), {
                    status: 409,
                    code: "RFC_IDENTITY_CHANGED"
                });
            }
            const updatedSession = await WithdrawalSession.updateOne(
                { _id: session._id, status: "pending", portalClosedAt: null, expiresAt: { $gt: new Date() } },
                {
                    $set: {
                        "identityConfirmation.clabe": clabe,
                        "identityConfirmation.verificationId": eligibility.evidence.verificationId,
                        "identityConfirmation.verifiedAt": new Date(),
                        "identityConfirmation.identityVersion": expectedIdentityVersion,
                        "identityConfirmation.fingerprint": confirmationFingerprint(
                            freshProfile,
                            clabe,
                            eligibility.evidence.verificationId,
                            rfc
                        )
                    }
                },
                { session: mongoSession }
            );
            if (updatedSession.matchedCount !== 1) {
                throw Object.assign(new Error("La sesión ya no está disponible."), {
                    status: 409,
                    code: "SESSION_NOT_AVAILABLE"
                });
            }

            const versionFilter = expectedIdentityVersion === 0
                ? { $or: [{ identityVersion: 0 }, { identityVersion: null }, { identityVersion: { $exists: false } }] }
                : { identityVersion: expectedIdentityVersion };
            const updatedProfile = await WithdrawalProfile.updateOne(
                {
                    _id: profile._id,
                    webSiteKycStatus: "verified",
                    kycReferenceId: profile.kycReferenceId,
                    "fiscalIdentity.rfcSource": "calculated",
                    "fiscalIdentity.suppliedRfc": null,
                    "fiscalIdentity.rfc": expectedPriorRfc,
                    ...versionFilter
                },
                {
                    $set: {
                        "fiscalIdentity.rfc": rfc,
                        "fiscalIdentity.suppliedRfc": rfc,
                        "fiscalIdentity.rfcSource": "sat_provider",
                        "fiscalIdentity.status": "confirmed",
                        "fiscalIdentity.confirmationSource": "verificamex_sat",
                        "fiscalIdentity.confirmationReferenceId": session.sessionId,
                        "fiscalIdentity.confirmedDate": now.date,
                        "fiscalIdentity.confirmedTime": now.time,
                        "fiscalIdentity.satValidationId": String(evidence._id),
                        "fiscalIdentity.satKycReferenceId": profile.kycReferenceId,
                        "fiscalIdentity.satVerifiedAt": new Date()
                    }
                },
                { session: mongoSession }
            );
            if (updatedProfile.matchedCount !== 1) {
                throw Object.assign(new Error("La identidad cambió; actualiza la sesión."), {
                    status: 409,
                    code: "RFC_IDENTITY_CHANGED"
                });
            }
        });

        const response = {
            success: true,
            code: "RFC_SAT_VERIFIED",
            message: "RFC validado ante el SAT y cotejado con tu identidad. Confirma la cuenta para continuar.",
            scenario: "identity_confirmed",
            satVerified: true,
            matchRfc: null,
            rfcSource: "sat_provider",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (Number.isInteger(error.status) && typeof error.code === "string") {
            const response = {
                success: false,
                code: error.code,
                message: error.message,
                scenario: "identity_required",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status).json(response);
        }
        console.error("RFC_VALIDATION_ERROR", { requestId: req.requestId, type: error.name });
        const response = {
            success: false,
            code: "RFC_VALIDATION_ERROR",
            message: "No fue posible validar el RFC.",
            scenario: "identity_required",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

// Confirmación declarativa del RFC calculado, únicamente cuando no existe
// RFC externo del KYC ni del procesador. NO es verificación del SAT.

/**
 * Registra la confirmación de identidad dentro de la sesión de retiro.
 */
export const confirmWithdrawalIdentity = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session || session.status !== "pending") {
            const response = {
                scenario: "expired",
                code: "SESSION_NOT_AVAILABLE",
                message: "Sesión no disponible.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        if (session.identityConfirmation?.rfcCorrectionRequestedAt) {
            return res.status(422).json({ success: false, code: "RFC_CORRECTION_REQUIRED", scenario: "identity_required",
                message: "Captura y valida tu RFC ante el SAT para continuar.", requestId: req.requestId, source: "perfect-flow" });
        }
        const clabe = String(req.body?.clabe || "").trim();
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        });
        const previousFiscal = await latestFiscalAttempt({ clientId: session.clientId, websiteUsernameId: session.websiteUsernameId }, profile);
        if (isDeferredFiscalFailure(previousFiscal))
            return res.status(422).json({ success: false, code: "RFC_CORRECTION_REQUIRED", scenario: "identity_required",
                message: "La corrección de RFC sigue pendiente. No confirmes un RFC que rechazaste.", requestId: req.requestId, source: "perfect-flow" });
        const account = findAccount(profile, clabe);
        const eligibility = await assessAccount(profile, account);
        if (!eligibility.eligible || !eligibility.evidence?.requiresIdentityConfirmation) {
            const response = {
                code: "RFC_CONFIRMATION_NOT_APPLICABLE",
                message: "Esta cuenta no requiere confirmar un RFC calculado.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        if (await identityCheckPendingBeforeRfc(session, profile, account)) {
            const response = {
                code: "IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC",
                message: "Completa primero la verificación de tu identificación oficial antes de confirmar tu RFC.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        const calculatedRfc = generarRfc(profile.fiscalIdentity).rfc.toUpperCase();
        const supplied = String(req.body?.rfc ?? "").trim().toUpperCase();
        const explicitlyAccepted = req.body?.confirmed === true;
        if (!explicitlyAccepted || supplied !== calculatedRfc) {
            const response = {
                scenario: "identity_required",
                code: "RFC_NOT_CONFIRMED",
                message: "Debes confirmar expresamente si el RFC mostrado te pertenece.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }

        // La confirmación no reemplaza el KYC ni la evidencia bancaria.
        // Registrar origen y fecha sin marcar matchRfc=true, exigiendo coincidencia de versión e identidad.
        const now = getDateTimeParts();
        const expectedIdentityVersion = Number(profile.identityVersion || 0);
        const expectedIdentityFp = identityFingerprint(profile);
        await prepareRiskLock(session.clientId, session.websiteUsernameId);
        let identityChanged = false;
        let sessionUnavailable = false;
        await inTransaction(async mongoSession => {
            await acquireRiskLock(session.clientId, session.websiteUsernameId, mongoSession);
            const freshProfile = await WithdrawalProfile.findById(profile._id).session(mongoSession).lean();
            if (!freshProfile ||
                freshProfile.webSiteKycStatus !== "verified" ||
                freshProfile.kycReferenceId !== profile.kycReferenceId ||
                Number(freshProfile.identityVersion || 0) !== expectedIdentityVersion ||
                identityFingerprint(freshProfile) !== expectedIdentityFp ||
                freshProfile.fiscalIdentity?.rfcSource !== "calculated" ||
                freshProfile.fiscalIdentity?.suppliedRfc != null ||
                freshProfile.fiscalIdentity?.rfc !== calculatedRfc) {
                identityChanged = true;
                return;
            }
            const versionFilter = expectedIdentityVersion === 0
                ? { $or: [{ identityVersion: 0 }, { identityVersion: null }, { identityVersion: { $exists: false } }] }
                : { identityVersion: expectedIdentityVersion };
            const updatedProfile = await WithdrawalProfile.updateOne({
                _id: profile._id,
                webSiteKycStatus: "verified",
                kycReferenceId: profile.kycReferenceId,
                "fiscalIdentity.rfcSource": "calculated",
                "fiscalIdentity.suppliedRfc": null,
                "fiscalIdentity.rfc": calculatedRfc,
                ...versionFilter
            }, {
                $set: {
                    "fiscalIdentity.status": "confirmed",
                    "fiscalIdentity.confirmationSource": "customer_self_attestation",
                    "fiscalIdentity.confirmationReferenceId": session.sessionId,
                    "fiscalIdentity.confirmedDate": now.date,
                    "fiscalIdentity.confirmedTime": now.time
                }
            }, { session: mongoSession });
            if (updatedProfile.modifiedCount !== 1 && updatedProfile.matchedCount !== 1) {
                identityChanged = true;
                return;
            }
            const updatedSession = await WithdrawalSession.updateOne({
                _id: session._id,
                status: "pending",
                portalClosedAt: null,
                expiresAt: { $gt: new Date() }
            }, {
                $set: {
                    "identityConfirmation.clabe": clabe,
                    "identityConfirmation.verificationId": eligibility.evidence.verificationId,
                    "identityConfirmation.verifiedAt": new Date(),
                    "identityConfirmation.identityVersion": expectedIdentityVersion,
                    "identityConfirmation.fingerprint": confirmationFingerprint(freshProfile, clabe, eligibility.evidence.verificationId, calculatedRfc)
                }
            }, { session: mongoSession });
            if (updatedSession.matchedCount !== 1) {
                sessionUnavailable = true;
            }
        });
        if (identityChanged) {
            const response = {
                code: "RFC_IDENTITY_CHANGED",
                message: "La identidad fiscal cambió; actualiza la sesión antes de confirmar.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        if (sessionUnavailable) {
            const response = {
                code: "SESSION_NOT_AVAILABLE",
                message: "La sesión ya no está disponible.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        const response = {
            scenario: "identity_confirmed",
            code: "RFC_CUSTOMER_CONFIRMED",
            rfcSource: "customer_confirmed_unverified",
            satVerified: false,
            matchRfc: null,
            message: "RFC confirmado por el cliente, sin evidencia fiscal externa. Puedes continuar con la cuenta bancaria verificada.",
            success: true,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (["SESSION_NOT_FOUND", "SESSION_EXPIRED", "SESSION_CLOSED"].includes(error.code)) {
            const sessionErrorResponse = {
                success: false,
                scenario: "expired",
                code: error.code,
                message: error.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = sessionErrorResponse;
            return res.status(error.status).json(sessionErrorResponse);
        }
        console.error("CONFIRM_WITHDRAWAL_RFC_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: "RFC_CONFIRMATION_ERROR",
            message: "No se pudo guardar la confirmación del RFC.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

/**
 * Reevalúa la cuenta seleccionada antes de aprobarla para la sesión de retiro.
    */

/**
 * Reevalúa la cuenta seleccionada antes de aprobarla para la sesión de retiro.
    */
export const selectPortalAccount = async (req, res) => {
    try {
        const session = await getSession(String(req.params.sessionId || "").trim());
        const clabe = String(req.body?.clabe || "").trim();
        if (!session) {
            const response = {
                scenario: "expired",
                message: "La sesión no existe o ya expiró.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        req.monitorClientId = session.clientId;
        req.monitorCustomerId = session.websiteUsernameId;
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        });
        if (profile?.requiresCustomerService === true || profile?.withdrawalBlocked === true) {
            const response = {
                scenario: "customer_service",
                code: "CUSTOMER_SERVICE_REQUIRED",
                message: "Atención al Cliente debe resolver el bloqueo antes de retirar.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(423).json(response);
        }
        const account = findAccount(profile, clabe);
        const eligibility = await assessAccount(profile, account);
        if (!eligibility.eligible) {
            const response = {
                scenario: "select_account",
                code: eligibility.code,
                message: "La cuenta seleccionada no cumple las validaciones de identidad y titularidad.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        if (session.status === "pending" && session.pendingNameReview) {
            await WithdrawalSession.updateOne({ _id: session._id, status: "pending" }, { $unset: { pendingNameReview: 1 } });
        }

        // La facturación y la aprobación forman una sola transacción.
        // El índice único de BillingEvent impide cobrar dos veces la misma CLABE
        // para una empresa y un jugador, incluso ante peticiones simultáneas.
        const now = getDateTimeParts();
        // La gestión se registra una vez por clientId + websiteUsernameId + CLABE, no por sesión ni depósito.
        // La evidencia certificada del procesador no crea un cargo bancario adicional.
        const billingKey = `withdrawal:${session.websiteUsernameId}:${clabe}`;
        const selectedAccount = {
            beneficiaryName: account.beneficiaryName,
            customerName: getKycName(profile),
            bankName: account.bankName,
            clabe: account.clabe,
            rfc: profile.fiscalIdentity?.rfc || null,
            rfcSource: eligibility.evidence?.rfcSource || profile.fiscalIdentity?.rfcSource || null,
            taxId: account.taxId || null,
            accountVerificationId: eligibility.evidence?.verificationId || null,
            matchAlgorithmVersion: eligibility.evidence?.matchAlgorithmVersion || null,
            matchRfc: eligibility.evidence?.matchRfc ?? null,
            identityConfirmationMethod: profile.fiscalIdentity?.confirmationSource === "verificamex_sat" ? "verificamex_sat" : profile.fiscalIdentity?.confirmationSource === "customer_self_attestation" && eligibility.evidence?.matchRfc == null ? "customer_rfc_self_attestation" : null
        };
        let billedForFirstUse = false;
        await prepareBankAccountControl(session.clientId, clabe);
        const serializedIdentity = withdrawalPldEnabled() || Boolean(session.intentKey || session.withdrawalTransactionId) ||
            await withdrawalIdentityEnabledForClient(session.clientId);
        if (serializedIdentity) await prepareRiskLock(session.clientId, session.websiteUsernameId);
        let riskHeld = false;
        let pendingPldResponse = null;
        let pendingRfcResponse = null;
        let changedPldSelection = false;
        const mongoSession = await mongoose.startSession();
        try {
            await mongoSession.withTransaction(async () => {
                pendingPldResponse = null;
                pendingRfcResponse = null;
                changedPldSelection = false;
                if (serializedIdentity) await acquireRiskLock(session.clientId, session.websiteUsernameId, mongoSession);
                // Una sesión aprobada no debe generar cargos adicionales.
                const currentSession = await WithdrawalSession.findById(session._id).session(mongoSession);
                if (!currentSession || currentSession.portalClosedAt || currentSession.portalKey && currentSession.portalKey !== req.params.sessionId || currentSession.expiresAt <= new Date()) {
                    const error = new Error("La sesión expiró o ya no existe.");
                    error.httpStatus = 409;
                    throw error;
                }
                if (currentSession.status === "approved") {
                    if (currentSession.selectedAccount?.clabe !== clabe) {
                        const error = new Error("La sesión ya fue aprobada con otra cuenta.");
                        error.httpStatus = 409;
                        throw error;
                    }
                    const approvedProfile = await WithdrawalProfile.findOne({
                        clientId: currentSession.clientId, websiteUsernameId: currentSession.websiteUsernameId
                    }).session(mongoSession);
                    await requireWithdrawalPld(currentSession.clientId, currentSession.websiteUsernameId, approvedProfile, currentSession, mongoSession);
                    await requireWithdrawalIdentity(currentSession, approvedProfile, findAccount(approvedProfile, clabe), mongoSession);
                    if (approvedProfile?.withdrawalBlocked === true || !(await assessAccount(approvedProfile, findAccount(approvedProfile, clabe))).eligible)
                        throw Object.assign(new Error("La cuenta requiere una nueva comprobación antes de continuar."), { httpStatus: 422 });
                    return;
                }
                if (currentSession.status !== "pending") {
                    const error = new Error("La sesión ya no permite seleccionar esta cuenta.");
                    error.httpStatus = 409;
                    throw error;
                }

                // Revalidar justo antes de crear el evento de gestión.
                const freshProfile = await WithdrawalProfile.findOne({
                    clientId: session.clientId,
                    websiteUsernameId: session.websiteUsernameId
                }).session(mongoSession);
                const freshAccount = findAccount(freshProfile, clabe);
                const freshEligibility = await assessAccount(freshProfile, freshAccount);
                if (freshProfile?.withdrawalBlocked === true || !freshEligibility.eligible) {
                    const error = new Error("La titularidad ya no está autorizada: " + freshEligibility.code);
                    error.httpStatus = 422;
                    throw error;
                }
                if (currentSession.pendingPldAccount?.clabe === clabe &&
                    currentSession.pendingPldAccount.requiresRevalidation !== true &&
                    !pendingPldSelectionMatches(currentSession, freshProfile, freshEligibility, clabe)) {
                    await WithdrawalSession.updateOne({ _id: currentSession._id, status: "pending" },
                        { $unset: { pendingPldAccount: 1 } }, { session: mongoSession });
                    changedPldSelection = true;
                    return;
                }
                // Orden obligatorio compartido con GET /state (sin dependencia circular):
                // 1) Si PLD tiene identidad pendiente, ejecutar identidad PLD primero.
                // 2) Si PLD ya tiene identidad verificada pero falta RFC/expediente, ejecutar primero cualquier control de identidad independiente pendiente.
                // 3) Después completar RFC/expediente y confirmación fiscal vigente.
                try {
                    const nextStep = await resolvePendingPldAndIdentityStep(currentSession, freshProfile, freshAccount, { mongoSession, enforce: true });
                    if (nextStep.error) throw nextStep.error;
                } catch (error) {
                    if (!["PLD_WITHDRAWAL_REQUIRED", "WITHDRAWAL_IDENTITY_REQUIRED"].includes(error.code)) throw error;
                    const previous = currentSession.pendingPldAccount;
                    const sameSelection = pendingPldSelectionMatches(currentSession, freshProfile, freshEligibility, clabe);
                    const revalidatingSameAccount = previous?.clabe === clabe && previous?.requiresRevalidation === true;
                    const savedConfirmation = confirmationFingerprint(freshProfile, clabe, freshEligibility.evidence.verificationId);
                    const keepTimestamp = sameSelection && previous.confirmationFingerprint === savedConfirmation;
                    const selection = {
                        clabe, verificationId: freshEligibility.evidence.verificationId,
                        identityFingerprint: identityFingerprint(freshProfile),
                        confirmationFingerprint: savedConfirmation,
                        requestedAt: keepTimestamp ? previous.requestedAt : new Date(),
                        requiresRevalidation: false,
                        identityVersion: Number(freshProfile.identityVersion || 0),
                        ...((sameSelection || revalidatingSameAccount) && previous?.identitySessionId ? { identitySessionId: previous.identitySessionId } : {})
                    };
                    const updated = await WithdrawalSession.updateOne({
                        _id: currentSession._id, status: "pending", portalClosedAt: null, expiresAt: { $gt: new Date() }
                    }, { $set: { pendingPldAccount: selection }, $unset: { pendingNameReview: 1 } }, { session: mongoSession });
                    if (updated.matchedCount !== 1) throw Object.assign(new Error("La sesión ya no está disponible."), { httpStatus: 409 });
                    pendingPldResponse = error.code === "WITHDRAWAL_IDENTITY_REQUIRED"
                        ? identityCheckPortalResponse(req, freshProfile, clabe, error.details)
                        : pldPortalResponse(req, freshProfile, clabe, error.details);
                    return;
                }
                // Una vez cubiertos OCR/identidad/PLD, exigir confirmación del RFC calculado vigente o nuevo.
                if (freshEligibility.evidence?.requiresIdentityConfirmation &&
                    !hasRfcConfirmation(currentSession, freshProfile, freshEligibility.evidence, clabe)) {
                    const previous = await latestFiscalAttempt(
                        { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId },
                        freshProfile,
                        mongoSession
                    );
                    const pendingFiscal = isDeferredFiscalFailure(previous);
                    const deferredThisSession = pendingFiscal && previous.sessionId === session.sessionId;
                    pendingRfcResponse = {
                        scenario: "identity_required",
                        code: deferredThisSession ? "RFC_PROVIDER_DEFERRED" : "KYC_IDENTITY_CONFIRMATION_REQUIRED",
                        ...(pendingFiscal && !deferredThisSession && { deferredRfc: true }),
                        clabeLast4: clabe.slice(-4),
                        rfc: freshProfile.fiscalIdentity?.rfc || null,
                        rfcSource: "calculated",
                        message: deferredThisSession
                            ? "La consulta SAT quedó pendiente para tu próximo retiro. La cuenta aún requiere confirmación fiscal."
                            : freshProfile.lastIdentityCorrectionId
                                ? "Actualizamos tus datos con tu identificación. Confirma si el nuevo RFC calculado te pertenece."
                                : "Ni el procesador de pagos ni KYC aportaron un RFC. Confirma si el RFC calculado te pertenece.",
                        success: false,
                        requestId: req.requestId,
                        source: "perfect-flow"
                    };
                    return;
                }
                // Revisar de nuevo con la cuenta elegida; si se retiene, confirmar la evaluación sin cobrar gestión.
                await assertBankAccountAvailable(currentSession.clientId, clabe, mongoSession);
                const riskAllows = await evaluateBeforeAccountApproval(currentSession, clabe, mongoSession);
                if (!riskAllows) {
                    riskHeld = true;
                    return;
                }
                riskHeld = false;
                const billing = await BillingEvent.findOneAndUpdate({
                    clientId: session.clientId,
                    billingKey
                }, {
                    $setOnInsert: {
                        clientId: session.clientId,
                        websiteUsernameId: session.websiteUsernameId,
                        clabe,
                        billingKey,
                        eventType: "withdrawal_management",
                        paymentProcessor: freshAccount.paymentProcessor || null,
                        referenceType: "WithdrawalSession",
                        referenceId: String(session._id),
                        withdrawalSessionId: session._id,
                        quantity: 1,
                        status: "billable",
                        date: now.date,
                        time: now.time,
                        createdDate: now.date,
                        createdTime: now.time
                    }
                }, {
                    upsert: true,
                    new: false,
                    includeResultMetadata: true,
                    session: mongoSession
                });
                billedForFirstUse = !billing.lastErrorObject?.updatedExisting;
                const approvedSession = await WithdrawalSession.findOneAndUpdate({
                    _id: session._id,
                    status: "pending",
                    expiresAt: {
                        $gt: new Date()
                    }
                }, {
                    $set: {
                        status: "approved",
                        selectedAccount: {
                            ...selectedAccount,
                            beneficiaryName: freshAccount.beneficiaryName,
                            customerName: getKycName(freshProfile),
                            rfc: freshProfile.fiscalIdentity?.rfc || null,
                            rfcSource: freshEligibility.evidence?.rfcSource || freshProfile.fiscalIdentity?.rfcSource || null,
                            taxId: freshAccount.taxId || null,
                            accountVerificationId: freshEligibility.evidence?.verificationId || null,
                            matchAlgorithmVersion: freshEligibility.evidence?.matchAlgorithmVersion || null,
                            matchRfc: freshEligibility.evidence?.matchRfc ?? null,
                            identityConfirmationMethod: freshProfile.fiscalIdentity?.confirmationSource === "verificamex_sat" ? "verificamex_sat" : freshProfile.fiscalIdentity?.confirmationSource === "customer_self_attestation" && freshEligibility.evidence?.matchRfc == null ? "customer_rfc_self_attestation" : null
                        },
                        withdrawalIdentityPldSessionId: currentSession.pendingPldAccount?.identitySessionId || currentSession.withdrawalIdentityPldSessionId || null,
                        approvedAt: new Date()
                    },
                    $unset: { pendingPldAccount: 1, pendingNameReview: 1 }
                }, {
                    new: true,
                    session: mongoSession
                });
                if (!approvedSession) {
                    const error = new Error("La sesión ya no permite seleccionar esta cuenta.");
                    error.httpStatus = 409;
                    throw error;
                }
                await markWithdrawalAuthorized(currentSession, clabe, mongoSession);
            });
        } catch (error) {
            if (error.httpStatus || error.status) {
                const response = {
                    code: error.code || "WITHDRAWAL_SELECTION_FAILED",
                    scenario: "select_account",
                    message: error.message,
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(error.httpStatus || error.status).json(response);
            }
            throw error;
        } finally {
            await mongoSession.endSession();
        }
        if (changedPldSelection) {
            const response = { success: false, scenario: "select_account", code: "PLD_ACCOUNT_CHANGED",
                message: "La evidencia de identidad o de la cuenta cambió. Selecciona nuevamente la cuenta.", canWithdraw: false,
                requestId: req.requestId, source: "perfect-flow" };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        if (pendingPldResponse) {
            if (res.locals) res.locals.processResult = pendingPldResponse;
            return res.status(403).json(pendingPldResponse);
        }
        if (pendingRfcResponse) {
            if (res.locals) res.locals.processResult = pendingRfcResponse;
            return res.status(428).json(pendingRfcResponse);
        }
        if (riskHeld) {
            const held = await WithdrawalSession.findById(session._id).lean();
            const rejected = held?.status === "rejected";
            const movement = await WithdrawalTransaction.findById(held.withdrawalTransactionId).select("risk.customerMessage").lean();
            const response = {
                scenario: "customer_service",
                status: rejected ? "rejected" : "review",
                code: rejected ? "WITHDRAWAL_RISK_REJECTED" : "WITHDRAWAL_RISK_REVIEW",
                canWithdraw: false,
                message: movement?.risk?.customerMessage || riskSessionMessage(rejected ? "reject" : "review"),
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        const approved = await WithdrawalSession.findById(session._id);
        const response = {
            scenario: "approved",
            status: "approved",
            matchRfc: approved?.selectedAccount?.matchRfc ?? null,
            billable: billedForFirstUse,
            account: approved?.selectedAccount ? {
                beneficiaryName: approved.selectedAccount.beneficiaryName,
                name: approved.selectedAccount.beneficiaryName,
                customerName: approved.selectedAccount.customerName,
                bankName: approved.selectedAccount.bankName,
                clabe: approved.selectedAccount.clabe,
                rfc: approved.selectedAccount.rfc || null,
                rfcSource: approved.selectedAccount.rfcSource || null,
                taxId: approved.selectedAccount.taxId || null,
                matchRfc: approved.selectedAccount.matchRfc ?? null,
                identityConfirmationMethod: approved.selectedAccount.identityConfirmationMethod || null
            } : null,
            message: "Cuenta autorizada. Puedes regresar al sitio para continuar con el retiro.",
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (["SESSION_NOT_FOUND", "SESSION_EXPIRED", "SESSION_CLOSED"].includes(error.code)) {
            const sessionErrorResponse = {
                success: false,
                scenario: "expired",
                code: error.code,
                message: error.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = sessionErrorResponse;
            return res.status(error.status).json(sessionErrorResponse);
        }
        console.error("SELECT PORTAL ACCOUNT ERROR:", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            scenario: "server_error",
            message: "No fue posible autorizar la cuenta.",
            success: false,
            code: "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

// API para que el comercio inicie una validación manual sin abrir el popup.
// Comparación, persistencia y facturación quedan en un solo servicio.

/**
 * Procesa la solicitud de verificación manual con el contrato actual del endpoint.
    */

// API para que el comercio inicie una validación manual sin abrir el popup.
// Comparación, persistencia y facturación quedan en un solo servicio.

/**
 * Procesa la solicitud de verificación manual con el contrato actual del endpoint.
    */
/** El envío manual debe usar una sesión para conservar KYC, titularidad y el límite de intentos. */
export const manualVerificationAccountButton = async (req, res, next) => {
    try {
        const response = {
            success: false,
            code: "VERIFICATION_SESSION_REQUIRED",
            message: "Abre una sesión de verificación bancaria para continuar con esta cuenta.",
            nextAction: "create_verification_session",
            path: "/api/v1/accounts/verification-session",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(409).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
