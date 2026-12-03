/** HTTP local real del adaptador; Perfect Flow se sustituye por un servidor de respuestas controladas. */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { demoFetch as fetch, serveDemoPortal } from "./demoPortalFixture.js";
import { demoSessionContext } from "../src/middlewares/demoContext.middleware.js";

test("aislamiento HTTP de la sesión manual al cambiar comercio o usuario", async (t) => {
    let upstreamCalls = 0;
    const upstream = createServer((req, res) => {
        if (serveDemoPortal(req, res)) return;
        upstreamCalls++;
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
            JSON.stringify({
                success: false,
                code: "SESSION_FORBIDDEN",
                message: "Otra cuenta",
            }),
        );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    Object.assign(process.env, {
        NODE_ENV: "test",
        DEMO_PORTAL_API_URL: "http://127.0.0.1:" + upstream.address().port,
        PERFECT_FLOW_API_URL: `http://127.0.0.1:${upstream.address().port}`,
        PERFECT_FLOW_CLIENT_ID: "commerce-A",
        PERFECT_FLOW_API_KEY: "test-only-not-a-secret",
        DEMO_WEBSITE_USERNAME_ID: "user-1",
        DEMO_CUSTOMER_NAME: "USUARIO PRUEBA",
    });
    const { default: app } = await import("../src/app.js");
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/client-api`;
    const context = demoSessionContext();
    try {
        await t.test(
            "config pública informa el contexto sin revelar credenciales y evita caché",
            async () => {
                const response = await fetch(`${base}/demo/config`),
                    body = await response.json();
                assert.equal(body.sessionContext, context);
                assert.equal(response.headers.get("cache-control"), "no-store");
                assert.equal(
                    JSON.stringify(body).includes(process.env.PERFECT_FLOW_API_KEY),
                    false,
                );
                assert.equal(upstreamCalls, 0);
            },
        );
        await t.test("CORS permite el header desde el frontend configurado", async () => {
            const response = await fetch(`${base}/accounts/verification-session/s1`, {
                method: "OPTIONS",
                headers: {
                    Origin: "http://localhost:5501",
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "x-demo-context",
                },
            });
            assert.equal(response.status, 204);
            assert.match(response.headers.get("access-control-allow-headers"), /X-Demo-Context/);
        });
        await t.test("mismo contexto conserva el 403 original de Perfect Flow", async () => {
            const response = await fetch(`${base}/accounts/verification-session/s1`, {
                headers: { "X-Demo-Context": context },
            });
            assert.equal(response.status, 403);
            assert.equal((await response.json()).code, "SESSION_FORBIDDEN");
            assert.equal(upstreamCalls, 1);
        });
        for (const field of [
            "PERFECT_FLOW_CLIENT_ID",
            "DEMO_WEBSITE_USERNAME_ID",
            "PERFECT_FLOW_API_URL",
        ]) {
            await t.test(
                `cambio de ${field}: bloquea GET y POST antiguos antes de consultar al proveedor`,
                async () => {
                    const previous = process.env[field];
                    process.env[field] += "-changed";
                    try {
                        assert.notEqual(demoSessionContext(), context);
                        for (const method of ["GET", "POST"]) {
                            const response = await fetch(
                                `${base}/accounts/verification-session${method === "GET" ? "/s1" : ""}`,
                                {
                                    method,
                                    headers: { "X-Demo-Context": context },
                                },
                            );
                            assert.equal(response.status, 409);
                            assert.equal((await response.json()).code, "DEMO_CONTEXT_CHANGED");
                        }
                        assert.equal(upstreamCalls, 1);
                    } finally {
                        process.env[field] = previous;
                    }
                },
            );
        }
        await t.test("rotar la clave API no cambia el propietario", () => {
            process.env.PERFECT_FLOW_API_KEY = "rotated-test-only";
            assert.equal(demoSessionContext(), context);
        });
        await t.test(
            "cliente HTTP heredado conserva autorización y rechazo del upstream",
            async () => {
                const response = await fetch(`${base}/accounts/verification-session/s1`);
                assert.equal(response.status, 403);
                assert.equal(upstreamCalls, 2);
            },
        );
    } finally {
        await Promise.all([
            new Promise((resolve) => server.close(resolve)),
            new Promise((resolve) => upstream.close(resolve)),
        ]);
    }
});
