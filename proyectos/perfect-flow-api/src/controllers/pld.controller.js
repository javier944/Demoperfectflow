import { createHash } from "node:crypto";
import { listPldCustomers } from "../services/pldCustomerList.service.js";
import { prepareRiskLock, acquireRiskLock } from "../services/risk/withdrawalRisk.service.js";
import { getWithdrawalIdentityStatus } from "../services/withdrawalIdentity.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";
import { getKycName } from "../services/accountEligibility.service.js";
import { countryOfBirthFromCurp, humanUpper } from "../services/profileContact.service.js";
import { preparePldProfile } from "../services/pldProfile.service.js";
import {
    declarationConsent,
    declarationFingerprint,
    declarationStatus,
    preparePldDeclarations,
    preparePldDeclarationsReview,
    preserveDeclarationReview,
    readPldDeclarations,
    readPldDeclarationsReview
} from "../services/pldDeclarations.service.js";
import { getPldPolicy, getWithdrawalPldStatus } from "../services/withdrawalPld.service.js";
import { registeredPldRfc } from "../services/pldFiscal.service.js";
import { getDomicileStatus } from "../services/pldDomicile.service.js";
import BillingEvent from "../models/BillingEvent.js";
import { PLD_BILLING_EVENT, PLD_AWS_BILLING_EVENT } from "../services/pldOperationalEvents.service.js";
import { dateFilter } from "../services/risk/riskAdministration.service.js";
import PldDocument from "../models/PldDocument.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import {
    normalizeCapturedRfc,
    validateCapturedRfc,
    latestFiscalAttempt,
    isDeferredFiscalFailure
} from "../services/fiscalRfcValidation.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { observedPldActivity } from "../services/pldMonitoring.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldCase from "../models/PldCase.js";
import PldAudit from "../models/PldAudit.js";
import {
    pldError,
    uuid,
    startIdentity,
    refreshIdentity,
    presentIdentitySession,
    caseSummary,
    consentVersion,
    consentText
} from "../services/pldIdentity.service.js";
import {
    evidenceKey,
    evidenceContext,
    encryptJson,
    decryptJson,
    readArchivedFile
} from "../services/pldEvidence.service.js";

const VALID_CLIENT_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const VALID_PLD_STATUSES = ["creating", "open", "verifying", "verified", "review", "failed", "unavailable"];

/** El portal público conserva estados del expediente sin referencias internas de descarga. */
export const presentPldPortalCase = summary => ({
    withdrawalPld: summary.withdrawalPld,
    identity: summary.identity ? { status: summary.identity.status, verified: summary.identity.verified } : null,
    fiscal: {
        verified: summary.fiscal.verified,
        ...(summary.fiscal.pendingNextWithdrawal && { pendingNextWithdrawal: true })
    },
    profileRecorded: summary.profileRecorded,
    declarationsRecorded: summary.declarationsRecorded,
    declarationsStatus: summary.withdrawalPld?.declarationsStatus || null,
    documents: (summary.documents || []).map(({ type, status }) => ({ type, status })),
    status: summary.status,
    screening: summary.screening
});

async function buildCaseForRequest(req, clientId, websiteUsernameId) {
    const summary = await caseSummary(clientId, websiteUsernameId);
    if (!req.withdrawalPldPortal) {
        return summary;
    }
    return {
        ...presentPldPortalCase(summary),
        withdrawalPld: await getWithdrawalPldStatus(
            clientId,
            websiteUsernameId,
            undefined,
            undefined,
            req.withdrawalPldPortal.session
        )
    };
}

/** Entrega el texto y la versión vigentes del consentimiento biométrico PLD. */
export const getPldConsent = async (req, res) => {
    try {
        return res.status(200).json({
            success: true,
            code: "OK",
            data: { version: consentVersion, text: consentText },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Crea o reutiliza una sesión de verificación de identidad V3 para el titular del comercio. */
export const createPldIdentitySession = async (req, res) => {
    try {
        await assertCommercialCapabilityEnabled(req.perfectFlowClientId, { sessionId: "pld_expedient" });
        const { websiteUsernameId, customerName } = req.perfectFlowCustomer;
        const { row, reused } = await startIdentity({
            clientId: req.perfectFlowClientId,
            websiteUsernameId,
            customerName,
            body: req.body,
            idempotencyKey: req.get("Idempotency-Key"),
            requestId: req.requestId
        });
        return res.status(reused ? 200 : 201).json({
            success: true,
            code: "OK",
            data: { ...presentIdentitySession(row), reused },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta y actualiza el estado de una sesión de identidad PLD del comercio. */
export const getPldIdentitySession = async (req, res) => {
    try {
        const { sessionId } = req.params;
        const rawCustomerId = req.query.websiteUsernameId;

        if (!uuid(sessionId)) {
            return res.status(404).json({
                success: false,
                code: "PLD_SESSION_NOT_FOUND",
                data: null,
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
            return res.status(400).json({
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                data: null,
                message: "Indica un usuario válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const websiteUsernameId = rawCustomerId.trim();
        const row = await PldIdentitySession.findOne({
            clientId: req.perfectFlowClientId,
            websiteUsernameId,
            sessionId
        }).select("+verificationUrl").lean();

        if (!row) {
            return res.status(404).json({
                success: false,
                code: "PLD_SESSION_NOT_FOUND",
                data: null,
                message: "Sesión no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const updated = await refreshIdentity(row);
        return res.status(200).json({
            success: true,
            code: "OK",
            data: presentIdentitySession(updated),
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** El Backoffice autenticado fija el titular y el operador; el navegador no puede elegir el comercio. */
export const attachMerchantPldCustomer = async (req, res, next) => {
    try {
        if (req.backofficeAuthScope !== "merchant" || !req.backofficeClientId) {
            return res.status(403).json({
                success: false,
                code: "PLD_MERCHANT_REQUIRED",
                data: null,
                message: "La gestión corresponde al Backoffice del comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const clientId = req.backofficeClientId;
        const rawCustomerId = req.params.websiteUsernameId;
        if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
            return res.status(400).json({
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                data: null,
                message: "Indica un usuario válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const websiteUsernameId = rawCustomerId.trim();

        const rawOperator = req.body?.operator;
        if (typeof rawOperator !== "string" || !rawOperator.trim() || rawOperator.trim().length > 120) {
            return res.status(400).json({
                success: false,
                code: "PLD_PROFILE_INVALID",
                data: null,
                message: "Completa el campo operator.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const operator = rawOperator.trim();

        const owner = { clientId, websiteUsernameId };
        const [dossier, profile] = await Promise.all([
            PldCase.findOne(owner).select("_id").lean(),
            WithdrawalProfile.findOne(owner).select("customerName").lean()
        ]);
        if (!dossier && !profile) {
            return res.status(404).json({
                success: false,
                code: "PLD_CASE_NOT_FOUND",
                data: null,
                message: "El expediente del titular no existe.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        req.perfectFlowClientId = clientId;
        req.perfectFlowCustomer = { websiteUsernameId, customerName: profile?.customerName || "" };
        req.pldOperator = operator;
        return next();
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible comprobar el expediente.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Guarda los datos del perfil y domicilio del expediente PLD en la base operativa del comercio. */
export const savePldProfile = async (req, res) => {
    try {
        evidenceKey();
        const owner = {
            clientId: req.perfectFlowClientId,
            websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId,
            customerName: req.perfectFlowCustomer.customerName
        };
        const { clientId, websiteUsernameId } = owner;

        await inTransaction(async session => {
            const profile = await preparePldProfile(owner, req.body, session);
            // Los datos proporcionados por el comercio quedan disponibles en el registro general
            // y en su expediente cifrado; nunca se solicitan los contactos al portal del jugador.
            await WithdrawalProfile.updateOne(
                { clientId, websiteUsernameId },
                {
                    $set: {
                        phone: profile.phone,
                        email: profile.email,
                        occupation: profile.occupation,
                        countryOfBirth: profile.countryOfBirth
                    }
                },
                { session }
            );
            const encrypted = encryptJson(
                { ...profile, source: req.pldOperator ? "merchant_backoffice" : "merchant_api" },
                evidenceContext({ ...owner, sessionId: "case" }, "profile")
            );
            await PldCase.updateOne(
                { clientId, websiteUsernameId },
                {
                    $set: {
                        profile: encrypted,
                        ...(req.pldOperator && { updatedBy: req.pldOperator })
                    }
                },
                { upsert: true, session }
            );
            await PldAudit.create(
                [{
                    clientId,
                    websiteUsernameId,
                    sessionId: "case",
                    action: "profile_recorded",
                    operator: req.pldOperator,
                    requestId: req.requestId,
                    snapshot: encrypted
                }],
                { session }
            );
        });

        const data = await buildCaseForRequest(req, clientId, websiteUsernameId);
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Registra las declaraciones del titular sobre recursos propios, beneficiario controlador y aviso. */
export const savePldDeclarations = async (req, res) => {
    try {
        evidenceKey();
        const owner = {
            clientId: req.perfectFlowClientId,
            websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId,
            customerName: req.perfectFlowCustomer.customerName
        };
        const { clientId, websiteUsernameId } = owner;
        const portal = req.withdrawalPldPortal;

        if (portal && !portal.state.pending.includes("declarations")) {
            const data = await buildCaseForRequest(req, clientId, websiteUsernameId);
            return res.status(200).json({
                success: true,
                code: "OK",
                data,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        if (
            portal &&
            portal.state.pending.some(step =>
                ["identity", "domicile", "domicile_review", "rfc", "merchant_contact_required", "profile"].includes(step)
            )
        ) {
            return res.status(409).json({
                success: false,
                code: "PLD_DECLARATIONS_STAGE_REQUIRED",
                data: null,
                message: "Completa primero los datos pendientes del expediente.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const consent = portal ? declarationConsent(await getPldPolicy(clientId)) : null;
        const declarations = preparePldDeclarations(req.body, {
            consent,
            portal,
            operator: req.pldOperator,
            requestId: req.requestId
        });

        await inTransaction(async session => {
            if (portal) {
                const active = await WithdrawalSession.findOne({
                    clientId,
                    websiteUsernameId,
                    sessionId: portal.session.sessionId,
                    status: "pending",
                    portalClosedAt: null,
                    expiresAt: { $gt: new Date() },
                    "pendingPldAccount.clabe": portal.session.pendingPldAccount?.clabe
                }).session(session).lean();
                if (!active) {
                    throw pldError(409, "PLD_PORTAL_STAGE_REQUIRED", "La sesión de retiro ya no está disponible.");
                }
            }
            const existing = await PldCase.findOne({ clientId, websiteUsernameId })
                .select("+declarations +declarationsReview")
                .session(session)
                .lean();
            if (portal && !["missing", "review_rejected"].includes(declarationStatus(owner, existing))) {
                return;
            }
            const current = preserveDeclarationReview(declarations, readPldDeclarations(owner, existing));
            const encrypted = encryptJson(current, evidenceContext({ ...owner, sessionId: "case" }, "declarations"));
            await PldCase.updateOne(
                { clientId, websiteUsernameId },
                {
                    $set: {
                        declarations: encrypted,
                        ...(req.pldOperator && { updatedBy: req.pldOperator })
                    },
                    $unset: { declarationsReview: 1 }
                },
                { upsert: true, session }
            );
            await PldAudit.create(
                [{
                    clientId,
                    websiteUsernameId,
                    sessionId: "case",
                    action: "declarations_recorded",
                    withdrawalSessionId: portal?.session.sessionId,
                    operator: req.pldOperator,
                    requestId: req.requestId,
                    evidenceId: declarationFingerprint(current),
                    snapshot: encrypted
                }],
                { session }
            );
        });

        const data = await buildCaseForRequest(req, clientId, websiteUsernameId);
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Registra el dictamen administrativo sobre declaraciones que requieren revisión del comercio. */
export const reviewPldDeclarations = async (req, res) => {
    try {
        evidenceKey();
        const owner = {
            clientId: req.perfectFlowClientId,
            websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId,
            customerName: req.perfectFlowCustomer.customerName
        };
        const { clientId, websiteUsernameId } = owner;

        let status;
        await inTransaction(async session => {
            const dossier = await PldCase.findOne({ clientId, websiteUsernameId })
                .select("+declarations +declarationsReview")
                .session(session)
                .lean();
            const review = preparePldDeclarationsReview(req.body, {
                owner,
                dossier,
                operator: req.pldOperator,
                requestId: req.requestId
            });
            const encrypted = encryptJson(review, evidenceContext({ ...owner, sessionId: "case" }, "declarationsReview"));
            const updated = await PldCase.updateOne(
                { clientId, websiteUsernameId, declarations: dossier.declarations },
                { $set: { declarationsReview: encrypted, updatedBy: req.pldOperator } },
                { session }
            );
            if (!updated.matchedCount) {
                throw pldError(
                    409,
                    "PLD_DECLARATIONS_REVIEW_CONFLICT",
                    "La declaración cambió. Consulta nuevamente el expediente."
                );
            }
            await PldAudit.create(
                [{
                    clientId,
                    websiteUsernameId,
                    sessionId: "case",
                    action: "declarations_reviewed",
                    operator: req.pldOperator,
                    requestId: req.requestId,
                    evidenceId: review.declarationFingerprint,
                    snapshot: encrypted
                }],
                { session }
            );
            status = review.status;
        });

        return res.status(200).json({
            success: true,
            code: "OK",
            data: { status },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el estado general del expediente PLD para el comercio autenticado. */
export const getPldStatus = async (req, res) => {
    try {
        const rawCustomerId = req.params.websiteUsernameId;
        if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
            return res.status(400).json({
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                data: null,
                message: "Indica un usuario válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const data = await caseSummary(req.perfectFlowClientId, rawCustomerId.trim());
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Reporte operativo de sesiones, sin datos biométricos ni enlaces de evidencia. */
export const listPldIdentitySessions = async (req, res) => {
    try {
        const clientId = req.backofficeClientId || req.query.clientId;
        if (typeof clientId !== "string" || !VALID_CLIENT_ID.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "CLIENT_ID_REQUIRED",
                data: null,
                message: "Indica el comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const page = Number(req.query.page || 1);
        if (!Number.isInteger(page) || page < 1 || page > 10000) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PAGE",
                data: null,
                message: "Página inválida.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const filter = { clientId };
        if (req.query.websiteUsernameId !== undefined) {
            const rawCustomerId = req.query.websiteUsernameId;
            if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
                return res.status(400).json({
                    success: false,
                    code: "CUSTOMER_REQUIRED_FIELDS",
                    data: null,
                    message: "Indica un usuario válido.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            filter.websiteUsernameId = rawCustomerId.trim();
        }
        if (req.query.status) {
            if (!VALID_PLD_STATUSES.includes(req.query.status)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_PLD_STATUS",
                    data: null,
                    message: "Estado de verificación inválido.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            if (req.query.status === "verified") Object.assign(filter, { status: "verified", providerMode: { $ne: "aws_only" } });
            else if (req.query.status === "review") filter.$or = [{ status: "review" }, { status: "verified", providerMode: "aws_only" }];
            else filter.status = req.query.status;
        }

        const range = dateFilter(req.query);
        if (range) {
            filter.createdAt = range;
        }

        const [rows, total] = await Promise.all([
            PldIdentitySession.find(filter)
                .select("websiteUsernameId sessionId status reason providerStatus providerMode fallbackUsed uncoveredServices result faceMatch createdAt checkedAt evidenceStatus files.providerFileId")
                .sort({ createdAt: -1, _id: -1 })
                .skip((page - 1) * 30)
                .limit(30)
                .lean(),
            PldIdentitySession.countDocuments(filter)
        ]);

        const events = rows.length
            ? await BillingEvent.find({
                clientId,
                eventType: { $in: [PLD_BILLING_EVENT, PLD_AWS_BILLING_EVENT] },
                referenceId: { $in: rows.map(row => row.sessionId) }
            }).select("referenceId status quantity").lean()
            : [];
        const billed = new Map(events.map(event => [event.referenceId, event]));

        // La proyección explícita evita publicar PII aun si un adaptador omite select().
        const output = rows.map(row => ({
            websiteUsernameId: row.websiteUsernameId,
            sessionId: row.sessionId,
            status: row.providerMode === "aws_only" && row.status === "verified" ? "review" : row.status,
            reason: row.providerMode === "aws_only" && row.status === "verified" ? "OFFICIAL_IDENTITY_CHECKS_REQUIRED" : row.reason || null,
            providerStatus: row.providerStatus || null,
            providerMode: row.providerMode || "verificamex_v3",
            fallbackUsed: Boolean(row.fallbackUsed),
            uncoveredServices: row.uncoveredServices || [],
            result: row.result ?? null,
            faceMatch: row.faceMatch ?? null,
            createdAt: row.createdAt,
            checkedAt: row.checkedAt || null,
            evidenceStatus: row.evidenceStatus || "pending",
            evidenceCount: row.files?.length || 0,
            billingStatus: billed.get(row.sessionId)?.status || null,
            quantity: billed.get(row.sessionId)?.quantity || 0
        }));

        return res.status(200).json({
            success: true,
            code: "OK",
            data: { rows: output, total, page, limit: 30 },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Lista los perfiles del comercio con su estado de identidad PLD paginado. */
export const listPldCases = async (req, res) => {
    try {
        const clientId = req.backofficeClientId || req.query.clientId;
        if (typeof clientId !== "string" || !VALID_CLIENT_ID.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "CLIENT_ID_REQUIRED",
                data: null,
                message: "Indica el comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const page = Number(req.query.page || 1);
        if (!Number.isInteger(page) || page < 1 || page > 10000) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PAGE",
                data: null,
                message: "Página inválida.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const identityStatus = req.query.identityStatus ?? "all";
        if (!["all", "verified", "unverified"].includes(identityStatus)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PLD_STATUS",
                data: null,
                message: "Estado de identidad inválido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        let websiteUsernameId = null;
        if (req.query.websiteUsernameId !== undefined) {
            const rawCustomerId = req.query.websiteUsernameId;
            if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
                return res.status(400).json({
                    success: false,
                    code: "CUSTOMER_REQUIRED_FIELDS",
                    data: null,
                    message: "Indica un usuario válido.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            websiteUsernameId = rawCustomerId.trim();
        }

        const data = await listPldCustomers({ clientId, websiteUsernameId, identityStatus, page });
        return res.status(200).json({
            success: true,
            code: "OK",
            data,
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Consulta el expediente completo del titular para el Backoffice del comercio o resumen para infraestructura. */
export const getPldCase = async (req, res) => {
    try {
        const clientId = req.backofficeClientId || req.query.clientId;
        if (typeof clientId !== "string" || !VALID_CLIENT_ID.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "CLIENT_ID_REQUIRED",
                data: null,
                message: "Indica el comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const rawCustomerId = req.params.websiteUsernameId;
        if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
            return res.status(400).json({
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                data: null,
                message: "Indica un usuario válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const websiteUsernameId = rawCustomerId.trim();

        const exportAll = req.backofficeAuthScope === "merchant" && req.query.export === "1";
        const summary = await caseSummary(clientId, websiteUsernameId, exportAll);

        // Enterprise sólo obtiene el estado, sin recibir información biométrica, datos o archivos.
        if (req.backofficeAuthScope === "infrastructure") {
            const { documents, ...safeSummary } = summary;
            return res.status(200).json({
                success: true,
                code: "OK",
                data: safeSummary,
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const rawOperator = req.query.operator;
        if (typeof rawOperator !== "string" || !rawOperator.trim() || rawOperator.trim().length > 120) {
            return res.status(400).json({
                success: false,
                code: "PLD_PROFILE_INVALID",
                data: null,
                message: "Completa el campo operator.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const operator = rawOperator.trim();

        const owner = { clientId, websiteUsernameId, sessionId: "case" };
        const dossier = await PldCase.findOne({ clientId, websiteUsernameId })
            .select("+profile +declarations +declarationsReview +domicile")
            .lean();
        const identity = dossier?.identitySessionId
            ? await PldIdentitySession.findOne({
                clientId,
                websiteUsernameId,
                sessionId: dossier.identitySessionId
            }).select("+identity +consent").lean()
            : null;

        const attemptFields = "sessionId status reason providerStatus providerMode fallbackUsed uncoveredServices result faceMatch evidenceStatus evidenceCheckedAt createdAt files";
        const attemptFilter = { clientId, websiteUsernameId };
        const attempts = await PldIdentitySession.find(attemptFilter)
            .select(attemptFields)
            .sort({ createdAt: -1 })
            .limit(exportAll ? 1001 : 30)
            .lean();

        if (exportAll && attempts.length > 1000) {
            return res.status(413).json({
                success: false,
                code: "PLD_EXPORT_TOO_LARGE",
                data: null,
                message: "El expediente excede el límite de intentos de una exportación.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        if (req.query.identitySessionId !== undefined) {
            if (!uuid(req.query.identitySessionId)) {
                return res.status(400).json({
                    success: false,
                    code: "PLD_SESSION_INVALID",
                    data: null,
                    message: "Sesión de identidad inválida.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                });
            }
            if (!attempts.some(attempt => attempt.sessionId === req.query.identitySessionId)) {
                const selected = await PldIdentitySession.findOne({
                    ...attemptFilter,
                    sessionId: req.query.identitySessionId
                }).select(attemptFields).lean();
                if (!selected) {
                    return res.status(404).json({
                        success: false,
                        code: "PLD_SESSION_NOT_FOUND",
                        data: null,
                        message: "Sesión no encontrada.",
                        requestId: req.requestId,
                        source: "perfect-flow"
                    });
                }
                attempts.push(selected);
            }
        }

        const identityAttempts = attempts.map(attempt => ({
            sessionId: attempt.sessionId,
            status: attempt.providerMode === "aws_only" && attempt.status === "verified" ? "review" : attempt.status,
            reason: attempt.providerMode === "aws_only" && attempt.status === "verified" ? "OFFICIAL_IDENTITY_CHECKS_REQUIRED" : attempt.reason || null,
            providerStatus: attempt.providerStatus || null,
            providerMode: attempt.providerMode || "verificamex_v3",
            fallbackUsed: Boolean(attempt.fallbackUsed),
            uncoveredServices: attempt.uncoveredServices || [],
            result: attempt.result ?? null,
            faceMatch: attempt.faceMatch ?? null,
            evidenceStatus: attempt.evidenceStatus || "pending",
            evidenceCheckedAt: attempt.evidenceCheckedAt || null,
            createdAt: attempt.createdAt,
            files: (attempt.files || []).map(({ type, mimeType, size, storageId }) => ({
                type,
                mimeType,
                size,
                storageId,
                status: "provider_evidence"
            }))
        }));

        const inspected = req.query.identitySessionId || (!identity && attempts[0]?.sessionId);
        const selectedIdentity = inspected
            ? await PldIdentitySession.findOne({ ...attemptFilter, sessionId: inspected })
                .select("+identity +consent")
                .lean()
            : identity;

        await PldAudit.create({
            clientId,
            websiteUsernameId,
            sessionId: req.query.identitySessionId || dossier?.identitySessionId || "case",
            action: exportAll ? "case_export" : "case_read",
            operator,
            requestId: req.requestId
        });

        const fiscalProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId })
            .select("fiscalIdentity.rfc fiscalIdentity.rfcSource fiscalIdentity.status fiscalIdentity.satVerifiedAt")
            .lean();
        const policy = await getPldPolicy(clientId);
        const privacyNotice = policy.pldPrivacyNoticeVersion ? { version: policy.pldPrivacyNoticeVersion } : null;
        const fiscalData = fiscalProfile?.fiscalIdentity
            ? {
                rfc: fiscalProfile.fiscalIdentity.rfc || null,
                source: fiscalProfile.fiscalIdentity.rfcSource || null,
                satVerified: summary.fiscal.verified,
                ...(summary.fiscal.pendingNextWithdrawal && { pendingNextWithdrawal: true }),
                verifiedAt: fiscalProfile.fiscalIdentity.satVerifiedAt || null
            }
            : null;

        const auditHistory = exportAll
            ? await PldAudit.find({ clientId, websiteUsernameId })
                .select("sessionId withdrawalSessionId action operator requestId evidenceId createdAt")
                .sort({ createdAt: 1 })
                .limit(2001)
                .lean()
            : undefined;
        if (auditHistory?.length > 2000) {
            return res.status(413).json({
                success: false,
                code: "PLD_EXPORT_TOO_LARGE",
                data: null,
                message: "El historial excede el límite de una exportación.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const currentIdentity = identity?.status === "verified" && identity.providerMode !== "aws_only" && identity.identity
            ? decryptJson(identity.identity, evidenceContext(identity, "identity"))
            : null;
        const currentProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId })
            .select("+phone +email +occupation +countryOfBirth")
            .lean();
        const addressState = currentIdentity
            ? await getDomicileStatus({ clientId, websiteUsernameId }, dossier, identity, currentIdentity, currentProfile)
            : null;
        const inspectedData = selectedIdentity?.identity
            ? decryptJson(selectedIdentity.identity, evidenceContext(selectedIdentity, "identity"))
            : null;

        let identityData = inspectedData;
        if (selectedIdentity?.status === "verified" && selectedIdentity.providerMode !== "aws_only" && inspectedData) {
            const upperFields = {};
            for (const key of ["nombres", "apellidoPaterno", "apellidoMaterno", "legalName", "address"]) {
                if (typeof inspectedData[key] === "string") {
                    upperFields[key] = humanUpper(inspectedData[key]);
                }
            }
            const curpCountry = countryOfBirthFromCurp(inspectedData.curp);
            identityData = {
                ...inspectedData,
                ...upperFields,
                nationality: "MEXICANA",
                nationalitySource: "validated_ine",
                documentType: "CREDENCIAL PARA VOTAR",
                documentIssuer: "INSTITUTO NACIONAL ELECTORAL",
                documentIdType: inspectedData.documentIdType || (inspectedData.documentId ? "CIC" : null),
                ...(curpCountry && { countryOfBirth: curpCountry, countryOfBirthSource: "validated_curp" })
            };
        }

        const declarations = readPldDeclarations(owner, dossier);
        const operationalActivity = await observedPldActivity(clientId, websiteUsernameId);

        return res.status(200).json({
            success: true,
            code: "OK",
            data: {
                ...summary,
                fiscalData,
                privacyNotice,
                identityAttempts,
                ...(exportAll && { auditHistory }),
                operationalActivity,
                identityData,
                domicile: addressState ? { status: addressState.status, ...addressState.saved } : null,
                merchantProfile: currentProfile
                    ? {
                        phone: currentProfile.phone || null,
                        email: currentProfile.email || null,
                        occupation: currentProfile.occupation || null,
                        countryOfBirth: currentProfile.countryOfBirth || null
                    }
                    : null,
                consent: selectedIdentity?.consent
                    ? decryptJson(selectedIdentity.consent, evidenceContext(selectedIdentity, "consent"))
                    : null,
                profile: dossier?.profile
                    ? decryptJson(dossier.profile, evidenceContext(owner, "profile"))
                    : null,
                declarations,
                declarationsStatus: declarationStatus(owner, dossier),
                declarationsFingerprint: dossier?.declarations ? declarationFingerprint(declarations) : null,
                declarationsReview: readPldDeclarationsReview(owner, dossier)
            },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Descarga y descifra una evidencia archivada exclusivamente para el Backoffice del comercio. */
export const getPldFile = async (req, res) => {
    try {
        if (req.backofficeAuthScope !== "merchant") {
            return res.status(403).json({
                success: false,
                code: "PLD_DOCUMENT_FORBIDDEN",
                data: null,
                message: "Documentos restringidos al Backoffice del comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const clientId = req.backofficeClientId || req.query.clientId;
        if (typeof clientId !== "string" || !VALID_CLIENT_ID.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "CLIENT_ID_REQUIRED",
                data: null,
                message: "Indica el comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const rawCustomerId = req.params.websiteUsernameId;
        if (typeof rawCustomerId !== "string" || !rawCustomerId.trim() || rawCustomerId.length > 128) {
            return res.status(400).json({
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                data: null,
                message: "Indica un usuario válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const websiteUsernameId = rawCustomerId.trim();

        if (!/^[a-f0-9]{64}$/.test(req.params.storageId)) {
            return res.status(404).json({
                success: false,
                code: "PLD_DOCUMENT_NOT_FOUND",
                data: null,
                message: "Evidencia no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const rawOperator = req.query.operator;
        if (typeof rawOperator !== "string" || !rawOperator.trim() || rawOperator.trim().length > 120) {
            return res.status(400).json({
                success: false,
                code: "PLD_PROFILE_INVALID",
                data: null,
                message: "Completa el campo operator.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }
        const operator = rawOperator.trim();

        const session = await PldIdentitySession.findOne({
            clientId,
            websiteUsernameId,
            "files.storageId": req.params.storageId
        }).lean();
        const uploaded = session
            ? null
            : await PldDocument.findOne({
                clientId,
                websiteUsernameId,
                "reference.storageId": req.params.storageId
            }).lean();
        const reference = session?.files?.find(file => file.storageId === req.params.storageId) || uploaded?.reference;
        if (!reference) {
            return res.status(404).json({
                success: false,
                code: "PLD_DOCUMENT_NOT_FOUND",
                data: null,
                message: "Evidencia no encontrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const bytes = await readArchivedFile(session || uploaded, reference);
        await PldAudit.create({
            clientId,
            websiteUsernameId,
            sessionId: (session || uploaded).sessionId,
            action: "document_read",
            operator,
            evidenceId: reference.storageId,
            requestId: req.requestId
        });

        return res.status(200).json({
            success: true,
            code: "OK",
            data: { mimeType: reference.mimeType, content: bytes.toString("base64") },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Programa la actualización inmediata de una sesión de identidad al recibir su webhook firmado. */
export async function receivePldIdentityEvent(event) {
    if (
        event?.data?.object !== "VerificationSession" ||
        !uuid(event.data.id) ||
        !["VERIFYING", "FINISHED", "FAILED"].includes(event.data.status)
    ) {
        throw pldError(400, "VERIFICAMEX_WEBHOOK_INVALID_EVENT", "Notificación de identidad inválida.");
    }
    const row = await PldIdentitySession.findOne({ providerId: event.data.id }).lean();
    if (row && ["open", "verifying"].includes(row.status)) {
        await PldIdentitySession.updateOne(
            { _id: row._id, status: { $in: ["open", "verifying"] } },
            { $min: { nextCheckAt: new Date() } }
        );
    }
}

/** El RFC declarado nunca pasa a fiscal verificado sin consulta SAT y cotejo del KYC. */
export const validatePldRfc = async (req, res) => {
    try {
        const owner = {
            clientId: req.perfectFlowClientId,
            websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId,
            customerName: req.perfectFlowCustomer.customerName
        };
        const { clientId, websiteUsernameId } = owner;

        const dossier = await PldCase.findOne({ clientId, websiteUsernameId }).lean();
        if (!dossier?.identitySessionId) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_REQUIRED",
                data: null,
                message: "Primero verifica tu identidad.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const session = await PldIdentitySession.findOne({
            clientId,
            websiteUsernameId,
            sessionId: dossier.identitySessionId,
            status: "verified"
        }).lean();
        const profile = await WithdrawalProfile.findOne({
            clientId,
            websiteUsernameId,
            webSiteKycStatus: "verified"
        }).lean();
        if (!session || !profile?.kycReferenceId || session.providerId !== profile.kycReferenceId) {
            return res.status(409).json({
                success: false,
                code: "PLD_IDENTITY_REQUIRED",
                data: null,
                message: "Primero verifica tu identidad.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        // Si existe una comprobación de identidad de retiro pendiente en esta sesión, no permitir consulta fiscal antes de resolverla.
        if (req.withdrawalPldPortal?.session) {
            const boundClabe = req.withdrawalPldPortal.session.pendingPldAccount?.clabe;
            const boundAccount = (profile.accounts || []).find(item => item.clabe === boundClabe) || null;
            if (boundAccount) {
                const idState = await getWithdrawalIdentityStatus(req.withdrawalPldPortal.session, profile, boundAccount);
                if (idState?.required && !idState.ready) {
                    return res.status(409).json({
                        success: false,
                        code: "IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC",
                        data: null,
                        message: "Completa primero la verificación de identidad antes de validar el RFC.",
                        requestId: req.requestId,
                        source: "perfect-flow"
                    });
                }
            }
        }

        const pldIdentityFingerprint = p => createHash("sha256").update(JSON.stringify([
            String(getKycName(p) || "").normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase(),
            String(p?.fiscalIdentity?.fechaNacimiento || ""),
            String(p?.kycReferenceId || "")
        ])).digest("hex");
        const initialVersion = Number(profile.identityVersion || 0);
        const initialFingerprint = pldIdentityFingerprint(profile);
        const initialRfc = profile.fiscalIdentity?.rfc;

        const previousFiscal = req.withdrawalPldPortal && req.body?.rfc === undefined
            ? await latestFiscalAttempt(owner, profile)
            : null;
        const savedRfc = isDeferredFiscalFailure(previousFiscal)
            ? previousFiscal.rfc
            : registeredPldRfc(profile);
        const rfc = normalizeCapturedRfc(
            req.body?.rfc === undefined && req.withdrawalPldPortal ? savedRfc : req.body?.rfc
        );

        if (profile.fiscalIdentity?.suppliedRfc && profile.fiscalIdentity.suppliedRfc !== rfc) {
            return res.status(409).json({
                success: false,
                code: "RFC_IDENTITY_CONFLICT",
                data: null,
                message: "El RFC es distinto al registrado; requiere revisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const evidence = await validateCapturedRfc({
            session: req.withdrawalPldPortal?.session || session,
            profile,
            verificationId: null,
            rfc,
            requestId: req.requestId
        });
        if (evidence.status !== "verified") {
            return res.status(422).json({
                success: false,
                code: "RFC_VALIDATION_REVIEW",
                data: null,
                message: "El RFC no pudo confirmarse con la identidad registrada.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const now = getDateTimeParts();
        await prepareRiskLock(clientId, websiteUsernameId);
        let applied = false;
        await inTransaction(async mongoSession => {
            await acquireRiskLock(clientId, websiteUsernameId, mongoSession);
            const freshProfile = await WithdrawalProfile.findOne({
                _id: profile._id,
                clientId,
                websiteUsernameId,
                webSiteKycStatus: "verified"
            }).session(mongoSession).lean();
            if (!freshProfile ||
                Number(freshProfile.identityVersion || 0) !== initialVersion ||
                pldIdentityFingerprint(freshProfile) !== initialFingerprint ||
                freshProfile.fiscalIdentity?.rfc !== initialRfc) {
                return;
            }
            const versionFilter = initialVersion === 0
                ? [{ identityVersion: 0 }, { identityVersion: null }, { identityVersion: { $exists: false } }]
                : [{ identityVersion: initialVersion }];
            const result = await WithdrawalProfile.updateOne(
                {
                    _id: profile._id,
                    clientId,
                    websiteUsernameId,
                    kycReferenceId: profile.kycReferenceId,
                    webSiteKycStatus: "verified",
                    "fiscalIdentity.rfc": initialRfc,
                    $or: versionFilter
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
            applied = result.matchedCount === 1;
        });
        if (!applied) {
            return res.status(409).json({
                success: false,
                code: "RFC_IDENTITY_CHANGED",
                data: null,
                message: "La identidad cambió durante la consulta fiscal; solicita una revisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        return res.status(200).json({
            success: true,
            code: "RFC_SAT_VERIFIED",
            data: { satVerified: true, matchRfc: null, evidenceId: String(evidence._id) },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        if (!error.status) {
            console.error("PLD_OPERATION_ERROR", { requestId: req.requestId, type: error.name });
        }
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            data: null,
            message: error.status ? error.message : "No fue posible completar la operación PLD.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};
