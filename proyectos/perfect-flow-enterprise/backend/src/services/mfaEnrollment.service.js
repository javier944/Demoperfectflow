import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import * as OTPAuth from "otpauth";
import QRCode from "qrcode";
import AdminUser from "../models/AdminUser.js";
import AdminAuditLog from "../models/AdminAuditLog.js";
import MfaEnrollment from "../models/MfaEnrollment.js";
import { encryptEnrollmentSecret, decryptEnrollmentSecret } from "./mfaEnrollment.crypto.js";

/** Crea el generador con los mismos parámetros que el servicio de login. */
const totpFor = (username, secret) => new OTPAuth.TOTP({
    issuer: "Perfect Flow",
    label: username,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret)
});
/** Identifica usuarios activos que aún pueden vincular su primer autenticador. */
const availableUser = userId => ({
    _id: userId,
    active: true,
    mfaEnabled: {
        $ne: true
    }
});
/** Error público para una vinculación vencida, reemplazada o agotada. */

/** Devuelve solo estado público. Nunca expone secreto, QR ni hash de contraseña. */
export const getEnrollmentStatus = async userId => {
    const user = await AdminUser.findOne({
        _id: userId,
        active: true
    }).lean();
    if (!user) {
        const sessionInvalidError = new Error("Inicia sesión nuevamente.");
        sessionInvalidError.status = 401;
        sessionInvalidError.code = "SESSION_INVALID";
        throw sessionInvalidError;
    }
    const pending = await MfaEnrollment.findOne({
        user: userId,
        tokenVersion: user.tokenVersion || 0,
        expiresAt: {
            $gt: new Date()
        },
        attempts: {
            $lt: 5
        }
    }).lean();
    return {
        mfaEnabled: user.mfaEnabled === true,
        pending: !user.mfaEnabled && Boolean(pending),
        expiresAt: !user.mfaEnabled && pending ? pending.expiresAt : null
    };
};

/** Verifica la contraseña y guarda una vinculación nueva de diez minutos.
 * Reemplaza únicamente el intento pendiente. Una cuenta con MFA activo no admite este flujo.
 * Devuelve un PNG local en data URL; ningún servicio externo recibe el secreto.
 */
export const beginEnrollment = async ({
    userId,
    password
}) => {
    if (typeof password !== "string" || !password || password.length > 128) {
        const passwordRequiredError = new Error("Ingresa tu contraseña actual.");
        passwordRequiredError.status = 400;
        passwordRequiredError.code = "PASSWORD_REQUIRED";
        throw passwordRequiredError;
    }
    const user = await AdminUser.findOne(availableUser(userId)).select("+passwordHash").lean();
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
        const mfaSetupDeniedError = new Error("No se pudo iniciar la vinculación. Comprueba la contraseña y el estado MFA.");
        mfaSetupDeniedError.status = 403;
        mfaSetupDeniedError.code = "MFA_SETUP_DENIED";
        throw mfaSetupDeniedError;
    }
    const secret = new OTPAuth.Secret({
        size: 20
    }).base32;
    const secretEncrypted = encryptEnrollmentSecret(secret);
    const qrCodeDataUrl = await QRCode.toDataURL(totpFor(user.username, secret).toString(), {
        width: 280,
        margin: 2
    });
    const enrollmentId = randomUUID();
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await AdminUser.db.transaction(async session => {
        // La escritura arbitra setup/confirm simultáneos y cambios de contraseña o revocación.
        const locked = await AdminUser.updateOne(
            {
                ...availableUser(userId),
                passwordHash: user.passwordHash,
                tokenVersion: user.tokenVersion || 0
            },
            {
                $set: {
                    updatedAt: new Date()
                }
            },
            {
                session
            },
        );
        if (!locked.matchedCount) {
            const mfaEnrollmentInvalidError = new Error("La vinculación venció, cambió o agotó sus intentos. Inicia una nueva.");
            mfaEnrollmentInvalidError.status = 409;
            mfaEnrollmentInvalidError.code = "MFA_ENROLLMENT_INVALID";
            throw mfaEnrollmentInvalidError;
        }
        await MfaEnrollment.findOneAndUpdate(
            {
                user: userId
            },
            {
                $set: {
                    enrollmentId,
                    secretEncrypted,
                    tokenVersion: user.tokenVersion || 0,
                    attempts: 0,
                    expiresAt
                }
            },
            {
                upsert: true,
                new: true,
                runValidators: true,
                session
            },
        );
    });
    return {
        enrollmentId,
        qrCodeDataUrl,
        expiresAt
    };
};

/** Cuenta cada intento y confirma secreto, activación, revocación y auditoría en una transacción.
 * req aporta únicamente actor/requestId para auditoría; nunca se guarda su body.
 */
export const completeEnrollment = async ({
    userId,
    enrollmentId,
    code,
    req
}) => {
    if (typeof enrollmentId !== "string" || !/^[a-f0-9-]{36}$/i.test(enrollmentId)) {
        const mfaEnrollmentInvalidError = new Error("La vinculación venció, cambió o agotó sus intentos. Inicia una nueva.");
        mfaEnrollmentInvalidError.status = 409;
        mfaEnrollmentInvalidError.code = "MFA_ENROLLMENT_INVALID";
        throw mfaEnrollmentInvalidError;
    }
    const attempt = await MfaEnrollment.findOneAndUpdate(
        {
            user: userId,
            enrollmentId,
            expiresAt: {
                $gt: new Date()
            },
            attempts: {
                $lt: 5
            }
        },
        {
            $inc: {
                attempts: 1
            }
        },
        {
            new: true
        },
    );
    if (!attempt) {
        const mfaEnrollmentInvalidError = new Error("La vinculación venció, cambió o agotó sus intentos. Inicia una nueva.");
        mfaEnrollmentInvalidError.status = 409;
        mfaEnrollmentInvalidError.code = "MFA_ENROLLMENT_INVALID";
        throw mfaEnrollmentInvalidError;
    }
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
        const mfaCodeRequiredError = new Error("Ingresa los seis dígitos del autenticador.");
        mfaCodeRequiredError.status = 400;
        mfaCodeRequiredError.code = "MFA_CODE_REQUIRED";
        throw mfaCodeRequiredError;
    }
    await AdminUser.db.transaction(async session => {
        const pending = await MfaEnrollment.findOne({
            user: userId,
            enrollmentId,
            expiresAt: {
                $gt: new Date()
            }
        }).select("+secretEncrypted").session(session);
        const user = await AdminUser.findOne(availableUser(userId)).session(session);
        if (!pending || !user || (user.tokenVersion || 0) !== pending.tokenVersion) {
            const mfaEnrollmentInvalidError = new Error("La vinculación venció, cambió o agotó sus intentos. Inicia una nueva.");
            mfaEnrollmentInvalidError.status = 409;
            mfaEnrollmentInvalidError.code = "MFA_ENROLLMENT_INVALID";
            throw mfaEnrollmentInvalidError;
        }
        const timestamp = Date.now();
        const totp = totpFor(user.username, decryptEnrollmentSecret(pending.secretEncrypted));
        const delta = totp.validate({
            token: code,
            window: 1,
            timestamp
        });
        if (delta === null) {
            const mfaCodeInvalidError = new Error("El código no coincide. Revisa el autenticador.");
            mfaCodeInvalidError.status = 400;
            mfaCodeInvalidError.code = "MFA_CODE_INVALID";
            throw mfaCodeInvalidError;
        }
        user.mfaEnabled = true;
        user.mfaSecretEncrypted = pending.secretEncrypted;
        user.mfaLastAcceptedStep = Math.floor(timestamp / 30000) + delta;
        user.tokenVersion = (user.tokenVersion || 0) + 1;
        await user.save({
            session
        });
        await MfaEnrollment.deleteOne(
            {
                _id: pending._id,
                enrollmentId
            },
            {
                session
            },
        );
        await AdminAuditLog.create(
            [
                {
                    operatorId: String(user._id),
                    operatorName: user.username,
                    action: "mfa_enabled",
                    target: user.username,
                    result: "success",
                    requestId: req?.requestId,
                    details: {
                        sessionsRevoked: true
                    },
                    createdAt: new Date()
                },
            ],
            {
                session
            },
        );
    });
    return {
        mfaEnabled: true,
        signInRequired: true
    };
};
