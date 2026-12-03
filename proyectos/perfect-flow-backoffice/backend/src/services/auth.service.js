import { randomBytes, createHash } from "node:crypto";
import * as OTPAuth from "otpauth";
import AdminUser from "../models/AdminUser.js";
import MfaChallenge from "../models/MfaChallenge.js";
import { decryptEnrollmentSecret } from "./mfaEnrollment.crypto.js";

/** Calcula la huella del reto. El token original nunca se guarda en MongoDB. */
const hashToken = value => createHash("sha256").update(value).digest("hex");
/** Respuesta uniforme para retos vencidos, consumidos, revocados o códigos incorrectos. */

/** Crea un reto de cinco minutos después de comprobar usuario y contraseña.
 * @param {Object} options Identificador y versión de sesión del usuario autenticado.
 * @returns {Promise<Object>} Token opaco y fecha de vencimiento; todavía no concede acceso.
 */
export const crearRetoMfa = async ({
    userId,
    tokenVersion
}) => {
    const challengeToken = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    await MfaChallenge.create({
        tokenHash: hashToken(challengeToken),
        user: userId,
        tokenVersion,
        expiresAt,
        attempts: 0,
        consumedAt: null
    });
    return {
        challengeToken,
        expiresAt
    };
};

/** Consume un reto y un intervalo TOTP de forma atómica.
 * Los intentos fallidos se contabilizan fuera de la transacción para que no se reviertan.
 * Requiere que ambos modelos utilicen adminConnection y MongoDB soporte transacciones.
 * @param {Object} options challengeToken y code recibidos del formulario MFA.
 * @returns {Promise<Object>} Usuario y versión comprobados; nunca devuelve el secreto.
 */
export const verificarYConsumirRetoMfa = async ({
    challengeToken,
    code
}) => {
    if (typeof challengeToken !== "string" || !/^[a-f0-9]{64}$/i.test(challengeToken)) {
        const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
        mfaInvalidError.status = 401;
        mfaInvalidError.code = "MFA_INVALID";
        throw mfaInvalidError;
    }
    const challenge = await MfaChallenge.findOneAndUpdate(
        {
            tokenHash: hashToken(challengeToken),
            consumedAt: null,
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
    if (!challenge || typeof code !== "string" || !/^\d{6}$/.test(code)) {
        const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
        mfaInvalidError.status = 401;
        mfaInvalidError.code = "MFA_INVALID";
        throw mfaInvalidError;
    }
    return AdminUser.db.transaction(async session => {
        const pending = await MfaChallenge.findOne({
            _id: challenge._id,
            consumedAt: null,
            expiresAt: {
                $gt: new Date()
            }
        }).session(session);
        if (!pending) {
            const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
            mfaInvalidError.status = 401;
            mfaInvalidError.code = "MFA_INVALID";
            throw mfaInvalidError;
        }
        const user = await AdminUser.findById(pending.user).select("+mfaSecretEncrypted").session(session);
        if (!user?.active ||
            !user.mfaEnabled ||
            !user.mfaSecretEncrypted ||
            (user.tokenVersion || 0) !== pending.tokenVersion) {
            const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
            mfaInvalidError.status = 401;
            mfaInvalidError.code = "MFA_INVALID";
            throw mfaInvalidError;
        }
        const timestamp = Date.now();
        const totp = new OTPAuth.TOTP({
            issuer: "Perfect Flow",
            label: user.username,
            algorithm: "SHA1",
            digits: 6,
            period: 30,
            secret: OTPAuth.Secret.fromBase32(decryptEnrollmentSecret(user.mfaSecretEncrypted))
        });
        const delta = totp.validate({
            token: code,
            window: 1,
            timestamp
        });
        if (delta === null) {
            const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
            mfaInvalidError.status = 401;
            mfaInvalidError.code = "MFA_INVALID";
            throw mfaInvalidError;
        }
        const step = Math.floor(timestamp / 30000) + delta;
        if (step <= (user.mfaLastAcceptedStep ?? -1)) {
            const mfaInvalidError = new Error("El reto o el código no es válido. Inicia sesión nuevamente si venció.");
            mfaInvalidError.status = 401;
            mfaInvalidError.code = "MFA_INVALID";
            throw mfaInvalidError;
        }
        user.mfaLastAcceptedStep = step;
        pending.consumedAt = new Date();
        await user.save({
            session
        });
        await pending.save({
            session
        });
        return {
            userId: String(user._id),
            tokenVersion: user.tokenVersion || 0
        };
    });
};
