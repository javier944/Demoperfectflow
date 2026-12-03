import { BANK_TIMEOUT_CODES, NON_BILLABLE_BANK_ERRORS } from "../config/bankValidationDeadline.js";
import { randomUUID } from "node:crypto";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import AccountVerification from "../models/AccountVerification.js";
import VerificamexEvidence from "../models/VerificamexEvidence.js";
import { getVerificamexValidation, normalizeVerificamexEvidence } from "./verificamex.service.js";
import { applyVerificamexEvidence } from "./verificamexResult.service.js";
import { recordProcessEvent } from "./processEvent.service.js";
import { reconcileProviderCharges } from "./bankBilling.service.js";

/**
  * Reserva un UUID pendiente. No consulta la política nueva: apagar el proveedor no abandona sus operaciones.
  * Una falla GET deja el estado pendiente. Un estado desconocido o un timeout nunca provoca otro POST.
  */
export const reconcileNextVerificamexValidation = async () => {
    const now = new Date();
    const token = randomUUID();
    const attempt = await ProviderBillingAttempt.findOneAndUpdate({
        bankProvider: "verificamex",
        orderAccepted: true,
        providerEvidenceAppliedAt: null,
        trackingCode: {
            $type: "string",
            $ne: ""
        },
        providerNextQueryAt: {
            $lte: now
        },
        $or: [{
            providerQueryLeaseUntil: null
        }, {
            providerQueryLeaseUntil: {
                $lt: now
            }
        }]
    }, {
        $set: {
            providerQueryLeaseUntil: new Date(now.getTime() + 120000),
            providerQueryLeaseToken: token
        }
    }, {
        new: true,
        sort: {
            providerNextQueryAt: 1
        }
    });
    if (!attempt) return false;
    const parameters = attempt.providerPolicy?.providers?.verificamex || {
        timeoutSeconds: 15,
        intervalSeconds: 5,
        observationMinutes: 30
    };
    let delay = Math.max(parameters.intervalSeconds, process.env.VERIFICAMEX_WEBHOOK_URL ? 60 : 0) * 1000;
    if (attempt.providerObservationUntil && new Date(attempt.providerObservationUntil) < now) delay = Math.max(delay, 300000);
    try {
        // Repara el vínculo local exacto cuando el POST fue aceptado pero el controlador no pudo guardar su respuesta.
        if (attempt.verificationId) await AccountVerification.updateOne({
            _id: attempt.verificationId,
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            clabe: attempt.clabe,
            status: {
                $in: ["initiating", "pending", "error"]
            },
            bankEvidenceConfirmed: false,
            errorCode: { $nin: NON_BILLABLE_BANK_ERRORS },
            $or: [{
                trackingCode: null
            }, {
                trackingCode: attempt.trackingCode
            }]
        }, {
            $set: {
                bankProvider: "verificamex",
                providerPolicy: attempt.providerPolicy,
                fallbackUsed: attempt.fallbackUsed,
                trackingCode: attempt.trackingCode,
                providerBillingAttemptId: attempt.id,
                status: "pending",
                reconciliationRequired: false
            }
        });
        // Un resultado ya persistido se aplica sin repetir siquiera el GET.
        const existingEvidence = await VerificamexEvidence.findOne({
            attemptId: attempt.id
        });
        const terminalStored = existingEvidence && ["FINISHED", "FINALIZADO", "FAILED", "ERROR", "CANCELLED", "CANCELED"].includes(existingEvidence.status) && ((existingEvidence.beneficiaryName && existingEvidence.clabe) || !["FINISHED", "FINALIZADO"].includes(existingEvidence.status));
        if (!terminalStored) {
            const payload = await getVerificamexValidation(attempt.trackingCode, parameters);
            const evidence = normalizeVerificamexEvidence(payload);
            if (evidence.trackingCode !== attempt.trackingCode) {
                const error = new Error("La respuesta del servicio bancario no corresponde al UUID reservado.");
                error.code = "VERIFICAMEX_TRACKING_MISMATCH";
                throw error;
            }
            await VerificamexEvidence.updateOne({
                attemptId: attempt.id
            }, {
                $set: {
                    ...evidence,
                    attemptId: attempt.id,
                    clientId: attempt.clientId,
                    websiteUsernameId: attempt.websiteUsernameId,
                    source: "authenticated_provider_query",
                    receivedAt: new Date()
                }
            }, {
                upsert: true,
                runValidators: true
            });
        }
        await reconcileProviderCharges();
        const verification = await applyVerificamexEvidence(attempt.id);
        if (verification) await recordProcessEvent({
            eventId: `verificamex:${attempt.id}:result`,
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            requestId: attempt.requestId,
            operationId: attempt.id,
            provider: "verificamex",
            process: "bank_validation",
            phase: BANK_TIMEOUT_CODES.includes(verification.errorCode) ? "late_provider_result" : "provider_result",
            status: verification.status,
            severity: BANK_TIMEOUT_CODES.includes(verification.errorCode) ? "info" : verification.status === "error" ? "error" : "info",
            code: BANK_TIMEOUT_CODES.includes(verification.errorCode) ? "LATE_PROVIDER_EVIDENCE" : verification.errorCode || "VERIFICAMEX_RESULT_EVALUATED",
            message: BANK_TIMEOUT_CODES.includes(verification.errorCode)
                ? "Se recibió evidencia después del límite; la cuenta no se aprobó automáticamente."
                : verification.errorMessage || "El servicio bancario aportó la evidencia bancaria; PerfectFlow aplicó las comparaciones de nombre, RFC y cuenta."
        });
        return Boolean(verification);
    } catch (error) {
        delay = Math.max(delay, 30000);
        await ProviderBillingAttempt.updateOne({
            id: attempt.id,
            providerQueryLeaseToken: token
        }, {
            $set: {
                providerQueryLastError: error.code || "VERIFICAMEX_QUERY_ERROR"
            }
        });
        await recordProcessEvent({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            requestId: attempt.requestId,
            operationId: attempt.id,
            provider: "verificamex",
            process: "bank_validation",
            phase: "provider_query",
            severity: "error",
            status: "pending",
            code: error.code || "VERIFICAMEX_QUERY_ERROR",
            message: error.message,
            httpStatus: error.providerHttpStatus || null
        });
        console.error("VERIFICAMEX_RECONCILIATION_ERROR", {
            attemptId: attempt.id,
            code: error.code,
            message: error.message
        });
        return false;
    } finally {
        await ProviderBillingAttempt.updateOne({
            id: attempt.id,
            providerQueryLeaseToken: token
        }, {
            $set: {
                providerNextQueryAt: new Date(Date.now() + delay),
                providerQueryLeaseUntil: null,
                providerQueryLeaseToken: null
            }
        });
    }
};

/** Trabajador serial con reserva persistente: admite varias instancias sin consultar simultáneamente el mismo UUID. */
export const startVerificamexReconciliation = () => {
    let running = false;
    let stopped = false;
    const tick = async () => {
        if (running || stopped) return;
        running = true;
        try {
            await reconcileNextVerificamexValidation();
        } catch (error) {
            console.error("VERIFICAMEX_WORKER_ERROR", {
                code: error.code,
                message: error.message
            });
        } finally {
            running = false;
        }
    };
    const timer = setInterval(tick, 1000);
    timer.unref();
    void tick();
    return () => {
        stopped = true;
        clearInterval(timer);
    };
};
