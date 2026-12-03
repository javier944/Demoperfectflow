/** Coordina las solicitudes de aprovisionamiento de comercios y registra sus resultados. */
import MerchantCompany from "../models/MerchantCompany.js";
import MerchantBackofficeProvisioning from "../models/MerchantBackofficeProvisioning.js";
import { recordAudit } from "../services/audit.service.js";
const CLIENT = /^[A-Za-z0-9._:-]{1,120}$/;
const MODULES = [
    "dashboard",
    "validations",
    "accounts",
    "withdrawals",
    "deposits",
    "billing",
    "shared-clabes",
    "processors",
    "users",
];
/**
 * Busca la empresa requerida por la operación administrativa.
 */
const getCompany = async clientId => {
    if (!CLIENT.test(clientId)) {
        const invalidClientError = new Error("clientId incorrecto.");
        invalidClientError.status = 400;
        invalidClientError.code = "INVALID_CLIENT";
        throw invalidClientError;
    }
    const company = await MerchantCompany.findOne({
        clientId
    }).lean();
    if (!company) {
        const companyNotFoundError = new Error("Comercio no registrado.");
        companyNotFoundError.status = 404;
        companyNotFoundError.code = "COMPANY_NOT_FOUND";
        throw companyNotFoundError;
    }
    return company;
};
/**
 * Construye los datos administrativos de configuración con los campos permitidos.
 */
const buildDocument = (company, stored) => {
    return {
        schemaVersion: 1,
        clientId: company.clientId,
        companyName: company.tradeName || company.legalName,
        enabled: company.active === true && stored?.enabled !== false,
        api: {
            perfectFlowBaseUrl: "/api/v1",
            enterpriseBaseUrl: "/api"
        },
        modules: stored?.modules || MODULES,
        limits: {
            maxReportDays: stored?.maxReportDays || 31,
            pageSize: stored?.pageSize || 30
        },
        issuedAt: stored?.updatedAt || company.updatedAt || company.createdAt,
        // No incluye URIs privadas, secretos JWT, claves comerciales ni contraseñas.
        secretDelivery: "server_side_only"
    };
};
/**
 * Consulta la configuración del Backoffice asociada a la empresa.
 */
export const getCompanyProvisioning = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const company = await getCompany(clientId);
        const stored = await MerchantBackofficeProvisioning.findOne({
            clientId
        }).lean();
        return res.status(200).json({
            success: true,
            code: "PROVISIONING_CONFIG",
            message: "Configuración del comercio.",
            data: buildDocument(company, stored),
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
 * Valida y guarda la configuración de aprovisionamiento del comercio.
 */
export const updateCompanyProvisioning = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const company = await getCompany(clientId);
        const {
            enabled,
            modules,
            maxReportDays,
            pageSize
        } = req.body || {};
        if (typeof enabled !== "boolean" ||
            !(modules instanceof Array) ||
            !modules.every(item => MODULES.includes(item)) ||
            new Set(modules).size !== modules.length ||
            !Number.isInteger(maxReportDays) ||
            maxReportDays < 1 ||
            maxReportDays > 365 ||
            !Number.isInteger(pageSize) ||
            pageSize < 1 ||
            pageSize > 100) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PROVISIONING_CONFIG",
                message: "Revisa estado, módulos y límites.",
                data: null,
                requestId: req.requestId
            });
        }
        const now = new Date();
        await MerchantBackofficeProvisioning.updateOne(
            {
                clientId
            },
            {
                $set: {
                    enabled,
                    modules,
                    maxReportDays,
                    pageSize,
                    updatedAt: now,
                    updatedBy: req.user.username
                },
                $setOnInsert: {
                    createdAt: now
                }
            },
            {
                upsert: true
            },
        );
        await recordAudit({
            req,
            action: "merchant_backoffice_provisioning_updated",
            target: clientId,
            details: {
                enabled,
                modules,
                maxReportDays,
                pageSize
            }
        });
        return res.status(200).json({
            success: true,
            code: "PROVISIONING_UPDATED",
            message: "Configuración guardada.",
            data: buildDocument(
                company,
                {
                    enabled,
                    modules,
                    maxReportDays,
                    pageSize,
                    updatedAt: now
                },
            ),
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
