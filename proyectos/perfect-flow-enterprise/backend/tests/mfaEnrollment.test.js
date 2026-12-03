/** Cifrado/TOTP reales, HTTP Express real y persistencia simulada. No usa .env ni bases operativas. */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import bcrypt from "bcryptjs";
import * as OTPAuth from "otpauth";
import express from "express";
import jwt from "jsonwebtoken";
import { memoryRepository } from "./helpers/mfaMemoryRepository.js";
import {
    encryptEnrollmentSecret,
    decryptEnrollmentSecret,
} from "../src/services/mfaEnrollment.crypto.js";
import {
    beginEnrollment,
    completeEnrollment,
    getEnrollmentStatus,
} from "../src/services/mfaEnrollment.service.js";
import MfaEnrollment from "../src/models/MfaEnrollment.js";

process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
const state = memoryRepository();
const userId = "123456789012345678901234";
const password = "password-de-prueba-largo";
const hash = await bcrypt.hash(password, 4);
const reset = () =>
    Object.assign(state, {
        users: [
            {
                _id: userId,
                username: "prueba",
                active: true,
                passwordHash: hash,
                mfaEnabled: false,
                tokenVersion: 0,
                mfaLastAcceptedStep: -1,
            },
        ],
        enrollments: [],
        audit: [],
        auditFails: false,
    });
const setup = () => beginEnrollment({ userId, password });
const code = () =>
    new OTPAuth.TOTP({
        secret: OTPAuth.Secret.fromBase32(
            decryptEnrollmentSecret(state.enrollments[0].secretEncrypted),
        ),
        algorithm: "SHA1",
        digits: 6,
        period: 30,
    }).generate();
const confirm = (enrollmentId) =>
    completeEnrollment({ userId, enrollmentId, code: code(), req: { requestId: "test-request" } });
const rejects = (promise, expected) => assert.rejects(promise, (error) => error.code === expected);

for (const value of [undefined, "", "a".repeat(63), "z".repeat(64)])
    test(`rechaza clave inválida: ${String(value).slice(0, 12)}`, () => {
        const previous = process.env.MFA_ENCRYPTION_KEY;
        try {
            process.env.MFA_ENCRYPTION_KEY = value;
            assert.throws(() => encryptEnrollmentSecret("SECRET"));
        } finally {
            process.env.MFA_ENCRYPTION_KEY = previous;
        }
    });
test("cifrado conserva Base32, usa IV nuevo y detecta alteraciones", () => {
    const value = new OTPAuth.Secret({ size: 20 }).base32;
    const encrypted = encryptEnrollmentSecret(value);
    assert.equal(decryptEnrollmentSecret(encrypted), value);
    assert.notEqual(encrypted, encryptEnrollmentSecret(value));
    const parts = encrypted.split(":");
    parts[1] = "0".repeat(32);
    assert.throws(() => decryptEnrollmentSecret(parts.join(":")));
});
test("modelo declara propietario único, TTL y secreto excluido", () => {
    assert.equal(MfaEnrollment.schema.path("secretEncrypted").options.select, false);
    assert.ok(MfaEnrollment.schema.indexes().some(([key, options]) => key.user && options.unique));
    assert.ok(
        MfaEnrollment.schema
            .indexes()
            .some(([key, options]) => key.expiresAt && options.expireAfterSeconds === 0),
    );
});
test("setup correcto guarda secreto cifrado sin activar MFA", async () => {
    reset();
    const result = await setup();
    assert.match(result.qrCodeDataUrl, /^data:image\/png;base64,/);
    assert.equal(state.users[0].mfaEnabled, false);
    assert.equal(state.enrollments.length, 1);
    assert.equal(result.secret, undefined);
    assert.equal(result.secretEncrypted, undefined);
    assert.equal(new Date(result.expiresAt) > new Date(), true);
});
for (const invalid of ["incorrecta", "", null, {}, "x".repeat(129)])
    test(`contraseña inválida ${typeof invalid}/${String(invalid).length} no crea secreto`, async () => {
        reset();
        await assert.rejects(beginEnrollment({ userId, password: invalid }));
        assert.equal(state.enrollments.length, 0);
    });
test("usuario inactivo o MFA activo no permite reemplazar el autenticador", async () => {
    for (const changes of [{ active: false }, { mfaEnabled: true }]) {
        reset();
        Object.assign(state.users[0], changes);
        await rejects(setup(), "MFA_SETUP_DENIED");
        assert.equal(state.enrollments.length, 0);
    }
});
test("otro setup reemplaza el pendiente e invalida el QR anterior", async () => {
    reset();
    const first = await setup(),
        second = await setup();
    assert.notEqual(first.enrollmentId, second.enrollmentId);
    assert.equal(state.enrollments.length, 1);
    await rejects(confirm(first.enrollmentId), "MFA_ENROLLMENT_INVALID");
});
test("confirmación válida activa, consume, revoca y audita sin secretos", async () => {
    reset();
    const pending = await setup(),
        acceptedCode = code();
    const result = await completeEnrollment({
        userId,
        enrollmentId: pending.enrollmentId,
        code: acceptedCode,
    });
    assert.deepEqual(result, { mfaEnabled: true, signInRequired: true });
    assert.equal(state.users[0].tokenVersion, 1);
    assert.equal(state.users[0].mfaEnabled, true);
    assert.equal(state.enrollments.length, 0);
    assert.equal(state.audit.length, 1);
    assert.ok(state.users[0].mfaLastAcceptedStep > 0);
    assert.ok(state.users[0].mfaSecretEncrypted);
    assert.equal(JSON.stringify(state.audit).includes(state.users[0].mfaSecretEncrypted), false);
    await rejects(
        completeEnrollment({ userId, enrollmentId: pending.enrollmentId, code: acceptedCode }),
        "MFA_ENROLLMENT_INVALID",
    );
});
test("cinco códigos incorrectos agotan el intento sin activar MFA", async () => {
    reset();
    const pending = await setup();
    for (let i = 0; i < 5; i++)
        await rejects(
            completeEnrollment({ userId, enrollmentId: pending.enrollmentId, code: "invalid" }),
            "MFA_CODE_REQUIRED",
        );
    await rejects(confirm(pending.enrollmentId), "MFA_ENROLLMENT_INVALID");
    assert.equal(state.users[0].mfaEnabled, false);
});
test("código con seis dígitos incorrecto no activa MFA", async () => {
    reset();
    const pending = await setup();
    // Escoge un código que el verificador real no acepte en la ventana.
    const totp = new OTPAuth.TOTP({
        secret: OTPAuth.Secret.fromBase32(
            decryptEnrollmentSecret(state.enrollments[0].secretEncrypted),
        ),
    });
    let invalid = "000000";
    while (totp.validate({ token: invalid, window: 1 }) !== null)
        invalid = String(Number(invalid) + 1).padStart(6, "0");
    await rejects(
        completeEnrollment({ userId, enrollmentId: pending.enrollmentId, code: invalid }),
        "MFA_CODE_INVALID",
    );
    assert.equal(state.enrollments[0].attempts, 1);
});
test("TTL pendiente de limpieza no permite confirmar un registro vencido", async () => {
    reset();
    const pending = await setup();
    state.enrollments[0].expiresAt = new Date(0);
    await rejects(confirm(pending.enrollmentId), "MFA_ENROLLMENT_INVALID");
});
test("revocación de token o usuario desactivado bloquea confirmación", async () => {
    for (const changes of [{ tokenVersion: 1 }, { active: false }]) {
        reset();
        const pending = await setup();
        Object.assign(state.users[0], changes);
        await rejects(confirm(pending.enrollmentId), "MFA_ENROLLMENT_INVALID");
        assert.equal(state.audit.length, 0);
    }
});
test("otro usuario no puede consumir el QR", async () => {
    reset();
    const pending = await setup();
    await rejects(
        completeEnrollment({ userId: "otro", enrollmentId: pending.enrollmentId, code: code() }),
        "MFA_ENROLLMENT_INVALID",
    );
    assert.equal(state.enrollments[0].attempts, 0);
});
test("fallo de auditoría revierte la activación y conserva el intento contado", async () => {
    reset();
    const pending = await setup();
    state.auditFails = true;
    await assert.rejects(confirm(pending.enrollmentId));
    assert.equal(state.users[0].mfaEnabled, false);
    assert.equal(state.users[0].tokenVersion, 0);
    assert.equal(state.enrollments[0].attempts, 1);
});
test("estado público no expone material secreto", async () => {
    reset();
    await setup();
    const result = await getEnrollmentStatus(userId);
    assert.deepEqual(Object.keys(result).sort(), ["expiresAt", "mfaEnabled", "pending"]);
});
test("confirmaciones concurrentes solo activan una vez en el repositorio simulado", async () => {
    reset();
    const pending = await setup();
    const result = await Promise.allSettled([
        confirm(pending.enrollmentId),
        confirm(pending.enrollmentId),
    ]);
    assert.equal(result.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(state.audit.length, 1);
});
test("HTTP protegido, contrato, rate limit y revocación del JWT", async () => {
    reset();
    const { default: router } = await import("../src/routes/mfaEnrollment.routes.js");
    const { JWT_SECRET } = await import("../src/config/index.js");
    assert.ok(
        JWT_SECRET,
        "Ejecuta con ENTERPRISE_JWT_SECRET sintético y DOTENV_CONFIG_PATH apuntando a un archivo inexistente.",
    );
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.requestId = randomUUID();
        res.set("X-Request-Id", req.requestId);
        next();
    });
    app.use("/api/auth/mfa", router);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/auth/mfa`;
    const token = jwt.sign({ version: 0 }, JWT_SECRET, {
        subject: userId,
        issuer: "perfect-flow-enterprise",
        audience: "perfect-flow-admin",
    });
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    try {
        assert.equal((await fetch(base + "/status")).status, 401);
        for (let i = 0; i < 10; i++)
            assert.equal(
                (
                    await fetch(base + "/setup", {
                        method: "POST",
                        headers,
                        body: '{"password":"incorrecta"}',
                    })
                ).status,
                403,
            );
        assert.equal(
            (
                await fetch(base + "/setup", {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ password }),
                })
            ).status,
            429,
        );
        const pending = await setup();
        const response = await fetch(base + "/confirm", {
            method: "POST",
            headers,
            body: JSON.stringify({ enrollmentId: pending.enrollmentId, code: code() }),
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal((await response.json()).code, "MFA_ENABLED");
        assert.equal((await fetch(base + "/status", { headers })).status, 401);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
