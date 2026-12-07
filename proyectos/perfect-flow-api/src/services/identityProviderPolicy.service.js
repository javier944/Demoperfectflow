import { createHash } from "node:crypto";
import IdentityProviderPolicy from "../models/IdentityProviderPolicy.js";
import IdentityProviderPolicyChange from "../models/IdentityProviderPolicyChange.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import {
    defaultIdentityProviderPolicy,
    pickIdentityProviderPolicy,
    validateIdentityProviderPolicy,
    describeIdentityPolicyChanges,
    evaluateIdentityCoverage
} from "../utils/identityProviderPolicy.js";
import { validateIdentityProviderActivation, getIdentityProviderConfiguration, identityProviderConfigured } from "../utils/identityProviderConfiguration.js";

const coverageFor = policy => {
    const config = getIdentityProviderConfiguration();
    return evaluateIdentityCoverage(policy, {
        aws: { configured: config.aws, activatable: identityProviderConfigured("aws", config) },
        verificamex: identityProviderConfigured("verificamex", config)
    });
};

const normalizePolicy = policy => ({ version: policy.version ?? 0, ...pickIdentityProviderPolicy(policy) });

/** Devuelve la política de identidad PLD vigente. Un error de base de datos nunca inventa defaults. */
export const readIdentityProviderPolicy = async () => {
    const current = await IdentityProviderPolicy.findById("pld-identity").lean();
    if (!current) {
        const defaults = normalizePolicy(defaultIdentityProviderPolicy());
        return {
            ...defaults,
            coverage: coverageFor(defaults)
        };
    }
    const picked = pickIdentityProviderPolicy(current);
    return {
        version: current.version,
        ...picked,
        coverage: coverageFor(picked),
        updatedBy: current.updatedBy,
        changedAt: current.changedAt,
        changeId: current.changeId
    };
};

/** Guarda política de identidad y su auditoría inmutable en la misma transacción. */
export const saveIdentityProviderPolicy = async (input, actor, context = {}) => {
    if (!actor || actor.role !== "admin" || !actor.userId || !actor.username) {
        const error = new Error("Solo un administrador autenticado de Enterprise puede modificar proveedores de identidad.");
        error.status = 403;
        error.code = "PROVIDER_ADMIN_REQUIRED";
        throw error;
    }

    const errors = validateIdentityProviderPolicy(input);
    if (!Number.isInteger(input?.expectedVersion) || input.expectedVersion < 0) {
        errors.push("La versión que editaste es requerida.");
    }
    if (!/^[a-f0-9-]{36}$/i.test(input?.changeId || "")) {
        errors.push("Falta una referencia válida para el cambio.");
    }
    const reason = typeof input?.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 10 || reason.length > 500) {
        errors.push("El motivo debe tener entre 10 y 500 caracteres.");
    }
    if (errors.length) {
        const error = new Error(errors[0]);
        error.status = 400;
        error.code = "INVALID_IDENTITY_PROVIDER_POLICY";
        throw error;
    }

    const proposed = pickIdentityProviderPolicy(input);
    const payloadHash = createHash("sha256")
        .update(JSON.stringify([input.expectedVersion, proposed, reason, actor.userId, actor.username, actor.role]))
        .digest("hex");

    return inTransaction(async session => {
        const replay = await IdentityProviderPolicyChange.findOne({ changeId: input.changeId }).session(session).lean();
        if (replay) {
            const { serviceAssignments, ...legacyPolicy } = proposed;
            const legacyHash = createHash("sha256")
                .update(JSON.stringify([input.expectedVersion, legacyPolicy, reason, actor.userId, actor.username, actor.role]))
                .digest("hex");
            const matchesLegacy = replay.after?.serviceAssignments === undefined &&
                input.serviceAssignments === undefined && replay.payloadHash === legacyHash;
            if (replay.payloadHash !== payloadHash && !matchesLegacy) {
                const error = new Error("La referencia del cambio ya se utilizó con otros datos.");
                error.status = 409;
                error.code = "IDENTITY_PROVIDER_CHANGE_CONFLICT";
                throw error;
            }
            return {
                ...normalizePolicy(replay.after),
                coverage: coverageFor(replay.after),
                alreadyApplied: true
            };
        }

        const current = await IdentityProviderPolicy.findById("pld-identity").session(session);
        const before = current
            ? { version: current.version, ...pickIdentityProviderPolicy(current) }
            : normalizePolicy(defaultIdentityProviderPolicy());

        if (before.version !== input.expectedVersion) {
            const error = new Error("Otro administrador modificó la configuración de identidad. Recarga antes de guardar.");
            error.status = 409;
            error.code = "IDENTITY_PROVIDER_VERSION_CONFLICT";
            throw error;
        }

        const changes = describeIdentityPolicyChanges(before, proposed);
        if (!changes.length) {
            return {
                ...before,
                coverage: coverageFor(before),
                unchanged: true
            };
        }

        const activationErrors = validateIdentityProviderActivation(proposed);
        if (activationErrors.length) {
            const error = new Error(activationErrors[0]);
            error.status = 400;
            error.code = "IDENTITY_PROVIDER_CONFIGURATION_REQUIRED";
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
            Object.assign(current, after, { updatedBy, changedAt, changeId: input.changeId });
            await current.save({ session });
        } else {
            await IdentityProviderPolicy.create([{
                _id: "pld-identity",
                ...after,
                updatedBy,
                changedAt,
                changeId: input.changeId
            }], { session });
        }

        await IdentityProviderPolicyChange.create([{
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
        }], { session });

        return {
            ...after,
            coverage: coverageFor(after),
            updatedBy,
            changedAt,
            changeId: input.changeId
        };
    });
};

/** Consulta historial paginado de cambios de proveedores de identidad PLD. */
export const readIdentityProviderPolicyHistory = async (page = 1) => {
    const pageNumber = Math.max(1, Math.min(10000, Number.parseInt(page, 10) || 1));
    const rows = await IdentityProviderPolicyChange.find({})
        .select("-payloadHash")
        .sort({ version: -1 })
        .skip((pageNumber - 1) * 25)
        .limit(25)
        .lean();
    const total = await IdentityProviderPolicyChange.countDocuments({});
    return {
        rows,
        total,
        page: pageNumber,
        pageSize: 25
    };
};
