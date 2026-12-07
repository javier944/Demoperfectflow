import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { getSession, findAccount } from "../services/withdrawalPortal.service.js";
import { assessAccount, getKycName } from "../services/accountEligibility.service.js";
import { pendingPldSelectionMatches, getPendingNameReviewContext } from "./withdrawalPortal.controller.js";
import { requireWithdrawalPld } from "../services/withdrawalPld.service.js";
import {
    getWithdrawalIdentityStatus, submitWithdrawalIdentityDocument,
    startWithdrawalIdentityLiveness, completeWithdrawalIdentityLiveness
} from "../services/withdrawalIdentity.service.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";

const fail = (req, res, error) => {
    const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
    const result = { success: false, code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
        message: controlled ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.") : "No fue posible confirmar la comprobación de identidad.",
        data: null, requestId: req.requestId, source: "perfect-flow" };
    res.locals.processResult = { success: false, code: result.code };
    return res.status(controlled ? error.status : 503).json(result);
};
const stageError = (code, message) => Object.assign(new Error(message), { status: 409, code });

/** La cuenta, identidad y comercio se toman únicamente de la sesión vigente. */
export const authorizeWithdrawalIdentityPortal = async (req, res, next) => {
    try {
        if (Object.keys(req.query || {}).length) {
            throw Object.assign(new Error("No envíes datos de contexto. Se obtienen de la sesión vigente."), { status: 400, code: "WITHDRAWAL_IDENTITY_CONTEXT_MANAGED" });
        }
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (!session || process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && session.clientId !== process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID ||
            session.status !== "pending" || (!session.pendingNameReview && (!session.pendingPldAccount?.clabe || !session.pendingPldAccount.verificationId))) {
            throw stageError("WITHDRAWAL_IDENTITY_STAGE_REQUIRED", "Confirma la cuenta de retiro antes de continuar.");
        }
        const profile = await WithdrawalProfile.findOne({ clientId: session.clientId, websiteUsernameId: session.websiteUsernameId }).select("+curpEncrypted +curpDigest");
        if (!getKycName(profile) || profile.requiresCustomerService || profile.withdrawalBlocked) {
            throw stageError("WITHDRAWAL_IDENTITY_PROFILE_CHANGED", "La identidad requiere una nueva comprobación.");
        }
        if (session.pendingNameReview) {
            const review = await getPendingNameReviewContext(session, profile);
            if (!review) throw stageError("WITHDRAWAL_IDENTITY_ACCOUNT_CHANGED", "La cuenta o la evidencia cambió. Consulta nuevamente tu retiro.");
            req.perfectFlowClientId = session.clientId;
            req.perfectFlowCustomer = { websiteUsernameId: session.websiteUsernameId };
            req.withdrawalIdentityContext = { session, profile, account: review.account, deps: review.deps };
            return next();
        }
        const account = findAccount(profile, session.pendingPldAccount.clabe);
        const eligibility = await assessAccount(profile, account);
        if (!pendingPldSelectionMatches(session, profile, eligibility, session.pendingPldAccount.clabe)) {
            throw stageError("WITHDRAWAL_IDENTITY_ACCOUNT_CHANGED", "Selecciona nuevamente la cuenta de retiro.");
        }
        // Si PLD tiene identidad pendiente, exigir identidad PLD primero; si sólo faltan pasos fiscales/expediente,
        // permitir completar el control de identidad independiente antes de la validación fiscal PLD (sin bloqueo circular).
        try {
            await requireWithdrawalPld(session.clientId, session.websiteUsernameId, profile, session);
        } catch (pldErr) {
            if (pldErr.code !== "PLD_WITHDRAWAL_REQUIRED" || pldErr.details?.pending?.includes("identity")) {
                throw pldErr;
            }
        }
        req.perfectFlowClientId = session.clientId;
        req.perfectFlowCustomer = { websiteUsernameId: session.websiteUsernameId };
        req.withdrawalIdentityContext = { session, profile, account };
        return next();
    } catch (error) { return fail(req, res, error); }
};

const send = async (req, res, action) => {
    try {
        const { session, profile, account, deps = {} } = req.withdrawalIdentityContext;
        // El middleware ya autorizó sesión, titular y cuenta. Sólo este portal incluye la proyección mínima de lectura.
        const state = await action(session, profile, account, { ...deps, includeDocumentReadings: true });
        // Nunca incluir OCR crudo, imágenes, referencias internas ni tokens de servicio.
        res.locals.processResult = { success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: { status: state.status } };
        return res.status(200).json({ success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: state, requestId: req.requestId, source: "perfect-flow" });
    } catch (error) { return fail(req, res, error); }
};

export const getWithdrawalIdentityPortalState = (req, res) =>
    send(req, res, (session, profile, account, deps) => getWithdrawalIdentityStatus(session, profile, account, null, deps));
export const postWithdrawalIdentityDocument = (req, res) =>
    send(req, res, (session, profile, account, deps) => submitWithdrawalIdentityDocument(session, profile, account, req.body, deps));
export const postWithdrawalIdentityLivenessStart = (req, res) =>
    send(req, res, (session, profile, account, deps) => startWithdrawalIdentityLiveness(session, profile, account, req.body, deps));
export const postWithdrawalIdentityLivenessResult = (req, res) =>
    send(req, res, (session, profile, account, deps) => completeWithdrawalIdentityLiveness(session, profile, account, req.body, deps));