import assert from "node:assert/strict";
import { test } from "node:test";

process.env.NODE_ENV = "test";
process.env.PERFECT_FLOW_API_URL = "http://perfect-flow.test";
process.env.PERFECT_FLOW_API_KEY = "test-only";
process.env.PERFECT_FLOW_CLIENT_ID = "1";
process.env.DEMO_WEBSITE_USERNAME_ID = "1001";
process.env.DEMO_CUSTOMER_NAME = "JAVIER BENITEZ";
process.env.DEMO_FISCAL_NOMBRES = "JAVIER";
process.env.DEMO_FISCAL_APELLIDO_PATERNO = "BENITEZ";
process.env.DEMO_FISCAL_FECHA_NACIMIENTO = "1987-08-27";
process.env.DEMO_PAYMENT_PROCESSOR = "testtesttest";
process.env.DEMO_BANK_ACCOUNT_HOLDER = "JAVIER BENITEZ";
process.env.DEMO_BANK_CLABE = "721180100045293748";
process.env.DEMO_BANK_RFC = "";

const { createWithdrawalSession, getWithdrawalSession, createAccountVerificationSession } = await import("../src/controllers/demoSession.controller.js");
const { getSandboxKycStatus } = await import("../src/controllers/demoFiscal.controller.js");
const { getDemoProcessorConfig } = await import("../src/controllers/demoConfig.controller.js");
const { simulateNormalizedDeposit, createDeposit, registerVerifiedDepositAccount, validateUnconfirmedDepositAccount } = await import("../src/controllers/demoDeposit.controller.js");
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
const request = (body = {}) => ({
    body,
    params: { sessionId: "s1" },
    get: () => undefined,
});
const response = (status, data) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            "Content-Type": "application/json",
            "X-Request-Id": "req-1",
        },
    });

test("retiro: consulta primero el KYC persistido y conserva la respuesta", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        return calls.length === 1
            ? response(200, { webSiteKycStatus: "verified" })
            : response(201, {
                  success: true,
                  code: "SESSION_CREATED",
                  sessionId: "s1",
              });
    };
    const res = mockResponse();
    await createWithdrawalSession(request({ websiteUsernameId: "fraud" }), res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.code, "SESSION_CREATED");
    assert.equal(res.headers["X-Request-Id"], "req-1");
    assert.deepEqual(JSON.parse(calls[1].options.body), {
        websiteUsernameId: "1001",
        customerName: "JAVIER BENITEZ",
        gameIp: "127.0.0.1",
    });
});

test("retiro: propaga error de KYC sin abrir sesión", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        return response(422, { code: "KYC_REVIEW", message: "Revisión" });
    };
    const res = mockResponse();
    await createWithdrawalSession(request(), res);
    assert.equal(calls, 1);
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.code, "KYC_REVIEW");
});

test("GET KYC desactiva caché y conserva estado público", async () => {
    globalThis.fetch = async () =>
        response(200, {
            success: true,
            webSiteKycStatus: "verified",
            alreadyVerified: true,
        });
    const res = mockResponse();
    await getSandboxKycStatus(request(), res);
    assert.equal(res.headers["Cache-Control"], "no-store");
    assert.equal(res.body.alreadyVerified, true);
});

test("la sesión bancaria propaga un rechazo sin interpretarlo", async () => {
    globalThis.fetch = async url => new URL(url).pathname.endsWith("/kyc-status")
        ? response(200, { success: true, websiteUsernameId: "1001", alreadyVerified: true, webSiteKycStatus: "verified" })
        : response(422, { code: "NAME_MISMATCH", nameMatch: false });
    const res = mockResponse();
    await createAccountVerificationSession(request(), res);
    assert.equal(res.statusCode, 422);
    assert.equal(res.body.nameMatch, false);
});

test("la sesión bancaria sin trackingCode abre flujo nuevo sin useRecentValidation implícito", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        if (new URL(url).pathname.endsWith("/kyc-status")) return response(200, { success: true, websiteUsernameId: "1001", alreadyVerified: true, webSiteKycStatus: "verified" });
        calls.push({ url: String(url), body: JSON.parse(options.body) });
        return response(201, { sessionId: "fresh-session", status: "pending", verificationUrl: "http://perfect-flow.test/account-verification/fresh-session" });
    };
    const res = mockResponse();
    await createAccountVerificationSession(request({}), res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(calls[0].body, {
        websiteUsernameId: "1001",
        customerName: "JAVIER BENITEZ",
    });
});

test("la sesión bancaria con trackingCode explícito abre exclusivamente esa operación", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body) });
        return response(201, { sessionId: "track-session", trackingCode: "trk-777", readOnly: true, status: "verified", verificationUrl: "http://perfect-flow.test/account-verification/track-session" });
    };
    const res = mockResponse();
    await createAccountVerificationSession(request({ trackingCode: "trk-777" }), res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(calls[0].body, {
        websiteUsernameId: "1001",
        customerName: "JAVIER BENITEZ",
        trackingCode: "trk-777",
    });
});

test("error de transporte produce respuesta controlada", async () => {
    globalThis.fetch = async () => {
        throw new TypeError("network down");
    };
    const res = mockResponse();
    await getWithdrawalSession(request(), res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, "UPSTREAM_UNAVAILABLE");
});

test("si el KYC de Perfect Flow tiene otro nombre, la sesión usa el verificado", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), options });
        return calls.length === 1
            ? response(200, {
                  webSiteKycStatus: "verified",
                  customerName: "JUAN PEREZ LOPEZ",
              })
            : response(201, { success: true, sessionId: "s2" });
    };
    const res = mockResponse();
    await createWithdrawalSession(request(), res);
    assert.equal(res.statusCode, 201);
    assert.deepEqual(JSON.parse(calls[1].options.body), {
        websiteUsernameId: "1001",
        customerName: "JUAN PEREZ LOPEZ",
        gameIp: "127.0.0.1",
    });
});

test("la respuesta aprobada del proveedor se conserva con CLABE, titular y RFC", async () => {
    const bank = {
        clabe: "002010000000000001",
        name: "JUAN PEREZ LOPEZ",
        rfc: "PELJ900515AB1",
    };
    globalThis.fetch = async () =>
        response(200, {
            status: "approved",
            canWithdraw: true,
            account: bank,
        });
    const res = mockResponse();
    await getWithdrawalSession(request(), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.account, bank);
});

// Cada simulación reproduce el mismo contrato que utilizaría el backend del
// comercio: primero registra el depósito, después elige la ruta bancaria.
for (const confirmedData of [true, false]) {
    test(`depósito ${confirmedData ? "con certeza" : "sin certeza"}: conserva el body y elige su ruta`, async () => {
        const calls = [];
        const destination = confirmedData
            ? "/api/v1/accounts/verified"
            : "/api/v1/accounts/validation";

        globalThis.fetch = async (url, options) => {
            calls.push({ url: String(url), body: JSON.parse(options.body) });
            return calls.length === 1
                ? response(201, { status: "recorded", confirmedData })
                : response(200, {
                      status: confirmedData ? "verified" : "pending",
                  });
        };

        const res = mockResponse();
        await simulateNormalizedDeposit(
            request({
                confirmedData,
                amount: 1000,
                email: "ana@example.test",
                transactionId: "test-ref",
                paymentProcessor: "merchant",
                clabe: "721180100045293748",
                beneficiaryName: "JAVIER BENITEZ",
            }),
            res,
        );

        assert.equal(calls.length, 2);
        assert.ok(calls[0].url.endsWith("/api/v1/deposits"));
        assert.ok(calls[1].url.endsWith(destination));
        assert.deepEqual(calls[0].body, calls[1].body);
        assert.equal(calls[0].body.confirmedData, confirmedData);
        assert.equal(calls[1].body.clabe, "721180100045293748");
        assert.equal(calls[0].body.websiteUsernameId, "1001");
        assert.equal(res.body.route, destination);
        assert.equal(res.body.deposit.status, "recorded");
    });
}

test("una simulación incompleta falla sin tocar la API", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        throw new Error("No debería llamarse");
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            confirmedData: "true",
            amount: 1000,
        }),
        res,
    );
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "DEMO_INVALID_INPUT");
    assert.equal(calls, 0);
});

test("depósito sin certeza: conserva datos declarados y no inventa respuesta de proveedor", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body) });
        return calls.length === 1
            ? response(201, { status: "recorded" })
            : response(202, {
                  status: "pending",
                  trackingCode: "uuid-simulado",
              });
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            confirmedData: false,
            amount: 250,
            transactionId: "test-ref",
            paymentProcessor: "merchant",
            clabe: "721180100045293748",
            beneficiaryName: "JAVIER BENITEZ",
        }),
        res,
    );
    assert.equal(res.statusCode, 202);
    assert.equal(calls.length, 2);
    assert.ok(calls[1].url.endsWith("/api/v1/accounts/validation"));
    assert.deepEqual(calls[0].body, calls[1].body);
    assert.equal(res.body.providerResponse, null);
    assert.equal(calls[1].body.transactionId, "test-ref");
    assert.equal(res.body.perfectFlowRequest.confirmedData, false);
    assert.equal(res.body.trackingCode, "uuid-simulado");
});

test("depósito rechazado: no llama a validation", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push(String(url));
        return response(409, {
            code: "DEPOSIT_DATA_CONFLICT",
            message: "Conflicto",
        });
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            confirmedData: false,
            amount: 250,
            transactionId: "test-ref",
            paymentProcessor: "merchant",
            clabe: "721180100045293748",
            beneficiaryName: "JAVIER BENITEZ",
        }),
        res,
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, "DEPOSIT_DATA_CONFLICT");
    assert.equal(calls.length, 1);
});

test("lee la CLABE efectiva del proceso y nunca la sustituye por una de ejemplo", async () => {
    process.env.DEMO_BANK_CLABE = "721180100045293748";
    const res = mockResponse();
    getDemoProcessorConfig(request(), res);
    assert.equal(res.body.clabeLast4, "3748");
    assert.equal(res.body.processorConfigured, true);
    assert.equal(JSON.stringify(res.body).includes("721180100045293748"), false);
});

test("CLABE no configurada: bloquea el flujo antes de registrar depósito", async () => {
    const clabe = process.env.DEMO_BANK_CLABE;
    process.env.DEMO_BANK_CLABE = "";
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        throw new Error("Nunca debe llamar");
    };
    try {
        const res = mockResponse();
        await simulateNormalizedDeposit(
            request({ amount: 100, confirmedData: true }),
            res,
        );
        assert.equal(res.statusCode, 422);
        assert.equal(res.body.code, "DEMO_PROCESSOR_NOT_CONFIGURED");
        assert.equal(calls, 0);
    } finally {
        process.env.DEMO_BANK_CLABE = clabe;
    }
});

test("si la validación responde un error, conserva la referencia y el depósito", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body) });
        return calls.length === 1
            ? response(201, { status: "recorded" })
            : response(502, {
                  code: "VALIDATION_RECONCILIATION_REQUIRED",
                  message: "Requiere conciliación",
              });
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            amount: 1,
            confirmedData: false,
            transactionId: "test-ref",
            paymentProcessor: "merchant",
            clabe: "721180100045293748",
            beneficiaryName: "JAVIER BENITEZ",
        }),
        res,
    );
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, "VALIDATION_RECONCILIATION_REQUIRED");
    assert.equal(res.body.deposit.status, "recorded");
    assert.equal(res.body.operationStage, "validation_reconciliation_required");
    assert.equal(res.body.providerResponse, null);
    assert.equal(res.body.perfectFlowRequest.transactionId, calls[0].body.transactionId);
    assert.deepEqual(calls[0].body, calls[1].body);
});

test("si se pierde la conexión tras registrar el depósito, devuelve referencia sin repetir POST", async () => {
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url: String(url), body: JSON.parse(options.body) });
        if (calls.length === 1) return response(201, { status: "recorded" });
        throw new TypeError("La respuesta externa se perdió");
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            amount: 1,
            confirmedData: false,
            transactionId: "test-ref",
            paymentProcessor: "merchant",
            clabe: "721180100045293748",
            beneficiaryName: "JAVIER BENITEZ",
        }),
        res,
    );
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.code, "VALIDATION_RECONCILIATION_REQUIRED");
    assert.equal(res.body.operationStage, "validation_uncertain");
    assert.equal(res.body.deposit.status, "recorded");
    assert.equal(res.body.providerResponse, null);
    assert.equal(res.body.perfectFlowRequest.transactionId, calls[0].body.transactionId);
    assert.equal(calls.length, 2);
});

test("validación pendiente no habilita retiros y conserva trackingCode", async () => {
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        return calls === 1
            ? response(201, { status: "recorded" })
            : response(202, {
                  status: "pending",
                  canWithdraw: false,
                  trackingCode: "uuid-pendiente",
              });
    };
    const res = mockResponse();
    await simulateNormalizedDeposit(
        request({
            amount: 10,
            confirmedData: false,
            transactionId: "test-ref",
            paymentProcessor: "merchant",
            clabe: "721180100045293748",
            beneficiaryName: "JAVIER BENITEZ",
        }),
        res,
    );
    assert.equal(res.statusCode, 202);
    assert.equal(res.body.trackingCode, "uuid-pendiente");
    assert.equal(res.body.canWithdraw, false);
    assert.equal(res.body.validation.status, "pending");
});

const directBody = { transactionId: "actual-receipt-fixture", paymentProcessor: "merchant", amount: 50, currency: "MXN", beneficiaryName: "UNIT PERSON", clabe: "002010000000000001", confirmedData: true };
for (const [handler, destination] of [[createDeposit, "/api/v1/deposits"],[registerVerifiedDepositAccount, "/api/v1/accounts/verified"],[validateUnconfirmedDepositAccount, "/api/v1/accounts/validation"]]) {
    test("integración directa normalizada conserva datos y referencia: " + destination, async () => {
        const calls = [];
        globalThis.fetch = async (url, options) => {
            calls.push({ path: url.pathname, body: JSON.parse(options.body) });
            return response(202, { success: true, status: "review", canWithdraw: false, trackingCode: "fixture-reference" });
        };
        const output = mockResponse();
        await handler(request(directBody), output);
        assert.equal(output.statusCode, 202);
        assert.equal(output.body.canWithdraw, false);
        assert.equal(output.body.trackingCode, "fixture-reference");
        assert.equal(calls.length, 1);
        assert.equal(calls[0].path, destination);
        assert.equal(calls[0].body.transactionId, directBody.transactionId);
        assert.equal(calls[0].body.confirmedData, directBody.confirmedData);
        assert.equal(calls[0].body.websiteUsernameId, "1001");
    });
}

test("integración directa conserva rechazo y no llama a otra validación", async () => {
    const calls = [];
    globalThis.fetch = async url => { calls.push(url.pathname); return response(409, { success: false, code: "DEPOSIT_DATA_CONFLICT" }); };
    const output = mockResponse();
    await createDeposit(request(directBody), output);
    assert.equal(output.statusCode, 409);
    assert.equal(output.body.code, "DEPOSIT_DATA_CONFLICT");
    assert.deepEqual(calls, ["/api/v1/deposits"]);
});
