import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { demoFetch as fetch, serveDemoPortal } from "./demoPortalFixture.js";
import app from "../src/app.js";
import { clearCustomScenarios } from "../src/config/demoScenarios.js";

test("El mismo escenario alimenta depósito, identidad, seguimiento y reinicio del Demo", async t => {
    const requests = [];
    let resetProtected = false;
    const upstream = createServer(async (req, res) => {
        if (serveDemoPortal(req, res)) return;
        let raw = "";
        for await (const piece of req) raw += piece;
        const body = raw ? JSON.parse(raw) : undefined;
        requests.push({ path: req.url, body });
        res.setHeader("Content-Type", "application/json");
        if (req.url === "/api/v1/demo-lab/customer/reset") {
            res.statusCode = resetProtected ? 409 : 200;
            res.end(JSON.stringify(resetProtected
                ? { success: false, code: "DEMO_RESET_BANK_VALIDATION_PROTECTED" }
                : { success: true, code: "DEMO_CUSTOMER_RESET", data: { deletedCount: 2 } }));
            return;
        }
        res.statusCode = req.url === "/api/v1/rfc/profile" ? 201 : 200;
        res.end(JSON.stringify({ success: true, status: req.url === "/api/v1/rfc/profile" ? "verified" : "pending" }));
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    Object.assign(process.env, {
        NODE_ENV: "test",
        DEMO_PORTAL_API_URL: "http://127.0.0.1:" + upstream.address().port,
        PERFECT_FLOW_API_URL: "http://127.0.0.1:" + upstream.address().port,
        PERFECT_FLOW_CLIENT_ID: "demo-test",
        PERFECT_FLOW_API_KEY: "key-completely-synthetic",
        DEMO_DIRECT_RESET_ENABLED: "true",
        DEMO_DIRECT_RESET_OPERATOR_IDS: "demo-fixture",
        DEMO_DIRECT_RESET_SECRET: "synthetic-direct-reset-test-secret",
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => Promise.all([server, upstream].map(item => new Promise(resolve => item.close(resolve)))));
    t.after(clearCustomScenarios);
    const health = await globalThis.fetch("http://127.0.0.1:" + server.address().port + "/healthz");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { success: true, code: "DEMO_READY" });
    const origin = "http://127.0.0.1:" + server.address().port + "/client-api";
    const config = async id => (await fetch(origin + "/demo/config", { headers: { "X-Demo-Scenario": id } })).json();
    const invalid = await fetch(origin + "/demo/config", { headers: { "X-Demo-Scenario": "other-player" } });
    assert.equal(invalid.status, 400);

    const confirmed = await config("processor-confirmed");
    const declared = await config("bank-validation");
    assert.equal(confirmed.apiConfigured, true);
    assert.equal(confirmed.confirmedData, true);
    assert.equal(declared.confirmedData, false);
    assert.equal(confirmed.websiteUsernameId, "pf-lab-bank-validation");
    assert.equal(confirmed.websiteUsernameId, declared.websiteUsernameId);
    assert.equal(confirmed.customerContext, declared.customerContext);
    assert.notEqual(confirmed.sessionContext, declared.sessionContext);
    const selected = confirmed.scenarios.find(item => item.id === "bank-validation");
    const sameCustomer = await config(selected.selectionId);
    assert.equal(sameCustomer.confirmedData, false);
    assert.equal(sameCustomer.scenarioPresetId, "bank-validation");
    assert.equal(sameCustomer.websiteUsernameId, confirmed.websiteUsernameId);
    assert.equal(sameCustomer.customerName, confirmed.customerName);
    assert.equal(sameCustomer.clabeLast4, confirmed.clabeLast4);
    assert.equal(sameCustomer.customerContext, confirmed.customerContext);
    assert.notEqual(sameCustomer.sessionContext, confirmed.sessionContext);
    assert.ok(!JSON.stringify(confirmed).includes(process.env.PERFECT_FLOW_API_KEY));

    const send = (path, selection, body, headers = {}) => fetch(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Demo-Scenario": selection.scenarioId,
            "X-Demo-Context": selection.sessionContext,
            ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const tampered = { amount: 220, clabe: "123", websiteUsernameId: "other-player", confirmedData: true };

    for (const scenario of [confirmed, declared]) {
        const expectedPath = scenario.confirmedData ? "/api/v1/accounts/verified" : "/api/v1/accounts/validation";
        const previous = requests.length;
        const headers = { "Idempotency-Key": "fixed-op-123" };
        const posted = await send("/deposits/simulate", scenario, tampered, headers);
        assert.equal(posted.status, 200);
        const sent = requests[previous];
        assert.equal(sent.path, "/api/v1/deposits");
        assert.equal(sent.body.websiteUsernameId, scenario.websiteUsernameId);
        assert.equal(sent.body.confirmedData, scenario.confirmedData);
        assert.equal(sent.body.clabe.slice(-4), scenario.clabeLast4);
        assert.deepEqual(requests[previous + 1], { path: expectedPath, body: sent.body });
        await send("/deposits/simulate", scenario, tampered, headers);
        assert.equal(requests[previous + 2].body.transactionId, sent.body.transactionId);

        const approved = await send("/kyc/simulation/complete", scenario, {
            simulationConfirmed: true, websiteUsernameId: "other-player",
        });
        assert.equal(approved.status, 201);
        assert.equal((await approved.json()).status, "verified");
        assert.equal(requests.at(-1).body.websiteUsernameId, scenario.websiteUsernameId);
        assert.equal(requests.at(-1).body.kycProvider, "demo_simulation");
        assert.notEqual(requests.at(-1).body.nombres, "AJENO");
    }

    await send("/accounts/validation/example-ref", declared);
    assert.equal(requests.at(-1).path, "/api/v1/accounts/validation/example-ref?websiteUsernameId=" + declared.websiteUsernameId);
    await send("/accounts/validation/example-ref", sameCustomer);
    assert.equal(requests.at(-1).path, "/api/v1/accounts/validation/example-ref?websiteUsernameId=" + confirmed.websiteUsernameId);

    const previous = requests.length;
    const mismatch = await send("/demo-lab/customer/reset", confirmed, { confirm: true }, { "X-Demo-Scenario": declared.scenarioId });
    assert.equal(mismatch.status, 409);
    assert.equal(requests.length, previous);

    const reset = await send("/demo-lab/customer/reset", declared, { confirm: true, websiteUsernameId: "other-player" });
    assert.equal(reset.status, 200);
    assert.deepEqual(requests.at(-1), {
        path: "/api/v1/demo-lab/customer/reset",
        body: { websiteUsernameId: declared.websiteUsernameId, confirm: true },
    });

    process.env.DEMO_DIRECT_RESET_OPERATOR_IDS = "other-operator";
    try {
        const beforeDeniedReset = requests.length;
        const denied = await send("/demo-lab/customer/reset", declared, { confirm: true });
        assert.equal(denied.status, 403);
        assert.equal(requests.length, beforeDeniedReset);
    } finally {
        process.env.DEMO_DIRECT_RESET_OPERATOR_IDS = "demo-fixture";
    }

    const capture = {
        scenarioId: "bank-validation",
        websiteUsernameId: declared.websiteUsernameId,
        customerName: "MARIA CLIENTE DEMO",
        paymentProcessor: "procesador-edited",
        beneficiaryName: "MARIA TITULAR DEMO",
        clabe: "002010000000002009",
        bankRfc: "RARG900102AAA",
        email: "example@correo.test",
        phone: "+12025550123",
        registrationDeviceMac: "02:AA:BB:CC:DD:EE",
        deviceMac: "04:AA:BB:CC:DD:EE",
    };
    const save = body => fetch(origin + "/demo/config", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Demo-Scenario": declared.scenarioId,
            "X-Demo-Context": declared.sessionContext,
        },
        body: JSON.stringify(body),
    });
    assert.equal((await save({ ...capture, clabe: 123 })).status, 400);
    assert.equal((await save({ ...capture, websiteUsernameId: "otro-cliente" })).status, 400);
    assert.equal((await save({ ...capture, phone: "" })).status, 400);
    assert.equal((await save({ ...capture, phone: "+123456" })).status, 400);
    assert.equal((await save({ ...capture, phone: "+1234567890123456" })).status, 400);
    assert.equal((await save({ ...capture, email: "" })).status, 400);
    assert.equal((await save({ ...capture, deviceMac: "invalid" })).status, 400);
    const custom = await (await save(capture)).json();
    assert.match(custom.scenarioId, /^custom-/);
    assert.equal(custom.scenarioPresetId, capture.scenarioId);
    assert.equal(custom.customScenario, true);
    assert.equal(custom.clabeLast4, "2009");
    const otherMode = await config(custom.scenarios.find(item => item.id === "processor-confirmed").selectionId);
    assert.equal(otherMode.confirmedData, true);
    assert.equal(otherMode.websiteUsernameId, custom.websiteUsernameId);
    assert.equal(otherMode.clabeLast4, custom.clabeLast4);
    assert.equal(otherMode.customerContext, custom.customerContext);
    assert.deepEqual([custom.kycDefaults, custom.scenarioDefaults], [null, null]);
    const configBody = JSON.stringify(custom);
    for (const privateValue of [capture.clabe, capture.email, capture.phone, capture.bankRfc, capture.registrationDeviceMac, capture.deviceMac]) {
        assert.equal(configBody.includes(privateValue), false);
    }
    const beforeMissingContext = requests.length;
    assert.equal((await send("/deposits/simulate", custom, { amount: 369 }, { "X-Demo-Context": "" })).status, 409);
    assert.equal(requests.length, beforeMissingContext);
    const saved = await send("/deposits/simulate", custom, { amount: 369, email: "ignored@correo.test" });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).demoTrace, undefined);
    const customDeposit = requests.at(-2).body;
    const { scenarioId, bankRfc, phone, registrationDeviceMac, ...expectedFields } = capture;
    for (const [key, value] of Object.entries(expectedFields)) {
        assert.equal(customDeposit[key], value, key);
    }
    assert.equal(customDeposit.rfc, bankRfc);
    assert.equal(customDeposit.amount, 369);
    assert.equal(customDeposit.confirmedData, false);
    assert.deepEqual(requests.at(-1), { path: "/api/v1/accounts/validation", body: customDeposit });

    const beforeInvalidKyc = requests.length;
    const fiscal = {
        nombres: "MARIA",
        apellidoPaterno: "CLIENTE",
        apellidoMaterno: "",
        fechaNacimiento: "1990-01-02",
        rfc: "CLMA900102ABC",
    };
    assert.equal((await send("/kyc/simulation/complete", custom, { simulationConfirmed: true })).status, 400);
    assert.equal((await send("/kyc/simulation/complete", custom, {
        simulationConfirmed: true, ...fiscal, fechaNacimiento: "2025-02-30"
    })).status, 400);
    assert.equal(requests.length, beforeInvalidKyc);
    const accepted = await send("/kyc/simulation/complete", custom, {
        simulationConfirmed: true, websiteUsernameId: "ignored-id", ...fiscal
    });
    assert.equal(accepted.status, 201);
    assert.equal((await accepted.json()).demoTrace, undefined);
    assert.deepEqual(requests.at(-1), {
        path: "/api/v1/rfc/profile",
        body: {
            websiteUsernameId: capture.websiteUsernameId,
            customerName: capture.customerName,
            phone: capture.phone,
            email: capture.email,
            registrationIp: "127.0.0.1",
            registrationDeviceMac: capture.registrationDeviceMac,
            ...fiscal,
            webSiteKycStatus: "verified",
            kycProvider: "demo_simulation",
            kycReferenceId: "demo_simulation-" + capture.websiteUsernameId,
        },
    });

    process.env.NODE_ENV = "production";
    const beforeProductionRequests = requests.length;
    assert.equal((await globalThis.fetch(origin + "/capabilities")).status, 401);
    assert.equal((await save(capture)).status, 200);
    assert.equal((await send("/kyc/simulation/complete", custom, { simulationConfirmed: true, ...fiscal })).status, 201);
    assert.equal((await fetch(origin + "/capabilities")).status, 200);
    const unconfirmed = await send("/deposits/unconfirmed", declared, { amount: 100 });
    assert.equal(unconfirmed.status, 200);
    assert.deepEqual(requests.slice(beforeProductionRequests).map(request => request.path), [
        "/api/v1/rfc/profile", "/api/v1/capabilities", "/api/v1/deposits", "/api/v1/accounts/validation",
    ]);
    process.env.NODE_ENV = "test";

    const register = await send("/profile/register", custom, { phone: "+19999999999", email: "ignored@example.test" });
    assert.equal(register.status, 200);
    assert.equal(requests.at(-1).path, "/api/v1/accounts/profile");
    assert.equal(requests.at(-1).body.phone, capture.phone);
    assert.equal(requests.at(-1).body.email, capture.email);
    assert.equal(requests.at(-1).body.registrationDeviceMac, capture.registrationDeviceMac);
    assert.equal(customDeposit.gameIp, "127.0.0.1");
    const secondCapture = await (await save({ ...capture, scenarioId: "processor-confirmed" })).json();
    const otherCustomer = await (await send("/demo/config", confirmed, {
        ...capture, websiteUsernameId: confirmed.websiteUsernameId,
    })).json();
    assert.notEqual(secondCapture.scenarioId, custom.scenarioId);
    assert.equal(otherCustomer.websiteUsernameId, confirmed.websiteUsernameId);
    resetProtected = true;
    const protectedReset = await send("/demo-lab/customer/reset", custom, { confirm: true });
    assert.equal(protectedReset.status, 409);
    assert.equal((await config(custom.scenarioId)).scenarioId, custom.scenarioId);

    resetProtected = false;
    const resetCapture = await send("/demo-lab/customer/reset", custom, { confirm: true });
    assert.equal(resetCapture.status, 200);
    const resetResult = await resetCapture.json();
    assert.equal(resetResult.code, "DEMO_CUSTOMER_RESET");
    assert.equal(resetResult.data.scenarioCleared, true);
    assert.deepEqual(requests.at(-1), {
        path: "/api/v1/demo-lab/customer/reset",
        body: { websiteUsernameId: capture.websiteUsernameId, confirm: true },
    });
    const expired = await send("/deposits/simulate", custom, { amount: 369 });
    assert.equal(expired.status, 409);
    assert.equal((await expired.json()).code, "DEMO_SCENARIO_EXPIRED");
    assert.equal((await config(secondCapture.scenarioId)).code, "DEMO_SCENARIO_EXPIRED");
    assert.equal((await config(otherCustomer.scenarioId)).code, "DEMO_SCENARIO_EXPIRED");
});
