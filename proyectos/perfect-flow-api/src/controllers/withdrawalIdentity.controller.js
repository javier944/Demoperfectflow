import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { getSession, findAccount } from "../services/withdrawalPortal.service.js";
import { assessAccount, getKycName } from "../services/accountEligibility.service.js";
import { pendingPldSelectionMatches, getPendingNameReviewContext } from "./withdrawalPortal.controller.js";
import { requireWithdrawalPld } from "../services/withdrawalPld.service.js";
import {
    getWithdrawalIdentityStatus,
    submitWithdrawalIdentityDocument,
    startWithdrawalIdentityLiveness,
    completeWithdrawalIdentityLiveness
} from "../services/withdrawalIdentity.service.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";
import { publicBaseUrl } from "../utils/publicUrl.js";

/** La cuenta, identidad y comercio se toman únicamente de la sesión vigente. */
export const authorizeWithdrawalIdentityPortal = async (req, res, next) => {
    try {
        if (Object.keys(req.query || {}).length) {
            const response = {
                success: false,
                code: "WITHDRAWAL_IDENTITY_CONTEXT_MANAGED",
                message: "No envíes datos de contexto. Se obtienen de la sesión vigente.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = { success: false, code: response.code };
            return res.status(400).json(response);
        }
        const session = await getSession(String(req.params.sessionId || "").trim());
        if (
            !session ||
            (process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && session.clientId !== process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID) ||
            session.status !== "pending" ||
            (!session.pendingNameReview && (!session.pendingPldAccount?.clabe || !session.pendingPldAccount.verificationId))
        ) {
            const response = {
                success: false,
                code: "WITHDRAWAL_IDENTITY_STAGE_REQUIRED",
                message: "Confirma la cuenta de retiro antes de continuar.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = { success: false, code: response.code };
            return res.status(409).json(response);
        }
        const profile = await WithdrawalProfile.findOne({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId
        }).select("+curpEncrypted +curpDigest");
        if (!getKycName(profile) || profile.requiresCustomerService || profile.withdrawalBlocked) {
            const response = {
                success: false,
                code: "WITHDRAWAL_IDENTITY_PROFILE_CHANGED",
                message: "La identidad requiere una nueva comprobación.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = { success: false, code: response.code };
            return res.status(409).json(response);
        }
        if (session.pendingNameReview) {
            const review = await getPendingNameReviewContext(session, profile);
            if (!review) {
                const response = {
                    success: false,
                    code: "WITHDRAWAL_IDENTITY_ACCOUNT_CHANGED",
                    message: "La cuenta o la evidencia cambió. Consulta nuevamente tu retiro.",
                    data: null,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) res.locals.processResult = { success: false, code: response.code };
                return res.status(409).json(response);
            }
            req.perfectFlowClientId = session.clientId;
            req.perfectFlowCustomer = { websiteUsernameId: session.websiteUsernameId };
            req.withdrawalIdentityContext = { session, profile, account: review.account, deps: review.deps };
            return next();
        }
        const account = findAccount(profile, session.pendingPldAccount.clabe);
        const eligibility = await assessAccount(profile, account);
        if (!pendingPldSelectionMatches(session, profile, eligibility, session.pendingPldAccount.clabe)) {
            const response = {
                success: false,
                code: "WITHDRAWAL_IDENTITY_ACCOUNT_CHANGED",
                message: "Selecciona nuevamente la cuenta de retiro.",
                data: null,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = { success: false, code: response.code };
            return res.status(409).json(response);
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
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.")
                : "No fue posible confirmar la comprobación de identidad.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: false, code: response.code };
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Consulta el estado de la comprobación de identidad dentro del portal de retiro. */
export const getWithdrawalIdentityPortalState = async (req, res) => {
    try {
        const { session, profile, account, deps = {} } = req.withdrawalIdentityContext;
        const state = await getWithdrawalIdentityStatus(session, profile, account, null, {
            ...deps,
            includeDocumentReadings: true
        });
        let mobileOrigin = null;
        try {
            mobileOrigin = publicBaseUrl(req);
        } catch {
            mobileOrigin = null;
        }
        const data = mobileOrigin ? { ...state, mobileOrigin } : state;
        if (res.locals) res.locals.processResult = { success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: { status: state.status } };
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_IDENTITY_STATUS",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.")
                : "No fue posible confirmar la comprobación de identidad.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: false, code: response.code };
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Recibe y procesa la captura del documento de identidad dentro del portal de retiro. */
export const postWithdrawalIdentityDocument = async (req, res) => {
    try {
        const { session, profile, account, deps = {} } = req.withdrawalIdentityContext;
        const state = await submitWithdrawalIdentityDocument(session, profile, account, req.body, {
            ...deps,
            includeDocumentReadings: true
        });
        if (res.locals) res.locals.processResult = { success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: { status: state.status } };
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_IDENTITY_STATUS",
            data: state,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.")
                : "No fue posible confirmar la comprobación de identidad.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: false, code: response.code };
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Inicia la prueba de vida biométrica asociada al portal de retiro. */
export const postWithdrawalIdentityLivenessStart = async (req, res) => {
    try {
        const { session, profile, account, deps = {} } = req.withdrawalIdentityContext;
        const state = await startWithdrawalIdentityLiveness(session, profile, account, req.body, {
            ...deps,
            includeDocumentReadings: true
        });
        if (res.locals) res.locals.processResult = { success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: { status: state.status } };
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_IDENTITY_STATUS",
            data: state,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.")
                : "No fue posible confirmar la comprobación de identidad.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: false, code: response.code };
        return res.status(controlled ? error.status : 503).json(response);
    }
};

/** Confirma el resultado de la prueba de vida dentro del portal de retiro. */
export const postWithdrawalIdentityLivenessResult = async (req, res) => {
    try {
        const { session, profile, account, deps = {} } = req.withdrawalIdentityContext;
        const state = await completeWithdrawalIdentityLiveness(session, profile, account, req.body, {
            ...deps,
            includeDocumentReadings: true
        });
        if (res.locals) res.locals.processResult = { success: true, code: "WITHDRAWAL_IDENTITY_STATUS", data: { status: state.status } };
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_IDENTITY_STATUS",
            data: state,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "WITHDRAWAL_IDENTITY_UNAVAILABLE",
            message: controlled
                ? publicIdentityMessage(error, "No fue posible confirmar la comprobación de identidad.")
                : "No fue posible confirmar la comprobación de identidad.",
            data: null,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = { success: false, code: response.code };
        return res.status(controlled ? error.status : 503).json(response);
    }
};
