/** Administra altas, roles, estados y cambios de contraseña de usuarios del panel. */

import AdminUser from "../models/AdminUser.js";
import { withUserQuota, describeUserQuota } from "../services/userQuota.service.js";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { recordAudit } from "../services/audit.service.js";
import { ALL_ROLES, ROLES } from "../config/roles.js";
const publicFields = {
    passwordHash: 0,
    mfaSecretEncrypted: 0
};

// El rol superadmin solo puede aprovisionarse desde Enterprise.
// La interfaz de usuarios de Backoffice nunca puede asignarlo ni modificarlo.

/**
 * Comprueba que el operador puede asignar el rol solicitado.
 */
const assertAssignableRole = role => {
    if (role === ROLES.SUPERADMIN) {
        const superadminEnterpriseOnlyError = new Error("El superadmin se administra exclusivamente desde Enterprise.");
        superadminEnterpriseOnlyError.status = 403;
        superadminEnterpriseOnlyError.code = "SUPERADMIN_ENTERPRISE_ONLY";
        throw superadminEnterpriseOnlyError;
    }
    if (!ALL_ROLES.includes(role)) {
        const invalidRoleError = new Error("El rol indicado no existe.");
        invalidRoleError.status = 400;
        invalidRoleError.code = "INVALID_ROLE";
        throw invalidRoleError;
    }
};

/**
 * Valida y obtiene el identificador del usuario solicitado.
 */

/**
 * Cuenta los administradores activos para proteger la administración del sistema.
 */
const activeAdminCount = () => {
    return AdminUser.countDocuments({
        role: ROLES.ADMIN,
        active: true
    });
};

/**
 * Consulta los usuarios usando los filtros y permisos del módulo administrativo.
 */
export const getUsers = async (req, res, next) => {
    try {
        const search = String(req.query.search ?? "").trim().toLowerCase();
        const role = String(req.query.role ?? "").trim();
        const status = String(req.query.status ?? "").trim();
        const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
        const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 25));
        const filter = {};
        if (search) {
            filter.username = {
                $regex: search.replace(/[^a-z0-9._-]/g, ""),
                $options: "i"
            };
        }
        if (role) {
            if (!ALL_ROLES.includes(role)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_ROLE",
                    message: "Rol no válido.",
                    data: null,
                    requestId: req.requestId
                });
            }
            filter.role = role;
        }
        if (status) {
            if (!["active", "inactive"].includes(status)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_STATUS",
                    message: "Estado no válido.",
                    data: null,
                    requestId: req.requestId
                });
            }
            filter.active = status === "active";
        }
        const [total, records] = await Promise.all([
            AdminUser.countDocuments(filter),
            AdminUser.find(filter, publicFields, {}).lean().sort({
                createdAt: -1
            }).skip((page - 1) * limit).limit(limit).exec(),
        ]);
        return res.status(200).json({
            success: true,
            code: "USERS_FOUND",
            message: "Usuarios encontrados.",
            data: {
                total,
                page,
                limit,
                users: records.map(user => ({
                    ...user,
                    id: String(user._id)
                }))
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
 * Valida y registra el usuario con las reglas y permisos existentes.
 */
export const signUp = async (req, res, next) => {
    try {
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = req.body?.password;
        const role = String(req.body?.role ?? "").trim() || ROLES.USER;
        if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USERNAME",
                message: "El usuario debe tener entre 3 y 60 caracteres válidos.",
                data: null,
                requestId: req.requestId
            });
        }
        if (typeof password !== "string" || password.length < 14) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PASSWORD",
                message: "La contraseña debe tener al menos 14 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        assertAssignableRole(role);
        const passwordHash = await bcrypt.hash(password, 12);
        const now = new Date();
        let result;
        try {
            result = await withUserQuota(() => AdminUser.create({
                username,
                passwordHash,
                role,
                active: true,
                tokenVersion: 0,
                createdAt: now,
                updatedAt: now
            }));
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "USERNAME_IN_USE",
                    message: "El usuario ya existe.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        await recordAudit({
            req,
            action: "user_created",
            target: username,
            details: {
                role
            }
        });
        return res.status(201).json({
            success: true,
            code: "USER_CREATED",
            message: "Usuario creado correctamente.",
            data: {
                id: String(result._id),
                username,
                role,
                active: true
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
 * Valida y actualiza los campos permitidos del usuario.
 */
export const updateUser = async (req, res, next) => {
    try {
        if (!ObjectId.isValid(req.params.id) || String(new ObjectId(req.params.id)) !== req.params.id) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USER_ID",
                message: "El identificador del usuario no es válido.",
                data: null,
                requestId: req.requestId
            });
        }
        const id = new ObjectId(req.params.id);
        const role = req.body?.role;
        const active = req.body?.active;
        if (role === undefined && active === undefined) {
            return res.status(400).json({
                success: false,
                code: "USER_CHANGES_REQUIRED",
                message: "Indica el rol o estado que deseas modificar.",
                data: null,
                requestId: req.requestId
            });
        }
        if (role !== undefined) {
            assertAssignableRole(role);
        }
        if (active !== undefined && typeof active !== "boolean") {
            return res.status(400).json({
                success: false,
                code: "INVALID_STATUS",
                message: "El estado debe ser booleano.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await AdminUser.findOne({
            _id: id
        }).lean();
        if (!user) {
            return res.status(404).json({
                success: false,
                code: "USER_NOT_FOUND",
                message: "Usuario no encontrado.",
                data: null,
                requestId: req.requestId
            });
        }
        if (user.role === ROLES.SUPERADMIN) {
            return res.status(403).json({
                success: false,
                code: "SUPERADMIN_ENTERPRISE_ONLY",
                message: "El superadmin se administra exclusivamente desde Enterprise.",
                data: null,
                requestId: req.requestId
            });
        }
        const nextRole = role ?? user.role;
        const nextActive = active ?? user.active;
        if (String(id) === req.user.id && (!nextActive || nextRole !== user.role)) {
            return res.status(409).json({
                success: false,
                code: "SELF_CHANGE_FORBIDDEN",
                message: "No puedes desactivar tu sesión o cambiar tu propio rol.",
                data: null,
                requestId: req.requestId
            });
        }
        if (user.role === ROLES.ADMIN && user.active && (!nextActive || nextRole !== ROLES.ADMIN)) {
            if ((await activeAdminCount()) <= 1) {
                return res.status(409).json({
                    success: false,
                    code: "LAST_ADMIN",
                    message: "No puedes desactivar o degradar al último administrador activo.",
                    data: null,
                    requestId: req.requestId
                });
            }
        }

        /**
         * Ejecuta la actualización autorizada conservando el control de cuota existente.
         */
        const applyChange = () => {
            return AdminUser.updateOne(
                {
                    _id: id
                },
                {
                    $set: {
                        role: nextRole,
                        active: nextActive,
                        registrationStatus: nextActive ? "approved" : "inactive",
                        updatedAt: new Date()
                    },
                    $inc: {
                        tokenVersion: 1
                    }
                },
            );
        };
        if (!user.active && nextActive) {
            await withUserQuota(applyChange);
        } else {
            await applyChange();
        }
        await recordAudit({
            req,
            action: "user_updated",
            target: user.username,
            details: {
                before: {
                    role: user.role,
                    active: user.active
                },
                after: {
                    role: nextRole,
                    active: nextActive
                }
            }
        });
        return res.status(200).json({
            success: true,
            code: "USER_UPDATED",
            message: "Usuario actualizado correctamente.",
            data: {
                id: String(id),
                username: user.username,
                role: nextRole,
                active: nextActive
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
 * Actualiza la contraseña y aplica la invalidación de sesiones prevista.
 */
export const updateUserPassword = async (req, res, next) => {
    try {
        if (!ObjectId.isValid(req.params.id) || String(new ObjectId(req.params.id)) !== req.params.id) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USER_ID",
                message: "El identificador del usuario no es válido.",
                data: null,
                requestId: req.requestId
            });
        }
        const id = new ObjectId(req.params.id);
        const password = req.body?.password;
        if (typeof password !== "string" || password.length < 14) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PASSWORD",
                message: "La contraseña debe tener al menos 14 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await AdminUser.findOne({
            _id: id
        }).lean();
        if (!user) {
            return res.status(404).json({
                success: false,
                code: "USER_NOT_FOUND",
                message: "Usuario no encontrado.",
                data: null,
                requestId: req.requestId
            });
        }
        if (user.role === ROLES.SUPERADMIN) {
            return res.status(403).json({
                success: false,
                code: "SUPERADMIN_ENTERPRISE_ONLY",
                message: "La contraseña del superadmin se administra desde Enterprise.",
                data: null,
                requestId: req.requestId
            });
        }
        const passwordHash = await bcrypt.hash(password, 12);
        await AdminUser.updateOne(
            {
                _id: id
            },
            {
                $set: {
                    passwordHash,
                    updatedAt: new Date()
                },
                $inc: {
                    tokenVersion: 1
                }
            },
        );
        await recordAudit({
            req,
            action: "user_password_reset",
            target: user.username
        });
        return res.status(200).json({
            success: true,
            code: "PASSWORD_UPDATED",
            message: "Contraseña actualizada. Las sesiones anteriores se invalidaron.",
            data: null,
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

/** La cuota se consulta desde Enterprise; no confía en cifras enviadas por el navegador. */
export const getUsersQuota = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "USERS_QUOTA",
            message: "Cuota de usuarios del comercio.",
            data: await describeUserQuota(),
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
