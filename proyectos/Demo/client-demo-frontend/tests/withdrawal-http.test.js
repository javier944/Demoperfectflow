import { readFileSync } from "node:fs";
import { moduleLoader } from "./helpers/module-loader.js";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import test from "node:test";
import { flush } from "./helpers/withdrawal-environment.js";
function setup(status, body, options = {}) {
    const calls = [];
    let callback;
    let cleared = 0;
    const context = {
        crypto: globalThis.crypto,
        CLIENT_API_URL: "http://localhost:3000",
        WEBSITE_USERNAME_ID: "test-player",
        AbortController,
        window: {
            setTimeout(fn) {
                callback = fn;
                return 1;
            },
            clearTimeout() {
                cleared++;
            },
        },
        async fetch(url, settings) {
            calls.push({ url, settings });
            if (options.hang)
                return new Promise((resolve, reject) =>
                    settings.signal.addEventListener("abort", () =>
                        reject(
                            Object.assign(new Error("aborted"), {
                                name: "AbortError",
                            }),
                        ),
                    ),
                );
            return {
                ok: status >= 200 && status < 300,
                status,
                json: async () => body,
            };
        },
    };
    const Api = moduleLoader(context)(
        fileURLToPath(new URL("../src/application/DemoApi.js", import.meta.url)),
    ).default;
    context.api = new Api(context);
    return {
        api: context.api,
        calls,
        abort: () => callback(),
        cleared: () => cleared,
    };
}
test("POST conserva ruta, body y backend del cliente", async () => {
    const env = setup(201, { success: true, sessionId: "test" });
    await env.api.createWithdrawalSession();
    assert.equal(env.calls[0].url, "http://localhost:3000/client-api/withdrawals/session");
    assert.equal(env.calls[0].settings.method, "POST");
    assert.equal(
        env.calls[0].settings.body,
        '{"websiteUsernameId":"test-player","paymentMethod":"bank_transfer"}',
    );
    assert.equal(env.cleared(), 1);
});
test("GET codifica el identificador y evita caché", async () => {
    const env = setup(200, { status: "pending" });
    await env.api.getWithdrawalSession("a/b");
    assert.ok(env.calls[0].url.endsWith("/a%2Fb"));
    assert.equal(env.calls[0].settings.cache, "no-store");
});
test("HTTP 410 expired conserva el vencimiento confirmado por API", async () => {
    const env = setup(410, { success: false, status: "expired" });
    assert.equal((await env.api.getWithdrawalSession("x")).status, "expired");
});
test("HTTP 409 review conserva la denegación de autorización", async () => {
    const env = setup(409, { status: "review", canWithdraw: false });
    const data = await env.api.getWithdrawalSession("x");
    assert.equal(data.canWithdraw, false);
});
test("HTTP 503 no se interpreta como una sesión finalizada", async () => {
    const env = setup(503, { message: "Temporal" });
    await assert.rejects(env.api.getWithdrawalSession("x"), (error) => error.httpStatus === 503);
});
test("un éxito HTTP con success false sigue siendo un error", async () => {
    const env = setup(200, { success: false, message: "Rechazado" });
    await assert.rejects(env.api.getWithdrawalSession("x"), /Rechazado/);
});
test("POST 409 no se trata como un GET de revisión", async () => {
    const env = setup(409, { status: "review" });
    await assert.rejects(env.api.createWithdrawalSession(), (error) => error.httpStatus === 409);
});
test("timeout GET libera la petición, sin inventar un estado terminal", async () => {
    const env = setup(200, {}, { hang: true });
    const request = env.api.getWithdrawalSession("x");
    await flush();
    env.abort();
    await assert.rejects(request, /tardando/);
    assert.equal(env.cleared(), 1);
});
test("timeout POST no genera un segundo envío", async () => {
    const env = setup(200, {}, { hang: true });
    const request = env.api.createWithdrawalSession();
    await flush();
    env.abort();
    await assert.rejects(request, /tardando/);
    assert.equal(env.calls.length, 1);
});

test("POST propaga withdrawalAmount opcional con su moneda sin convertir a texto", async () => {
    const env = setup(201, { success: true, sessionId: "test" });
    await env.api.createWithdrawalSession(123.45, "MXN");
    assert.deepEqual(JSON.parse(env.calls[0].settings.body), {
        websiteUsernameId: "test-player",
        paymentMethod: "bank_transfer",
        withdrawalAmount: 123.45,
        currency: "MXN",
    });
});
