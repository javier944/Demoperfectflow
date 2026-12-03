import { inTransaction } from "../utils/mongoTransaction.js";
import { recordProcessEvent } from "./processEvent.service.js";
import { createHash, randomUUID } from "node:crypto";
import StpPennyTest from "../models/StpPennyTest.js";
import StpCep from "../models/StpCep.js";
import StpCallback from "../models/StpCallback.js";
import ProviderQueryBudget from "../models/ProviderQueryBudget.js";
import { getStpConfig } from "../config/stp.js";
import { consultarOrdenStp } from "./stp.service.js";
import { normalizeStpEvidence } from "./stpEvidence.service.js";
import { reconcileProviderCharges } from "./bankBilling.service.js";
import { applyStpEvidence } from "./stpResult.service.js";

/** Guarda un aviso correlacionado sin confiar en sus datos de identidad ni en su supuesto resultado. */
export const receiveStpNotice = async (kind, body) => {
    if (typeof body?.empresa !== "string" || typeof body?.claveRastreo !== "string") {
        const error = new Error("Falta la empresa o referencia de la notificación.");
        error.status = 400;
        error.code = "STP_NOTICE_INVALID";
        throw error;
    }
    const attempt = await StpPennyTest.findOne({
        empresa: body.empresa,
        claveRastreo: body.claveRastreo
    });
    if (!attempt) {
        const error = new Error("No se encontró la operación de la notificación.");
        error.status = 404;
        error.code = "STP_NOTICE_UNKNOWN";
        throw error;
    }
    if (body.cuentaBeneficiario && body.cuentaBeneficiario !== attempt.clabe) {
        const error = new Error("La notificación no corresponde a la cuenta de la operación.");
        error.status = 409;
        error.code = "STP_NOTICE_CONFLICT";
        throw error;
    }
    const state = kind === "state" ? String(body.estado || "").slice(0, 20) : null;
    const fingerprint = createHash("sha256").update(JSON.stringify([attempt.id, kind, state])).digest("hex");
    await StpCallback.updateOne({
        fingerprint
    }, {
        $setOnInsert: {
            fingerprint,
            attemptId: attempt._id,
            kind,
            state,
            receivedAt: new Date()
        }
    }, {
        upsert: true
    });
    // No adelanta el presupuesto global ni cambia un estado terminal. El trabajador consulta la fuente.
    await StpPennyTest.updateOne({
        _id: attempt._id,
        status: {
            $nin: ["rejected", "cancelled", "returned"]
        }
    }, {
        $min: {
            nextQueryAt: new Date()
        }
    });
};

/** Reserva un turno global: máximo 98 consultas por hora móvil por empresa, aun con varias réplicas. */
const reserveQuery = async empresa => {
    const now = new Date();
    const id = `stp:${empresa}`;
    try {
        await ProviderQueryBudget.updateOne({
            _id: id
        }, {
            $setOnInsert: {
                nextAllowedAt: now
            }
        }, {
            upsert: true
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
    return ProviderQueryBudget.findOneAndUpdate({
        _id: id,
        nextAllowedAt: {
            $lte: now
        }
    }, {
        $set: {
            nextAllowedAt: new Date(now.getTime() + 37_000)
        }
    }, {
        new: true
    });
};

/** Consulta una sola orden pendiente. Nunca reenvía dinero; la sesión puede haber expirado. */
export const reconcileNextStpOrder = async () => {
    const config = getStpConfig();
    if (!config.enabled || !config.empresa) return false;
    const now = new Date();
    const token = randomUUID();
    const attempt = await StpPennyTest.findOneAndUpdate({
        empresa: config.empresa,
        status: {
            $in: ["sending", "uncertain", "registered", "liquidated"]
        },
        nextQueryAt: {
            $lte: now
        },
        createdAt: {
            $gte: new Date(now.getTime() - 29 * 86400_000)
        },
        $or: [{
            queryLeaseUntil: null
        }, {
            queryLeaseUntil: {
                $lt: now
            }
        }]
    }, {
        $set: {
            queryLeaseToken: token,
            queryLeaseUntil: new Date(now.getTime() + 60_000)
        }
    }, {
        new: true,
        sort: {
            nextQueryAt: 1
        }
    });
    if (!attempt) return false;
    let delay = (attempt.validationParameters?.intervalSeconds || 300) * 1000;
    if (attempt.observationUntil && new Date(attempt.observationUntil) < now) delay = Math.max(delay, 3600_000);
    try {
        if (!(await reserveQuery(config.empresa))) {
            delay = 37_000;
            return false;
        }
        const payload = await consultarOrdenStp(attempt);
        const evidence = normalizeStpEvidence(attempt, payload);
        if (!evidence) return false;
        // La reserva y la evidencia se confirman juntas. Una respuesta tardía no revierte un estado definitivo.
        const persisted = await inTransaction(async session => {
            const current = await StpPennyTest.findOne({
                _id: attempt._id,
                queryLeaseToken: token,
                queryLeaseUntil: {
                    $gt: new Date()
                }
            }).session(session);
            if (!current || ["returned", "cancelled", "rejected"].includes(current.status)) return false;
            if (current.status === "liquidated" && evidence.transferStatus === "registered") return false;
            const previous = await StpCep.findOne({
                attemptId: attempt._id
            }).select("+sello").session(session);
            // Una consulta que aún omite el CEP no borra evidencia confirmada anteriormente.
            for (const field of ["nombreCep", "rfcCep", "sello", "urlCep"]) {
                if (!evidence[field] && previous?.[field]) evidence[field] = previous[field];
            }
            await StpCep.updateOne({
                attemptId: attempt._id
            }, {
                $set: evidence
            }, {
                upsert: true,
                runValidators: true,
                session
            });
            current.stpOrderId = evidence.stpOrderId;
            current.status = evidence.transferStatus;
            current.lastErrorCode = null;
            current.activeAttempt = !["returned", "cancelled"].includes(evidence.transferStatus);
            current.queryCount += 1;
            await current.save({
                session
            });
            return true;
        });
        if (!persisted) return false;
        await reconcileProviderCharges();
        await applyStpEvidence(attempt.claveRastreo);
        await recordProcessEvent({
            eventId: `stp:${attempt.id}:${evidence.transferStatus}:${Boolean(evidence.nombreCep)}`,
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            operationId: attempt.id,
            process: "stp_penny_test",
            phase: "provider_result",
            provider: "stp",
            status: evidence.transferStatus,
            code: "STP_ORDER_RECONCILED",
            message: "PerfectFlow confirmó el estado de la orden con el servicio bancario."
        });
        if (evidence.transferStatus === "liquidated" && evidence.nombreCep && evidence.sello) {
            // Vigilar devoluciones posteriores a menor frecuencia durante el plazo de consulta.
            delay = 6 * 60 * 60_000;
        }
        return true;
    } catch (error) {
        await StpPennyTest.updateOne({
            _id: attempt._id,
            queryLeaseToken: token
        }, {
            $set: {
                lastErrorCode: error.code || "STP_RECONCILIATION_ERROR"
            }
        });
        await recordProcessEvent({
            clientId: attempt.clientId,
            websiteUsernameId: attempt.websiteUsernameId,
            operationId: attempt.id,
            process: "stp_penny_test",
            phase: "provider_query",
            provider: "stp",
            severity: "error",
            status: "uncertain",
            code: error.code || "STP_RECONCILIATION_ERROR",
            message: "Estamos confirmando el resultado de la comprobación. Evita repetir la solicitud y contacta a Cuidado al Cliente."
        });
        console.error("STP_RECONCILIATION_ERROR", {
            attemptId: attempt.id,
            code: error.code || error.name
        });
        return false;
    } finally {
        await StpPennyTest.updateOne({
            _id: attempt._id,
            queryLeaseToken: token
        }, {
            $set: {
                queryLeaseUntil: null,
                queryLeaseToken: null,
                lastQueryAt: new Date(),
                nextQueryAt: new Date(Date.now() + delay)
            }
        });
    }
};

/** Inicia el trabajo serial sin bloquear HTTP; stop evita nuevas consultas al cerrar el servidor. */
export const startStpReconciliation = () => {
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await reconcileNextStpOrder();
        } catch (error) {
            console.error("STP_WORKER_ERROR", {
                code: error.code || error.name
            });
        } finally {
            running = false;
        }
    };
    const timer = setInterval(tick, 10_000);
    timer.unref();
    void tick();
    return () => clearInterval(timer);
};
