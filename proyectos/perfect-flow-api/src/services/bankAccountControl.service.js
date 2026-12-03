import { createHash } from "node:crypto";
import mongoose from "mongoose";
import BankAccountControl from "../models/BankAccountControl.js";
import { recordMerchantAction } from "./merchantAction.service.js";
/** Identifica una CLABE dentro del comercio; no bloquea cuentas de otros clientes de PerfectFlow. */
const controlId = (clientId, clabe) => createHash("sha256").update(JSON.stringify([clientId, clabe])).digest("hex");

/** Prepara el registro de coordinación sin tomar una decisión administrativa. */
export const prepareBankAccountControl = async (clientId, clabe) => {
    try {
        await BankAccountControl.updateOne({
            _id: controlId(clientId, clabe)
        }, {
            $setOnInsert: {
                clientId,
                clabe,
                blocked: false,
                version: 0,
                revision: 0
            }
        }, {
            upsert: true
        });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
};

/** Consulta el bloqueo; no cambia la evidencia histórica ni el resultado original del proveedor. */
export const isBankAccountBlocked = async (clientId, clabe) => {
    return Boolean(await BankAccountControl.exists({
        clientId,
        clabe,
        blocked: true
    }));
};

/**
 * Serializa autorización y bloqueo en la misma CLABE. Se llama dentro de la transacción de retiro.
 * Un conflicto obliga a MongoDB a reintentar y leer el bloqueo más reciente.
  */
export const assertBankAccountAvailable = async (clientId, clabe, session) => {
    const control = await BankAccountControl.findOneAndUpdate({
        _id: controlId(clientId, clabe)
    }, {
        $inc: {
            revision: 1
        }
    }, {
        new: true,
        session
    });
    if (!control) {
        const error = new Error("La cuenta necesita una nueva comprobación antes de continuar.");
        error.status = 409;
        error.code = "ACCOUNT_CONTROL_REQUIRED";
        throw error;
    }
    if (control.blocked) {
        const error = new Error("Esta cuenta no está disponible para retirar. Contacta a Cuidado al Cliente del comercio.");
        error.status = 403;
        error.code = "ACCOUNT_BLOCKED";
        throw error;
    }
};

/** Bloquea o desbloquea con motivo, operador y control de versión; registra antes y después atómicamente. */
export const setBankAccountBlock = async (clientId, body, operator) => {
    const clabe = typeof body.clabe === "string" ? body.clabe.trim() : "";
    if (!/^\d{18}$/.test(clabe) || typeof body.blocked !== "boolean" || !Number.isInteger(body.version) || body.version < 0) {
        const error = new Error("Indica CLABE de 18 dígitos, bloqueo y versión consultada.");
        error.status = 400;
        error.code = "INVALID_ACCOUNT_CONTROL";
        throw error;
    }
    if (typeof body.reason !== "string" || body.reason.trim().length < 10 || body.reason.length > 500) {
        const error = new Error("Explica el motivo con entre 10 y 500 caracteres.");
        error.status = 400;
        error.code = "DECISION_REASON_REQUIRED";
        throw error;
    }
    await prepareBankAccountControl(clientId, clabe);
    return mongoose.connection.transaction(async session => {
        const previous = await BankAccountControl.findById(controlId(clientId, clabe)).session(session).lean();
        if (previous.blocked === body.blocked && previous.reason === body.reason.trim() && previous.updatedBy === operator) return previous;
        const current = await BankAccountControl.findOneAndUpdate({
            _id: previous._id,
            version: body.version
        }, {
            $set: {
                blocked: body.blocked,
                reason: body.reason.trim(),
                updatedBy: operator,
                decidedAt: new Date()
            },
            $inc: {
                version: 1,
                revision: 1
            }
        }, {
            new: true,
            session,
            runValidators: true
        });
        if (!current) {
            const error = new Error("Otro operador modificó el bloqueo. Consulta el estado actual antes de decidir.");
            error.status = 409;
            error.code = "ACCOUNT_CONTROL_CHANGED";
            throw error;
        }
        await recordMerchantAction({
            actionId: `account:${current._id}:${current.version}`,
            clientId,
            action: body.blocked ? "clabe_blocked" : "clabe_unblocked",
            operator,
            reason: body.reason.trim(),
            entityType: "bank_account",
            entityId: current._id,
            clabe,
            before: {
                blocked: previous.blocked,
                reason: previous.reason,
                version: previous.version
            },
            after: {
                blocked: current.blocked,
                reason: current.reason,
                version: current.version
            }
        }, session);
        return current;
    });
};

/** Lista controles de cuenta del comercio y permite consultar una CLABE antes de decidir. */
export const listBankAccountControls = async (clientId, query) => {
    const filter = {
        clientId
    };
    if (query.clabe !== undefined) {
        if (typeof query.clabe !== "string" || !/^\d{18}$/.test(query.clabe)) {
            const error = new Error("Revisa la CLABE de 18 dígitos.");
            error.status = 400;
            error.code = "INVALID_CLABE";
            throw error;
        }
        filter.clabe = query.clabe;
    } else filter.version = {
        $gt: 0
    };
    if (query.blocked !== undefined) {
        if (!["true", "false"].includes(query.blocked)) {
            const error = new Error("Selecciona bloqueadas o desbloqueadas.");
            error.status = 400;
            error.code = "INVALID_FILTER";
            throw error;
        }
        filter.blocked = query.blocked === "true";
    }
    const page = Number(query.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
        const error = new Error("Página inválida.");
        error.status = 400;
        error.code = "INVALID_PAGE";
        throw error;
    }
    const rows = await BankAccountControl.find(filter).sort({
        decidedAt: -1,
        _id: -1
    }).skip((page - 1) * 25).limit(25).lean();
    return {
        rows,
        page,
        limit: 25,
        total: await BankAccountControl.countDocuments(filter)
    };
};
