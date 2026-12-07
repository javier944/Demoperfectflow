import { validateInstallation, finishInstallation } from "../services/installationEnvironment.service.js";
import MerchantBackofficeSecret from "../models/MerchantBackofficeSecret.js";
import { resolveDeployment } from "../services/merchantDeployment.service.js";
import MerchantCompany from "../models/MerchantCompany.js";
import { randomBytes, createHash } from "node:crypto";
import { issueCompanyApiCredential } from "../services/companyCredential.service.js";
import { recordAudit } from "../services/audit.service.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { encryptBackofficeSecret, activateBackofficeBridge, activateOperatorAssertionCredential } from "../services/backofficeSecrets.service.js";
/**
 * Devuelve únicamente los datos públicos del estado del enlace.
 */
const publicStatus = (clientId, record) => {
    return {
        clientId,
        configured: Boolean(record),
        jwtSecretConfigured: Boolean(record?.jwtSecret),
        bridgeSecretConfigured: Boolean(record?.bridgeSecret),
        operatorAssertionSecretConfigured: Boolean(record?.operatorAssertionSecret),
        reportingSecretConfigured: Boolean(record?.reportingSecretHash),
        bridgeStatus: record?.bridgeStatus || "not_configured",
        operatorAssertionStatus: record?.operatorAssertionStatus || (record?.operatorAssertionSecret ? record?.bridgeStatus || "pending_activation" : "not_configured"),
        lastRotatedAt: record?.updatedAt || null,
        // Nunca incluir ciphertext/IV/secretos en GET ni en reportes.
        secretDelivery: "one_time_on_generation"
    };
};

/**
 * Consulta el estado del enlace sin devolver el secreto completo.
 */
export const getBackofficeSecretStatus = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId incorrecto.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Comercio no registrado.",
                data: null,
                requestId: req.requestId
            });
        }
        const stored = await MerchantBackofficeSecret.findOne({
            clientId
        }).lean();
        return res.status(200).json({
            success: true,
            code: "BACKOFFICE_SECRETS_STATUS",
            message: "Estado de secretos.",
            data: { ...publicStatus(clientId, stored), apiCredentialStatus: company.credentialStatus || "not_issued" },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};

/**
 * Genera y registra los secretos del enlace por el flujo administrativo autorizado.
 */
export const generateBackofficeSecrets = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId incorrecto.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company || company.active !== true) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "El comercio debe existir y estar activo.",
                data: null,
                requestId: req.requestId
            });
        }
        // No reemplazar claves existentes por accidente: rotarlas requiere una acción explícita.
        await resolveDeployment(clientId);
        const rotate = req.body?.rotate === true;
        const includeApiKey = req.body?.includeApiKey === true;
        const rotateApiKey = req.body?.rotateApiKey === true;
        if (includeApiKey && company.credentialStatus === "active" && !rotateApiKey) {
            return res.status(409).json({ success: false, code: "API_CREDENTIAL_ALREADY_ACTIVE", message: "La API Key ya esta activa. Confirma su rotacion para generar el paquete.", data: null, requestId: req.requestId });
        }
        const previous = await MerchantBackofficeSecret.findOne({
            clientId
        }).lean();
        if (previous && !rotate) {
            return res.status(409).json({
                success: false,
                code: "SECRETS_ALREADY_EXIST",
                message: "Ya existen secretos. Para reemplazarlos solicita explícitamente una rotación.",
                data: null,
                requestId: req.requestId
            });
        }
        const installation = req.body?.installation;
        const environment = process.env.NODE_ENV === "production" ? "production" : "development";
        if (installation) {
            validateInstallation(installation, environment);
            if (previous && !/^[a-f0-9]{64}$/i.test(installation.backofficeMfaKey || "")) {
                return res.status(400).json({ success: false, code: "BACKOFFICE_MFA_KEY_REQUIRED", message: "Conserva la clave MFA actual de Backoffice al rotar.", data: null, requestId: req.requestId });
            }
        }
        // Cifra los valores antes de guardarlos. El JWT es exclusivo del Backoffice.
        // El secreto del puente no queda activo en la API operativa hasta su instalación segura.
        const jwtSecret = randomBytes(32).toString("hex");
        const bridgeSecret = randomBytes(32).toString("hex");
        const operatorAssertionSecret = randomBytes(32).toString("hex");
        const reportingSecret = randomBytes(32).toString("hex");
        // MFA se emite para una instalacion nueva, nunca se reemplaza en una rotacion ordinaria.
        const mfaKey = !previous ? randomBytes(32).toString("hex") : null;
        const now = new Date();
        const nextOperatorVersion = Number(previous?.operatorAssertionVersion || 0) + 1;
        const update = {
            jwtSecret: encryptBackofficeSecret(jwtSecret),
            bridgeSecret: encryptBackofficeSecret(bridgeSecret),
            operatorAssertionSecret: encryptBackofficeSecret(operatorAssertionSecret),
            reportingSecretHash: createHash("sha256").update(reportingSecret).digest("hex"),
            bridgeStatus: "pending_activation",
            operatorAssertionStatus: "pending_activation",
            operatorAssertionVersion: nextOperatorVersion,
            updatedAt: now,
            updatedBy: req.user.username
        };
        const previousOpVersion = Number(previous?.operatorAssertionVersion || 0);
        const filter = Object.assign(
            {},
            {
                clientId
            },
            rotate
                ? (previous?.operatorAssertionVersion !== undefined
                    ? { operatorAssertionVersion: previousOpVersion }
                    : { $or: [{ operatorAssertionVersion: { $exists: false } }, { operatorAssertionVersion: 0 }] })
                : {
                    jwtSecret: {
                        $exists: false
                    }
                },
        );
        let result;
        try {
            result = await MerchantBackofficeSecret.updateOne(
                filter,
                {
                    $set: update,
                    $setOnInsert: {
                        createdAt: now
                    }
                },
                {
                    upsert: !rotate
                },
            );
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "SECRETS_ALREADY_EXIST",
                    message: "Otra solicitud generó secretos. Recarga el estado.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        if (rotate && result.matchedCount === 0) {
            return res.status(409).json({
                success: false,
                code: "SECRETS_NOT_FOUND",
                message: "No existen secretos para rotar.",
                data: null,
                requestId: req.requestId
            });
        }
        let activationError = null;
        try {
            await activateBackofficeBridge(clientId, update.bridgeSecret, update.operatorAssertionSecret, nextOperatorVersion);
            await MerchantBackofficeSecret.updateOne(
                {
                    clientId,
                    "bridgeSecret.ciphertext": update.bridgeSecret.ciphertext,
                    operatorAssertionVersion: nextOperatorVersion
                },
                {
                    $set: {
                        bridgeStatus: "active",
                        operatorAssertionStatus: "active",
                        activatedAt: new Date()
                    }
                },
            );
        } catch (error) {
            activationError = error;
            // Nunca presentar una credencial como activa si el API operativo la rechazó.
            console.error(
                "BRIDGE_ACTIVATION_FAILED",
                {
                    clientId,
                    code: error.code || "UPSTREAM_ERROR"
                },
            );
        }
        await recordAudit({
            req,
            action: rotate ? "backoffice_secrets_rotated" : "backoffice_secrets_generated",
            target: clientId,
            details: {
                bridgeStatus: activationError ? "pending_activation" : "active"
            }
        });
        let apiKey = null;
        let apiCredentialStatus = company.credentialStatus || "not_issued";
        if (includeApiKey && !activationError) {
            try {
                apiKey = await issueCompanyApiCredential(company, req, { rotate: rotateApiKey });
                apiCredentialStatus = "active";
            } catch (error) {
                apiCredentialStatus = "pending";
                console.error("PACKAGE_API_KEY_FAILED", { clientId, code: error.code || error.name });
            }
        } else if (includeApiKey) apiCredentialStatus = "pending";
        const packageCredentials = {
            BACKOFFICE_JWT_SECRET: jwtSecret, BACKOFFICE_CLIENT_BRIDGE_SECRET: bridgeSecret,
            PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: operatorAssertionSecret,
            ENTERPRISE_REPORTING_SECRET: reportingSecret, MFA_ENCRYPTION_KEY: mfaKey,
            PERFECT_FLOW_API_KEY: apiKey
        };
        const files = installation ? finishInstallation(clientId, environment, installation, packageCredentials) : undefined;
        res.set("Cache-Control", "no-store");
        return res.status(201).json({
            success: true,
            code: "BACKOFFICE_SECRETS_CREATED",
            message: "Copia los secretos ahora. Solo se muestran una vez.",
            data: {
                clientId,
                BACKOFFICE_CLIENT_ID: clientId,
                BACKOFFICE_JWT_SECRET: jwtSecret,
                BACKOFFICE_CLIENT_BRIDGE_SECRET: bridgeSecret,
                PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: operatorAssertionSecret,
                ENTERPRISE_REPORTING_SECRET: reportingSecret,
                ...(mfaKey ? { MFA_ENCRYPTION_KEY: mfaKey } : {}),
                ...(apiKey ? { PERFECT_FLOW_CLIENT_ID: clientId, PERFECT_FLOW_API_KEY: apiKey } : {}),
                ...(files ? { files } : {}),
                apiCredentialStatus,
                environment: process.env.NODE_ENV === "production" ? "production" : "development",
                bridgeStatus: activationError ? "pending_activation" : "active",
                operatorAssertionStatus: activationError ? "pending_activation" : "active",
                warning: activationError ? "No se activó en Perfect Flow API. Reintenta desde Enterprise antes de utilizar este secreto." : "El secreto ya está activo en Perfect Flow API. Instálalo solo en el backend del Backoffice de este comercio. Reinicia el Backoffice; la rotación invalida sesiones JWT anteriores."
            },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};

// Reintentar activación sin mostrar ni regenerar secretos existentes.

/**
 * Reintenta la activación del enlace conservando la configuración registrada.
 */
export const retryBackofficeActivation = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId incorrecto.",
                data: null,
                requestId: req.requestId
            });
        }
        const stored = await MerchantBackofficeSecret.findOne({
            clientId
        }).lean();
        if (!stored?.bridgeSecret) {
            return res.status(404).json({
                success: false,
                code: "SECRETS_NOT_FOUND",
                message: "No existen secretos para este comercio.",
                data: null,
                requestId: req.requestId
            });
        }
        const storedOpVersion = stored.operatorAssertionSecret
            ? (Number(stored.operatorAssertionVersion || 0) >= 1 ? Number(stored.operatorAssertionVersion) : 1)
            : undefined;
        try {
            // Reutiliza los secretos cifrados existentes sin rotarlos ni generar otras credenciales.
            await activateBackofficeBridge(clientId, stored.bridgeSecret, stored.operatorAssertionSecret || null, storedOpVersion);
        } catch (error) {
            console.error(
                "BRIDGE_ACTIVATION_RETRY_FAILED",
                {
                    clientId,
                    code: error.code || "UPSTREAM_ERROR",
                    status: error.status || 500
                },
            );
            throw error;
        }
        const updated = await MerchantBackofficeSecret.updateOne(
            {
                clientId,
                "bridgeSecret.ciphertext": stored.bridgeSecret.ciphertext,
                ...(stored.operatorAssertionSecret?.ciphertext
                    ? { "operatorAssertionSecret.ciphertext": stored.operatorAssertionSecret.ciphertext }
                    : {})
            },
            {
                $set: {
                    bridgeStatus: "active",
                    ...(stored.operatorAssertionSecret ? { operatorAssertionStatus: "active", operatorAssertionVersion: storedOpVersion } : {}),
                    activatedAt: new Date()
                }
            },
        );
        if (!updated.matchedCount) {
            // Otro administrador rotó la credencial mientras esta activación estaba pendiente.
            return res.status(409).json({
                success: false,
                code: "BRIDGE_SECRET_CHANGED",
                message: "El secreto cambió durante la activación. Consulta el estado y vuelve a intentar.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "backoffice_bridge_activated",
            target: clientId,
            details: {}
        });
        return res.status(200).json({
            success: true,
            code: "BRIDGE_ACTIVATED",
            message: "Puente activado para el comercio.",
            data: {
                clientId,
                bridgeStatus: "active"
            },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};

/**
 * Aprovisiona o rota únicamente el secreto independiente de aserción de operador para un comercio existente,
 * conservando API Key, puente y JWT vigentes. Entrega el valor una sola vez.
 */
export const provisionOperatorAssertionSecret = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false, code: "INVALID_CLIENT", message: "clientId incorrecto.", data: null, requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({ clientId }).lean();
        if (!company || company.active !== true) {
            return res.status(404).json({
                success: false, code: "COMPANY_NOT_FOUND", message: "El comercio debe existir y estar activo.", data: null, requestId: req.requestId
            });
        }
        const stored = await MerchantBackofficeSecret.findOne({ clientId }).lean();
        if (!stored?.bridgeSecret || stored.bridgeStatus === "revoked") {
            return res.status(409).json({
                success: false,
                code: "BRIDGE_NOT_CONFIGURED",
                message: "El comercio requiere un puente Backoffice activo antes de emitir la clave de aserción de operador.",
                data: null,
                requestId: req.requestId
            });
        }
        const rotate = req.body?.rotate === true;
        if (stored.operatorAssertionSecret && !rotate) {
            return res.status(409).json({
                success: false,
                code: stored.operatorAssertionStatus === "pending_activation"
                    ? "OPERATOR_ASSERTION_PENDING_ACTIVATION"
                    : "OPERATOR_ASSERTION_ALREADY_EXISTS",
                message: stored.operatorAssertionStatus === "pending_activation"
                    ? "Ya existe una clave de operador pendiente de activación. Usa reintentar activación para activarla sin rotar, o confirma explícitamente una rotación."
                    : "El comercio ya cuenta con una clave activa de aserción de operador. Confirma explícitamente la rotación para reemplazarla.",
                data: null,
                requestId: req.requestId
            });
        }

        // 1. Persistir primero la clave cifrada en estado pending_activation con versión monotónica y guardia optimista contra rotaciones concurrentes.
        const operatorAssertionSecret = randomBytes(32).toString("hex");
        const encryptedOperatorSecret = encryptBackofficeSecret(operatorAssertionSecret);
        const previousCiphertext = stored.operatorAssertionSecret?.ciphertext || null;
        const previousVersion = Number(stored.operatorAssertionVersion || 0);
        const nextVersion = previousVersion + 1;
        const persistFilter = previousCiphertext
            ? { clientId, "operatorAssertionSecret.ciphertext": previousCiphertext, $or: [{ operatorAssertionVersion: previousVersion }, { operatorAssertionVersion: { $exists: false } }] }
            : { clientId, $or: [{ operatorAssertionSecret: null }, { operatorAssertionSecret: { $exists: false } }] };
        const persisted = await MerchantBackofficeSecret.updateOne(
            persistFilter,
            {
                $set: {
                    operatorAssertionSecret: encryptedOperatorSecret,
                    operatorAssertionStatus: "pending_activation",
                    operatorAssertionVersion: nextVersion,
                    updatedAt: new Date(),
                    updatedBy: req.user?.username || "admin"
                }
            }
        );
        if (persisted.matchedCount !== 1) {
            return res.status(409).json({
                success: false,
                code: "OPERATOR_ASSERTION_CONCURRENT_ROTATION",
                message: "Otra rotación ocurrió concurrentemente. Consulta el estado antes de reintentar.",
                data: null,
                requestId: req.requestId
            });
        }

        // 2. Activar en API con versión monotónica y verificar explícitamente confirmación antes de marcar active.
        let operatorAssertionStatus = "pending_activation";
        try {
            const activation = await activateOperatorAssertionCredential(clientId, encryptedOperatorSecret, nextVersion);
            if (activation?.data?.operatorAssertionConfigured !== false) {
                const activated = await MerchantBackofficeSecret.updateOne(
                    { clientId, "operatorAssertionSecret.ciphertext": encryptedOperatorSecret.ciphertext, operatorAssertionVersion: nextVersion },
                    { $set: { operatorAssertionStatus: "active", updatedAt: new Date() } }
                );
                if (activated.matchedCount === 1) {
                    operatorAssertionStatus = "active";
                }
            }
        } catch (error) {
            console.error("OPERATOR_ASSERTION_ACTIVATION_FAILED", {
                clientId,
                code: error?.code || "UPSTREAM_ERROR",
                status: error?.status || 500
            });
        }

        await recordAudit({
            req,
            action: rotate ? "backoffice_operator_assertion_rotated" : "backoffice_operator_assertion_provisioned",
            target: clientId,
            details: {
                rotate,
                operatorAssertionStatus,
                preservedBridgeAndJwt: true
            }
        });

        return res.status(200).json({
            success: true,
            code: operatorAssertionStatus === "active" ? "OPERATOR_ASSERTION_ACTIVE" : "OPERATOR_ASSERTION_PENDING_ACTIVATION",
            message: operatorAssertionStatus === "active"
                ? "Clave independiente de operador activada sin modificar API Key, puente ni JWT. Copia el valor ahora; no volverá a mostrarse."
                : "Clave independiente de operador guardada como pendiente. Reintenta su activación sin rotar cuando Perfect Flow API responda.",
            data: {
                clientId,
                operatorAssertionSecret,
                operatorAssertionStatus,
                operatorAssertionVersion: nextVersion,
                bridgeStatus: stored.bridgeStatus,
                secretDelivery: "one_time_on_generation",
                envSnippet: `PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET='${operatorAssertionSecret}'\n`
            },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) return next(error);
        const controlled = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 && typeof error?.code === "string";
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "INTERNAL_ERROR",
            message: controlled ? error.message : "No fue posible completar la operación.",
            data: null,
            requestId: req.requestId
        });
    }
};

/**
 * Reintenta activar la clave independiente de operador ya persistida SIN generar una clave distinta ni tocar puente/JWT/API Key.
 */
export const retryOperatorAssertionActivation = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false, code: "INVALID_CLIENT", message: "clientId incorrecto.", data: null, requestId: req.requestId
            });
        }
        const stored = await MerchantBackofficeSecret.findOne({ clientId }).lean();
        if (!stored?.operatorAssertionSecret?.ciphertext || stored.bridgeStatus === "revoked") {
            return res.status(404).json({
                success: false,
                code: "OPERATOR_ASSERTION_NOT_FOUND",
                message: "No existe una clave de aserción de operador pendiente de activación para este comercio.",
                data: null,
                requestId: req.requestId
            });
        }
        const storedVersion = Number(stored.operatorAssertionVersion || 1);
        await activateOperatorAssertionCredential(clientId, stored.operatorAssertionSecret, storedVersion);
        const updated = await MerchantBackofficeSecret.updateOne(
            {
                clientId,
                "operatorAssertionSecret.ciphertext": stored.operatorAssertionSecret.ciphertext,
                $or: [{ operatorAssertionVersion: storedVersion }, { operatorAssertionVersion: { $exists: false } }]
            },
            { $set: { operatorAssertionStatus: "active", operatorAssertionVersion: storedVersion, updatedAt: new Date(), updatedBy: req.user?.username || "admin" } }
        );
        if (updated.matchedCount !== 1) {
            return res.status(409).json({
                success: false,
                code: "OPERATOR_ASSERTION_CONCURRENT_ROTATION",
                message: "La clave cambió durante la activación. Consulta el estado antes de continuar.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "backoffice_operator_assertion_activated",
            target: clientId,
            details: { retriedWithoutRotation: true }
        });
        return res.status(200).json({
            success: true,
            code: "OPERATOR_ASSERTION_ACTIVE",
            message: "Clave de aserción de operador activada sin rotar credenciales.",
            data: { clientId, operatorAssertionStatus: "active", bridgeStatus: stored.bridgeStatus },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) return next(error);
        const controlled = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 && typeof error?.code === "string";
        return res.status(controlled ? error.status : 500).json({
            success: false,
            code: controlled ? error.code : "INTERNAL_ERROR",
            message: controlled ? error.message : "No fue posible activar la clave de operador.",
            data: null,
            requestId: req.requestId
        });
    }
};

/**
 * Revoca el acceso del enlace administrativo del comercio.
 */
export const revokeBackofficeBridge = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId incorrecto.",
                data: null,
                requestId: req.requestId
            });
        }
        await callPerfectFlow(
            `/bridge-credentials/${encodeURIComponent(clientId)}`,
            {
                method: "DELETE"
            },
        );
        await MerchantBackofficeSecret.updateOne(
            {
                clientId
            },
            {
                $set: {
                    bridgeStatus: "revoked",
                    operatorAssertionStatus: "revoked"
                }
            },
        );
        await recordAudit({
            req,
            action: "backoffice_bridge_revoked",
            target: clientId,
            details: { operatorAssertionRevoked: true }
        });
        return res.status(200).json({
            success: true,
            code: "BRIDGE_REVOKED",
            message: "Se revocó el acceso del comercio y su clave de aserción de operador.",
            data: {
                clientId,
                bridgeStatus: "revoked",
                operatorAssertionStatus: "revoked"
            },
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
