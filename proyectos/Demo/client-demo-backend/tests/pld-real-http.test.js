import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { demoFetch, serveDemoPortal } from "./demoPortalFixture.js";
import app from "../src/app.js";

test("El Demo ya no expone formularios PLD: el comercio abre solamente la sesion de Perfect Flow", async t => {
    const requests = [];
    const upstream = createServer(async (req, res) => {
        if (serveDemoPortal(req, res)) return;
        let raw = "";
        for await (const part of req) raw += part;
        requests.push({ path: req.url, clientId: req.headers["x-client-id"], body: raw ? JSON.parse(raw) : null });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ success: true, code: "OK", data: { status: "incomplete" } }));
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const url = "http://127.0.0.1:" + upstream.address().port;
    Object.assign(process.env, { NODE_ENV: "test", PERFECT_FLOW_CLIENT_ID: "1", PERFECT_FLOW_API_KEY: "fixture-key", PERFECT_FLOW_API_URL: url,
        DEMO_PORTAL_API_URL: url, DEMO_WEBSITE_USERNAME_ID: "fixture-player", DEMO_CUSTOMER_NAME: "Cliente Demo" });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => Promise.all([server, upstream].map(s => new Promise(resolve => s.close(resolve)))));
    const base = "http://127.0.0.1:" + server.address().port + "/client-api/kyc/real/";
    const send = (route, body) => demoFetch(base + route, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, websiteUsernameId: "other-player", clientId: "2" }) });
    assert.equal((await demoFetch(base + "expedient")).status, 404);
    for (const route of ["rfc", "profile", "declarations", "documents"]) {
        assert.equal((await send(route, { biometricConsent: true })).status, 404);
    }
    assert.equal((await send("session", { biometricConsent: true })).status, 403);
    assert.equal(requests.length, 0);
});
