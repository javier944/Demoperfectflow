import test from "node:test";
import assert from "node:assert/strict";
import {
    captureDemoTrace,
    beginUpstreamTrace,
    finishUpstreamTrace,
    sanitizeTrace,
} from "../src/traceability/demoTrace.js";
import {
    getDemoTraceability,
    getManualSessionTrace,
} from "../src/traceability/traceability.controller.js";

import { getSandboxKycStatus } from '../src/controllers/demoFiscal.controller.js';
import { createDeposit } from '../src/controllers/demoDeposit.controller.js';

const response = () => ({
    locals: {},
    headers: {},
    statusCode: 200,
    set(name, value) {
        if (this.headers) this.headers[name] = value;
        return this;
    },
    setHeader(k, v) {
        this.headers[k] = v;
    },
    status(value) {
        this.statusCode = value;
        return this;
    },
    json(value) {
        this.body = value;
        return this;
    },
});
const wait = () => new Promise((resolve) => setImmediate(resolve));
process.env.NODE_ENV = "test";
process.env.DEMO_TRACE_ENABLED = "true";
process.env.PERFECT_FLOW_API_URL = "http://example.test";
process.env.PERFECT_FLOW_CLIENT_ID = "tenant-a";
process.env.PERFECT_FLOW_API_KEY = "test-only-not-real";
process.env.DEMO_WEBSITE_USERNAME_ID = "player-a";
process.env.DEMO_CUSTOMER_NAME = "TEST PERSON";

test("el controlador conserva el body de negocio y añade la observación explícitamente", async () => {
    globalThis.fetch = async () => Response.json({ success: true, status: "verified", requestId: "api-id" });
    const res = response();
    const originalJson = res.json;
    await captureDemoTrace({ path: "/kyc/status" }, res, () => getSandboxKycStatus({}, res));
    assert.equal(res.json, originalJson); // El middleware no sustituye el método HTTP.
    assert.equal(res.body.status, "verified");
    assert.equal(res.body.demoTrace.steps[0].requestId, "api-id");
});

test("solicitudes concurrentes no mezclan sus evidencias", async () => {
    globalThis.fetch = async (url) => {
        await wait();
        return Response.json({
            success: true,
            websiteUsernameId: "player-a",
            ref: String(url).endsWith("/session-a") ? "A" : "B",
        });
    };
    const a = response(), b = response();
    await Promise.all([
        captureDemoTrace({ path: "/a" }, a, () => getManualSessionTrace({ params: { sessionId: "session-a" } }, a)),
        captureDemoTrace({ path: "/b" }, b, () => getManualSessionTrace({ params: { sessionId: "session-b" } }, b)),
    ]);
    assert.equal(a.body.demoTrace.steps.length, 1);
    assert.equal(b.body.demoTrace.steps.length, 1);
    assert.equal(a.body.demoTrace.steps[0].response.ref, "A");
    assert.equal(b.body.demoTrace.steps[0].response.ref, "B");
    assert.notEqual(a.body.demoTrace.id, b.body.demoTrace.id);
});

test("depósito con certeza conserva exactamente su respuesta", () => {
    const res = response(),
        body = { providerResponse: { reference: "one" }, status: "verified" };
    captureDemoTrace({ path: "/deposits/simulate", body: { confirmedData: true } }, res, () => {
        assert.equal(beginUpstreamTrace("/api/v1/test", "POST", {}), null);
        res.json(body);
    });
    assert.equal(res.body, body);
    assert.equal(res.body.demoTrace, undefined);
});

test("producción conserva la traza solo con la configuración explícita", () => {
    process.env.NODE_ENV = "production";
    process.env.DEMO_TRACE_ENABLED = "false";
    try {
        const res = response();
        captureDemoTrace({ path: "/kyc/status" }, res, () => {
            assert.equal(beginUpstreamTrace("/api/v1/test", "GET"), null);
        });
        process.env.DEMO_TRACE_ENABLED = "true";
        captureDemoTrace({ path: "/kyc/status" }, res, () => {
            assert.equal(beginUpstreamTrace("/api/v1/test", "GET").state, "sent");
        });
    } finally {
        process.env.NODE_ENV = "test";
    }
});

test("la traza conserva el mensaje observado del error de transporte", async () => {
    globalThis.fetch = async () => {
        throw Object.assign(new Error("Bearer private"), { code: "TIMEOUT" });
    };
    const res = response();
    const request = { path: "/deposits", body: { clabe: "012345678901234567", apiKey: "private" } };
    await captureDemoTrace(request, res, () => createDeposit(request, res));
    assert.equal(res.body.demoTrace.steps[0].state, "unconfirmed");
    const text = JSON.stringify(res.body);
    assert.ok(text.includes("012345678901234567"));
    assert.equal(res.body.demoTrace.steps[0].error.message, "Bearer private");
    assert.equal(res.body.demoTrace.redacted, false);
});

test("la lectura general retirada no consulta una ruta inexistente", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        throw new Error("No consultar");
    };
    const res = response();
    await getDemoTraceability({ query: {} }, res);
    assert.equal(res.statusCode, 410);
    assert.equal(res.body.code, "DEMO_TRACE_RETIRED");
    assert.equal(calls, 0);
});

test("filtros objeto no se propagan como consultas Mongo", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        throw Error("no llamar");
    };
    const res = response();
    await getDemoTraceability({ query: { page: { $gt: 0 } } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(calls, 0);
});

test("seguimiento manual codifica solo la sesión del jugador configurado", async () => {
    let called;
    globalThis.fetch = async (url, options) => {
        called = { url: String(url), options };
        return new Response(
            JSON.stringify({
                success: true,
                status: "pending",
                websiteUsernameId: "player-a",
            }),
            { status: 200 },
        );
    };
    const res = response();
    await getManualSessionTrace({ params: { sessionId: "session-123" } }, res);
    assert.ok(called.url.endsWith("/accounts/verification-session/session-123"));
    assert.equal(called.options.method, "GET");
});

test("endpoint de lectura respeta el interruptor de trazabilidad en producción", async () => {
    process.env.NODE_ENV = "production";
    process.env.DEMO_TRACE_ENABLED = "false";
    try {
        const res = response();
        await getDemoTraceability({ query: {} }, res);
        assert.equal(res.statusCode, 404);
    } finally {
        process.env.NODE_ENV = "test";
        process.env.DEMO_TRACE_ENABLED = "true";
    }
});

test("la copia completa de la evidencia no modifica los objetos originales", () => {
    const original = {
        clabe: "012345678901234567",
        nested: { rfc: "XAXX010101000" },
    };
    const text = JSON.stringify(original),
        copy = sanitizeTrace(original);
    assert.equal(JSON.stringify(original), text);
    assert.deepEqual(copy, original);
    assert.notEqual(copy, original);
});

test("la demo conserva la evidencia sin divulgar datos de contacto", () => {
    const data = sanitizeTrace({
        fechaNacimiento: "1987-08-27", rfc: "BEIJ870827PMA",
        email: "demo@example.test", nested: [{ phone: "+12025550123" }], password: "private", token: "private"
    });
    assert.equal(data.fechaNacimiento, "1987-08-27");
    assert.equal(data.rfc, "BEIJ870827PMA");
    assert.equal(data.email, "[dato personal]");
    assert.equal(data.nested[0].phone, "[dato personal]");
    assert.equal(data.password, "private");
    assert.equal(data.token, "private");
});

test("la traza conserva URLs, campos y colecciones completos", () => {
    const original = {
        path: "/example?filter=value",
        verificationUrl: "https://example.test/portal?token=value",
        headers: { Authorization: "Bearer value" },
        items: Array.from({ length: 151 }, (_, i) => ({ index: i })),
        longText: "a".repeat(9000)
    };
    assert.deepEqual(sanitizeTrace(original), original);
});

test("un error del transporte de salida no intenta enviar JSON dos veces", () => {
    let sends = 0;
    const res = {
        locals: {},
        setHeader() {},
        json() {
            sends += 1;
            throw new Error("socket closed");
        },
    };
    assert.throws(
        () => captureDemoTrace({ path: "/kyc/status" }, res, () => res.json({ success: true })),
        /socket closed/,
    );
    assert.equal(sends, 1);
});

// La sesión pertenece al comercio autenticado, pero no necesariamente al jugador del Demo.
test("el Demo no expone el resultado de una sesión de otro jugador", async () => {
    globalThis.fetch = async () =>
        new Response(
            JSON.stringify({
                success: true,
                status: "verified",
                websiteUsernameId: "otro-jugador",
                clabe: "002010000000000001",
            }),
            { status: 200 },
        );
    const res = response();
    await getManualSessionTrace({ params: { sessionId: "session-123" } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "CUSTOMER_CONTEXT_MISMATCH");
    assert.equal(res.body.clabe, undefined);
});
