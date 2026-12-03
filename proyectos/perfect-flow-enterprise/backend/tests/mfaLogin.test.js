/** Cifrado, TOTP, bcrypt y JWT reales. Repositorio en memoria: no acredita transacciones MongoDB reales. */
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import * as OTPAuth from "otpauth";
import AdminUser from "../src/models/AdminUser.js";
import MfaChallenge from "../src/models/MfaChallenge.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import { JWT_SECRET } from "../src/config/index.js";
import { encryptEnrollmentSecret } from "../src/services/mfaEnrollment.crypto.js";
import { crearRetoMfa, verificarYConsumirRetoMfa } from "../src/services/auth.service.js";
import { signIn, verifySignInMfa } from "../src/controllers/auth.controller.js";
process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
const secret = new OTPAuth.Secret({
    size: 20,
});
const totp = new OTPAuth.TOTP({
    secret,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
});
const password = "synthetic-password-only";
const passwordHash = await bcrypt.hash(password, 4);
let user,
    challenges,
    audit,
    tail = Promise.resolve();
const query = (fn) => ({
    lean() {
        return this;
    },
    select() {
        return this;
    },
    session() {
        return this;
    },
    then(resolve, reject) {
        return Promise.resolve().then(fn).then(resolve, reject);
    },
});
const matches = (row, filter) =>
    row &&
    Object.entries(filter).every(([key, value]) =>
        value && typeof value === "object" && !(value instanceof Date)
            ? "$gt" in value
                ? row[key] > value.$gt
                : "$lt" in value
                  ? row[key] < value.$lt
                  : false
            : String(row[key]) === String(value),
    );
const reset = () => {
    challenges = [];
    audit = [];
    user = {
        _id: "507f1f77bcf86cd799439011",
        username: "tester",
        passwordHash,
        active: true,
        role: "admin",
        tokenVersion: 0,
        mfaEnabled: true,
        mfaLastAcceptedStep: -1,
        mfaSecretEncrypted: encryptEnrollmentSecret(secret.base32),
        save: async () => {},
    };
};
AdminUser.findOne = (f) => query(() => (matches(user, f) ? user : null));
AdminUser.findById = (id) => query(() => (String(id) === user._id ? user : null));
AdminAuditLog.create = async (entry) => audit.push(entry);
MfaChallenge.create = async (entry) => {
    const row = Object.assign({}, entry, {
        _id: String(challenges.length + 1),
        save: async () => {},
    });
    challenges.push(row);
    return row;
};
MfaChallenge.findOne = (f) => query(() => challenges.find((c) => matches(c, f)) || null);
MfaChallenge.findOneAndUpdate = (f, u) =>
    query(() => {
        const row = challenges.find((c) => matches(c, f));
        if (row) row.attempts += u.$inc.attempts;
        return row || null;
    });
AdminUser.db.transaction = (fn) => {
    const next = tail.then(() => fn({}));
    tail = next.catch(() => {});
    return next;
};
const response = () => ({
    headers: {},
    set(k, v) {
        this.headers[k] = v;
        return this;
    },
    status(v) {
        this.statusCode = v;
        return this;
    },
    json(v) {
        this.body = v;
        return this;
    },
});
let id = 0;
const req = (body) => ({
    body,
    ip: "isolated-" + ++id,
    requestId: "test",
});
const challenge = () =>
    crearRetoMfa({
        userId: user._id,
        tokenVersion: user.tokenVersion,
    });
const verify = (token, code = totp.generate()) =>
    verificarYConsumirRetoMfa({
        challengeToken: token,
        code,
    });
const rejected = (promise) => assert.rejects(promise, (e) => e.code === "MFA_INVALID");
test("contraseña correcta con MFA genera reto sin token de acceso ni auditoría de login", async () => {
    reset();
    const res = response();
    await signIn(
        req({
            username: "tester",
            password,
        }),
        res,
    );
    assert.equal(res.body.code, "MFA_REQUIRED");
    assert.equal(res.body.data.token, undefined);
    assert.equal(audit.length, 0);
    assert.equal(
        challenges[0].tokenHash,
        createHash("sha256").update(res.body.data.challengeToken).digest("hex"),
    );
    assert.equal(res.headers["Cache-Control"], "no-store");
});
test("contraseña incorrecta no genera reto", async () => {
    reset();
    const res = response();
    await signIn(req({ username: "tester", password: "wrong" }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "INVALID_CREDENTIALS");
    assert.equal(challenges.length, 0);
});
test("usuario inactivo no inicia MFA", async () => {
    reset();
    user.active = false;
    const res = response();
    await signIn(req({ username: "tester", password }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "INVALID_CREDENTIALS");
    assert.equal(challenges.length, 0);
});
test("sin MFA conserva claims del token vigente", async () => {
    reset();
    user.mfaEnabled = false;
    const res = response();
    await signIn(
        req({
            username: "tester",
            password,
        }),
        res,
    );
    const payload = jwt.verify(res.body.data.token, JWT_SECRET, {
        issuer: "perfect-flow-enterprise",
        audience: "perfect-flow-admin",
    });
    assert.equal(payload.sub, user._id);
    assert.equal(payload.version, 0);
    assert.equal(payload.role, "admin");
});
test("código válido completa acceso y audita una vez", async () => {
    reset();
    const c = await challenge();
    const res = response();
    await verifySignInMfa(
        req({
            challengeToken: c.challengeToken,
            code: totp.generate(),
        }),
        res,
    );
    assert.equal(res.body.code, "SIGNED_IN");
    assert.ok(res.body.data.token);
    assert.equal(audit.length, 1);
    assert.ok(challenges[0].consumedAt);
});
test("reto consumido no puede reutilizarse", async () => {
    reset();
    const c = await challenge();
    await verify(c.challengeToken);
    await rejected(verify(c.challengeToken));
});
test("mismo intervalo no sirve en un reto distinto", async () => {
    reset();
    const a = await challenge(),
        b = await challenge();
    await verify(a.challengeToken);
    await rejected(verify(b.challengeToken));
});
test("reto vencido se rechaza incluso antes de la limpieza TTL", async () => {
    reset();
    const c = await challenge();
    challenges[0].expiresAt = new Date(0);
    await rejected(verify(c.challengeToken));
});
test("revocar sesión invalida un reto emitido", async () => {
    reset();
    const c = await challenge();
    user.tokenVersion++;
    await rejected(verify(c.challengeToken));
});
test("desactivar usuario invalida un reto emitido", async () => {
    reset();
    const c = await challenge();
    user.active = false;
    await rejected(verify(c.challengeToken));
});
test("cinco códigos malformados agotan el reto", async () => {
    reset();
    const c = await challenge();
    for (let i = 0; i < 5; i++) await rejected(verify(c.challengeToken, "abc"));
    assert.equal(challenges[0].attempts, 5);
    await rejected(verify(c.challengeToken));
});
test("un código incorrecto no consume el reto", async () => {
    reset();
    const c = await challenge();
    let bad = "000000";
    while (
        totp.validate({
            token: bad,
            window: 1,
        }) !== null
    )
        bad = String(Number(bad) + 1).padStart(6, "0");
    await rejected(verify(c.challengeToken, bad));
    assert.equal(challenges[0].consumedAt, null);
    await verify(c.challengeToken);
});
test("dos consumos concurrentes admiten uno en el repositorio serializado", async () => {
    reset();
    const c = await challenge();
    const results = await Promise.allSettled([verify(c.challengeToken), verify(c.challengeToken)]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});
test("token inexistente no altera intentos de otros retos", async () => {
    reset();
    await challenge();
    await rejected(verify("f".repeat(64)));
    assert.equal(challenges[0].attempts, 0);
});

test("una clave MFA reemplazada impide el acceso sin consumir el reto ni emitir token", async () => {
    reset();
    const c = await challenge();
    const original = process.env.MFA_ENCRYPTION_KEY;
    try {
        process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString("hex");
        const res = response();
        await verifySignInMfa(req({ challengeToken: c.challengeToken, code: totp.generate() }), res);
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.code, "MFA_SECRET_UNAVAILABLE");
        assert.equal(res.body.data, null);
        assert.equal(challenges[0].consumedAt, null);
        assert.equal(user.mfaLastAcceptedStep, -1);
        assert.equal(audit.length, 0);
    } finally {
        process.env.MFA_ENCRYPTION_KEY = original;
    }
    await verify(c.challengeToken);
    assert.ok(challenges[0].consumedAt);
});