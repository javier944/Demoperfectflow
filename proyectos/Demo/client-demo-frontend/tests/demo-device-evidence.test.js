import test from "node:test";
import assert from "node:assert/strict";
import DemoApi from "../src/application/DemoApi.js";

test("Demo registra el perfil del usuario activo sin generar deviceId ni enviar X-Demo-Device-Id", async () => {
    const calls = [];
    const api = new DemoApi({ CLIENT_API_URL: "http://localhost", request: async (url, options) => { calls.push({ url, options }); return { ok: true }; } });
    assert.equal(api.deviceId, undefined);
    api.setDemoConfig({ scenarioId: "fixture", sessionContext: "context", websiteUsernameId: "player" });
    await api.registerProfileEvidence();
    assert.equal(calls[0].url, "http://localhost/client-api/profile/register");
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.headers["X-Demo-Device-Id"], undefined);
    assert.equal(calls[0].options.headers["X-Demo-Context"], "context");
    assert.equal(calls[0].options.body, "{}");
});
