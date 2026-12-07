import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { demoFetch as fetch, serveDemoPortal } from "./demoPortalFixture.js";
import app from "../src/app.js";

test("El backend del comercio conserva perfil, referencia KYC y límites del sandbox", async (t) => {
    const requests = [];
    const upstream = createServer(async (req, res) => {
        if (serveDemoPortal(req, res)) return;
        let raw = "";
        for await (const part of req) raw += part;
        requests.push({ path: req.url, body: JSON.parse(raw) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
            JSON.stringify({
                success: true,
                code: "OK",
                profile: { websiteUsernameId: "sandbox-user", customerName: "Cliente Demo" },
            }),
        );
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    Object.assign(process.env, {
        NODE_ENV: "test",
        DEMO_PORTAL_API_URL: "http://127.0.0.1:" + upstream.address().port,
        DEMO_SANDBOX_KYC: "true",
        PERFECT_FLOW_API_URL: "http://127.0.0.1:" + upstream.address().port,
        PERFECT_FLOW_API_KEY: "local-test",
        PERFECT_FLOW_CLIENT_ID: "1",
        DEMO_CUSTOMER_NAME: "Cliente Demo",
        DEMO_CUSTOMER_PHONE: "+12025550123",
        DEMO_CUSTOMER_EMAIL: "jugador.demo@example.test",
        DEMO_WEBSITE_USERNAME_ID: "sandbox-user",
        DEMO_FISCAL_NOMBRES: "Cliente",
        DEMO_FISCAL_APELLIDO_PATERNO: "Demo",
        DEMO_FISCAL_FECHA_NACIMIENTO: "1990-01-02",
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        await Promise.all(
            [server, upstream].map((s) => new Promise((resolve) => s.close(resolve))),
        );
    });
    const send = (route, body) =>
        fetch("http://127.0.0.1:" + server.address().port + "/client-api/" + route, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    assert.equal((await send("kyc/sandbox/approve", {})).status, 400);
    assert.equal(requests.length, 0);
    assert.equal(
        (
            await send("kyc/sandbox/approve", {
                simulationConfirmed: true,
                websiteUsernameId: "otro",
            })
        ).status,
        200,
    );
    assert.equal(requests[0].path, "/api/v1/rfc/profile");
    assert.equal(requests[0].body.websiteUsernameId, "sandbox-user");
    assert.equal(requests[0].body.kycProvider, "merchant_kyc");
    assert.equal(requests[0].body.kycReferenceId, "KYC-verified-sandbox-user");
    assert.equal(requests[0].body.phone, "+12025550123");
    assert.equal(requests[0].body.email, "jugador.demo@example.test");
    assert.equal(
        (await send("profiles/mercado-pago", { amount: 800, webSiteKycStatus: "verified" })).status,
        200,
    );
    assert.deepEqual(requests[1], {
        path: "/api/v1/accounts/profile",
        body: { websiteUsernameId: "sandbox-user", customerName: "Cliente Demo", phone: "+12025550123", email: "jugador.demo@example.test", registrationIp: "127.0.0.1" },
    });
    process.env.NODE_ENV = "production";
    assert.equal((await send("kyc/sandbox/approve", { simulationConfirmed: true })).status, 200);
    assert.deepEqual(requests[2], requests[0]);
    process.env.DEMO_SANDBOX_KYC = "false";
    assert.equal((await send("kyc/sandbox/approve", { simulationConfirmed: true })).status, 403);
    assert.equal(requests.length, 3);
});
