/** Prueba opcional con MongoDB real: solo localhost y una base temporal nueva. No utiliza .env. */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import * as OTPAuth from "otpauth";
import { adminConnection } from "../src/database/connections.js";
import AdminUser from "../src/models/AdminUser.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import MfaEnrollment from "../src/models/MfaEnrollment.js";
import { beginEnrollment, completeEnrollment } from "../src/services/mfaEnrollment.service.js";
import { decryptEnrollmentSecret } from "../src/services/mfaEnrollment.crypto.js";

const uri = process.env.PF_MFA_TEST_MONGO_URI;
test(
    "MongoDB real: confirmaciones simultáneas activan una vez y guardan una auditoría",
    {
        skip: !uri ? "Requiere PF_MFA_TEST_MONGO_URI con replica set local de pruebas." : false,
    },
    async () => {
        const url = new URL(uri);
        assert.equal(url.protocol, "mongodb:");
        assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
        const dbName = "mfa_test_" + randomUUID().replaceAll("-", "");
        process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
        await adminConnection.openUri(uri, { dbName, serverSelectionTimeoutMS: 5000 });
        try {
            await Promise.all([AdminUser.init(), MfaEnrollment.init(), AdminAuditLog.init()]);
            const password = "password-exclusivo-prueba";
            const user = await AdminUser.create({
                username: "mfa-test",
                passwordHash: await bcrypt.hash(password, 4),
                role: "admin",
                active: true,
                tokenVersion: 0,
            });
            const pending = await beginEnrollment({ userId: String(user._id), password });
            const stored = await MfaEnrollment.findOne({ user: user._id }).select(
                "+secretEncrypted",
            );
            const code = new OTPAuth.TOTP({
                secret: OTPAuth.Secret.fromBase32(decryptEnrollmentSecret(stored.secretEncrypted)),
            }).generate();
            const confirm = () =>
                completeEnrollment({
                    userId: String(user._id),
                    enrollmentId: pending.enrollmentId,
                    code,
                });
            const results = await Promise.allSettled([confirm(), confirm()]);
            assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
            const activated = await AdminUser.findById(user._id);
            assert.equal(activated.mfaEnabled, true);
            assert.equal(activated.tokenVersion, 1);
            assert.equal(await MfaEnrollment.countDocuments({ user: user._id }), 0);
            assert.equal(await AdminAuditLog.countDocuments({ action: "mfa_enabled" }), 1);
        } finally {
            // Únicamente se elimina la base aleatoria que esta prueba acaba de crear.
            await adminConnection.dropDatabase();
            await adminConnection.close();
        }
    },
);
