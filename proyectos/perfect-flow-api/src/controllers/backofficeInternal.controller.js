import { createHash } from "node:crypto";
import mongoose from "mongoose";
import AccountVerification from "../models/AccountVerification.js";
import BackofficeBridgeCredential from "../models/BackofficeBridgeCredential.js";
import MerchantApiCredential from "../models/MerchantApiCredential.js";
import ProcessorAuthorization from "../models/ProcessorAuthorization.js";
import { setVerificationDecision } from "../controllers/depositVerification.controller.js";
import { buildSharedClabesReport } from "../services/sharedClabes.service.js";
/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */
import { validClientId, validProcessor, validOperator } from "../services/backofficeInternal.service.js";
import { sealOperatorAssertionSecret } from "../utils/backofficeOperatorAssertion.js";
// 1. Only Enterprise, using the infrastructure secret, provisions bridge credentials.
/** Atiende PUT /bridge-credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const upsertBridgeCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const secret = req.body?.secret;
        const operatorAssertionSecret = req.body?.operatorAssertionSecret;
        if (!validClientId(clientId) || typeof secret !== "string" || !/^[a-f0-9]{64}$/i.test(secret)) {
            const validationResponse = {
                success: false,
                code: "INVALID_BRIDGE_CREDENTIAL",
                message: "Comercio o secreto incorrecto.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        let operatorAssertionSecretEncrypted = undefined;
        let operatorAssertionSecretHash = undefined;
        if (operatorAssertionSecret !== undefined && operatorAssertionSecret !== null) {
            if (typeof operatorAssertionSecret !== "string" || !/^[a-f0-9]{64}$/i.test(operatorAssertionSecret) ||
                operatorAssertionSecret.toLowerCase() === secret.toLowerCase() ||
                operatorAssertionSecret === process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET?.trim() ||
                operatorAssertionSecret === process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET?.trim()) {
                const validationResponse = {
                    success: false,
                    code: "INVALID_OPERATOR_ASSERTION_SECRET",
                    message: "El secreto independiente de operador debe tener 64 caracteres hexadecimales y ser distinto al secreto del puente e infraestructura.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) res.locals.processResult = validationResponse;
                return res.status(400).json(validationResponse);
            }
            operatorAssertionSecretEncrypted = sealOperatorAssertionSecret(clientId, operatorAssertionSecret);
            operatorAssertionSecretHash = createHash("sha256").update(operatorAssertionSecret).digest("hex");
        }
        const incomingOpVersion = req.body?.operatorAssertionVersion;
        if (incomingOpVersion !== undefined && (!Number.isInteger(incomingOpVersion) || incomingOpVersion < 1)) {
            const badVer = {
                success: false,
                code: "INVALID_OPERATOR_ASSERTION_VERSION",
                message: "operatorAssertionVersion debe ser un entero positivo.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = badVer;
            return res.status(400).json(badVer);
        }
        const secretHash = createHash("sha256").update(secret).digest("hex");
        const existing = await BackofficeBridgeCredential.findOne({
            clientId
        }).select("+secretHash +operatorAssertionSecretEncrypted +operatorAssertionSecretHash");
        // Retries of the same key are safe and never count as a rotation.
        if (existing?.active && existing.secretHash === secretHash && !operatorAssertionSecretEncrypted) {
            const response = {
                success: true,
                code: "BRIDGE_CREDENTIAL_ACTIVE",
                data: {
                    clientId,
                    active: true,
                    version: existing.version,
                    operatorAssertionConfigured: Boolean(existing.operatorAssertionConfigured || existing.operatorAssertionSecretEncrypted),
                    operatorAssertionVersion: Number(existing.operatorAssertionVersion || 0)
                },
                message: "Solicitud procesada correctamente.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const currentOpVersion = Number(existing?.operatorAssertionVersion || 0);
        if (operatorAssertionSecretEncrypted && incomingOpVersion !== undefined) {
            if (incomingOpVersion < currentOpVersion) {
                const stale = {
                    success: false,
                    code: "OPERATOR_ASSERTION_STALE_VERSION",
                    message: `La versión de clave de operador (${incomingOpVersion}) es anterior a la versión activa (${currentOpVersion}).`,
                    data: { clientId, currentVersion: currentOpVersion },
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) res.locals.processResult = stale;
                return res.status(409).json(stale);
            }
            if (incomingOpVersion === currentOpVersion && existing?.operatorAssertionSecretHash &&
                existing.operatorAssertionSecretHash !== operatorAssertionSecretHash) {
                const conflict = {
                    success: false,
                    code: "OPERATOR_ASSERTION_VERSION_CONFLICT",
                    message: `La versión de clave de operador (${incomingOpVersion}) ya fue activada con otro secreto distinto.`,
                    data: { clientId, currentVersion: currentOpVersion },
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) res.locals.processResult = conflict;
                return res.status(409).json(conflict);
            }
        }
        const nextOpVersion = operatorAssertionSecretEncrypted
            ? (incomingOpVersion !== undefined ? incomingOpVersion : currentOpVersion + 1)
            : undefined;
        let updated;
        if (existing && operatorAssertionSecretEncrypted && incomingOpVersion !== undefined) {
            updated = await BackofficeBridgeCredential.findOneAndUpdate({
                clientId,
                $or: [
                    { operatorAssertionVersion: { $lt: incomingOpVersion } },
                    { operatorAssertionVersion: { $exists: false } },
                    { operatorAssertionVersion: incomingOpVersion, operatorAssertionSecretHash }
                ]
            }, {
                $set: {
                    secretHash,
                    active: true,
                    revokedAt: null,
                    operatorAssertionSecretEncrypted,
                    operatorAssertionSecretHash,
                    operatorAssertionConfigured: true,
                    operatorAssertionVersion: nextOpVersion
                },
                $inc: { version: 1 }
            }, { new: true, runValidators: true });
            if (!updated) {
                const latest = await BackofficeBridgeCredential.findOne({ clientId }).select("+operatorAssertionSecretHash").lean();
                const isSameVerConflict = Boolean(latest && Number(latest.operatorAssertionVersion || 0) === incomingOpVersion &&
                    latest.operatorAssertionSecretHash && latest.operatorAssertionSecretHash !== operatorAssertionSecretHash);
                const conflict = {
                    success: false,
                    code: isSameVerConflict ? "OPERATOR_ASSERTION_VERSION_CONFLICT" : "OPERATOR_ASSERTION_STALE_VERSION",
                    message: isSameVerConflict
                        ? "Otra rotación concurrente activó la misma versión con un secreto distinto."
                        : "Una versión más reciente de la clave de operador ya fue activada concurrentemente.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) res.locals.processResult = conflict;
                return res.status(409).json(conflict);
            }
        } else {
            updated = await BackofficeBridgeCredential.findOneAndUpdate({
                clientId
            }, {
                $set: {
                    secretHash,
                    active: true,
                    revokedAt: null,
                    ...(operatorAssertionSecretEncrypted ? {
                        operatorAssertionSecretEncrypted,
                        operatorAssertionSecretHash,
                        operatorAssertionConfigured: true,
                        operatorAssertionVersion: nextOpVersion
                    } : {})
                },
                $inc: {
                    version: 1
                }
            }, {
                upsert: true,
                new: true,
                runValidators: true,
                setDefaultsOnInsert: false
            });
        }
        const response = {
            success: true,
            code: "BRIDGE_CREDENTIAL_ACTIVATED",
            data: {
                clientId,
                active: true,
                version: updated.version,
                operatorAssertionConfigured: Boolean(updated.operatorAssertionConfigured),
                operatorAssertionVersion: Number(updated.operatorAssertionVersion || 0)
            },
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende PUT /bridge-credentials/:clientId/operator-assertion para aprovisionar o rotar únicamente el secreto de operador sin alterar el puente. */
export const upsertOperatorAssertionCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const operatorAssertionSecret = req.body?.operatorAssertionSecret;
        if (!validClientId(clientId) || typeof operatorAssertionSecret !== "string" || !/^[a-f0-9]{64}$/i.test(operatorAssertionSecret)) {
            const validationResponse = {
                success: false,
                code: "INVALID_OPERATOR_ASSERTION_SECRET",
                message: "El secreto independiente de operador debe tener 64 caracteres hexadecimales.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        if (operatorAssertionSecret === process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET?.trim() ||
            operatorAssertionSecret === process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET?.trim()) {
            const validationResponse = {
                success: false,
                code: "INVALID_OPERATOR_ASSERTION_SECRET",
                message: "La clave de aserción de operador debe ser independiente del secreto de infraestructura.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const existing = await BackofficeBridgeCredential.findOne({ clientId, active: true }).select("+secretHash +operatorAssertionSecretHash").lean();
        if (!existing) {
            const notFound = {
                success: false,
                code: "BRIDGE_CREDENTIAL_NOT_ACTIVE",
                message: "El comercio no tiene un puente Backoffice activo. Activa el puente antes de registrar la clave de operador.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = notFound;
            return res.status(404).json(notFound);
        }
        const candidateHash = createHash("sha256").update(operatorAssertionSecret).digest("hex");
        if (existing.secretHash && existing.secretHash === candidateHash) {
            const validationResponse = {
                success: false,
                code: "INVALID_OPERATOR_ASSERTION_SECRET",
                message: "El secreto de operador no puede coincidir con el secreto del puente del comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const incomingVersion = req.body?.operatorAssertionVersion;
        if (incomingVersion !== undefined && (!Number.isInteger(incomingVersion) || incomingVersion < 1)) {
            const badVer = {
                success: false,
                code: "INVALID_OPERATOR_ASSERTION_VERSION",
                message: "operatorAssertionVersion debe ser un entero positivo.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = badVer;
            return res.status(400).json(badVer);
        }
        const currentVersion = Number(existing.operatorAssertionVersion || 0);
        const nextVersion = incomingVersion !== undefined ? incomingVersion : currentVersion + 1;
        if (incomingVersion !== undefined && incomingVersion < currentVersion) {
            const stale = {
                success: false,
                code: "OPERATOR_ASSERTION_STALE_VERSION",
                message: `La versión de clave de operador (${incomingVersion}) es anterior a la versión activa (${currentVersion}).`,
                data: { clientId, currentVersion },
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = stale;
            return res.status(409).json(stale);
        }
        if (incomingVersion !== undefined && incomingVersion === currentVersion && existing.operatorAssertionSecretHash &&
            existing.operatorAssertionSecretHash !== candidateHash) {
            const sameVerConflict = {
                success: false,
                code: "OPERATOR_ASSERTION_VERSION_CONFLICT",
                message: `La versión de clave de operador (${incomingVersion}) ya fue activada con un secreto distinto.`,
                data: { clientId, currentVersion },
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = sameVerConflict;
            return res.status(409).json(sameVerConflict);
        }
        const operatorAssertionSecretEncrypted = sealOperatorAssertionSecret(clientId, operatorAssertionSecret);
        const versionGuard = incomingVersion !== undefined
            ? {
                $or: [
                    { operatorAssertionVersion: { $lt: incomingVersion } },
                    { operatorAssertionVersion: { $exists: false } },
                    { operatorAssertionVersion: incomingVersion, operatorAssertionSecretHash: candidateHash }
                ]
            }
            : {};
        const updated = await BackofficeBridgeCredential.updateOne(
            { clientId, active: true, ...versionGuard },
            { $set: { operatorAssertionSecretEncrypted, operatorAssertionSecretHash: candidateHash, operatorAssertionConfigured: true, operatorAssertionVersion: nextVersion } }
        );
        if (updated.matchedCount !== 1) {
            const latest = await BackofficeBridgeCredential.findOne({ clientId, active: true }).select("+operatorAssertionSecretHash").lean();
            const isSameVerConflict = Boolean(latest && incomingVersion !== undefined &&
                Number(latest.operatorAssertionVersion || 0) === incomingVersion &&
                latest.operatorAssertionSecretHash && latest.operatorAssertionSecretHash !== candidateHash);
            const isStaleRace = Boolean(latest && incomingVersion !== undefined && Number(latest.operatorAssertionVersion || 0) > incomingVersion);
            const conflict = {
                success: false,
                code: isSameVerConflict ? "OPERATOR_ASSERTION_VERSION_CONFLICT" : (isStaleRace ? "OPERATOR_ASSERTION_STALE_VERSION" : "BRIDGE_CREDENTIAL_NOT_ACTIVE"),
                message: isSameVerConflict
                    ? "Otra rotación concurrente activó la misma versión con un secreto distinto."
                    : isStaleRace
                        ? "Una versión más reciente de la clave de operador ya fue activada concurrentemente."
                        : "El puente del comercio cambió de estado antes de activar la clave de operador.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = conflict;
            return res.status(409).json(conflict);
        }
        const response = {
            success: true,
            code: "OPERATOR_ASSERTION_CREDENTIAL_ACTIVATED",
            data: { clientId, active: true, operatorAssertionConfigured: true, operatorAssertionVersion: nextVersion },
            message: "Credencial independiente de aserción de operador activada sin alterar el puente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) return next(error);
        const controlled = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 && typeof error?.code === "string";
        const response = {
            success: false,
            code: controlled ? error.code : "INTERNAL_ERROR",
            message: controlled ? error.message : "No fue posible completar la operación.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(controlled ? error.status : 500).json(response);
    }
};

/** Atiende DELETE /bridge-credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const revokeBridgeCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!validClientId(clientId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_CLIENT",
                message: "Comercio incorrecto.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        await BackofficeBridgeCredential.updateOne({
            clientId
        }, {
            $set: {
                active: false,
                operatorAssertionConfigured: false,
                revokedAt: new Date()
            },
            $unset: {
                operatorAssertionSecretEncrypted: 1
            }
        });
        const response = {
            success: true,
            code: "BRIDGE_CREDENTIAL_REVOKED",
            data: {
                clientId,
                active: false,
                operatorAssertionConfigured: false
            },
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende PUT /credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende PUT /credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const upsertMerchantCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const apiKey = String(req.body?.apiKey ?? "").trim();
        const operatorId = String(req.body?.operatorId ?? "").trim();
        if (!validClientId(clientId) || !/^pfm_[a-f0-9]{64}$/.test(apiKey) || !validOperator(operatorId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_CREDENTIAL_PROVISIONING",
                message: "Credencial u operador incorrecto.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const keyHash = createHash("sha256").update(apiKey).digest("hex");
        const credential = await MerchantApiCredential.findOneAndUpdate({
            clientId
        }, {
            $set: {
                keyHash,
                lastFour: apiKey.slice(-4),
                active: true,
                updatedBy: operatorId,
                updatedAt: new Date()
            },
            $inc: {
                version: 1
            }
        }, {
            upsert: true,
            new: true,
            runValidators: true
        });
        const response = {
            success: true,
            data: {
                clientId,
                active: true,
                lastFour: credential.lastFour,
                version: credential.version
            },
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende DELETE /credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende DELETE /credentials/:clientId después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const revokeMerchantCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const operatorId = String(req.body?.operatorId ?? "").trim();
        if (!validClientId(clientId) || !validOperator(operatorId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_CREDENTIAL_REVOCATION",
                message: "Comercio u operador incorrecto.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        await MerchantApiCredential.updateOne({
            clientId
        }, {
            $set: {
                active: false,
                updatedBy: operatorId,
                updatedAt: new Date()
            }
        });
        const response = {
            success: true,
            data: {
                clientId,
                active: false
            },
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende PUT /processors después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende PUT /processors después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const setProcessorPermission = async (req, res, next) => {
    try {
        const clientId = String(req.body?.clientId ?? "").trim();
        const paymentProcessor = String(req.body?.paymentProcessor ?? "").trim().toLowerCase();
        const status = String(req.body?.status ?? "").trim().toLowerCase();
        const reason = String(req.body?.reason ?? "").trim();
        const operatorId = String(req.body?.operatorId ?? "").trim();
        if (!validClientId(clientId) || !validProcessor(paymentProcessor) || !["active", "suspended", "revoked"].includes(status) || reason.length < 12 || reason.length > 1000 || !validOperator(operatorId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_PROCESSOR_DECISION",
                message: "Revisa comercio, procesador, estado, operador y motivo (12 a 1000 caracteres).",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const rule = await ProcessorAuthorization.findOneAndUpdate({
            clientId,
            paymentProcessor
        }, {
            $set: {
                status,
                reason,
                updatedBy: operatorId
            },
            $push: {
                history: {
                    status,
                    reason,
                    operatorId,
                    changedAt: new Date()
                }
            }
        }, {
            new: true,
            upsert: true,
            runValidators: true
        });
        const response = {
            success: true,
            code: "PROCESSOR_PERMISSION_UPDATED",
            data: rule,
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (error.code === 11000) {
            const response = {
                code: "PROCESSOR_CONFLICT",
                message: "La autorización cambió simultáneamente.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende GET /processors después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende GET /processors después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const listProcessorPermissions = async (req, res, next) => {
    try {
        const clientId = String(req.query.clientId ?? "").trim();
        if (clientId && !validClientId(clientId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_CLIENT",
                message: "El clientId no es válido.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        if (!clientId && req.backofficeAuthScope !== "infrastructure") {
            const validationResponse = {
                success: false,
                code: "CLIENT_ID_REQUIRED",
                message: "Indica el comercio.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        // Global Enterprise query is permitted only with the infrastructure secret.
        const filter = clientId ? {
            clientId
        } : {};
        const rows = await ProcessorAuthorization.find(filter).sort({
            updatedAt: -1
        }).limit(1000).lean();
        rows.sort((a, b) => Number(b.status === "active") - Number(a.status === "active"));
        const response = {
            success: true,
            data: rows,
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende PATCH /verifications/:verificationId/decision después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende PATCH /verifications/:verificationId/decision después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const decideVerification = async (req, res, next) => {
    try {
        if (!mongoose.isValidObjectId(req.params.verificationId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_ID",
                message: "Identificador de verificación incorrecto.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const operatorId = String(req.body?.operatorId ?? "").trim();
        const clientId = String(req.body?.clientId ?? "").trim();
        if (!validOperator(operatorId) || !validClientId(clientId)) {
            const validationResponse = {
                success: false,
                code: "INVALID_ADMIN_CONTEXT",
                message: "Comercio y operador son requeridos.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const verification = await AccountVerification.findOne({
            _id: req.params.verificationId,
            clientId
        }).select("_id").lean();
        if (!verification) {
            const response = {
                code: "VERIFICATION_NOT_FOUND",
                message: "Verificación no encontrada en ese comercio.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(404).json(response);
        }
        req.perfectFlowClientId = clientId;
        req.backofficeOperatorId = operatorId;
        // The existing evidence engine remains the only authority for withdrawal eligibility.
        return setVerificationDecision(req, res);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende GET /shared-clabes después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */

/** Atiende GET /shared-clabes después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const getSharedClabes = async (req, res, next) => {
    try {
        const clientId = String(req.query.clientId ?? "").trim();
        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 50);
        if (!validClientId(clientId) || !Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
            const validationResponse = {
                success: false,
                code: "INVALID_REPORT_FILTER",
                message: "Comercio, página o límite incorrectos.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = validationResponse;
            return res.status(400).json(validationResponse);
        }
        const data = await buildSharedClabesReport(clientId, {
            page,
            limit
        });
        const response = {
            success: true,
            data,
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
