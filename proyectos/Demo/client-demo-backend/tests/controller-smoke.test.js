/**
 * Pruebas mínimas de integración del adaptador de demostración.
 * La identidad y los estados bancarios siempre los decide Perfect Flow API.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.PERFECT_FLOW_API_URL = "http://perfect-flow.test";
process.env.PERFECT_FLOW_CLIENT_ID = "1";
process.env.PERFECT_FLOW_API_KEY = "only-for-tests";
process.env.DEMO_WEBSITE_USERNAME_ID = "1001";
process.env.DEMO_CUSTOMER_NAME = "JUAN PEREZ LOPEZ";
process.env.DEMO_FISCAL_NOMBRES = "JUAN";
process.env.DEMO_FISCAL_APELLIDO_PATERNO = "PEREZ";
process.env.DEMO_FISCAL_APELLIDO_MATERNO = "LOPEZ";
process.env.DEMO_FISCAL_FECHA_NACIMIENTO = "1990-05-15";

const { createWithdrawalSession, createAccountVerificationSession, getAccountValidation } = await import(
    "../src/controllers/demoSession.controller.js"
);

const mockResponse = () => ({
    statusCode: 200,
    headers: {},
    status(value) {
        this.statusCode = value;
        return this;
    },
    json(value) {
        this.body = value;
        return this;
    },
    set(name, value) {
        this.headers[name] = value;
        return this;
    },
    setHeader(name, value) {
        this.headers[name] = value;
    },
});
const ok = (value) =>
    new Response(JSON.stringify(value), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });
const request = (body = {}) => ({ body, get: () => undefined });

// Cada prueba reemplaza fetch con datos estáticos y no usa internet ni MongoDB.
test("sesión de retiro: el KYC guardado determina el nombre enviado", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        return ok(
            calls.length === 1
                ? {
                      webSiteKycStatus: "verified",
                      customerName: "JAVIER ANTONIO BENITEZ ISLAS",
                  }
                : { sessionId: "sesion-prueba", status: "pending" },
        );
    };
    const res = mockResponse();
    await createWithdrawalSession(request({}), res);
    assert.equal(res.statusCode, 200);
    assert.equal(new URL(calls[0].url).pathname, "/api/v1/customers/1001/kyc-status");
    assert.equal(calls[1].url, "http://perfect-flow.test/api/v1/withdrawals/session");
    assert.deepEqual(JSON.parse(calls[1].options.body), {
        websiteUsernameId: "1001",
        customerName: "JAVIER ANTONIO BENITEZ ISLAS",
        gameIp: "127.0.0.1",
    });
});

test("sesión bancaria: la validación y la respuesta son propiedad de Perfect Flow", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        if (new URL(url).pathname.endsWith("/kyc-status")) return ok({ success: true, websiteUsernameId: "1001", alreadyVerified: true, webSiteKycStatus: "verified" });
        return ok({ status: "pending", sessionId: "bancaria-1" });
    };
    const res = mockResponse();
    await createAccountVerificationSession(request(), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.sessionId, "bancaria-1");
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, "http://perfect-flow.test/api/v1/accounts/verification-session");
});

test("seguimiento desde el cajero: el proxy conserva la referencia y limita la consulta al usuario servidor", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: new URL(url), options });
        if (new URL(url).pathname.endsWith("/kyc-status")) return ok({ success: true, websiteUsernameId: "active-user", alreadyVerified: true, webSiteKycStatus: "verified" });
        return ok({ status: "pending", trackingCode: "consulta-123", readOnly: true });
    };
    const demoScenario = { websiteUsernameId: "active-user", customerName: "USUARIO ACTIVO" };
    const req = {
        ...request({ websiteUsernameId: "different-user", trackingCode: "consulta-123" }),
        demoScenario,
        params: { trackingCode: "consulta-123" },
    };
    const created = mockResponse();
    await createAccountVerificationSession(req, created);
    assert.equal(created.body.readOnly, true);
    assert.deepEqual(JSON.parse(calls[0].options.body), {
        websiteUsernameId: demoScenario.websiteUsernameId,
        customerName: demoScenario.customerName,
        trackingCode: "consulta-123",
    });
    const found = mockResponse();
    await getAccountValidation(req, found);
    assert.equal(found.statusCode, 200);
    assert.equal(calls[1].url.pathname, "/api/v1/accounts/validation/consulta-123");
    assert.equal(calls[1].url.searchParams.get("websiteUsernameId"), demoScenario.websiteUsernameId);
    assert.equal(calls[1].options.method, "GET");

    await getAccountValidation({ params: req.params }, mockResponse());
    assert.equal(calls[2].url.searchParams.get("websiteUsernameId"), "1001");

    await createAccountVerificationSession({ ...req, body: { websiteUsernameId: "different-user", useRecentValidation: true } }, mockResponse());
    assert.equal(calls[3].url.pathname, "/api/v1/customers/active-user/kyc-status");
    assert.deepEqual(JSON.parse(calls[4].options.body), {
        websiteUsernameId: demoScenario.websiteUsernameId,
        customerName: demoScenario.customerName,
        useRecentValidation: true,
    });
});

test("identidad pendiente no abre nueva sesión bancaria ni usa el dato del navegador", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        return ok({ success: true, websiteUsernameId: "1001", alreadyVerified: false, webSiteKycStatus: "not_verified" });
    };
    const res = mockResponse();
    await createAccountVerificationSession(request({ alreadyVerified: true, websiteUsernameId: "other" }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, "CUSTOMER_IDENTITY_REQUIRED");
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).pathname, "/api/v1/customers/1001/kyc-status");
});
