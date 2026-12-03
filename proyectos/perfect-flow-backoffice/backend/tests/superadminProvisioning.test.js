import test from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";
import { requireEnterpriseProvisioning } from "../src/middlewares/enterpriseProvisioning.auth.js";
import { signUp } from "../src/controllers/users.controller.js";

const savedClientId = process.env.BACKOFFICE_CLIENT_ID;
const savedSecret = process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
const savedBridgeSecret = process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET;
const credential = "a".repeat(64);

function withConfig(run) {
    process.env.BACKOFFICE_CLIENT_ID = "1";
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = credential;
    process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = credential;
    try {
        return run();
    } finally {
        if (savedClientId === undefined) delete process.env.BACKOFFICE_CLIENT_ID;
        else process.env.BACKOFFICE_CLIENT_ID = savedClientId;
        if (savedSecret === undefined) delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
        else process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = savedSecret;
        if (savedBridgeSecret === undefined) delete process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET;
        else process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = savedBridgeSecret;
    }
}

function testAuthorization({ clientId, secret }) {
    let nextError = "not-called";
    let called = false;
    const req = {
        method: "POST",
        body: { clientId },
        get: (name) =>
            ({
                "X-Backoffice-Secret": secret,
                "X-Enterprise-Operator": "enterprise-admin",
            })[name],
    };
    const res = {
        status(value) { this.statusCode = value; return this; },
        json(value) { nextError = { ...value, status: this.statusCode }; return this; },
    };
    requireEnterpriseProvisioning(req, res, (error) => {
        called = true;
        nextError = error;
    });
    return { nextError, called, req };
}

test("enterprise puede entrar solo con secreto y tenant correctos", () =>
    withConfig(() => {
        const result = testAuthorization({ clientId: "1", secret: credential });
        assert.equal(result.called, true);
        assert.equal(result.nextError, undefined);
        assert.equal(result.req.enterpriseOperator, "enterprise-admin");
    }));

test("el secreto correcto no permite aprovisionar otro clientId", () =>
    withConfig(() => {
        const result = testAuthorization({ clientId: "2", secret: credential });
        assert.equal(result.nextError.status, 403);
        assert.equal(result.nextError.code, "CLIENT_SCOPE_FORBIDDEN");
    }));

test("un secreto incorrecto no permite crear superadmins", () =>
    withConfig(() => {
        const result = testAuthorization({ clientId: "1", secret: "b".repeat(64) });
        assert.equal(result.nextError.status, 403);
        assert.equal(result.nextError.code, "ENTERPRISE_PROVISIONING_FORBIDDEN");
    }));

test("un usuario del Backoffice no puede asignarse rol superadmin", async () => {
    const res = {
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; },
    };
    await signUp(
        { body: { username: "tester", password: "very-long-password", role: "superadmin" } },
        res,
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "SUPERADMIN_ENTERPRISE_ONLY");
});

test("la ruta de aprovisionamiento no es pública", async () => {
    const server = app.listen(0);
    try {
        const response = await fetch(
            `http://127.0.0.1:${server.address().port}/internal/enterprise/superadmin?clientId=1`,
        );
        assert.equal([403, 503].includes(response.status), true);
        const body = await response.json();
        assert.equal(body.success, false);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
