import AdminUser from "../models/AdminUser.js";
import AdminAuditLog from "../models/AdminAuditLog.js";
import MfaChallenge from "../models/MfaChallenge.js";
import MfaEnrollment from "../models/MfaEnrollment.js";

/** Revoca sesiones y secretos únicamente por decisión administrativa con motivo. El usuario podrá vincular uno nuevo. */
export const resetUserMfa = async (req, res, next) => {
    try {
        if (!/^[a-f0-9]{24}$/i.test(req.params.id || "")) {
            return res.status(400).json({
                success: false,
                code: "USER_ID_INVALID",
                message: "Selecciona un usuario válido.",
                data: null,
                requestId: req.requestId
            });
        }
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        if (reason.length < 10 || reason.length > 500) {
            return res.status(400).json({
                success: false,
                code: "REASON_REQUIRED",
                message: "Explica el motivo de 10 a 500 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        await AdminUser.db.transaction(async session => {
            const user = await AdminUser.findById(req.params.id).session(session);
            if (!user) {
                const userNotFoundError = new Error("No se encontró el usuario.");
                userNotFoundError.status = 404;
                userNotFoundError.code = "USER_NOT_FOUND";
                throw userNotFoundError;
            }
            // Un admin ordinario no altera el segundo factor del propietario de mayor privilegio.
            if (user.role === "superadmin" && req.user.role !== "superadmin") {
                const roleForbiddenError = new Error("Esta cuenta requiere al administrador principal.");
                roleForbiddenError.status = 403;
                roleForbiddenError.code = "ROLE_FORBIDDEN";
                throw roleForbiddenError;
            }
            if (!user.mfaEnabled) {
                return;
            }
            user.mfaEnabled = false;
            user.mfaSecretEncrypted = undefined;
            user.mfaLastAcceptedStep = -1;
            user.tokenVersion = (user.tokenVersion || 0) + 1;
            await user.save({
                session
            });
            await MfaChallenge.deleteMany(
                {
                    user: user._id
                },
                {
                    session
                },
            );
            await MfaEnrollment.deleteMany(
                {
                    user: user._id
                },
                {
                    session
                },
            );
            await AdminAuditLog.create(
                [
                    {
                        operatorId: req.user.id,
                        operatorName: req.user.username,
                        action: "mfa_reset",
                        target: user.username,
                        requestId: req.requestId,
                        result: "success",
                        details: {
                            reason,
                            before: {
                                mfaEnabled: true
                            },
                            after: {
                                mfaEnabled: false
                            },
                            sessionsRevoked: true
                        }
                    },
                ],
                {
                    session
                },
            );
        });
        return res.status(200).json({
            success: true,
            code: "MFA_RESET",
            message: "Autenticador removido y sesiones revocadas. El usuario debe activarlo nuevamente.",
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
