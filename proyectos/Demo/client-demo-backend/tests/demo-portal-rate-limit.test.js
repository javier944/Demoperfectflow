import test from "node:test";
import assert from "node:assert/strict";
import { signInDemoPortal, requireDemoPortalSession } from "../src/controllers/publicDemoReset.controller.js";

const response = () => ({
    headers: new Map(),
    set(name, value) { this.headers.set(name.toLowerCase(), value); return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    cookie() { assert.fail("No se debe iniciar sesión limitada"); },
});
const loginRequest = { body: { email: "demo@example.test", password: "test-password" } };
const sessionRequest = () => ({ get: name => name === "Cookie" ? "pf_demo_session=fixture.token" : undefined });

async function fixture(upstream, run) {
    const originalFetch = globalThis.fetch;
    const originalUrl = process.env.DEMO_PORTAL_API_URL;
    let count = 0;
    process.env.DEMO_PORTAL_API_URL = "http://127.0.0.1:3001";
    globalThis.fetch = async (url) => { count++; assert.equal(url.hostname, "127.0.0.1"); return upstream(); };
    try { await run(); assert.equal(count, 1); }
    finally {
        globalThis.fetch = originalFetch;
        if (originalUrl === undefined) delete process.env.DEMO_PORTAL_API_URL;
        else process.env.DEMO_PORTAL_API_URL = originalUrl;
    }
}

test("login conserva 429, Retry-After y requestId sin emitir otra solicitud ni cookie", async () => {
    await fixture(() => Response.json({ success: false, code: "RATE_LIMITED", message: "Espera", requestId: "rate-1" },
        { status: 429, headers: { "Retry-After": "45", "X-Request-Id": "rate-1" } }), async () => {
        const res = response();
        await signInDemoPortal(loginRequest, res);
        assert.equal(res.statusCode, 429);
        assert.equal(res.headers.get("retry-after"), "45");
        assert.equal(res.headers.get("x-request-id"), "rate-1");
        assert.deepEqual(res.body, { success: false, code: "RATE_LIMITED", message: "Espera", requestId: "rate-1" });
    });
});

test("la verificación de sesión preserva el límite y no permite acceso ni exige volver a autenticar", async () => {
    const date = new Date(Date.now() + 60000).toUTCString();
    await fixture(() => new Response("Too many requests", { status: 429, headers: { "Retry-After": date } }), async () => {
        const req = sessionRequest();
        const res = response();
        await requireDemoPortalSession(req, res, () => assert.fail("No hay sesión confirmada"));
        assert.equal(res.statusCode, 429);
        assert.equal(res.headers.get("retry-after"), date);
        assert.equal(res.headers.get("x-demo-session"), undefined);
        assert.equal(req.demoPortalOperatorId, undefined);
        assert.equal(res.body.code, "RATE_LIMITED");
    });
});

test("un valor Retry-After inválido no se propaga como tiempo real", async () => {
    await fixture(() => Response.json({ success: false, code: "RATE_LIMITED" },
        { status: 429, headers: { "Retry-After": "soon" } }), async () => {
        const res = response();
        await signInDemoPortal(loginRequest, res);
        assert.equal(res.statusCode, 429);
        assert.equal(res.headers.has("retry-after"), false);
    });
});

test("una sesión no autorizada mantiene el rechazo y exige iniciar sesión", async () => {
    await fixture(() => Response.json({ success: false }, { status: 401 }), async () => {
        const req = sessionRequest();
        const res = response();
        await requireDemoPortalSession(req, res, () => assert.fail("No hay sesión confirmada"));
        assert.equal(res.statusCode, 401);
        assert.equal(res.headers.get("x-demo-session"), "required");
        assert.equal(req.demoPortalOperatorId, undefined);
    });
});
