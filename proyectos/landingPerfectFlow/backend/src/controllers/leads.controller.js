/** Gestiona los contactos de la landing y entrega el resultado de la solicitud comercial. */

import Leads from "../models/Leads.js";
/**
 * Valida o normaliza el campo recibido por el formulario.
    */
function field(body, name, minimum, maximum) {
    const value = body[name];
    if (typeof value !== "string" || value.trim().length < minimum || value.trim().length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
        const error = new Error(`${name} debe ser texto de ${minimum} a ${maximum} caracteres.`);
        error.status = 400;
        error.code = "INVALID_LEAD_DATA";
        throw error;
    }
    return value.trim();
}
/**
 * Valida el parámetro de paginación de la consulta.
    */
function pageParameter(value, fallback, maximum) {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== "string" || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > maximum) {
        const error = new Error("La paginación no es válida.");
        error.status = 400;
        error.code = "INVALID_PAGINATION";
        throw error;
    }
    return Number(value);
}
/**
 * Consulta los contactos usando los filtros y la paginación disponibles.
    */
export async function getLeads(req, res, next) {
    try {
        const page = pageParameter(req.query.page, 1, 10_000);
        const limit = pageParameter(req.query.limit, 25, 100);
        const [rows, total] = await Promise.all([Leads.find().select("name email mobile message createdAt").sort({
            createdAt: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).maxTimeMS(5000).lean(), Leads.countDocuments().maxTimeMS(5000)]);
        return res.status(200).json({
            success: true,
            code: "LEADS_LIST",
            message: "Solicitudes de contacto.",
            data: rows.map(({
                _id,
                ...lead
            }) => ({
                id: String(_id),
                ...lead
            })),
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            },
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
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
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
}
/**
 * Valida y guarda un contacto recibido desde el formulario de la Landing.
    */
export async function createLeads(req, res, next) {
    try {
        if (!req.is("application/json")) {
            return res.status(415).json({
                success: false,
                code: "JSON_REQUIRED",
                message: "Envía Content-Type: application/json.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        const body = req.body;
        if (!body || typeof body !== "object" || body instanceof Array || Object.keys(body).some(key => !["name", "email", "mobile", "message"].includes(key))) {
            return res.status(400).json({
                success: false,
                code: "INVALID_LEAD_DATA",
                message: "Envía name, email, mobile y message en un objeto JSON.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        const name = field(body, "name", 2, 120);
        const email = field(body, "email", 5, 254).toLowerCase();
        const mobile = field(body, "mobile", 8, 25);
        const message = field(body, "message", 10, 2000);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_EMAIL",
                message: "Escribe un correo válido.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        if (!/^\+?[\d\s()\-]+$/.test(mobile) || mobile.replace(/\D/g, "").length < 8 || mobile.replace(/\D/g, "").length > 15) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PHONE",
                message: "Escribe un teléfono de 8 a 15 dígitos.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        await Leads.create({
            name,
            email,
            mobile,
            message
        });
        return res.status(201).json({
            success: true,
            code: "LEAD_CREATED",
            message: "Recibimos tu solicitud. Nuestro equipo se pondrá en contacto contigo.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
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
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
}
