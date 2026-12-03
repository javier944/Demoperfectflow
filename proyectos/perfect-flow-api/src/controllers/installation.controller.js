import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { inspectConnections } from "../installation/installation-health.js";
import { readFile } from "node:fs/promises";

/** Estado de la última preparación local. Solo se publica detrás del middleware de infraestructura. */
export async function getInstallationStatus(req, res, next) {
    if (req.query.live === "true") {
        try {
            const services = await inspectConnections();
            const response = {
                code: "INSTALLATION_CONNECTIONS",
                message: "Resultado de las comprobaciones de lectura.",
                data: {
                    checkedAt: new Date().toISOString(),
                    services
                },
                success: true,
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
    }
    const file = new URL("../../.perfectflow-installation/status.json", import.meta.url);
    try {
        const report = JSON.parse(await readFile(file, "utf8"));
        const response = {
            code: "INSTALLATION_STATUS",
            message: "Estado al terminar la preparación.",
            data: report,
            success: true,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (error.code === "ENOENT") {
            const response = {
                code: "INSTALLATION_NOT_RUN",
                message: "No se ha ejecutado la preparación en este despliegue.",
                data: null,
                success: true,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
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
}

/** La ruta ya autenticó la clave global o la clave individual del comercio. */
export function getConnectionScope(req, res) {
    let databaseIdentity = null;
    if (req.backofficeAuthScope === "infrastructure" && mongoose.connection.readyState === 1) {
        const options = mongoose.connection.getClient().options;
        const server = options.srvHost || options.hosts.map(host => String(host).toLowerCase()).sort().join(",");
        databaseIdentity = createHash("sha256").update(server.toLowerCase() + "/" + mongoose.connection.name).digest("hex");
    }
    const response = {
        code: "BRIDGE_CONNECTED",
        data: {
            scope: req.backofficeAuthScope,
            clientId: req.backofficeClientId || null,
            ...(req.backofficeAuthScope === "infrastructure" ? { databaseIdentity, deploymentClientId: process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID || null } : {})
        },
        success: true,
        message: "Solicitud procesada correctamente.",
        requestId: req.requestId,
        source: "perfect-flow"
    };
    if (res.locals) {
        res.locals.processResult = response;
    }
    return res.status(200).json(response);
}
