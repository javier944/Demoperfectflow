import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { demoFetch, serveDemoPortal } from "./demoPortalFixture.js";
import { demoSessionContext } from "../src/middlewares/demoContext.middleware.js";
import app from "../src/app.js";

const reference = "b0b0b0b0-1234-1234-1234-abcdef012345";
const image = { mimeType: "image/jpeg", base64: "/9j/" + "A".repeat(120000) };

test("el panel independiente autentica al operador, fija el jugador y no expone trazas OCR ni acepta archivos de liveness", async t => {
    const requests = [];
    let owner = "demo-service-user", captureUrl;
    const upstream = createServer(async (req, res) => {
        if (serveDemoPortal(req, res)) return;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString();
        requests.push({ method: req.method, path: req.url, body: raw ? JSON.parse(raw) : null,
            key: req.headers["idempotency-key"], providerKey: req.headers["x-api-key"] });
        const live = req.url.includes("/liveness/");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: true, data: {
            websiteUsernameId: owner, status: live ? "prepared" : "completed",
            ...(live ? { sessionId: reference, portalUrl: captureUrl } : { operationId: reference, result: { fields: { nombres: "PERSONA DE PRUEBA" } } })
        }}));
    }).listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const upstreamUrl = "http://127.0.0.1:" + upstream.address().port;
    captureUrl = upstreamUrl + "/identity-liveness/" + reference + "#token=" + "a".repeat(64);
    Object.assign(process.env, { DEMO_PORTAL_API_URL: upstreamUrl, PERFECT_FLOW_API_URL: upstreamUrl,
        PERFECT_FLOW_API_KEY: "fixture-api", PERFECT_FLOW_CLIENT_ID: "1", DEMO_CUSTOMER_NAME: "PERSONA DE PRUEBA",
        DEMO_WEBSITE_USERNAME_ID: owner, DEMO_TRACE_ENABLED: "true" });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => Promise.all([upstream, server].map(s => new Promise(resolve => s.close(resolve)))));
    const url = "http://127.0.0.1:" + server.address().port + "/client-api/identity-services/";
    const send = (path, body, headers = {}, fetcher = demoFetch) => fetcher(url + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "X-Demo-Context": demoSessionContext(), "Idempotency-Key": "same-reference", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    assert.equal((await send("ine_ocr_front", { image, consent: true }, {}, fetch)).status, 403);
    assert.equal((await send("ine_ocr_front", { image, consent: true }, { "X-Demo-Context": "wrong" })).status, 409);
    assert.equal((await send("ine_ocr_front", { image, consent: true }, { "Idempotency-Key": "" })).status, 400);
    assert.equal((await send("ine_ocr_front", { image, consent: false })).status, 400);
    assert.equal((await send("ine_ocr_front", { image, consent: true, websiteUsernameId: "otro" })).status, 400);
    assert.equal((await send("liveness/session", { image })).status, 400);
    assert.equal((await send("arbitrary-route", { image, consent: true })).status, 404);
    assert.equal(requests.length, 0);
    for (const service of ["ine_ocr_front", "ine_ocr_back"]) {
        const res = await send(service, { image, consent: true });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("cache-control"), "no-store");
        const payload = await res.json();
        assert.equal(payload.demoTrace, undefined);
        assert.equal(requests.at(-1).path, "/api/v1/identity-services/" + service);
        assert.equal(requests.at(-1).key, "same-reference");
        assert.equal(requests.at(-1).providerKey, "fixture-api");
        assert.deepEqual(requests.at(-1).body, { image, consent: true, websiteUsernameId: owner });
    }
    const live = await send("liveness/session", {});
    assert.equal(live.status, 200);
    const data = await live.json();
    assert.deepEqual(requests.at(-1).body, { websiteUsernameId: owner });
    assert.equal(data.data.portalUrl, captureUrl);
    assert.equal(data.demoTrace, undefined);
    assert.equal((await send("operations/" + reference)).status, 200);
    assert.equal((await send("liveness/session/" + reference)).status, 200);
    owner = "otro-jugador";
    const denied = await send("operations/" + reference);
    assert.equal(denied.status, 404);
    assert.equal((await denied.text()).includes("PERSONA DE PRUEBA"), false);
    assert.equal((await send("liveness/session/" + reference)).status, 404);
    owner = "demo-service-user";
    captureUrl = "https://example.test/unexpected#token=" + "a".repeat(64);
    assert.equal((await send("liveness/session", {})).status, 502);
});

test("createLiveness recupera automáticamente un borrador prepared abandonado pero conserva una captura en curso", async t => {
    const calls = [];
    const oldSessionId = "aaaaaaaa-1111-4111-8111-111111111111";
    const newSessionId = "bbbbbbbb-2222-4222-8222-222222222222";
    const owner = "demo-recover-user";
    let mode = "prepared";
    let closedOld = false;
    let captureUrl;

    const upstream = createServer(async (req, res) => {
        if (serveDemoPortal(req, res)) return;
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString();
        const body = raw ? JSON.parse(raw) : null;
        calls.push({ method: req.method, path: req.url, body, key: req.headers["idempotency-key"] });

        if (req.method === "POST" && req.url === "/api/v1/identity-services/liveness/session") {
            if (mode === "prepared" && !closedOld) {
                res.writeHead(409, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    success: false,
                    code: "LIVENESS_SESSION_ACTIVE",
                    message: "Ya existe una prueba de vida activa para este usuario.",
                    data: { sessionId: oldSessionId, status: "prepared" }
                }));
                return;
            }
            if (mode === "capturing") {
                res.writeHead(409, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    success: false,
                    code: "LIVENESS_SESSION_ACTIVE",
                    message: "Ya existe una prueba de vida activa para este usuario.",
                    data: { sessionId: oldSessionId, status: "capturing" }
                }));
                return;
            }
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                success: true,
                code: "LIVENESS_SESSION",
                data: { sessionId: newSessionId, websiteUsernameId: owner, status: "prepared", portalUrl: captureUrl }
            }));
            return;
        }

        if (req.method === "POST" && req.url === `/api/v1/identity-services/liveness/session/${oldSessionId}/close`) {
            closedOld = true;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({
                success: true,
                code: "LIVENESS_SESSION",
                data: { sessionId: oldSessionId, websiteUsernameId: owner, status: "cancelled", closed: true }
            }));
            return;
        }

        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, code: "NOT_FOUND" }));
    }).listen(0, "127.0.0.1");

    await once(upstream, "listening");
    const upstreamUrl = "http://127.0.0.1:" + upstream.address().port;
    captureUrl = upstreamUrl + "/identity-liveness/" + newSessionId + "#token=" + "c".repeat(64);
    Object.assign(process.env, {
        DEMO_PORTAL_API_URL: upstreamUrl,
        PERFECT_FLOW_API_URL: upstreamUrl,
        PERFECT_FLOW_API_KEY: "fixture-api",
        PERFECT_FLOW_CLIENT_ID: "1",
        DEMO_CUSTOMER_NAME: "PERSONA DE PRUEBA",
        DEMO_WEBSITE_USERNAME_ID: owner,
        DEMO_TRACE_ENABLED: "false"
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => Promise.all([upstream, server].map(s => new Promise(resolve => s.close(resolve)))));

    const url = "http://127.0.0.1:" + server.address().port + "/client-api/identity-services/liveness/session";
    const headers = {
        "Content-Type": "application/json",
        "X-Demo-Context": demoSessionContext(),
        "Idempotency-Key": "recover-liveness-key-01"
    };

    const recovered = await demoFetch(url, { method: "POST", headers, body: "{}" });
    assert.equal(recovered.status, 201);
    const recoveredJson = await recovered.json();
    assert.equal(recoveredJson.data.sessionId, newSessionId);
    assert.equal(calls.filter(c => c.path.endsWith("/close")).length, 1);

    // Captura en curso en otro dispositivo no se cancela y conserva los metadatos de seguimiento.
    mode = "capturing";
    calls.length = 0;
    const inFlight = await demoFetch(url, { method: "POST", headers: { ...headers, "Idempotency-Key": "recover-liveness-key-02" }, body: "{}" });
    assert.equal(inFlight.status, 409);
    const inFlightJson = await inFlight.json();
    assert.equal(inFlightJson.code, "LIVENESS_SESSION_ACTIVE");
    assert.equal(inFlightJson.data.sessionId, oldSessionId);
    assert.equal(inFlightJson.data.status, "capturing");
    assert.equal(calls.filter(c => c.path.endsWith("/close")).length, 0);

    // Cierre explícito del endpoint en Demo valida operador y reenvía websiteUsernameId.
    const explicitClose = await demoFetch(`${url}/${oldSessionId}/close`, { method: "POST", headers, body: "{}" });
    assert.equal(explicitClose.status, 200);
    assert.equal(calls.at(-1).body.websiteUsernameId, owner);
});