import {
    listDeploymentAddresses,
    suggestDeploymentAddresses,
    assertDeploymentAddresses
} from "../services/deploymentAddresses.service.js";
import { getMerchantPldKey } from "../services/merchantPldKey.service.js";
import { prepareInstallation, validateInstallation } from "../services/installationEnvironment.service.js";
import { randomBytes } from "node:crypto";
import MerchantCompany from "../models/MerchantCompany.js";
import {
    configureDeployment,
    deploymentEnvironment,
    findDeployment,
    getDeploymentStatus,
    reportIdentity
} from "../services/merchantDeployment.service.js";
import { recordAudit } from "../services/audit.service.js";

/** Consulta el estado del despliegue registrado para un comercio. */
export const readDeployment = async (req, res) => {
    try {
        const { clientId } = req.params;
        if (!await MerchantCompany.exists({ clientId })) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                data: null,
                requestId: req.requestId
            });
        }
        const deployment = await findDeployment(clientId);
        return res.status(200).json({
            success: true,
            code: "DEPLOYMENT_STATUS",
            data: getDeploymentStatus(clientId, deployment),
            requestId: req.requestId
        });
    } catch (error) {
        const conflict = error.code === 11000;
        const status = conflict ? 409 : error.status || 500;
        const code = conflict ? "DEPLOYMENT_CONFLICT" : typeof error.code === "string" && error.status ? error.code : "INTERNAL_ERROR";
        const message = status === 500
            ? "No fue posible configurar el despliegue."
            : conflict
                ? "El destino ya pertenece a otro comercio."
                : error.message;
        return res.status(status).json({
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        });
    }
};

/** Sugiere puertos y direcciones disponibles para el despliegue de un comercio activo. */
export const readDeploymentSuggestions = async (req, res) => {
    try {
        const { clientId } = req.params;
        if (!await MerchantCompany.exists({ clientId, active: true })) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                data: null,
                requestId: req.requestId
            });
        }
        const environment = deploymentEnvironment();
        const records = await listDeploymentAddresses(environment);
        res.set("Cache-Control", "no-store");
        return res.status(200).json({
            success: true,
            code: "DEPLOYMENT_SUGGESTIONS",
            data: suggestDeploymentAddresses(clientId, environment, records),
            requestId: req.requestId
        });
    } catch (error) {
        const conflict = error.code === 11000;
        const status = conflict ? 409 : error.status || 500;
        const code = conflict ? "DEPLOYMENT_CONFLICT" : typeof error.code === "string" && error.status ? error.code : "INTERNAL_ERROR";
        const message = status === 500
            ? "No fue posible configurar el despliegue."
            : conflict
                ? "El destino ya pertenece a otro comercio."
                : error.message;
        return res.status(status).json({
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        });
    }
};

/** Verifica y registra la configuración de despliegue del comercio. */
export const saveDeployment = async (req, res) => {
    try {
        const { clientId } = req.params;
        const data = await configureDeployment(clientId, req.body || {}, req.user.username);
        await recordAudit({
            req,
            action: "merchant_deployment_configured",
            target: clientId,
            details: { environment: data.environment, reportConfigured: data.reportConfigured }
        });
        return res.status(200).json({
            success: true,
            code: "DEPLOYMENT_CONFIGURED",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        const conflict = error.code === 11000;
        const status = conflict ? 409 : error.status || 500;
        const code = conflict ? "DEPLOYMENT_CONFLICT" : typeof error.code === "string" && error.status ? error.code : "INTERNAL_ERROR";
        const message = status === 500
            ? "No fue posible configurar el despliegue."
            : conflict
                ? "El destino ya pertenece a otro comercio."
                : error.message;
        return res.status(status).json({
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        });
    }
};

/** Genera secretos de infraestructura y facturación comercial para el comercio indicado. */
export const generateDeploymentSecrets = async (req, res) => {
    try {
        const { clientId } = req.params;
        if (!await MerchantCompany.exists({ clientId, active: true })) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                data: null,
                requestId: req.requestId
            });
        }

        const environment = deploymentEnvironment();
        if (req.body?.environment !== environment) {
            return res.status(400).json({
                success: false,
                code: "DEPLOYMENT_ENVIRONMENT_MISMATCH",
                message: "Selecciona el entorno de este Enterprise.",
                data: null,
                requestId: req.requestId
            });
        }

        const data = {
            clientId,
            environment,
            PERFECT_FLOW_DEPLOYMENT_CLIENT_ID: clientId,
            PERFECT_FLOW_INFRASTRUCTURE_SECRET: randomBytes(32).toString("hex"),
            PERFECT_FLOW_COMMERCIAL_BILLING_SECRET: randomBytes(32).toString("hex")
        };
        await recordAudit({
            req,
            action: "merchant_deployment_secrets_generated",
            target: clientId,
            details: { environment }
        });
        res.set("Cache-Control", "no-store");
        return res.status(201).json({
            success: true,
            code: "DEPLOYMENT_SECRETS_GENERATED",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        const conflict = error.code === 11000;
        const status = conflict ? 409 : error.status || 500;
        const code = conflict ? "DEPLOYMENT_CONFLICT" : typeof error.code === "string" && error.status ? error.code : "INTERNAL_ERROR";
        const message = status === 500
            ? "No fue posible configurar el despliegue."
            : conflict
                ? "El destino ya pertenece a otro comercio."
                : error.message;
        return res.status(status).json({
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        });
    }
};

/** Prepara el paquete de archivos de entorno inicial para un comercio validando unicidad de destinos y bases. */
export const prepareMerchantInstallation = async (req, res) => {
    try {
        const { clientId } = req.params;
        if (!await MerchantCompany.exists({ clientId, active: true })) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Comercio no encontrado.",
                data: null,
                requestId: req.requestId
            });
        }

        const environment = deploymentEnvironment();
        if (req.body?.environment !== environment) {
            return res.status(400).json({
                success: false,
                code: "DEPLOYMENT_ENVIRONMENT_MISMATCH",
                message: "Selecciona el entorno de este Enterprise.",
                data: null,
                requestId: req.requestId
            });
        }

        const configuration = req.body?.configuration || {};
        // Conserva parámetros AWS del mismo comercio si un consumidor anterior no los envía.
        const previous = await findDeployment(clientId);
        const validated = validateInstallation(configuration, environment, previous || {});
        const registered = await listDeploymentAddresses(environment);
        assertDeploymentAddresses(clientId, environment, validated, registered);

        const identities = [
            reportIdentity(validated.reports.uri).identity,
            reportIdentity(validated.backoffice.uri).identity
        ];
        const hasDatabaseConflict = registered.some(
            row =>
                row.clientId !== clientId &&
                (identities.includes(row.reportIdentity) || identities.includes(row.backofficeIdentity))
        );
        if (hasDatabaseConflict) {
            return res.status(409).json({
                success: false,
                code: "DEPLOYMENT_CONFLICT",
                message: "Una de las bases MongoDB pertenece a otro comercio.",
                data: null,
                requestId: req.requestId
            });
        }

        const pldEvidenceKey = await getMerchantPldKey(clientId, environment);
        const data = prepareInstallation(clientId, environment, configuration, pldEvidenceKey, previous || {});
        await recordAudit({
            req,
            action: "merchant_installation_prepared",
            target: clientId,
            details: { environment }
        });
        res.set("Cache-Control", "no-store");
        return res.status(201).json({
            success: true,
            code: "INSTALLATION_PREPARED",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        const conflict = error.code === 11000;
        const status = conflict ? 409 : error.status || 500;
        const code = conflict ? "DEPLOYMENT_CONFLICT" : typeof error.code === "string" && error.status ? error.code : "INTERNAL_ERROR";
        const message = status === 500
            ? "No fue posible configurar el despliegue."
            : conflict
                ? "El destino ya pertenece a otro comercio."
                : error.message;
        return res.status(status).json({
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        });
    }
};
