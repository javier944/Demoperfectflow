/** El acceso al Backoffice exige segundo factor, también en solicitudes directas fuera del frontend. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
process.env.BACKOFFICE_JWT_SECRET = "mfa-test-secret-minimum-32-characters";
const { protectPage } = await import("../src/middlewares/auth.js");
const { default: AdminUser } = await import("../src/models/AdminUser.js");
const original = AdminUser.findOne;
let account;
AdminUser.findOne = () => ({ lean: async () => account });
after(() => {
    AdminUser.findOne = original;
});
const id = "507f1f77bcf86cd799439011";
const invoke = async (path, payload) => {
    const token = jwt.sign(
        Object.assign({ version: 0 }, payload),
        process.env.BACKOFFICE_JWT_SECRET,
        {
            subject: id,
            issuer: "perfect-flow-backoffice",
            audience: "perfect-flow-admin",
            expiresIn: "5m",
        },
    );
    const req = { get: () => `Bearer ${token}`, originalUrl: path };
    let failure;
    const res = {
        status(value) { this.statusCode = value; return this; },
        json(value) { failure = { ...value, status: this.statusCode }; return this; },
    };
    await protectPage(req, res, (error) => {
        failure = error;
    });
    return { req, failure };
};
test("Contraseña sola no permite consultar reportes ni modificar reglas", async () => {
    account = {
        _id: id,
        active: true,
        tokenVersion: 0,
        mfaEnabled: false,
        role: "admin",
    };
    for (const route of ["/api/reports/dashboard", "/api/risk/policy", "/api/account-controls"]) {
        const { failure } = await invoke(route, { purpose: "enrollment" });
        assert.equal(failure.code, "MFA_ENROLLMENT_REQUIRED");
    }
});
test("Token de vinculación sólo accede al autenticador y anuncia restricción", async () => {
    account = {
        _id: id,
        active: true,
        tokenVersion: 0,
        mfaEnabled: false,
        role: "admin",
    };
    for (const route of [
        "/api/auth/me",
        "/api/auth/mfa/status",
        "/api/auth/mfa/setup",
        "/api/auth/mfa/confirm",
    ]) {
        const result = await invoke(route, { purpose: "enrollment" });
        assert.equal(result.failure, undefined);
        assert.equal(result.req.user.mfaEnrollmentRequired, true);
    }
});
test("JWT anterior no demuestra MFA aunque el usuario ya lo activó", async () => {
    account = {
        _id: id,
        active: true,
        tokenVersion: 0,
        mfaEnabled: true,
        role: "admin",
    };
    assert.equal(
        (await invoke("/api/reports/dashboard", { purpose: "access" })).failure.code,
        "MFA_ENROLLMENT_REQUIRED",
    );
});
test("MFA completo navega; revocación invalida el token", async () => {
    account = {
        _id: id,
        active: true,
        tokenVersion: 0,
        mfaEnabled: true,
        role: "admin",
    };
    assert.equal(
        (
            await invoke("/api/reports/dashboard", {
                purpose: "access",
                mfa: true,
            })
        ).failure,
        undefined,
    );
    account.tokenVersion = 1;
    assert.equal(
        (
            await invoke("/api/reports/dashboard", {
                purpose: "access",
                mfa: true,
            })
        ).failure.code,
        "SESSION_EXPIRED",
    );
});
