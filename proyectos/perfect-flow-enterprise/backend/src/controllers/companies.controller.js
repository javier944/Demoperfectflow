import { validateInstallation, buildIntegrationFiles } from "../services/installationEnvironment.service.js";
/** Consulta y administra comercios dentro del ámbito permitido por la sesión del operador. */

import MerchantCompany from "../models/MerchantCompany.js";
import { randomBytes } from "node:crypto";
import { issueCompanyApiCredential } from "../services/companyCredential.service.js";
import { recordAudit } from "../services/audit.service.js";
import { parsePagination } from "../services/reports.service.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";
/**
 * Comprueba el formato del identificador antes de utilizarlo.
 */
const validId = value => {
    return /^[A-Za-z0-9._:-]{1,120}$/.test(value);
};
/**
 * Enmascara el valor antes de exponerlo en la respuesta.
 */
const mask = value => {
    return value ? `********${value.slice(-4)}` : null;
};
/**
 * Construye la representación pública de la empresa sin exponer su credencial completa.
 */
const publicCompany = company => {
    return {
        id: String(company._id),
        clientId: company.clientId,
        legalName: company.legalName,
        tradeName: company.tradeName,
        contactEmail: company.contactEmail,
        active: company.active,
        credentialStatus: company.credentialStatus,
        credentialLastFour: company.credentialLastFour,
        createdAt: company.createdAt,
        updatedAt: company.updatedAt
    };
};
/**
 * Devuelve las empresas con paginación y filtros administrativos.
 */
export const listCompanies = async (req, res, next) => {
    try {
        const {
            page,
            limit
        } = parsePagination(req.query);
        const clientId = String(req.query.clientId ?? "").trim();
        const filter = clientId ? {
            clientId
        } : {};
        const [total, rows] = await Promise.all([
            MerchantCompany.countDocuments(filter),
            MerchantCompany.find(filter).lean().sort({
                createdAt: -1
            }).skip((page - 1) * limit).limit(limit).exec(),
        ]);
        return res.status(200).json({
            success: true,
            code: "COMPANIES",
            message: "Empresas registradas.",
            data: {
                page,
                limit,
                total,
                rows: rows.map(publicCompany)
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
 * Valida y registra una empresa dentro del catálogo administrativo.
 */
export const createCompany = async (req, res, next) => {
    try {
        const clientId = String(req.body?.clientId ?? "").trim() || `pf_${randomBytes(8).toString("hex")}`;
        const legalName = String(req.body?.legalName ?? "").trim();
        const tradeName = String(req.body?.tradeName ?? "").trim();
        const contactEmail = String(req.body?.contactEmail ?? "").trim().toLowerCase();
        if (!validId(clientId) ||
            legalName.length < 3 ||
            legalName.length > 180 ||
            tradeName.length > 180 ||
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_COMPANY",
                message: "Revisa clientId, razón social y correo electrónico.",
                data: null,
                requestId: req.requestId
            });
        }
        const now = new Date();
        let company;
        try {
            const result = await MerchantCompany.create({
                clientId,
                legalName,
                tradeName,
                contactEmail,
                active: true,
                credentialStatus: "not_issued",
                credentialLastFour: null,
                createdBy: req.user.username,
                createdAt: now,
                updatedAt: now
            });
            company = await MerchantCompany.findOne({
                _id: result._id
            }).lean();
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "COMPANY_EXISTS",
                    message: "Este clientId ya tiene una empresa registrada.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        await recordAudit({
            req,
            action: "company_created",
            target: clientId,
            details: {
                legalName
            }
        });
        return res.status(201).json({
            success: true,
            code: "COMPANY_CREATED",
            message: "Empresa registrada.",
            data: publicCompany(company),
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
 * Actualiza la empresa sin modificar campos ajenos a la operación.
 */
export const updateCompany = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const active = req.body?.active;
        if (!validId(clientId) || typeof active !== "boolean") {
            return res.status(400).json({
                success: false,
                code: "INVALID_COMPANY_UPDATE",
                message: "clientId y estado activo son requeridos.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!active) {
            await callPerfectFlow(
                `/credentials/${encodeURIComponent(clientId)}`,
                {
                    method: "DELETE",
                    body: {
                        operatorId: req.user.username
                    }
                },
            );
        }
        const company = await MerchantCompany.findOneAndUpdate(
            {
                clientId
            },
            {
                $set: Object.assign(
                    {},
                    {
                        active
                    },
                    active ? {} : {
                        credentialStatus: "revoked"
                    },
                    {
                        updatedAt: new Date()
                    },
                )
            },
            {
                returnDocument: "after"
            },
        ).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "company_status_updated",
            target: clientId,
            details: {
                active
            }
        });
        return res.status(200).json({
            success: true,
            code: "COMPANY_UPDATED",
            message: "Estado actualizado.",
            data: publicCompany(company),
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
 * Genera o actualiza la credencial de la empresa mediante el flujo existente.
 */
export const issueCompanyCredential = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const company = await MerchantCompany.findOne({
            clientId,
            active: true
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada o inactiva.",
                data: null,
                requestId: req.requestId
            });
        }
        const installation = req.body?.installation;
        const environment = process.env.NODE_ENV === "production" ? "production" : "development";
        if (installation) validateInstallation(installation, environment);
        const credential = await issueCompanyApiCredential(company, req, { rotate: req.body?.rotate !== false });
        const files = installation ? buildIntegrationFiles(clientId, environment, installation, credential) : undefined;
        res.set("Cache-Control", "no-store");
        return res.status(200).json({
            success: true,
            code: "CREDENTIAL_ACTIVE",
            message: "Credencial activa en Perfect Flow.",
            data: {
                clientId,
                credential,
                PERFECT_FLOW_CLIENT_ID: clientId,
                PERFECT_FLOW_API_KEY: credential,
                environment: process.env.NODE_ENV === "production" ? "production" : "development",
                ...(files ? { files } : {}),
                credentialStatus: "active",
                note: "Copia la clave ahora. No volverá a mostrarse."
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
 * Consulta el reporte limitado a la empresa solicitada.
 */
export const companyReport = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const {
            page,
            limit
        } = parsePagination(req.query);
        const report = String(req.params.report ?? "").trim();
        if (!["clients", "deposits", "validations", "withdrawals", "billing", "accounts"].includes(report)) {
            return res.status(404).json({
                success: false,
                code: "REPORT_NOT_FOUND",
                message: "Reporte no encontrado.",
                data: null,
                requestId: req.requestId
            });
        }
        const {
            getReport
        } = await import("../services/reports.service.js");
        const result = await getReport(
            report,
            {
                ...req.query,
                clientId,
                page,
                limit
            },
            req.user.role,
        );
        return res.status(200).json({
            success: true,
            code: "COMPANY_REPORT",
            message: "Reporte de empresa.",
            data: result,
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
