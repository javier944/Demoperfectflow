import test from "node:test";
import assert from "node:assert/strict";
import DemoApi from "../src/application/DemoApi.js";

test("Demo registra el contexto de usuario activo y reutiliza un identificador opaco de navegador", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const values = new Map();
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) } });
    try {
        const calls = [];
        const api = new DemoApi({ CLIENT_API_URL: "http://localhost", request: async (url, options) => { calls.push({ url, options }); return { ok: true }; } });
        const another = new DemoApi({});
        assert.equal(api.deviceId, another.deviceId);
        assert.match(api.deviceId, /^[a-f0-9-]{36}$/);
        api.setDemoConfig({ scenarioId: "fixture", sessionContext: "context", websiteUsernameId: "player" });
        await api.registerProfileEvidence();
        assert.equal(calls[0].url, "http://localhost/client-api/profile/register");
        assert.equal(calls[0].options.method, "POST");
        assert.equal(calls[0].options.headers["X-Demo-Device-Id"], api.deviceId);
        assert.equal(calls[0].options.headers["X-Demo-Context"], "context");
        assert.equal(calls[0].options.body, "{}");
    } finally {
        if (original) Object.defineProperty(globalThis, "localStorage", original);
        else delete globalThis.localStorage;
    }
});