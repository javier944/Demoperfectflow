import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const listen = async server => {
    server.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    return "http://127.0.0.1:" + server.address().port;
};
const close = server => new Promise(resolve => server.close(resolve));

test("las consultas de sesión no bloquean el login y Enterprise conserva el tiempo de espera", async () => {
    let checks = 0;
    let logins = 0;
    const enterprise = createServer((req, res) => {
        req.resume();
        res.setHeader("Content-Type", "application/json");
        if (req.url.endsWith("/access/me")) {
            checks++;
            if (req.headers.authorization !== "Bearer fixture-session") {
                res.statusCode = 401;
                return res.end(JSON.stringify({ success: false, code: "ACCESS_DENIED", message: "Inicia sesión." }));
            }
            return res.end(JSON.stringify({ success: true, code: "ACCESS_GRANTED", data: { id: "fixture-operator", status: "approved" } }));
        }
        if (req.url.endsWith("/access/login")) {
            if (++logins === 1) {
                return res.end(JSON.stringify({ success: true, code: "ACCESS_GRANTED", data: { token: "fixture-session" } }));
            }
            res.statusCode = 429;
            res.setHeader("Retry-After", "75");
            return res.end(JSON.stringify({ success: false, code: "RATE_LIMITED", message: "Intenta más tarde." }));
        }
        res.statusCode = 404;
        res.end("{}");
    });
    const enterpriseUrl = await listen(enterprise);
    process.env.ENTERPRISE_API_URL = enterpriseUrl;
    let server;
    try {
        const app = require("../build/app.js").default;
        server = createServer(app);
        const base = await listen(server);

        for (let i = 0; i < 130; i++) {
            const response = await fetch(base + "/portal-api/me", { headers: { Cookie: "pf_docs_session=fixture-session" } });
            assert.equal(response.status, 200);
            assert.equal((await response.json()).data.status, "approved");
        }
        assert.equal(checks, 130);
        const missing = await fetch(base + "/portal-api/me");
        assert.equal(missing.status, 401);
        await missing.json();
        const invalid = await fetch(base + "/portal-api/me", { headers: { Cookie: "pf_docs_session=invalid-fixture" } });
        assert.equal(invalid.status, 401);
        await invalid.json();

        const login = () => fetch(base + "/portal-api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "fixture@example.test", password: "fixture-password" })
        });
        const approved = await login();
        assert.equal(approved.status, 200);
        assert.match(approved.headers.get("Set-Cookie"), /pf_docs_session=fixture-session/);
        assert.equal((await approved.json()).data.token, undefined);

        const limited = await login();
        assert.equal(limited.status, 429);
        assert.equal(limited.headers.get("Retry-After"), "75");
        assert.equal((await limited.json()).code, "RATE_LIMITED");
        assert.equal(logins, 2);
    } finally {
        if (server) await close(server);
        await close(enterprise);
    }
});

test("el límite de solicitudes sigue aplicándose y devuelve Retry-After", () => {
    const { rateLimit } = require("../build/middlewares/publicAccess.middleware.js");
    const limit = rateLimit({ maximum: 1, windowMs: 60_000 });
    const response = {
        locals: { requestId: "fixture" },
        headers: {},
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; }
    };
    let allowed = 0;
    const request = { ip: "127.0.0.1" };
    limit(request, response, () => allowed++);
    limit(request, response, () => allowed++);
    assert.equal(allowed, 1);
    assert.equal(response.statusCode, 429);
    assert.equal(response.body.code, "RATE_LIMITED");
    assert.ok(Number(response.headers["Retry-After"]) > 0);
});