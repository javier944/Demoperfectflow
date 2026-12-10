import { requireWithdrawalPld } from "../withdrawalPld.service.js";
import { requireWithdrawalIdentity } from "../withdrawalIdentity.service.js";
import { recordMerchantAction } from "../merchantAction.service.js";
import { loadRiskAuthorizations } from "./riskAuthorization.service.js";
import { applyRiskAuthorizations } from "./riskAuthorizationCalculation.js";
import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import WithdrawalIntentClosure from "../../models/WithdrawalIntentClosure.js";
import { riskSessionMessage } from "./riskRuleCatalog.js";
import mongoose from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import MerchantRiskPolicy from "../../models/MerchantRiskPolicy.js";
import WithdrawalTransaction from "../../models/WithdrawalTransaction.js";
import WithdrawalRiskLock from "../../models/WithdrawalRiskLock.js";
import WithdrawalSession from "../../models/WithdrawalSession.js";
import RiskAlert from "../../models/RiskAlert.js";
import { defaultRiskPolicy, withdrawalMoney } from "./riskPolicy.js";
import { resolveIdentityMatchMode } from "./identityMatchPolicy.js";
import { defaultWithdrawalIdentityPolicy, defaultWithdrawalIdentityServices } from "./withdrawalIdentityPolicy.js";
import { calculateWithdrawalRisk } from "./riskCalculation.js";
import { loadRiskMetrics } from "./riskMetrics.service.js";
import { normalizeDepositDeviceEvidence } from "../../utils/depositDeviceEvidence.js";

/** Calcula una huella estable de los campos explícitos utilizados por cada operación. */
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Prepara el documento de coordinación fuera de la transacción; carreras de inserción son idempotentes. */
export const prepareRiskLock = async (clientId, websiteUsernameId) => {
    const id = hash([clientId, websiteUsernameId]);
    try {
        await WithdrawalRiskLock.updateOne({
            _id: id
        }, {
            $setOnInsert: {
                revision: 0
            }
        }, {
            upsert: true
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
    return id;
};

/** Serializa solicitudes del mismo usuario. Un conflicto transaccional obliga a leer de nuevo sus acumulados. */
export const acquireRiskLock = async (clientId, websiteUsernameId, mongoSession) => {
    const result = await WithdrawalRiskLock.updateOne({
        _id: hash([clientId, websiteUsernameId])
    }, {
        $inc: {
            revision: 1
        }
    }, {
        session: mongoSession
    });
    if (result.matchedCount !== 1) {
        const error = new Error("No fue posible coordinar la evaluación del retiro.");
        error.status = 503;
        error.code = "RISK_LOCK_REQUIRED";
        throw error;
    }
};

/** Consulta la política vigente del comercio; no inventa una configuración activada si todavía no existe. */
export const getRiskPolicy = async (clientId, mongoSession = null) => {
    const record = await MerchantRiskPolicy.findOne({
        clientId
    }).session(mongoSession).lean();
    if (record) {
        // La URL de políticas antiguas ya no forma parte del contrato.
        const { pldPrivacyNoticeUrl, ...settings } = record.settings;
        return { ...record, settings: {
            ...defaultWithdrawalIdentityPolicy(), ...settings,
            identityMatchMode: resolveIdentityMatchMode(settings.identityMatchMode),
            withdrawalIdentityServices: { ...defaultWithdrawalIdentityServices(), ...(settings.withdrawalIdentityServices || {}) }
        } };
    }
    return {
        clientId,
        version: 0,
        settings: defaultRiskPolicy(),
        updatedBy: null,
        updatedAt: null
    };
};

/** Guarda una notificación única por evaluación que requiere aviso, revisión o rechazo. */
const saveAlert = async (transaction, evaluation, mongoSession) => {
    if (evaluation.action === "allow" || evaluation.status === "disabled") return;
    await RiskAlert.updateOne({
        clientId: transaction.clientId,
        sessionId: transaction.sessionId,
        fingerprint: evaluation.fingerprint
    }, {
        $setOnInsert: {
            clientId: transaction.clientId,
            websiteUsernameId: transaction.websiteUsernameId,
            sessionId: transaction.sessionId,
            customerName: transaction.customerName,
            fingerprint: evaluation.fingerprint,
            evaluation,
            state: "open",
            relatedDepositId: evaluation.metrics?.relatedDepositId || null,
            isFirstDeposit: evaluation.metrics?.isFirstDeposit ?? null,
            depositContext: evaluation.metrics?.depositContext || "history_unavailable",
            evidenceSource: evaluation.metrics?.rfcSource || "merchant_reported",
            relatedProfiles: evaluation.metrics?.relatedProfiles || []
        }
    }, {
        upsert: true,
        session: mongoSession,
        runValidators: true
    });
};

/** Construye una evaluación con la política y los datos efectivamente observados en la transacción. */
const evaluate = async (transaction, mongoSession) => {
    const now = new Date();
    const policy = await getRiskPolicy(transaction.clientId, mongoSession);
    const metrics = policy.settings.enabled ? await loadRiskMetrics(transaction, policy.settings, now, mongoSession) : {
        amountCents: transaction.amountCents,
        currency: transaction.currency,
        depositCents: 0,
        depositsCount: 0,
        pendingCents: 0,
        paidCents: 0,
        unknownWithdrawals: 0,
        recentRequests: 1,
        sharedPlayers: 0,
        clabesCount: 0,
        historicalPaidCount: 0,
        historicalMedianCents: null,
        periodStart: now,
        periodEnd: now,
        depositBasis: "merchant_reported"
    };
    const raw = calculateWithdrawalRisk(policy.settings, metrics);
    raw.metrics = metrics;
    const authorizations = policy.settings.enabled ? await loadRiskAuthorizations(transaction, mongoSession) : [];
    const result = applyRiskAuthorizations(raw, policy.settings, transaction, authorizations, now);
    result.customerMessage = riskSessionMessage(result.action);
    result.evaluatedAt = now;
    result.policyVersion = policy.version;
    result.policy = policy.settings;
    result.metrics = metrics;
    // Fechas del instante de lectura no cambian una decisión; sí la cambian los datos agregados o la política.
    result.fingerprint = hash([policy.version, transaction.clabe || null, result.score, result.action, metrics.amountCents, metrics.currency, metrics.depositCents, metrics.depositsCount, metrics.pendingCents, metrics.paidCents, metrics.approvedCents, metrics.accountApprovedMaxCents, metrics.unknownWithdrawals, metrics.recentRequests, metrics.sharedPlayers, metrics.clabesCount, result.status, metrics.historicalPaidCount, metrics.historicalMedianCents, metrics.sharedRfcProfiles, metrics.rfcFingerprint, metrics.sharedClabeFingerprint, metrics.sharedRfcFingerprint, metrics.sharedIpFingerprint, metrics.sharedIpProfiles, metrics.relatedDepositId, metrics.isFirstDeposit, result.rules.map(rule => [rule.code, rule.state, rule.action, rule.authorizationId || null])]);
    return result;
};

/** Devuelve el estado de sesión que corresponde al riesgo y a una revisión vigente para esa misma evidencia. */
export const riskSessionStatus = transaction => {
    if (transaction.review?.fingerprint === transaction.risk.fingerprint) {
        if (transaction.review.decision === "rejected") return "rejected";
        if (transaction.review.decision === "approved" && transaction.risk.action === "review") return "pending";
    }
    if (transaction.risk.action === "reject") return "rejected";
    if (transaction.risk.action === "review") return "review";
    return "pending";
};

/** Reabre la misma operación revisada con un permiso de portal nuevo. El pago conserva su identificador original. */
const reopenReviewed = async (transaction, values, key, db) => {
    const filter = {
        clientId: transaction.clientId,
        sessionId: transaction.sessionId
    };
    let session = await WithdrawalSession.findOne(filter).session(db);
    if (session?.portalIntentKey === key && !session.portalClosedAt && session.expiresAt > new Date()) return {
        session,
        transaction,
        reused: true
    };
    if (session?.portalIntentKey === key && session.portalClosedAt) {
        const error = new Error("Esta sesión ya se cerró. Abre el cajero nuevamente.");
        error.status = 410;
        error.code = "SESSION_CLOSED";
        throw error;
    }
    if (!session) session = new WithdrawalSession({
        clientId: values.clientId,
        websiteUsernameId: values.websiteUsernameId,
        customerName: values.customerName,
        sessionId: transaction.sessionId,
        withdrawalTransactionId: transaction._id,
        intentKey: transaction.idempotencyKey,
        requestHash: transaction.requestHash,
        withdrawalAmount: transaction.amountCents == null ? null : transaction.amountCents / 100,
        currency: transaction.currency
    });
    session.portalKey = randomUUID();
    session.portalIntentKey = key;
    session.portalClosedAt = undefined;
    session.status = "pending";
    session.pendingPldAccount = null;
    session.expiresAt = values.expiresAt;
    await session.save({
        session: db
    });
    return {
        session,
        transaction,
        reused: true
    };
};

/**
 * Abre un borrador. La confirmación de la cuenta crea el historial financiero. Idempotency-Key repetida con el mismo body recupera la misma sesión.
 * withdrawalAmount es opcional; nunca se devuelve desde las rutas públicas del portal.
  */
export const createRiskWithdrawalSession = async (values, body, suppliedKey) => {
    const money = withdrawalMoney(body);
    const deviceEvidence = normalizeDepositDeviceEvidence(body);
    const paymentMethod = body.paymentMethod === undefined ? "bank_transfer" : body.paymentMethod;
    if (paymentMethod !== "bank_transfer") {
        const error = new Error("Selecciona transferencia bancaria, el método de retiro disponible.");
        error.status = 400;
        error.code = "WITHDRAWAL_METHOD_UNAVAILABLE";
        throw error;
    }
    if (suppliedKey !== undefined && (typeof suppliedKey !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(suppliedKey))) {
        const error = new Error("Idempotency-Key debe contener de 1 a 128 caracteres alfanuméricos o . _ : -.");
        error.status = 400;
        error.code = "INVALID_IDEMPOTENCY_KEY";
        throw error;
    }
    const idempotencyKey = suppliedKey || randomUUID();
    const previousKey = body.previousIntentKey;
    if (previousKey != null && (typeof previousKey !== "string" || previousKey === idempotencyKey || !/^[A-Za-z0-9._:-]{1,128}$/.test(previousKey))) {
        const error = new Error("La referencia anterior no es válida.");
        error.status = 400;
        error.code = "INVALID_PREVIOUS_INTENT";
        throw error;
    }
    const requestHash = hash([values.clientId, values.websiteUsernameId, values.customerName, money.amountCents, money.currency]);
    await prepareRiskLock(values.clientId, values.websiteUsernameId);
    return mongoose.connection.transaction(async mongoSession => {
        await acquireRiskLock(values.clientId, values.websiteUsernameId, mongoSession);
        const owner = {
            clientId: values.clientId,
            websiteUsernameId: values.websiteUsernameId
        };
        if (await WithdrawalIntentClosure.exists(Object.assign({}, owner, {
            intentKey: idempotencyKey
        })).session(mongoSession)) {
            const error = new Error("Esta solicitud fue sustituida por una sesión más reciente.");
            error.status = 410;
            error.code = "SESSION_CLOSED";
            throw error;
        }
        if (previousKey) {
            await WithdrawalIntentClosure.updateOne(Object.assign({}, owner, {
                intentKey: previousKey
            }), {
                $set: {
                    expiresAt: new Date(Date.now() + 24 * 60 * 60_000)
                }
            }, {
                upsert: true,
                session: mongoSession
            });
        }
        const existing = await WithdrawalTransaction.findOne({
            clientId: values.clientId,
            idempotencyKey
        }).session(mongoSession);
        if (existing) {
            if (existing.requestHash !== requestHash) {
                const error = new Error("La referencia ya corresponde a otro usuario o importe.");
                error.status = 409;
                error.code = "WITHDRAWAL_IDEMPOTENCY_CONFLICT";
                throw error;
            }
            if (existing.status === "pending" && existing.review?.decision === "approved") return reopenReviewed(existing, values, idempotencyKey, mongoSession);
            const saved = await WithdrawalSession.findOne({
                sessionId: existing.sessionId,
                clientId: values.clientId
            }).session(mongoSession);
            if (!saved || saved.portalClosedAt || saved.expiresAt <= new Date()) {
                const error = new Error("La sesión original venció; su historial de retiro se conserva.");
                error.status = 410;
                error.code = "WITHDRAWAL_SESSION_EXPIRED";
                throw error;
            }
            // La entrada al portal no autoriza; las sesiones aprobadas conservan el control PLD.
            if (saved.status === "approved") {
                const profile = await WithdrawalProfile.findOne({ clientId: saved.clientId, websiteUsernameId: saved.websiteUsernameId }).session(mongoSession);
                await requireWithdrawalPld(saved.clientId, saved.websiteUsernameId, profile, saved, mongoSession);
                const account = profile?.accounts?.find(item => item.clabe === saved.selectedAccount?.clabe);
                await requireWithdrawalIdentity(saved, profile, account, mongoSession);
            }
            return {
                session: saved,
                transaction: existing,
                reused: true
            };
        }
        const draft = await WithdrawalSession.findOne({
            clientId: values.clientId,
            intentKey: idempotencyKey
        }).session(mongoSession);
        if (draft) {
            if (draft.requestHash !== requestHash) {
                const error = new Error("La referencia corresponde a otro retiro.");
                error.status = 409;
                error.code = "WITHDRAWAL_IDEMPOTENCY_CONFLICT";
                throw error;
            }
            if (draft.portalClosedAt || draft.expiresAt <= new Date()) {
                const error = new Error("Esta sesión terminó. Abre el cajero nuevamente.");
                error.status = 410;
                error.code = "SESSION_CLOSED";
                throw error;
            }
            return {
                session: draft,
                transaction: null,
                reused: true
            };
        }
        // Una revisión vigente conserva su propia operación aunque el navegador se cierre.
        const held = await WithdrawalTransaction.findOne(Object.assign({}, owner, {
            status: "review"
        })).session(mongoSession);
        if (held) {
            const error = new Error("Tu retiro sigue en revisión. Consulta su avance con el comercio.");
            error.status = 409;
            error.code = "WITHDRAWAL_UNDER_REVIEW";
            throw error;
        }
        const reviewed = await WithdrawalTransaction.findOne(Object.assign({}, owner, {
            status: "pending",
            "review.decision": "approved"
        })).session(mongoSession);
        // Solo se retoma por referencia explícita. Otra referencia representa una solicitud nueva,
        // cuyo importe y reglas se evalúan al seleccionar su cuenta; nunca reescribe el retiro anterior.
        if (reviewed && previousKey === reviewed.idempotencyKey && reviewed.amountCents === money.amountCents && reviewed.currency === money.currency) {
            return reopenReviewed(reviewed, values, idempotencyKey, mongoSession);
        }
        await WithdrawalSession.updateMany(Object.assign({}, owner, {
            intentKey: {
                $exists: true
            },
            withdrawalTransactionId: null,
            portalClosedAt: null
        }), {
            $set: {
                portalClosedAt: new Date(),
                status: "canceled"
            },
            $unset: {
                withdrawalAmount: 1
            }
        }, {
            session: mongoSession
        });
        const session = new WithdrawalSession(Object.assign({}, values, {
            intentKey: idempotencyKey,
            requestHash,
            status: "pending",
            currency: money.currency,
            withdrawalAmount: money.amountCents === null ? null : money.amountCents / 100,
            ...deviceEvidence
        }));
        await session.save({
            session: mongoSession
        });
        return {
            session,
            transaction: null,
            reused: false
        };
    }).catch(error => {
        if (error.code === 11000) {
            const withdrawalIdempotencyConflictError = new Error("La referencia del retiro ya está siendo utilizada. Consulta la sesión original antes de reintentar.");
            withdrawalIdempotencyConflictError.status = 409;
            withdrawalIdempotencyConflictError.code = "WITHDRAWAL_IDEMPOTENCY_CONFLICT";
            throw withdrawalIdempotencyConflictError;
        }
        throw error;
    });
};

/**
 * Reevalúa dentro de la transacción que autoriza la cuenta. Retorna false y persiste la revisión/rechazo sin generar billing.
 * Una sesión antigua, anterior al módulo, conserva su contrato existente.
  */
export const evaluateBeforeAccountApproval = async (session, clabe, mongoSession) => {
    if (!session.withdrawalTransactionId && !session.intentKey) return true;
    await acquireRiskLock(session.clientId, session.websiteUsernameId, mongoSession);
    let transaction;
    if (session.withdrawalTransactionId) {
        transaction = await WithdrawalTransaction.findOne({
            _id: session.withdrawalTransactionId,
            clientId: session.clientId
        }).select("+clientIp").session(mongoSession);
    } else {
        const storedSessionSignals = session._id
            ? await WithdrawalSession.findOne({ _id: session._id, clientId: session.clientId })
                .select("+clientIp")
                .session(mongoSession)
                .lean()
            : null;
        const clientIp = session.clientIp || storedSessionSignals?.clientIp || null;
        transaction = new WithdrawalTransaction({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            customerName: session.customerName,
            sessionId: session.sessionId,
            idempotencyKey: session.intentKey,
            requestHash: session.requestHash,
            amountCents: session.withdrawalAmount == null ? null : Math.round(session.withdrawalAmount * 100),
            currency: session.currency,
            paymentMethod: "bank_transfer",
            status: "pending",
            expiresAt: session.expiresAt,
            ...(clientIp ? { clientIp } : {})
        });
        session.withdrawalTransactionId = transaction._id;
        await session.save({
            session: mongoSession
        });
    }
    if (!transaction) {
        const error = new Error("No existe el historial asociado al retiro.");
        error.status = 409;
        error.code = "WITHDRAWAL_HISTORY_MISSING";
        throw error;
    }
    if (["paid", "failed", "canceled", "returned"].includes(transaction.status)) {
        const error = new Error("El retiro ya tiene un resultado financiero.");
        error.status = 409;
        error.code = "WITHDRAWAL_ALREADY_CLOSED";
        throw error;
    }
    if (transaction.review?.decision === "approved" && transaction.clabe && transaction.clabe !== clabe) {
        const error = new Error("Continúa con la cuenta que revisó el operador.");
        error.status = 409;
        error.code = "REVIEWED_ACCOUNT_CHANGED";
        throw error;
    }
    transaction.clabe = clabe;
    const result = await evaluate(transaction, mongoSession);
    if (transaction.risk?.fingerprint !== result.fingerprint) {
        transaction.risk = result;
        transaction.riskHistory.push(result);
    }
    const state = riskSessionStatus(transaction);
    transaction.status = state;
    await transaction.save({
        session: mongoSession
    });
    await WithdrawalProfile.updateOne({
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId
    }, {
        $set: {
            riskNextCheck: new Date(0),
            riskTrigger: "withdrawal_confirmed",
            riskTriggerId: session.sessionId
        }
    }, {
        session: mongoSession
    });
    await saveAlert(transaction, transaction.risk, mongoSession);
    if (state !== "pending") {
        await WithdrawalSession.updateOne({
            _id: session._id
        }, {
            $set: {
                status: state
            }
        }, {
            session: mongoSession
        });
        return false;
    }
    return true;
};

/** Confirma la autorización en el historial permanente, en la misma transacción de cuenta y billing. No registra un pago. */
export const markWithdrawalAuthorized = async (session, clabe, mongoSession) => {
    if (!session.withdrawalTransactionId) return;
    const updated = await WithdrawalTransaction.updateOne({
        _id: session.withdrawalTransactionId,
        clientId: session.clientId,
        status: "pending"
    }, {
        $set: {
            status: "approved",
            clabe,
            approvedAt: new Date()
        }
    }, {
        session: mongoSession,
        runValidators: true
    });
    if (updated.matchedCount !== 1) {
        const error = new Error("El historial cambió antes de autorizar la cuenta.");
        error.status = 409;
        error.code = "WITHDRAWAL_HISTORY_CHANGED";
        throw error;
    }
};

/** Actualiza una revisión pendiente con la política vigente; nunca reabre una autorización ya finalizada. */
export const refreshRiskDecision = async (clientId, sessionId, actor) => {
    const original = await WithdrawalTransaction.findOne({ clientId, sessionId }).lean();
    if (!original) throw Object.assign(new Error("Retiro no encontrado."), { status: 404, code: "WITHDRAWAL_NOT_FOUND" });
    await prepareRiskLock(clientId, original.websiteUsernameId);
    return mongoose.connection.transaction(async mongoSession => {
        await acquireRiskLock(clientId, original.websiteUsernameId, mongoSession);
        const transaction = await WithdrawalTransaction.findOne({ clientId, sessionId }).session(mongoSession);
        if (!["pending", "review", "rejected"].includes(transaction.status)) throw Object.assign(new Error("La autorización o el movimiento ya finalizó; su evidencia no se reescribe."), { status: 409, code: "WITHDRAWAL_ALREADY_CLOSED" });
        const before = { status: transaction.status, fingerprint: transaction.risk?.fingerprint };
        const result = await evaluate(transaction, mongoSession);
        if (result.fingerprint !== transaction.risk?.fingerprint) {
            transaction.risk = result; transaction.riskHistory.push(result);
        }
        transaction.status = riskSessionStatus(transaction);
        await transaction.save({ session: mongoSession });
        await WithdrawalSession.updateOne({ clientId, sessionId }, { $set: { status: transaction.status } }, { session: mongoSession });
        await saveAlert(transaction, result, mongoSession);
        await recordMerchantAction({ actionId: "risk-refresh:" + sessionId + ":" + result.fingerprint,
            clientId, websiteUsernameId: transaction.websiteUsernameId, sessionId, action: "risk_evaluation_refreshed",
            operator: actor.username, reason: "Reevaluación administrativa con las reglas y evidencia vigentes.",
            entityType: "withdrawal", entityId: sessionId, before,
            after: { status: transaction.status, fingerprint: result.fingerprint, userId: actor.userId, role: actor.role, evaluatedAt: result.evaluatedAt }
        }, mongoSession);
        return transaction;
    });
};
