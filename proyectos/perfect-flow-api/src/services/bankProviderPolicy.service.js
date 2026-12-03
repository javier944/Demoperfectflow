import { createHash } from "node:crypto";
import BankValidationPolicy from "../models/BankValidationPolicy.js";
import BankValidationPolicyChange from "../models/BankValidationPolicyChange.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { defaultBankProviderPolicy, pickBankProviderPolicy, validateBankProviderPolicy, describeBankPolicyChanges } from "../utils/bankProviderPolicy.js";
import { validateBankProviderActivation } from "../utils/bankProviderConfiguration.js";
import { validarConfiguracionStp } from "./stpConfiguration.service.js";

/** Devuelve una copia de la política vigente. Un error de MongoDB no se sustituye por valores por defecto. */
export const readBankProviderPolicy = async () => {
    const current = await BankValidationPolicy.findById("bank-validation").lean();
    if (!current) return defaultBankProviderPolicy();
    return {
        version: current.version,
        ...pickBankProviderPolicy(current),
        updatedBy: current.updatedBy,
        changedAt: current.changedAt,
        changeId: current.changeId
    };
};

/** Guarda política y auditoría juntas. La versión evita perder cambios de otro administrador. */
export const saveBankProviderPolicy = async (input, actor, context = {}) => {
    if (!actor || actor.role !== "admin" || !actor.userId || !actor.username) {
        const error = new Error("Solo un administrador autenticado de Enterprise puede modificar proveedores.");
        error.status = 403;
        error.code = "PROVIDER_ADMIN_REQUIRED";
        throw error;
    }
    const errors = validateBankProviderPolicy(input);
    if (!Number.isInteger(input?.expectedVersion) || input.expectedVersion < 0) errors.push("La versión que editaste es requerida.");
    if (!/^[a-f0-9-]{36}$/i.test(input?.changeId || "")) errors.push("Falta una referencia válida para el cambio.");
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 10 || reason.length > 500) errors.push("El motivo debe tener entre 10 y 500 caracteres.");
    if (errors.length) {
        const error = new Error(errors[0]);
        error.status = 400;
        error.code = "INVALID_PROVIDER_POLICY";
        throw error;
    }
    const proposed = pickBankProviderPolicy(input);
    const payloadHash = createHash("sha256").update(JSON.stringify([input.expectedVersion, proposed, reason, actor.userId, actor.username, actor.role])).digest("hex");
    return inTransaction(async session => {
        const replay = await BankValidationPolicyChange.findOne({
            changeId: input.changeId
        }).session(session).lean();
        if (replay) {
            if (replay.payloadHash !== payloadHash) {
                const error = new Error("La referencia del cambio ya se utilizó con otros datos.");
                error.status = 409;
                error.code = "PROVIDER_CHANGE_CONFLICT";
                throw error;
            }
            return {
                ...replay.after,
                alreadyApplied: true
            };
        }
        const current = await BankValidationPolicy.findById("bank-validation").session(session);
        const before = current ? {
            version: current.version,
            ...pickBankProviderPolicy(current)
        } : defaultBankProviderPolicy();
        if (before.version !== input.expectedVersion) {
            const error = new Error("Otro administrador modificó la configuración. Recarga antes de guardar.");
            error.status = 409;
            error.code = "PROVIDER_POLICY_VERSION_CONFLICT";
            throw error;
        }
        const changes = describeBankPolicyChanges(before, proposed);
        if (!changes.length) return {
            ...before,
            unchanged: true
        };
        const activationErrors = validateBankProviderActivation(proposed);
        if (proposed.providers.stp.enabled && !activationErrors.length) {
            try { await validarConfiguracionStp(); }
            catch { activationErrors.push("STP no superó la comprobación local de su configuración y llave."); }
        }
        if (activationErrors.length) {
            const error = new Error(activationErrors[0]);
            error.status = 400;
            error.code = "BANK_PROVIDER_CONFIGURATION_REQUIRED";
            throw error;
        }
        const changedAt = new Date();
        const timeZone = "America/Monterrey";
        const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
            timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23"
        }).formatToParts(changedAt).map(part => [part.type, part.value]));
        const after = {
            version: before.version + 1,
            ...proposed
        };
        const updatedBy = {
            userId: actor.userId,
            username: actor.username,
            role: actor.role
        };
        if (current) {
            // El documento leído participa en la transacción: dos escritores no pueden confirmar la misma versión.
            Object.assign(current, after, {
                updatedBy,
                changedAt,
                changeId: input.changeId
            });
            await current.save({
                session
            });
        } else {
            await BankValidationPolicy.create([{
                _id: "bank-validation",
                ...after,
                updatedBy,
                changedAt,
                changeId: input.changeId
            }], {
                session
            });
        }
        await BankValidationPolicyChange.create([{
            changeId: input.changeId,
            version: after.version,
            previousVersion: before.version,
            payloadHash,
            operatorId: actor.userId,
            operatorName: actor.username,
            operatorRole: actor.role,
            changedAt,
            date: `${parts.year}-${parts.month}-${parts.day}`,
            time: `${parts.hour}:${parts.minute}:${parts.second}`,
            timeZone,
            reason,
            requestId: context.requestId || null,
            enterpriseRequestId: context.enterpriseRequestId || null,
            ip: String(context.ip || "").slice(0, 100) || null,
            userAgent: String(context.userAgent || "").slice(0, 300) || null,
            before,
            after,
            changes
        }], {
            session
        });
        return {
            ...after,
            updatedBy,
            changedAt,
            changeId: input.changeId
        };
    });
};

/** Consulta el historial paginado sin modificar revisiones ni calcular consumo comercial. */
export const readBankProviderPolicyHistory = async (page = 1) => {
    const pageNumber = Math.max(1, Math.min(10000, Number.parseInt(page, 10) || 1));
    const filter = {};
    const rows = await BankValidationPolicyChange.find(filter).select("-payloadHash").sort({
        version: -1
    }).skip((pageNumber - 1) * 25).limit(25).lean();
    const total = await BankValidationPolicyChange.countDocuments(filter);
    return {
        rows,
        total,
        page: pageNumber,
        pageSize: 25
    };
};
