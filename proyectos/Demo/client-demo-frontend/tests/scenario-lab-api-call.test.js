import test from "node:test";
import assert from "node:assert/strict";
import ScenarioLabApi from "../src/application/ScenarioLabApi.js";

const response = (payload, status = 200) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ "X-Request-Id": "request-demo" }),
    text: async () => JSON.stringify(payload),
});

function harness(request) {
    const calls = [];
    const api = new ScenarioLabApi({
        baseUrl: "http://localhost:5501/",
        scenarioId: "scenario-demo",
        sessionContext: "context-demo",
        request: async (url, options) => {
            calls.push({ url, options });
            return request(url, options);
        },
    });
    return { api, calls };
}

test("call consulta capacidades por el transporte del Demo y devuelve el contrato original", async () => {
    const payload = { success: true, data: { capabilitiesStatus: "available" } };
    const { api, calls } = harness(() => response(payload));
    assert.deepEqual(await api.call("/client-api/capabilities"), payload);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://localhost:5501/client-api/capabilities");
    assert.equal(calls[0].options.method, "GET");
    assert.equal(calls[0].options.headers["X-Demo-Scenario"], "scenario-demo");
    assert.equal(calls[0].options.headers["X-Demo-Context"], "context-demo");
    assert.equal(calls[0].options.cache, "no-store");
});

test("call conserva idempotencia y cuerpo en creación de sesión, sin reemplazar el contexto", async () => {
    const payload = { success: true, data: { sessionId: "session-demo", portalUrl: "/identity-session/session-demo" } };
    const { api, calls } = harness(() => response(payload, 201));
    const body = { requiredServices: ["ine_ocr_front", "ine_ocr_back"] };
    assert.deepEqual(await api.call("/client-api/identity-sessions", {
        method: "POST",
        headers: { "idempotency-key": "session-key-1", "X-Demo-Context": "otro-contexto" },
        body,
    }), payload);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.headers["Idempotency-Key"], "session-key-1");
    assert.equal(calls[0].options.headers["X-Demo-Context"], "context-demo");
    assert.equal(calls[0].options.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(calls[0].options.body), body);
});

test("call conserva el error HTTP, mensaje, código y referencia", async () => {
    const { api, calls } = harness(() => response({
        success: false, code: "SESSION_EXPIRED", message: "La sesión venció.",
    }, 409));
    await assert.rejects(api.call("/client-api/identity-sessions/session-demo"), error => {
        assert.equal(error.message, "La sesión venció.");
        assert.equal(error.httpStatus, 409);
        assert.equal(error.code, "SESSION_EXPIRED");
        assert.equal(error.requestId, "request-demo");
        return true;
    });
    assert.equal(calls.length, 1);
});

test("call no reintenta un POST si no se recibió respuesta", async () => {
    const { api, calls } = harness(() => { throw new Error("ECONNRESET"); });
    await assert.rejects(api.call("/client-api/identity-sessions/session-demo/close", {
        method: "POST", body: {},
    }), /ECONNRESET/);
    assert.equal(calls.length, 1);
});

test("call rechaza respuestas no JSON y errores de negocio aunque HTTP sea exitoso", async () => {
    const { api } = harness(() => ({
        status: 200, ok: true, headers: new Headers(), text: async () => "<html>error</html>",
    }));
    await assert.rejects(api.call("/client-api/capabilities"), /JSON válido/);
    const { api: businessError } = harness(() => response({ success: false, message: "No disponible." }));
    await assert.rejects(businessError.call("/client-api/capabilities"), /No disponible/);
});

test("call acepta únicamente rutas relativas de la API del Demo", async () => {
    const { api, calls } = harness(() => response({ success: true }));
    await assert.rejects(api.call("https://example.test/client-api/capabilities"), /API del Demo/);
    await assert.rejects(api.call("/internal/capabilities"), /API del Demo/);
    assert.equal(calls.length, 0);
});
