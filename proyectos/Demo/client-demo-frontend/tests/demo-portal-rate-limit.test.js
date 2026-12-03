import test from "node:test";
import assert from "node:assert/strict";
import DemoPortalAccess from "../src/components/DemoPortalAccess.js";

const flush = () => new Promise(resolve => setImmediate(resolve));
const limited = headers => Response.json({ success: false, code: "RATE_LIMITED" }, { status: 429, headers });
const denied = () => Response.json({ success: false }, { status: 401 });
const allowed = () => Response.json({ success: true });

async function fixture(handler, run) {
    const originalFetch = globalThis.fetch;
    const originalWindow = globalThis.window;
    const originalNow = Date.now;
    let now = 1700000000000;
    const timers = [];
    const calls = [];
    const submit = { disabled: true };
    const status = { textContent: "" };
    const password = { type: "password", value: "fixture-password" };
    const form = {
        elements: { email: { value: "demo@example.test" }, password },
        querySelector: () => submit,
        addEventListener(name, callback) { this[name] = callback; },
    };
    const toggle = { addEventListener() {} };
    const nodes = { "#demoAccessForm": form, "#demoAccessStatus": status, "#demoAccessTogglePassword": toggle };
    const container = { querySelector: name => nodes[name] };
    const portal = new DemoPortalAccess("http://127.0.0.1");
    const attempt = () => form.submit({ preventDefault() {} });
    const tick = (ms) => { now += ms; timers.splice(0).forEach(callback => callback()); };
    Date.now = () => now;
    globalThis.window = { setTimeout(callback) { timers.push(callback); } };
    globalThis.fetch = async url => { const action = url.split("/").at(-1); calls.push(action); return handler(action, calls); };
    try { await run({ portal, container, submit, status, password, attempt, tick, calls }); }
    finally { globalThis.fetch = originalFetch; globalThis.window = originalWindow; Date.now = originalNow; }
}

test("un login 429 espera Retry-After sin reintentos automáticos o dobles envíos", async () => {
    await fixture((action, calls) => action === "me" ? (calls.length === 1 ? denied() : allowed()) :
        calls.filter(entry => entry === "login").length === 1 ? limited({ "Retry-After": "2" }) : allowed(), async env => {
        const rendering = env.portal.render(env.container);
        await flush();
        assert.equal(env.submit.disabled, false);
        const first = env.attempt();
        await env.attempt();
        await first;
        assert.equal(env.submit.disabled, true);
        assert.match(env.status.textContent, /Espera 2 s/);
        assert.equal(env.password.value, "");
        assert.deepEqual(env.calls, ["me", "login"]);
        await env.attempt();
        env.tick(1000);
        assert.equal(env.submit.disabled, true);
        assert.match(env.status.textContent, /Espera 1 s/);
        env.tick(1000);
        assert.equal(env.submit.disabled, false);
        assert.deepEqual(env.calls, ["me", "login"]);
        env.password.value = "fixture-password";
        await env.attempt();
        await rendering;
        assert.deepEqual(env.calls, ["me", "login", "login", "me"]);
    });
});

test("la consulta inicial limitada respeta una fecha Retry-After sin reenviar la consulta", async () => {
    await fixture(() => limited({ "Retry-After": new Date(Date.now() + 3000).toUTCString() }), async env => {
        void env.portal.render(env.container);
        await flush();
        assert.equal(env.submit.disabled, true);
        assert.match(env.status.textContent, /Espera 3 s/);
        await env.attempt();
        env.tick(3000);
        assert.equal(env.submit.disabled, false);
        assert.deepEqual(env.calls, ["me"]);
    });
});

test("sin Retry-After se muestra una espera orientativa y no se reintenta", async () => {
    await fixture(() => limited({}), async env => {
        void env.portal.render(env.container);
        await flush();
        assert.equal(env.submit.disabled, true);
        assert.match(env.status.textContent, /Espera 1 min/);
        env.tick(60000);
        assert.equal(env.submit.disabled, false);
        assert.deepEqual(env.calls, ["me"]);
    });
});
