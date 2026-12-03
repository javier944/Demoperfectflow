import test from "node:test";
import assert from "node:assert/strict";
import { allowRoles } from "../src/middlewares/auth.js";
import app from "../src/app.js";

test("middleware deniega roles no permitidos con respuesta HTTP directa", () => {
    let continued = false;
    const res = {
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; },
    };
    allowRoles("admin", "moderator")(
        { user: { role: "marketing" }, requestId: "role-test" },
        res,
        () => { continued = true; },
    );
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "ROLE_FORBIDDEN");
    assert.equal(res.body.success, false);
    assert.equal(res.body.requestId, "role-test");
    assert.equal(continued, false);
});

test("middleware acepta administradores", () => {
    let received = "not_called";
    allowRoles("admin")({ user: { role: "admin" } }, {}, (error) => {
        received = error;
    });
    assert.equal(received, undefined);
});

test("no se muestran reportes sin autenticación", async () => {
    const server = app.listen(0);
    try {
        const address = server.address();
        const unauthorized = await fetch(`http://127.0.0.1:${address.port}/api/reports/deposits`);
        assert.equal(unauthorized.status, 401);
        const body = await unauthorized.json();
        assert.equal(body.code, "AUTH_REQUIRED");
        const secretRequest = await fetch(`http://127.0.0.1:${address.port}/api/enterprise/secrets/generate`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ environment: "development", purpose: "all" })
        });
        assert.equal(secretRequest.status, 401);
        const health = await fetch(`http://127.0.0.1:${address.port}/api/health`);
        assert.equal(health.status, 200);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
