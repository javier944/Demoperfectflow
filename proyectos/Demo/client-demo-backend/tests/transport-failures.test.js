/** Fallos de transporte y aislamiento del Demo; todas las respuestas externas son sintéticas. */
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { callPerfectFlow } from "../src/services/perfectFlowClient.js";
import { simulateNormalizedDeposit } from '../src/controllers/demoDeposit.controller.js';
import { getSandboxKycStatus } from '../src/controllers/demoFiscal.controller.js';
const originalFetch = globalThis.fetch;
const originalEnv = Object.assign({}, process.env);
const res = () => ({
    statusCode: 200,
    set(name, value) {
        if (this.headers) this.headers[name] = value;
        return this;
    },
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    },
});
beforeEach(() =>
    Object.assign(process.env, {
        NODE_ENV: "test",
        PERFECT_FLOW_API_URL: "http://api.test",
        PERFECT_FLOW_API_KEY: "synthetic-key",
        PERFECT_FLOW_CLIENT_ID: "test-client",
        DEMO_WEBSITE_USERNAME_ID: "test-player",
        DEMO_CUSTOMER_NAME: "ANA PRUEBA",
        DEMO_BANK_CLABE: "721180100045293748",
        DEMO_BANK_ACCOUNT_HOLDER: "ANA PRUEBA",
        DEMO_PAYMENT_PROCESSOR: "test",
    }),
);
after(() => {
    globalThis.fetch = originalFetch;
    process.env = originalEnv;
});
for (const error of [
    new TypeError("connection reset"),
    new DOMException("timeout", "TimeoutError"),
]) {
    test(`depósito: ${error.name} conserva referencia sin repetir ni validar`, async () => {
        const calls = [];
        globalThis.fetch = async (url, options) => {
            calls.push({
                url: String(url),
                body: JSON.parse(options.body),
            });
            throw error;
        };
        const output = res();
        await simulateNormalizedDeposit(
            {
                body: {
                    amount: 50,
                    confirmedData: false,
                    transactionId: "receipt-1",
                    clabe: "721180100045293748",
                    beneficiaryName: "ANA PRUEBA",
                    paymentProcessor: "test",
                },
            },
            output,
        );
        assert.equal(output.statusCode, 502);
        assert.equal(output.body.code, "DEPOSIT_RECONCILIATION_REQUIRED");
        assert.equal(output.body.operationStage, "deposit_uncertain");
        assert.equal(output.body.providerResponse, null);
        assert.equal(calls[0].body.transactionId, "receipt-1");
        assert.deepEqual(output.body.perfectFlowRequest, calls[0].body);
        assert.equal(output.body.deposit, undefined); // No afirma que el registro fue confirmado.
        assert.equal(calls.length, 1);
    });
}
for (const body of ["<html>Error</html>", "null", "[]", '"ok"', "false"]) {
    test(`el adaptador rechaza respuesta ajena al contrato: ${body}`, async () => {
        globalThis.fetch = async () =>
            new Response(body, {
                status: 200,
            });
        await assert.rejects(callPerfectFlow("/api/v1/test"), /INVALID_UPSTREAM_RESPONSE/);
    });
}
test("sin credenciales configuradas no hace solicitudes", async () => {
    delete process.env.PERFECT_FLOW_API_KEY;
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
    };
    await assert.rejects(callPerfectFlow("/api/v1/test"), /UPSTREAM_NOT_CONFIGURED/);
    assert.equal(calls, 0);
});
test("conserva clave idempotente y prohíbe redirecciones de credenciales", async () => {
    let options;
    globalThis.fetch = async (url, input) => {
        options = input;
        return new Response("{}", {
            status: 200,
        });
    };
    await callPerfectFlow("/api/v1/test", {
        method: "POST",
        body: {
            id: 1,
        },
        idempotencyKey: "operation-1",
    });
    assert.equal(options.headers["Idempotency-Key"], "operation-1");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
});
test("mensajes internos y causas sensibles no aparecen en logs ni respuesta pública", async () => {
    const log = console.error,
        records = [];
    console.error = (...args) => records.push(args);
    try {
        const output = res();
        globalThis.fetch = async () => {
            throw new Error("PRIVATE_PASSWORD", { cause: new Error("PRIVATE_TOKEN") });
        };
        await getSandboxKycStatus({}, output);
        assert.doesNotMatch(
            JSON.stringify({
                records,
                body: output.body,
            }),
            /PRIVATE_PASSWORD|PRIVATE_TOKEN/,
        );
        assert.equal(output.statusCode, 502);
    } finally {
        console.error = log;
    }
});
test("producción conserva la identidad de demostración al simular un depósito", async () => {
    process.env.NODE_ENV = "production";
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push(url.pathname);
        assert.equal(options.headers["X-Perfect-Flow-Demo"], "1");
        assert.equal(options.headers["X-Demo-Direct-Reset-Secret"], undefined);
        return Response.json({ success: true });
    };
    const output = res();
    await simulateNormalizedDeposit(
        {
            body: {
                amount: 50,
                confirmedData: true,
            },
        },
        output,
    );
    assert.equal(output.statusCode, 200);
    assert.deepEqual(calls, ["/api/v1/deposits", "/api/v1/accounts/verified"]);
});

test("un destino Cloud Run recibe la identidad de Google separada de la clave de comercio", async () => {
    process.env.K_SERVICE = "demo-backend";
    process.env.PERFECT_FLOW_API_URL = "https://api-example.run.app";
    process.env.PERFECT_FLOW_API_CLOUD_RUN_AUDIENCE = "https://configured-example.run.app";
    const claims = Buffer.from(JSON.stringify({ aud: process.env.PERFECT_FLOW_API_CLOUD_RUN_AUDIENCE,
        exp: Math.floor(Date.now() / 1000) + 300 })).toString("base64url");
    const token = "synthetic." + claims + ".token";
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url, headers: options.headers });
        return calls.length === 1 ? new Response(token) : Response.json({ success: true });
    };
    try {
        assert.equal((await callPerfectFlow("/api/v1/capabilities")).status, 200);
        assert.equal(calls[0].url.hostname, "metadata.google.internal");
        assert.equal(calls[0].url.searchParams.get("audience"), process.env.PERFECT_FLOW_API_CLOUD_RUN_AUDIENCE);
        assert.deepEqual(calls[0].headers, { "Metadata-Flavor": "Google" });
        assert.equal(calls[1].headers["X-Serverless-Authorization"], "Bearer " + token);
        assert.equal(calls[1].headers["X-API-Key"], "synthetic-key");
        assert.equal(calls[1].headers["X-Perfect-Flow-Demo"], "1");
    } finally {
        delete process.env.K_SERVICE;
        delete process.env.PERFECT_FLOW_API_CLOUD_RUN_AUDIENCE;
    }
});
