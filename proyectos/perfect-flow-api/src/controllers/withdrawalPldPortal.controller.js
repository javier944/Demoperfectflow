import { latestFiscalAttempt, isDeferredFiscalFailure } from "../services/fiscalRfcValidation.service.js";
import { createHash } from "node:crypto";
import WithdrawalSession from "../models/WithdrawalSession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldAudit from "../models/PldAudit.js";
import { getSession, findAccount } from "../services/withdrawalPortal.service.js";
import { assessAccount, getKycName } from "../services/accountEligibility.service.js";
import { pendingPldSelectionMatches } from "./withdrawalPortal.controller.js";
import {
    getWithdrawalPldStatus,
    getPldPolicy,
    withdrawalPldEnabled,
    withdrawalPldThreshold
} from "../services/withdrawalPld.service.js";
import {
    caseSummary,
    pldError,
    presentIdentitySession,
    refreshIdentity,
    startIdentity,
    openDeferredAwsIdentity,
    completeAwsIdentity,
    uuid
} from "../services/pldIdentity.service.js";
import { readIdentityProviderPolicy } from "../services/identityProviderPolicy.service.js";
import {
    getPldConsent,
    savePldDeclarations,
    validatePldRfc,
    presentPldPortalCase
} from "./pld.controller.js";
import { declarationConsent } from "../services/pldDeclarations.service.js";
import { registeredPldRfc } from "../services/pldFiscal.service.js";
import { getCurrentDomicile, saveWithdrawalDomicile } from "../services/pldDomicile.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";

const SCOPE_FIELDS = [
    "clientId",
    "websiteUsernameId",
    "webSiteId",
    "customerName",
    "portalKey",
    "withdrawalSessionId"
];

function hasSuppliedContext(req) {
    return [req.body, req.query].some(
        input => input && SCOPE_FIELDS.some(field => Object.hasOwn(input, field))
    );
}

function presentPortalIdentity(row, captureRequired = true, withdrawalSessionId) {
    // Sólo una captura OPEN todavía necesaria puede mostrar su enlace firmado.
    const data = presentIdentitySession(
        row.status === "open" && captureRequired ? row : { ...row, verificationUrl: undefined },
        { withdrawalSessionId, captureRequired }
    );
    if (["aws_only", "aws_verificamex_hybrid"].includes(data.providerMode)) {
        // El jugador recibe el resultado de negocio, no el umbral ni la puntuación biométrica.
        delete data.awsConfidence;
        delete data.result;
        delete data.faceMatch;
        data.providerSteps = data.providerSteps.map(({ step, provider, status, at }) => ({ step, provider, status, at }));
    }
    return data;
}

async function findBoundAttempt(req, identitySessionId) {
    const { session } = req.withdrawalPldPortal;
    if (!uuid(identitySessionId) || session.pendingPldAccount.identitySessionId !== identitySessionId) {
        throw pldError(404, "PLD_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    const row = await PldIdentitySession.findOne({
        clientId: req.perfectFlowClientId,
        websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId,
        sessionId: identitySessionId
    }).select("+verificationUrl").lean();
    if (!row || (row.providerMode !== "verificamex_v3" && row.awsWithdrawalSessionId && row.awsWithdrawalSessionId !== session.sessionId)) {
        throw pldError(404, "PLD_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    return row;
}

/** El portal sólo puede operar el expediente del titular y la cuenta seleccionada en su sesión vigente. */
export const authorizeWithdrawalPldPortal = async (req, res, next) => {
    try {
        if (hasSuppliedContext(req)) {
            const payload = {
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = { success: false, code: payload.code, message: payload.message };
            }
            return res.status(400).json(payload);
        }

        const session = await getSession(String(req.params.sessionId || "").trim());
        const pending = session?.pendingPldAccount;
        if (!session || session.status !== "pending" || !pending?.clabe || !pending.verificationId) {
            const payload = {
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Selecciona y confirma tu cuenta en la sesión de retiro antes de completar el expediente.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = { success: false, code: payload.code, message: payload.message };
            }
            return res.status(409).json(payload);
        }

        const { clientId, websiteUsernameId } = session;
        const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId });
        const customerName = getKycName(profile);
        if (!customerName || profile.requiresCustomerService === true || profile.withdrawalBlocked === true) {
            const payload = {
                success: false,
                code: "PLD_PORTAL_IDENTITY_CHANGED",
                data: null,
                message: "La identidad o la cuenta requieren una nueva comprobación.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = { success: false, code: payload.code, message: payload.message, sessionId: session.sessionId };
            }
            return res.status(409).json(payload);
        }

        const eligibility = await assessAccount(profile, findAccount(profile, pending.clabe));
        const selectionMatches = pendingPldSelectionMatches(session, profile, eligibility, pending.clabe);
        const needsRevalidation = pending.requiresRevalidation === true || !selectionMatches;
        const isBoundIdentityPoll = req.method === "GET" && Boolean(req.params?.identitySessionId) && pending.identitySessionId === req.params.identitySessionId;
        if (needsRevalidation && !isBoundIdentityPoll) {
            const payload = {
                success: false,
                code: pending.requiresRevalidation === true ? "PLD_PORTAL_REVALIDATION_REQUIRED" : "PLD_PORTAL_ACCOUNT_CHANGED",
                data: {
                    clabe: pending.clabe,
                    requiresAccountRevalidation: true
                },
                message: pending.requiresRevalidation === true
                    ? "Tu identidad se actualizó correctamente. Revalidando la cuenta y controles vigentes antes de continuar..."
                    : "Selecciona nuevamente la cuenta antes de continuar.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = { success: false, code: payload.code, message: payload.message, sessionId: session.sessionId };
            }
            return res.status(409).json(payload);
        }

        // La verificación de identidad PLD ocurre antes de confirmar un RFC calculado que podría recalcularse tras lectura INE.
        const required = withdrawalPldEnabled() && await withdrawalPldThreshold(clientId, websiteUsernameId, session);
        req.withdrawalPldPortal = {
            session,
            profile,
            eligibility,
            requiresAccountRevalidation: needsRevalidation,
            state: required
                ? await getWithdrawalPldStatus(clientId, websiteUsernameId, profile, undefined, session)
                : { required: false, ready: true, pending: [] }
        };
        req.perfectFlowClientId = clientId;
        req.perfectFlowCustomer = { websiteUsernameId, customerName };
        req.customerProfile = profile;
        return next();
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Entrega el consentimiento biométrico cuando la sesión de retiro requiere verificar identidad. */
export const getWithdrawalPldConsent = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const { state } = req.withdrawalPldPortal;
        if (!state.required || !state.pending.includes("identity")) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_NOT_REQUIRED",
                data: null,
                message: "La sesión ya no requiere otra verificación de identidad.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        return await getPldConsent(req, res);
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Crea o reutiliza la sesión de identidad V3 vinculada a la sesión de retiro vigente. */
export const createWithdrawalPldIdentity = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const { session, state } = req.withdrawalPldPortal;
        if (!state.required || !state.pending.includes("identity")) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_NOT_REQUIRED",
                data: null,
                message: "La sesión ya no requiere otra verificación de identidad.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const { websiteUsernameId, customerName } = req.perfectFlowCustomer;
        const idempotencyKey = req.get("Idempotency-Key");
        if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
            return res.status(400).json({
                success: false,
                code: "IDEMPOTENCY_KEY_REQUIRED",
                data: null,
                message: "Indica Idempotency-Key de 8 a 128 caracteres.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        // La llave es de esta sesión de retiro; una identidad en curso del mismo titular
        // puede reutilizarse por la regla de unicidad del servicio y queda vinculada explícitamente.
        const scopedKey = createHash("sha256")
            .update(JSON.stringify([session.sessionId, idempotencyKey]))
            .digest("hex");
        const { biometricConsent, consentVersion } = req.body || {};
        const { row, reused } = await startIdentity({
            clientId: req.perfectFlowClientId,
            websiteUsernameId,
            customerName,
            idempotencyKey: scopedKey,
            withdrawalSessionId: session.sessionId,
            body: {
                biometricConsent,
                consentVersion,
                // El servidor determina que la identidad no está vigente; el navegador no decide revalidaciones.
                reverify: true
            },
            requestId: req.requestId
        });

        // Si se cerró, venció o cambió la selección mientras se consultaba el proveedor,
        // conservamos la auditoría de la captura pero no exponemos el enlace por esta sesión.
        const pending = session.pendingPldAccount;
        const filter = {
            _id: session._id,
            status: "pending",
            portalClosedAt: null,
            expiresAt: { $gt: new Date() },
            "pendingPldAccount.clabe": pending.clabe,
            "pendingPldAccount.verificationId": pending.verificationId,
            "pendingPldAccount.identityFingerprint": pending.identityFingerprint,
            "pendingPldAccount.identitySessionId": pending.identitySessionId || null
        };

        await inTransaction(async mongoSession => {
            const linked = await WithdrawalSession.updateOne(
                filter,
                { $set: { "pendingPldAccount.identitySessionId": row.sessionId } },
                { session: mongoSession }
            );
            if (linked.matchedCount !== 1) {
                // Otra consulta concurrente puede haber vinculado el mismo intento.
                const current = await WithdrawalSession.findOne({
                    ...filter,
                    "pendingPldAccount.identitySessionId": row.sessionId
                }).session(mongoSession).lean();
                if (!current) {
                    throw pldError(409, "PLD_PORTAL_SELECTION_CHANGED", "La selección cambió. Actualiza la sesión de retiro.");
                }
            } else if (pending.identitySessionId !== row.sessionId) {
                // Conservar la relación con el retiro incluso cuando expire el documento temporal del portal.
                await PldAudit.create(
                    [{
                        clientId: req.perfectFlowClientId,
                        websiteUsernameId,
                        sessionId: row.sessionId,
                        withdrawalSessionId: session.sessionId,
                        action: "withdrawal_identity_linked",
                        requestId: req.requestId
                    }],
                    { session: mongoSession }
                );
            }
        });

        const status = reused ? 200 : 201;
        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
        }
        return res.status(status).json({
            success: true,
            code: "OK",
            data: { ...presentPortalIdentity(row, true, session.sessionId), reused },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el estado de la captura de identidad vinculada a la sesión de retiro. */
export const getWithdrawalPldIdentity = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const row = await findBoundAttempt(req, req.params.identitySessionId);
        if (!req.withdrawalPldPortal.state.required) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_NOT_REQUIRED",
                data: null,
                message: "La sesión ya no requiere validar el expediente.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const current = await refreshIdentity(row, { localOnly: true });
        const data = {
            ...presentPortalIdentity(current, req.withdrawalPldPortal.state.pending.includes("identity"), req.withdrawalPldPortal.session.sessionId),
            ...(req.withdrawalPldPortal.requiresAccountRevalidation ? { requiresAccountRevalidation: true } : {})
        };
        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", sessionId: req.withdrawalPldPortal.session.sessionId };
        }
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el estado y los pasos pendientes del expediente PLD dentro de la sesión de retiro. */
export const getWithdrawalPldExpedient = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const { session, state, profile } = req.withdrawalPldPortal;
        const { clientId, websiteUsernameId } = session;

        // La API del portal nunca publica referencias internas de descarga ni IDs de otras capturas.
        if (!state.required) {
            if (res.locals) {
                res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
            }
            return res.status(200).json({
                success: true,
                code: "OK",
                data: { withdrawalPld: state, customerName: req.perfectFlowCustomer.customerName },
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const summary = await caseSummary(clientId, websiteUsernameId);
        const identitySession = session.pendingPldAccount.identitySessionId
            ? presentPortalIdentity(
                await refreshIdentity(await findBoundAttempt(req, session.pendingPldAccount.identitySessionId), { localOnly: true }),
                state.pending.includes("identity"),
                session.sessionId
            )
            : null;
        const domicile = !state.pending.includes("identity") &&
            (state.pending.includes("domicile") || state.pending.includes("domicile_review"))
            ? (await getCurrentDomicile({ clientId, websiteUsernameId })).state
            : null;
        const previousFiscal = state.pending.includes("rfc")
            ? await latestFiscalAttempt({ clientId, websiteUsernameId }, profile)
            : null;

        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
        }
        return res.status(200).json({
            success: true,
            code: "OK",
            data: {
                customerName: req.perfectFlowCustomer.customerName,
                ...presentPldPortalCase(summary),
                withdrawalPld: state,
                profileRequirements: state.profileRequirements || null,
                declarationsStatus: state.declarationsStatus,
                domicile: domicile ? { status: domicile.status, ineAddress: domicile.ineAddress } : null,
                rfcOnFile: Boolean(registeredPldRfc(profile) || isDeferredFiscalFailure(previousFiscal)),
                declarationConsent: state.pending.includes("declarations")
                    ? declarationConsent(await getPldPolicy(clientId))
                    : null,
                identitySession
            },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Valida o reutiliza la evidencia fiscal SAT cuando el paso fiscal PLD está pendiente en el retiro. */
export const validateWithdrawalPldRfc = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const { session, profile, state } = req.withdrawalPldPortal;
        if (!state.required || state.pending.includes("identity")) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_REQUIRED",
                data: null,
                message: "Primero completa la verificación de identidad de la sesión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        if (!state.pending.includes("rfc")) {
            const supplied = req.body?.rfc;
            if (
                supplied !== undefined &&
                (typeof supplied !== "string" || supplied.trim().toUpperCase() !== profile?.fiscalIdentity?.rfc)
            ) {
                return res.status(409).json({
                    success: false,
                    code: "RFC_IDENTITY_CONFLICT",
                    data: null,
                    message: "El RFC ya validado es distinto; solicita revisión al comercio.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            const summary = await caseSummary(session.clientId, session.websiteUsernameId);
            if (!summary.fiscal.verified) {
                return res.status(409).json({
                    success: false,
                    code: "RFC_SAT_NOT_REQUIRED",
                    data: null,
                    message: "La consulta fiscal se realiza únicamente cuando se requiere corregir el RFC.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            if (res.locals) {
                res.locals.processResult = { success: true, code: "RFC_SAT_VERIFIED", sessionId: session.sessionId };
            }
            return res.status(200).json({
                success: true,
                code: "RFC_SAT_VERIFIED",
                data: { satVerified: true, reused: true },
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        return await validatePldRfc(req, res);
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Guarda las declaraciones del titular dentro de la sesión de retiro una vez verificada la identidad. */
export const saveWithdrawalPldDeclarations = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const { state } = req.withdrawalPldPortal;
        if (!state.required || state.pending.includes("identity")) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_REQUIRED",
                data: null,
                message: "Primero completa la verificación de identidad de la sesión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        return await savePldDeclarations(req, res);
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Confirma el domicilio de la INE o guarda el domicilio actual con su comprobante cifrado. */
export const saveWithdrawalPldDomicile = async (req, res) => {
    try {
        if (hasSuppliedContext(req)) {
            return res.status(400).json({
                success: false,
                code: "PLD_PORTAL_CONTEXT_MANAGED",
                data: null,
                message: "El comercio y el usuario pertenecen a la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!req.withdrawalPldPortal) {
            return res.status(403).json({
                success: false,
                code: "PLD_PORTAL_STAGE_REQUIRED",
                data: null,
                message: "Abre la sesión de retiro.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const { session, state } = req.withdrawalPldPortal;
        if (!state.required || state.pending.includes("identity")) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_REQUIRED",
                data: null,
                message: "Primero completa la verificación de identidad de la sesión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (!state.pending.includes("domicile")) {
            return res.status(409).json({
                success: false,
                code: "PLD_DOMICILE_NOT_REQUIRED",
                data: null,
                message: "El domicilio ya está registrado o pendiente de revisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const owner = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId };
        const data = await saveWithdrawalDomicile({ owner, session, body: req.body, requestId: req.requestId });
        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
        }
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_OPERATION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la operación PLD.") : "No fue posible completar la operación PLD.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Entrega exclusivamente una autorización STS temporal para la captura vinculada a este retiro. */
export const openWithdrawalPldAwsCapture = async (req, res) => {
    try {
        const { session, state } = req.withdrawalPldPortal;
        if (hasSuppliedContext(req) || !req.body || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length) {
            throw pldError(400, "AWS_CAPTURE_BODY_INVALID", "No envíes un identificador ni datos de identidad para abrir la captura.");
        }
        if (!state.required || !state.pending.includes("identity")) {
            throw pldError(409, "PLD_IDENTITY_NOT_REQUIRED", "La sesión ya no requiere otra verificación de identidad.");
        }
        const row = await findBoundAttempt(req, req.params.identitySessionId);
        const opened = await openDeferredAwsIdentity(row, { withdrawalSessionId: session.sessionId, requestId: req.requestId });
        const current = await getSession(session.sessionId);
        if (!current || current.status !== "pending" || current.portalClosedAt ||
            current.pendingPldAccount?.identitySessionId !== row.sessionId ||
            current.pendingPldAccount?.clabe !== session.pendingPldAccount.clabe ||
            current.pendingPldAccount?.verificationId !== session.pendingPldAccount.verificationId ||
            current.pendingPldAccount?.identityFingerprint !== session.pendingPldAccount.identityFingerprint) {
            throw pldError(409, "PLD_PORTAL_SELECTION_CHANGED", "La selección cambió. Actualiza la sesión de retiro.");
        }
        res.setHeader("Cache-Control", "no-store, private");
        res.setHeader("Pragma", "no-cache");
        if (res.locals) res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
        return res.status(200).json({
            success: true,
            code: "OK",
            data: opened.identity ? { identity: presentPortalIdentity(opened.identity, true, session.sessionId) } : opened,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) console.error("WITHDRAWAL_PLD_AWS_CAPTURE_ERROR", { requestId: req.requestId, type: error.name });
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_AWS_CAPTURE_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible preparar la prueba de vida.") : "No fue posible preparar la prueba de vida.";
        if (res.locals) res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        return res.status(status).json({ success: false, code, data: null, message, requestId: req.requestId, source: "perfect-flow" });
    }
};

/** Completa captura AWS (INE frente/reverso + resultados Face Liveness + CompareFaces + INE/CURP oficial) dentro de la misma sesión de retiro. */
export const completeWithdrawalPldAwsIdentity = async (req, res) => {
    try {
        const { session, state } = req.withdrawalPldPortal;
        const row = await findBoundAttempt(req, req.params.identitySessionId);
        const body = req.body;
        const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
        const imageKeys = ["frontImage", "backImage", "frontOriginalImage", "backOriginalImage"];
        const imageShape = value => value && typeof value === "object" && !Array.isArray(value) &&
            Object.keys(value).length === 2 && Object.keys(value).every(key => ["mimeType", "base64"].includes(key));
        if (!keys.every(key => imageKeys.includes(key)) || !imageShape(body?.frontImage) || !imageShape(body?.backImage) ||
            !keys.every(key => imageShape(body[key]))) {
            throw pldError(400, "AWS_CAPTURE_BODY_INVALID", "Envía solamente las imágenes del INE frontal y reverso.");
        }
        if (row.awsWithdrawalSessionId !== session.sessionId) throw pldError(404, "PLD_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
        if ((!state.required || !state.pending.includes("identity")) && !["verified", "review", "failed", "unavailable"].includes(row.status)) {
            throw pldError(409, "PLD_IDENTITY_NOT_REQUIRED", "La sesión ya no requiere otra verificación de identidad.");
        }
        let policy = row.policySnapshot || null;
        if (!policy) {
            try {
                policy = await readIdentityProviderPolicy();
            } catch {
                policy = null;
            }
        }
        const completed = await completeAwsIdentity(row, {
            frontImage: req.body?.frontImage,
            backImage: req.body?.backImage,
            frontOriginalImage: req.body?.frontOriginalImage,
            backOriginalImage: req.body?.backOriginalImage,
            policy
        });
        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", sessionId: session.sessionId };
        }
        return res.status(200).json({
            success: true,
            code: "OK",
            data: presentPortalIdentity(completed, state.required && state.pending.includes("identity"), session.sessionId),
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const expected = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!expected) {
            console.error("WITHDRAWAL_PLD_AWS_ERROR", { requestId: req.requestId, type: error.name });
        }
        const status = expected ? error.status : 500;
        const code = expected ? error.code : "PLD_AWS_COMPLETION_ERROR";
        const message = expected ? publicIdentityMessage(error, "No fue posible completar la verificación de identidad.") : "No fue posible completar la verificación de identidad.";
        if (res.locals) {
            res.locals.processResult = { success: false, code, message, sessionId: req.withdrawalPldPortal?.session.sessionId };
        }
        return res.status(status).json({
            success: false,
            code,
            data: null,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};
