import { prepareRiskLock, acquireRiskLock } from "./risk/withdrawalRisk.service.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { isBankAccountBlocked } from "./bankAccountControl.service.js";
import StpPennyTest from "../models/StpPennyTest.js";
import { recoverManualSessionAttempt } from "./manualAttemptRecovery.service.js";
import { randomUUID, createHash } from "node:crypto";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import { createClabeValidation, assertClabeProviderConfigured, validateClabeSubmission } from "./clabeValidation.service.js";
import { recordBillingEvent } from "./billingEvents.service.js";
import { bankBillingEventType } from "../config/billingEvents.js";
import { BANK_TIMEOUT_CODES, NON_BILLABLE_BANK_ERRORS } from "../config/bankValidationDeadline.js";
import { getDateTimeParts } from "../utils/dateTime.js";

/** Cuenta reservas enviadas o inciertas del usuario, incluyendo cualquier CLABE y origen en la ventana móvil. */
export const countRecentBankAttempts = (owner, session = null) => ProviderBillingAttempt.countDocuments({
    clientId: owner.clientId,
    websiteUsernameId: owner.websiteUsernameId,
    bankProvider: { $in: ["stp", "verificamex"] },
    createdAt: {
        $gt: new Date(Date.now() - 30 * 60_000)
    },
    $or: [{
        status: {
            $ne: "failed"
        }
    }, {
        providerResponded: true
    }]
}).session(session);

/** Extrae el identificador confirmado sin inferirlo de mensajes ni datos de otra operación. */
export const providerTrackingCode = response => {
    const data = response?.data || response || {};
    return String(data.uuid || data.trackingCode || data.id || "").trim() || null;
};

/** Factura una sola vez cuando la evidencia definitiva ya quedó aplicada. */
export const recordProviderCharge = async (attempt, mongoSession = null) => {
    if (!attempt?.id || !attempt.clientId) return null;
    if (!mongoSession) return inTransaction(session => recordProviderCharge(attempt, session));

    const owner = { id: attempt.id, clientId: attempt.clientId };
    const current = await ProviderBillingAttempt.findOne(owner).session(mongoSession);
    const eventType = current && bankBillingEventType(current.source);
    if (!current || !eventType || current.bankProvider !== "verificamex" ||
        !current.orderAccepted || !current.providerResponded || !current.trackingCode ||
        current.status !== "completed" || !current.providerEvidenceAppliedAt ||
        !["pending", "registered"].includes(current.billingState) || NON_BILLABLE_BANK_ERRORS.includes(current.errorCode)) return null;

    const event = await recordBillingEvent({
        clientId: current.clientId,
        websiteUsernameId: current.websiteUsernameId,
        clabe: current.clabe,
        paymentProcessor: current.paymentProcessor || null,
        billingKey: `bank-provider:${current.trackingCode}`,
        eventType,
        referenceType: "ProviderBillingAttempt",
        referenceId: current.trackingCode,
        accountVerificationId: current.verificationId || null,
        providerAttemptId: current.id,
        providerStatus: current.providerStatus,
        providerHttpStatus: current.providerHttpStatus,
        verificationSource: current.source,
        date: current.date,
        time: current.time
    }, mongoSession);
    await ProviderBillingAttempt.updateOne(owner, { $set: { billingState: "registered" } }, { session: mongoSession });
    return event;
};

/** Recibe el rastreo tardío sin reabrir un intento vencido ni sustituir un resultado aplicado. */
const updateUnresolvedAttempt = async (attempt, values) => {
    const owner = { id: attempt.id, clientId: attempt.clientId, providerEvidenceAppliedAt: null };
    const updated = await ProviderBillingAttempt.updateOne({
        ...owner, billingState: { $in: ["pending", "uncertain"] }
    }, { $set: values });
    if (updated.matchedCount === 1) return;

    const accepted = {
        trackingCode: values.trackingCode,
        bankProvider: values.bankProvider,
        orderAccepted: values.orderAccepted,
        providerResponded: values.providerResponded
    };
    if (accepted.trackingCode && accepted.orderAccepted === true) {
        await ProviderBillingAttempt.updateOne({ ...owner, billingState: "not_billable" }, { $set: accepted });
    }
};

/** Si una escritura falla, repite la persistencia local de la respuesta. */
const saveAttemptResponse = async (attempt, values) => {
    try {
        await updateUnresolvedAttempt(attempt, values);
    } catch {
        await updateUnresolvedAttempt(attempt, values);
    }
};

/**
 * Identifica el reenvío de la misma operación dentro del comercio y jugador.
 * La clave no cambia cuando el usuario recarga el portal o repite el clic.
 * Una referencia administrativa nueva representa otro intento explícito, no un reintento HTTP.
  */
export const providerOperationKey = (clabe, context) => {
    return createHash("sha256").update(JSON.stringify([context.clientId, context.websiteUsernameId, context.source, context.operationReference, clabe])).digest("hex");
};

/** Adjunta identificadores seguros al error; no expone encabezados ni datos crudos del proveedor. */

/**
 * Recupera el seguimiento o el error previo, sin efectuar otro POST ni generar consumo.
 * Se conserva el UUID del proveedor incluso si falló la creación local de la verificación.
  */
const replayAttempt = attempt => {
    if (BANK_TIMEOUT_CODES.includes(attempt.errorCode)) {
        throw Object.assign(new Error("La validación bancaria venció. Consulta el estado antes de iniciar otra comprobación."), {
            status: 409, code: attempt.errorCode, attemptId: attempt.id,
            trackingCode: attempt.trackingCode || null, reconciliationRequired: false
        });
    }
    if (attempt.trackingCode) {
        const result = {
            data: {
                uuid: attempt.trackingCode,
                status: attempt.providerStatus || "PENDING",
                provider: attempt.bankProvider,
                primaryProvider: attempt.providerPolicy?.primaryProvider || null,
                providerPolicyVersion: attempt.providerPolicy?.version ?? null,
                fallbackUsed: attempt.fallbackUsed === true
            }
        };
        Object.defineProperty(result, "billingAttemptId", {
            value: attempt.id
        });
        Object.defineProperty(result, "replayed", {
            value: true
        });
        return result;
    }
    if (attempt.status === "failed") {
        const error = new Error(attempt.errorMessage || "La operación anterior terminó con un error del proveedor. No se envió otra consulta.");
        error.code = attempt.errorCode || attempt.providerStatus || "BANK_VERIFICATION_ERROR";
        error.status = attempt.errorHttpStatus || 502;
        error.attemptId = attempt.id;
        error.trackingCode = attempt.trackingCode || null;
        error.providerHttpStatus = attempt.providerHttpStatus || null;
        error.providerResponded = attempt.providerResponded === true;
        error.reconciliationRequired = attempt.status !== "failed";
        throw error;
    }
    const error = new Error("Esta operación ya fue enviada y requiere seguimiento o conciliación. No se envió otra consulta.");
    error.code = "VALIDATION_RECONCILIATION_REQUIRED";
    error.status = 409;
    error.attemptId = attempt.id;
    error.trackingCode = attempt.trackingCode || null;
    error.providerHttpStatus = attempt.providerHttpStatus || null;
    error.providerResponded = attempt.providerResponded === true;
    error.reconciliationRequired = attempt.status !== "failed";
    throw error;
};

/**
 * Envía una consulta bancaria como máximo una vez por operación.
 * Guarda primero la reserva. Al recuperar un fallo solo repara escrituras o devuelve
 * el seguimiento anterior. La respuesta bancaria nunca depende del éxito de facturación.
  */
export const createBillableClabeValidation = async (clabe, context) => {
    // Validar el origen antes de reservar o llamar al proveedor evita cobrar evidencias importadas.
    if (!bankBillingEventType(context?.source)) {
        const error = new Error("El origen no corresponde a una consulta bancaria facturable.");
        error.code = "INVALID_BILLING_SOURCE";
        error.status = 400;
        throw error;
    }
    const query = String(clabe || "").trim();
    if (await isBankAccountBlocked(context.clientId, query)) {
        const error = new Error("Esta cuenta está bloqueada. Contacta a Cuidado al Cliente.");
        error.status = 423;
        error.code = "ACCOUNT_BLOCKED";
        throw error;
    }
    if (!context?.clientId || !context?.websiteUsernameId || !context?.operationReference) {
        const error = new Error("Falta la referencia estable del comercio, cliente u operación bancaria.");
        error.code = "BILLING_CONTEXT_REQUIRED";
        error.status = 400;
        throw error;
    }
    const scope = {
        clientId: context.clientId,
        websiteUsernameId: context.websiteUsernameId,
        clabe: query,
        source: context.source,
        operationReference: context.operationReference
    };
    // Incluye intentos anteriores a operationKey, sin duplicar operaciones del archivo previo.
    const previous = await ProviderBillingAttempt.findOne(scope).sort({
        createdAt: -1
    });
    if (previous) {
        if (!["stp", "verificamex"].includes(previous.bankProvider)) {
            const error = new Error("El intento pertenece a la integración anterior y requiere revisión.");
            error.code = "BANK_LEGACY_ATTEMPT_REVIEW";
            error.status = 409;
            error.attemptId = previous.id;
            error.trackingCode = previous.trackingCode || null;
            error.providerHttpStatus = previous.providerHttpStatus || null;
            error.providerResponded = previous.providerResponded === true;
            error.reconciliationRequired = previous.status !== "failed";
            throw error;
        }
        return replayAttempt(previous);
    }
    const providerPolicy = await assertClabeProviderConfigured(context.providerPolicy);
    validateClabeSubmission(query, context, providerPolicy);
    const now = getDateTimeParts();
    const sessionModel = context.source === "manual" ? AccountVerificationSession : context.source === "withdrawal" ? WithdrawalSession : null;
    await prepareRiskLock(context.clientId, context.websiteUsernameId);
    let countedSession = false;
    let attempt;
    try {
        attempt = await inTransaction(async mongoSession => {
            await acquireRiskLock(context.clientId, context.websiteUsernameId, mongoSession);
            // Un reenvío concurrente recupera la operación reservada antes de comprobar el cupo.
            const duplicate = await ProviderBillingAttempt.exists(scope).session(mongoSession);
            if (duplicate) {
                const error = new Error("Operación ya registrada.");
                error.code = 11000;
                throw error;
            }
            const inProgress = await ProviderBillingAttempt.findOne({
                clientId: context.clientId,
                websiteUsernameId: context.websiteUsernameId,
                clabe: query,
                activeClaim: true
            }).session(mongoSession);
            if (inProgress) {
                const error = new Error("Estamos confirmando el resultado de la comprobación. Evita repetirla y contacta a Cuidado al Cliente.");
                error.code = "VALIDATION_RECONCILIATION_REQUIRED";
                error.status = 409;
                error.attemptId = inProgress.id;
                error.trackingCode = inProgress.trackingCode || null;
                error.providerHttpStatus = inProgress.providerHttpStatus || null;
                error.providerResponded = inProgress.providerResponded === true;
                error.reconciliationRequired = inProgress.status !== "failed";
                throw error;
            }
            const count = await countRecentBankAttempts(context, mongoSession);
            if (count >= 5) {
                const error = new Error("Ya realizaste cinco comprobaciones bancarias en los últimos 30 minutos. Espera antes de volver a intentarlo.");
                error.status = 429;
                error.code = "BANK_ATTEMPT_LIMIT";
                throw error;
            }
            if (sessionModel) {
                const claimed = await sessionModel.findOneAndUpdate({
                    sessionId: context.operationReference,
                    clientId: context.clientId,
                    websiteUsernameId: context.websiteUsernameId,
                    expiresAt: {
                        $gt: new Date()
                    },
                    portalClosedAt: null
                }, {
                    $inc: {
                        bankAttempts: 1
                    }
                }, {
                    new: true,
                    session: mongoSession
                });
                if (!claimed) {
                    const error = new Error("La sesión terminó. Abre una nueva para continuar.");
                    error.status = 423;
                    error.code = "SESSION_CLOSED";
                    throw error;
                }
                countedSession = true;
            }
            const values = Object.assign({}, scope, {
                bankProvider: providerPolicy.primaryProvider,
                providerPolicy,
                id: randomUUID(),
                operationKey: providerOperationKey(query, context),
                requestId: context.requestId || null,
                verificationId: context.verificationId || null,
                expectedBeneficiaryName: context.expectedBeneficiaryName || null,
                transactionId: context.transactionId || null,
                paymentProcessor: context.paymentProcessor || null,
                date: now.date,
                time: now.time
            });
            const rows = await ProviderBillingAttempt.create([values], {
                session: mongoSession
            });
            return rows[0];
        });
    } catch (error) {
        if (error.code !== 11000) {
            throw error;
        }
        const sameOperation = await ProviderBillingAttempt.findOne(scope);
        if (sameOperation) {
            return replayAttempt(sameOperation);
        }
        const active = await ProviderBillingAttempt.findOne({
            clientId: context.clientId,
            websiteUsernameId: context.websiteUsernameId,
            clabe: query,
            activeClaim: true
        });
        const _previousAttempt = active || {
            id: null
        };
        const attemptFailure = new Error("Ya existe una consulta bancaria en proceso para esta cuenta. No se envió otro POST.");
        attemptFailure.code = "VALIDATION_RECONCILIATION_REQUIRED";
        attemptFailure.status = 409;
        attemptFailure.attemptId = _previousAttempt.id;
        attemptFailure.trackingCode = _previousAttempt.trackingCode || null;
        attemptFailure.providerHttpStatus = _previousAttempt.providerHttpStatus || null;
        attemptFailure.providerResponded = _previousAttempt.providerResponded === true;
        attemptFailure.reconciliationRequired = _previousAttempt.status !== "failed";
        throw attemptFailure;
    }
    let response;
    try {
        response = await createClabeValidation(query, Object.assign({}, context, {
            operationKey: attempt.operationKey,
            billingAttemptId: attempt.id,
            providerPolicy
        }));
    } catch (error) {
        const confirmed = error.providerResponded === true;
        // Falló antes de enviarse al banco: formato/configuración no gastan un intento financiero.
        if (countedSession && error.reconciliationRequired === false && !confirmed) {
            await sessionModel.updateOne({
                sessionId: context.operationReference,
                clientId: context.clientId,
                bankAttempts: {
                    $gt: 0
                }
            }, {
                $inc: {
                    bankAttempts: -1
                }
            });
        }
        const uncertain = error.reconciliationRequired !== false;
        error.attemptId = attempt.id;
        error.reconciliationRequired = uncertain;
        const when = getDateTimeParts();
        try {
            await saveAttemptResponse(attempt, {
                ...(error.trackingCode ? { trackingCode: error.trackingCode, bankProvider: error.bankProvider || attempt.bankProvider, orderAccepted: true } : {}),
                providerResponded: confirmed,
                providerHttpStatus: error.providerHttpStatus || null,
                providerStatus: error.code || error.name,
                errorCode: error.code || "BANK_VERIFICATION_ERROR",
                errorMessage: error.message,
                errorHttpStatus: error.status || 502,
                errorDate: when.date,
                errorTime: when.time,
                status: uncertain ? "uncertain" : "failed",
                billingState: uncertain ? "uncertain" : "not_billable",
                activeClaim: uncertain
            });
        } catch (billingError) {
            console.error("PROVIDER_BILLING_PENDING", {
                attemptId: attempt.id,
                requestId: context.requestId,
                code: billingError.code || billingError.name
            });
        }
        throw error;
    }
    const data = response.data || response;
    const status = String(data.status || "ACCEPTED").toUpperCase();
    try {
        await saveAttemptResponse(attempt, {
            bankProvider: data.provider || attempt.bankProvider,
            fallbackUsed: data.fallbackUsed === true,
            trackingCode: providerTrackingCode(response),
            orderAccepted: true,
            providerResponded: true,
            providerStatus: status,
            status: "accepted",
            billingState: "pending",
            activeClaim: true
        });
    } catch (billingError) {
        console.error("PROVIDER_BILLING_PENDING", {
            attemptId: attempt.id,
            requestId: context.requestId,
            code: billingError.code || billingError.name
        });
    }
    Object.defineProperty(response, "billingAttemptId", {
        value: attempt.id,
        enumerable: false
    });
    return response;
};

/** Asocia el resultado definitivo al intento aceptado y registra su único cargo. */
export const recordVerificationCharge = async (verification, now = getDateTimeParts(), mongoSession = null, providerStatus = null) => {
    if (verification.bankProvider !== "verificamex" || !bankBillingEventType(verification.source) ||
        !verification.trackingCode || !["verified", "review", "rejected", "error"].includes(verification.status) ||
        NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode)) return null;
    if (!mongoSession) return inTransaction(session => recordVerificationCharge(verification, now, session, providerStatus));

    const attempt = await ProviderBillingAttempt.findOne({
        clientId: verification.clientId,
        websiteUsernameId: verification.websiteUsernameId,
        bankProvider: verification.bankProvider,
        source: verification.source,
        clabe: verification.clabe,
        trackingCode: verification.trackingCode,
        orderAccepted: true
    }).session(mongoSession);
    if (!attempt || attempt.billingState === "not_billable" || NON_BILLABLE_BANK_ERRORS.includes(attempt.errorCode)) return null;

    const recoveredStatus = providerStatus || attempt.providerStatus || verification.status;
    await ProviderBillingAttempt.updateOne({ id: attempt.id, clientId: attempt.clientId }, {
        $set: {
            verificationId: verification._id,
            providerResponded: true,
            billingState: attempt.billingState === "registered" ? "registered" : "pending",
            providerStatus: recoveredStatus,
            providerEvidenceAppliedAt: attempt.providerEvidenceAppliedAt || new Date(),
            activeClaim: false,
            status: "completed"
        }
    }, { session: mongoSession });
    const event = await recordProviderCharge(attempt, mongoSession);
    if (!event) return null;

    // Completar metadatos conserva la clave, la cantidad y el tipo del cargo original.
    await event.updateOne({
        $set: {
            accountVerificationId: verification._id,
            providerStatus: recoveredStatus,
            ...(verification.paymentProcessor ? { paymentProcessor: verification.paymentProcessor } : {})
        }
    }, { session: mongoSession });
    return event;
};

/** Repara únicamente cargos con evidencia confirmada. No llama al proveedor ni reenvía validaciones. */
export const reconcileProviderCharges = async () => {
    // Recupera una aceptación persistida por STP sin reenviar dinero ni inferirla de un HTTP.
    const stpAttempts = await ProviderBillingAttempt.find({
        bankProvider: "stp",
        orderAccepted: false
    }).limit(200);
    for (const attempt of stpAttempts) {
        const order = await StpPennyTest.findOne({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            clabe: attempt.clabe,
            idempotencyKey: {
                $in: [attempt.operationKey, attempt.operationReference]
            },
            stpOrderId: {
                $ne: null
            }
        });
        if (!order?.stpOrderId) continue;
        await updateUnresolvedAttempt(attempt, {
            bankProvider: "stp",
            orderAccepted: true,
            providerResponded: true,
            trackingCode: order.claveRastreo,
            status: "accepted",
            billingState: "pending",
            providerStatus: "ACCEPTED"
        });
    }

    // Operaciones nuevas: el identificador aceptado y el proveedor se guardaron antes de responder al controlador.
    const acceptedLinks = await ProviderBillingAttempt.find({ orderAccepted: true, trackingCode: { $type: "string", $ne: "" }, verificationId: { $ne: null } }).sort({ updatedAt: -1 }).limit(200);
    for (const accepted of acceptedLinks) {
        await AccountVerification.updateOne({ _id: accepted.verificationId, clientId: accepted.clientId, websiteUsernameId: accepted.websiteUsernameId, clabe: accepted.clabe,
            status: { $in: ["initiating", "error"] },
             errorCode: { $nin: NON_BILLABLE_BANK_ERRORS },
            bankEvidenceConfirmed: false, trackingCode: null
        }, { $set: { trackingCode: accepted.trackingCode, bankProvider: accepted.bankProvider, providerPolicy: accepted.providerPolicy, fallbackUsed: accepted.fallbackUsed, providerBillingAttemptId: accepted.id, status: "pending", reconciliationRequired: false } });
    }

    // Si el banco respondió y el guardado comercial falló, la verificación puede
    // conservar su UUID y el vínculo al intento. Recuperamos solo esa evidencia exacta.
    const incomplete = await ProviderBillingAttempt.find({
        providerResponded: false,
        billingState: {
            $in: ["pending", "uncertain"]
        }
    }).sort({
        createdAt: 1
    }).limit(200);
    for (const attempt of incomplete) {
        const verification = await AccountVerification.findOne({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            clabe: attempt.clabe,
            providerBillingAttemptId: attempt.id,
            trackingCode: {
                $type: "string",
                $ne: ""
            }
        });
        if (!verification) {
            // Una sesión pudo conservar la respuesta aunque fallara la escritura del intento.
            const session = await AccountVerificationSession.findOne({
                clientId: attempt.clientId,
                websiteUsernameId: attempt.websiteUsernameId,
                clabe: attempt.clabe,
                providerBillingAttemptId: attempt.id
            });
            if (session?.trackingCode) {
                await updateUnresolvedAttempt(attempt, {
                    trackingCode: session.trackingCode,
                    providerResponded: true,
                    status: "accepted",
                    billingState: "pending",
                    activeClaim: true
                });
            }
            continue;
        }
        const pending = verification.status === "pending";
        await updateUnresolvedAttempt(attempt, {
            trackingCode: verification.trackingCode,
            verificationId: verification._id,
            providerResponded: true,
            orderAccepted: attempt.orderAccepted === true,
            providerStatus: verification.status,
            status: pending ? "accepted" : "completed",
            activeClaim: pending,
            billingState: "pending"
        });
    }
    // Recuperar asociaciones de sesiones manuales que quedaron sin AccountVerification.
    const orphanAttempts = await ProviderBillingAttempt.find({
        source: "manual",
        trackingCode: {
            $type: "string",
            $ne: ""
        },
        verificationId: null
    }).sort({
        createdAt: 1
    }).limit(200);
    for (const attempt of orphanAttempts) {
        try {
            const session = await AccountVerificationSession.findOne({
                sessionId: attempt.operationReference,
                clientId: attempt.clientId,
                websiteUsernameId: attempt.websiteUsernameId
            });
            if (session && (!session.clabe || session.clabe === attempt.clabe)) {
                await recoverManualSessionAttempt(session);
            }
        } catch (error) {
            console.error("MANUAL_LINK_RECOVERY_PENDING", {
                attemptId: attempt.id,
                code: error.code || error.name
            });
        }
    }

    // También revisa verificaciones que quedaron marcadas para recuperar facturación.
    const unresolvedVerifications = await AccountVerification.find({
        billingRecoveryPending: true,
        errorCode: { $nin: NON_BILLABLE_BANK_ERRORS },
        status: { $in: ["verified", "review", "rejected", "error"] }
    }).limit(200);
    for (const verification of unresolvedVerifications) {
        try {
            await recordVerificationCharge(verification);
            await AccountVerification.updateOne({
                _id: verification._id
            }, {
                $set: {
                    billingRecoveryPending: false
                }
            });
        } catch (error) {
            console.error("VERIFICATION_CHARGE_RECOVERY_PENDING", {
                verificationId: String(verification._id),
                code: error.code || error.name
            });
        }
    }
    const attempts = await ProviderBillingAttempt.find({
        bankProvider: "verificamex",
        providerResponded: true,
        orderAccepted: true,
        status: "completed",
        billingState: "pending"
    }).sort({
        createdAt: 1
    }).limit(200);
    let repaired = 0;
    for (const attempt of attempts) {
        try {
            let event;
            if (attempt.providerEvidenceAppliedAt) {
                event = await recordProviderCharge(attempt);
            } else if (attempt.verificationId) {
                // Las versiones anteriores no marcaban cuándo se aplicó la evidencia de STP.
                const verification = await AccountVerification.findOne({
                    _id: attempt.verificationId,
                    clientId: attempt.clientId,
                    websiteUsernameId: attempt.websiteUsernameId,
                    clabe: attempt.clabe,
                    $or: [{ bankEvidenceConfirmed: true }, {
                        errorCode: { $in: ["STP_TRANSFER_NOT_COMPLETED", "VERIFICAMEX_VALIDATION_NOT_COMPLETED"] }
                    }]
                });
                if (verification) event = await recordVerificationCharge(verification);
            }
            if (event) {
                repaired += 1;
            }
        } catch (error) {
            console.error("PROVIDER_CHARGE_RETRY_FAILED", {
                attemptId: attempt.id,
                code: error.code || error.name
            });
        }
    }
    return {
        examined: attempts.length,
        repaired
    };
};

/** Inicia recuperación comercial periódica independiente del polling bancario. */
export const startProviderBillingReconciliation = () => {
    let running = false;
    const run = async () => {
        if (running) {
            return;
        }
        running = true;
        try {
            await reconcileProviderCharges();
        } catch (error) {
            console.error("PROVIDER_CHARGE_RECOVERY_FAILED", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    };
    void run();
    const timer = setInterval(run, 60000);
    timer.unref?.();
    return () => clearInterval(timer);
};
