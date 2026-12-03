/** Verifica exclusión concurrente, consumo y revocación contra un replica set local. */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as OTPAuth from "otpauth";
import { adminConnection } from "../src/database/connections.js";
import AdminUser from "../src/models/AdminUser.js";
import MfaChallenge from "../src/models/MfaChallenge.js";
import { encryptEnrollmentSecret } from "../src/services/mfaEnrollment.crypto.js";
import { crearRetoMfa, verificarYConsumirRetoMfa } from "../src/services/auth.service.js";
const uri = process.env.PF_MFA_TEST_MONGO_URI;
test(
    "MongoDB real: MFA consume una vez y rechaza intervalo repetido, revocación e intentos agotados",
    {
        skip: !uri ? "Requiere PF_MFA_TEST_MONGO_URI con replica set local de pruebas." : false,
    },
    async (t) => {
        const url = new URL(uri);
        assert.equal(url.protocol, "mongodb:");
        assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
        process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
        const dbName = "mfa_test_" + randomUUID().replaceAll("-", "");
        await adminConnection.openUri(uri, {
            dbName,
            serverSelectionTimeoutMS: 5000,
        });
        try {
            await Promise.all([AdminUser.init(), MfaChallenge.init()]);
            const secret = new OTPAuth.Secret({
                size: 20,
            });
            const totp = new OTPAuth.TOTP({
                secret,
                algorithm: "SHA1",
                digits: 6,
                period: 30,
            });
            const user = await AdminUser.create({
                username: "mfa-login-test",
                passwordHash: "hash-no-usado-en-esta-prueba",
                active: true,
                role: "admin",
                tokenVersion: 0,
                mfaEnabled: true,
                mfaSecretEncrypted: encryptEnrollmentSecret(secret.base32),
                mfaLastAcceptedStep: -1,
            });
            const create = (tokenVersion = 0) =>
                crearRetoMfa({
                    userId: String(user._id),
                    tokenVersion,
                });
            const verify = (challenge, code = totp.generate()) =>
                verificarYConsumirRetoMfa({
                    challengeToken: challenge.challengeToken,
                    code,
                });
            await t.test("dos solicitudes del mismo reto solo conceden un acceso", async () => {
                const challenge = await create();
                const code = totp.generate();
                const results = await Promise.allSettled([
                    verify(challenge, code),
                    verify(challenge, code),
                ]);
                assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
                assert.equal(
                    await MfaChallenge.countDocuments({
                        consumedAt: {
                            $ne: null,
                        },
                    }),
                    1,
                );
                await assert.rejects(
                    verify(challenge, code),
                    (error) => error.status === 401 || error.statusCode === 401,
                );
            });
            await t.test("otro reto tampoco reutiliza el intervalo ya aceptado", async () => {
                const saved = await AdminUser.findById(user._id);
                const code = totp.generate({
                    timestamp: saved.mfaLastAcceptedStep * 30000,
                });
                await assert.rejects(verify(await create(), code));
            });
            await t.test("revocar sesiones invalida los retos anteriores", async () => {
                const challenge = await create();
                await AdminUser.updateOne(
                    {
                        _id: user._id,
                    },
                    {
                        $inc: {
                            tokenVersion: 1,
                        },
                    },
                );
                await assert.rejects(verify(challenge));
            });
            await t.test("cinco intentos incorrectos bloquean el reto", async () => {
                const challenge = await create(1);
                for (let count = 0; count < 6; count++)
                    await assert.rejects(verify(challenge, "incorrecto"));
                const stored = await MfaChallenge.findOne({
                    user: user._id,
                    tokenVersion: 1,
                });
                assert.equal(stored.attempts, 5);
                assert.equal(stored.consumedAt, null);
            });
        } finally {
            // Solo se elimina la base aleatoria creada al inicio de este caso.
            await adminConnection.dropDatabase();
            await adminConnection.close();
        }
    },
);
