import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { demoFetch, demoPortalResponse } from "./demoPortalFixture.js";
import { createServer } from "node:http";
import { createDemoApiProxy } from "../../client-demo-frontend/src/server/apiProxy.js";
import { resetAllDemoTests } from "../src/controllers/demoLabReset.controller.js";
import { resetDemoCustomer } from "../src/controllers/demoReset.controller.js";
import { demoSessionContext } from "../src/middlewares/demoContext.middleware.js";

process.env.NODE_ENV = "test";
const localApi = "http://127.0.0.1";
process.env.PERFECT_FLOW_API_URL = localApi;
process.env.PERFECT_FLOW_CLIENT_ID = "selected-tenant";
process.env.PERFECT_FLOW_API_KEY = "synthetic-key";
process.env.DEMO_WEBSITE_USERNAME_ID = "selected-demo";
process.env.DEMO_CUSTOMER_NAME = "Demo Name";
process.env.DEMO_DIRECT_RESET_ENABLED = "true";
process.env.DEMO_DIRECT_RESET_OPERATOR_IDS = "demo-fixture";
process.env.DEMO_DIRECT_RESET_SECRET = "synthetic-direct-reset-test-secret";
const response = () => ({ set() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
const request = (body = { confirm: true }, context = demoSessionContext()) => ({
    body,
    socket: { remoteAddress: "127.0.0.1" },
    get: key => key === "X-Demo-Context" ? context : undefined,
});
const httpFetch = globalThis.fetch;

test("reinicia solo el cliente configurado sin solicitar ni reenviar JWT de Backoffice", async () => {
    let sent;
    globalThis.fetch = async (url, options) => {
        sent = { url: String(url), options, body: JSON.parse(options.body) };
        return Response.json({ success: true, code: "DEMO_CUSTOMER_RESET", data: { websiteUsernameId: "selected-demo", deletedCount: 20 } });
    };
    const res = response();
    await resetDemoCustomer(request({ confirm: true, websiteUsernameId: "other", clientId: "other" }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(sent.url, localApi + "/api/v1/demo-lab/customer/reset");
    assert.deepEqual(sent.body, { confirm: true, websiteUsernameId: "selected-demo" });
    assert.equal(sent.options.headers["X-Client-Id"], "selected-tenant");
    assert.equal(sent.options.headers["X-Demo-Direct-Reset-Secret"], process.env.DEMO_DIRECT_RESET_SECRET);
    assert.equal(sent.options.headers.Authorization, undefined);
});
test("contexto obsoleto y falta de confirmación no envían borrados", async () => {
    globalThis.fetch = async () => { throw new Error("No debe enviar una solicitud"); };
    for (const [req, expected] of [[request({}, "stale"), 409], [request({}), 400], [request({ confirm: true }, ""), 409]]) {
        const res = response(); await resetDemoCustomer(req, res); assert.equal(res.statusCode, expected);
    }
});
test("una caída de PerfectFlow no se presenta como borrado confirmado", async () => {
    globalThis.fetch = async () => { throw new Error("Connection failed"); };
    const res = response();
    await resetDemoCustomer(request(), res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.success, false);
});

test("el reinicio general envia confirmacion sin aceptar cliente o base en el body", async () => {
    let sent;
    const stubFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        sent = { url: String(url), body: JSON.parse(options.body), headers: options.headers };
        return Response.json({ success: true, code: "DEMO_LAB_RESET", data: { deletedCount: 21 } });
    };
    try {
        for (const confirmation of ["REINICIAR PRUEBAS", "BORRAR HISTORIAL COMERCIO selected-tenant"]) {
            const req = request({ confirmation, clientId: "other", dbName: "other" });
            const res = { ...response(), setHeader() {} };
            await resetAllDemoTests(req, res);
            assert.equal(res.statusCode, 200);
            assert.equal(sent.url, localApi + "/api/v1/demo-lab/reset");
            assert.deepEqual(sent.body, { confirmation });
            assert.equal(sent.headers["X-Client-Id"], "selected-tenant");
        }
    } finally {
        globalThis.fetch = stubFetch;
    }
});

test("reinicio general rechaza contexto obsoleto y confirmacion incompleta", async () => {
    let sent = false;
    const stubFetch = globalThis.fetch;
    globalThis.fetch = async () => { sent = true; throw new Error("No autorizado"); };
    try {
        for (const [req, address, expected] of [
            [request({ confirmation: "REINICIAR PRUEBAS" }, "stale"), "127.0.0.1", 409],
            [request({ confirmation: "BORRAR HISTORIAL COMERCIO other" }), "::1", 400],
            [request({ confirmation: "BORRAR HISTORIAL COMERCIO selected-tenant " }), "::1", 400],
            [request({ confirm: true }), "::1", 400]
        ]) {
            req.socket = { remoteAddress: address };
            const res = response();
            await resetAllDemoTests(req, res);
            assert.equal(res.statusCode, expected);
        }
        assert.equal(sent, false);
    } finally {
        globalThis.fetch = stubFetch;
    }
});

test("el operador autorizado consulta el alcance via proxy en producción y conserva el contexto", async () => {
    const { default: app } = await import("../src/app.js");
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + "/client-api/demo-lab/reset";
    const headers = { "X-Demo-Context": demoSessionContext() };
    const response = { success: true, data: { scope: "merchant_operational" } };
    const originalFetch = globalThis.fetch;
    const consultations = [];
    globalThis.fetch = async (url, options) => {
        if (url.pathname === "/portal-api/me") return demoPortalResponse();
        consultations.push({ path: url.pathname, method: options.method, body: options.body });
        return Response.json(response, { headers: { "X-Request-Id": "scope-test" } });
    };
    try {
        process.env.NODE_ENV = "production";
        const allowed = await demoFetch(url, { headers }, httpFetch);
        assert.equal(allowed.status, 200);
        assert.equal(allowed.headers.get("Cache-Control"), "no-store");
        assert.equal(allowed.headers.get("X-Request-Id"), "scope-test");
        assert.deepEqual(await allowed.json(), response);

        const forwarded = await demoFetch(url, { headers: { ...headers, "X-Forwarded-For": "192.0.2.1" } }, httpFetch);
        assert.equal(forwarded.status, 200);
        const stale = await demoFetch(url, { headers: { "X-Demo-Context": "stale" } }, httpFetch);
        assert.equal(stale.status, 409);
        assert.equal((await stale.json()).code, "DEMO_CONTEXT_CHANGED");
        process.env.DEMO_DIRECT_RESET_ENABLED = "false";
        const disabled = await demoFetch(url, { headers }, httpFetch);
        assert.equal(disabled.status, 403);
        assert.equal((await disabled.json()).code, "DEMO_LAB_RESET_DISABLED");
        assert.deepEqual(consultations, Array(2).fill({ path: "/api/v1/demo-lab/reset", method: "GET", body: undefined }));
    } finally {
        process.env.NODE_ENV = "test";
        process.env.DEMO_DIRECT_RESET_ENABLED = "true";
        globalThis.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
    }
});

test("los escenarios capturados siguen vigentes ante un rechazo y se invalidan tras el reinicio confirmado", async () => {
    const { registerCustomScenario, selectDemoScenario, clearCustomScenarios } = await import("../src/config/demoScenarios.js");
    const custom = registerCustomScenario(selectDemoScenario(), { websiteUsernameId: "captura-reset", customerName: "PRUEBA" });
    const req = request({ confirmation: "REINICIAR PRUEBAS" }, demoSessionContext(custom));
    req.demoScenario = custom;
    req.socket = { remoteAddress: "::1" };
    const stubFetch = globalThis.fetch;
    try {
        globalThis.fetch = async () => Response.json({ success: false, code: "DEMO_LAB_RESET_DISABLED" }, { status: 403 });
        let res = { ...response(), setHeader() {} };
        await resetAllDemoTests(req, res);
        assert.equal(res.statusCode, 403);
        assert.ok(selectDemoScenario(custom.id));

        globalThis.fetch = async () => Response.json({ success: true, code: "DEMO_LAB_RESET", data: { deletedCount: 3 } });
        res = { ...response(), setHeader() {} };
        await resetAllDemoTests(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(selectDemoScenario(custom.id), null);
    } finally {
        clearCustomScenarios();
        globalThis.fetch = stubFetch;
    }
});


test("la sesión del portal y la confirmación de borrado funcionan bajo el mismo origen del Demo", async () => {
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = httpFetch;
    const previousEnv = ["NODE_ENV", "DEMO_PORTAL_API_URL", "PERFECT_FLOW_API_URL"].map(name => [name, process.env[name]]);
    const resets = [];
    const portalAndApi = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/portal-api/login") {
            assert.deepEqual(JSON.parse(body), { email: "test@example.invalid", password: "test-password" });
            res.setHeader("Set-Cookie", "pf_docs_session=approved.token; HttpOnly; Secure; Path=/");
            res.end(JSON.stringify({ success: true }));
            return;
        }
        if (req.url === "/portal-api/me" && req.headers.cookie !== "pf_docs_session=approved.token") {
            res.statusCode = 401;
            res.end(JSON.stringify({ success: false }));
            return;
        }
        assert.equal(req.headers.cookie, "pf_docs_session=approved.token");
        if (req.url === "/portal-api/me") {
            res.end(JSON.stringify({ success: true, code: "ACCESS_GRANTED", data: { id: "operator", status: "approved" } }));
            return;
        }
        resets.push({ url: req.url, body: JSON.parse(body), client: req.headers["x-client-id"] });
        res.end(JSON.stringify({ success: true, code: "DEMO_CUSTOMER_RESET", data: { deletedCount: 2 } }));
    });
    await new Promise(resolve => portalAndApi.listen(0, "127.0.0.1", resolve));
    process.env.NODE_ENV = "production";
    process.env.DEMO_PORTAL_API_URL = "http://127.0.0.1:" + portalAndApi.address().port;
    process.env.PERFECT_FLOW_API_URL = process.env.DEMO_PORTAL_API_URL;
    const app = (await import("../src/app.js")).default;
    const backend = app.listen(0, "127.0.0.1");
    await once(backend, "listening");
    const proxy = createDemoApiProxy("http://127.0.0.1:" + backend.address().port);
    const frontend = createServer((req, res) => proxy(req, res, new URL(req.url, "http://localhost")));
    await new Promise(resolve => frontend.listen(0, "127.0.0.1", resolve));
    try {
        const base = "http://127.0.0.1:" + frontend.address().port;
        const publicPath = base + "/client-api/demo-lab/public/";
        const body = { confirm: true, scopeToken: "scope-token", websiteUsernameId: "foreign-user", clientId: "foreign-client" };
        const context = { "Content-Type": "application/json", "X-Demo-Context": demoSessionContext() };
        const send = (url, data, headers) => httpFetch(url, {
            method: "POST", headers, body: JSON.stringify(data),
        });
        assert.equal((await httpFetch(publicPath + "me")).status, 401);
        const config = base + "/client-api/demo/config";
        assert.equal((await httpFetch(config)).status, 401);
        assert.equal((await httpFetch(config, { headers: { Cookie: "pf_demo_session=unknown" } })).status, 401);
        assert.equal((await send(base + "/client-api/deposits/simulate", {}, {
            "Content-Type": "application/json", "X-Demo-Portal": "1"
        })).status, 401);
        const login = await send(publicPath + "login", { email: "test@example.invalid", password: "test-password" },
            { "Content-Type": "application/json", "X-Demo-Portal": "1" });
        assert.equal(login.status, 200);
        assert.deepEqual(await login.json(), { success: true });
        const setCookie = login.headers.get("Set-Cookie");
        assert.match(setCookie, /HttpOnly; Secure; SameSite=Lax/);
        const cookie = setCookie.split(";")[0];
        assert.match(setCookie, /Path=\/client-api;/);
        assert.equal((await httpFetch(config, { headers: { Cookie: cookie } })).status, 200);
        assert.equal((await httpFetch(publicPath + "me", { headers: { Cookie: cookie } })).status, 200);
        assert.equal((await send(publicPath + "customer/reset", body, { ...context, Cookie: cookie })).status, 403);
        assert.equal((await send(base + "/client-api/demo-lab/customer/reset", body, context)).status, 403);
        assert.equal((await send(publicPath + "customer/reset", body, { ...context, "X-Demo-Portal": "1" })).status, 401);
        assert.equal(resets.length, 0);
        const deleted = await send(publicPath + "customer/reset", body, { ...context, "X-Demo-Portal": "1", Cookie: cookie });
        assert.equal(deleted.status, 200);
        assert.deepEqual(resets, [{ url: "/api/v1/demo-lab/public/customer/reset", client: "selected-tenant",
            body: { websiteUsernameId: "selected-demo", confirm: true, scopeToken: "scope-token" } }]);
        const logout = await send(publicPath + "logout", {}, { ...context, "X-Demo-Portal": "1", Cookie: cookie });
        assert.equal(logout.status, 200);
        assert.match(logout.headers.get("Set-Cookie"), /^pf_demo_session=;/);
    } finally {
        await Promise.all([frontend, backend, portalAndApi].map(service => new Promise(resolve => service.close(resolve))));
        globalThis.fetch = fetchBefore;
        for (const [name, value] of previousEnv) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
});
