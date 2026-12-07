/** Prueba STP con repositorio y HTTP controlados; jamás contacta al banco. */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import Attempt from "../src/models/ProviderBillingAttempt.js";
import Billing from "../src/models/BillingEvent.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import StpPennyTest from "../src/models/StpPennyTest.js";
import { createBillableClabeValidation } from "../src/services/bankBilling.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { consultarOrdenStp, enviarOrdenStp } from "../src/services/stp.service.js";
const clabe = "721180100045293748";
const context = {
    clientId: "test",
    websiteUsernameId: "user",
    source: "manual",
    operationReference: "session-test",
    expectedBeneficiaryName: "ANA MARIA GARCIA LOPEZ",
};
const previousFetch = globalThis.fetch,
    previousEnv = {};
let memory, directory, calls;
const config = {
    NODE_ENV: "development",
    VERIFICAMEX_API_KEY: "fixture-token-not-real",
    VERIFICAMEX_WEBHOOK_URL: "",
    STP_ENABLED: "true",
    STP_EMPRESA: "TEST",
    STP_CUENTA_ORDENANTE: "646180157020911121",
    STP_NOMBRE_ORDENANTE: "EMPRESA PRUEBA",
    STP_RFC_CURP_ORDENANTE: "AAA010101AAA",
    STP_INSTITUTIONS_JSON: '{"721":"90721","646":"90646"}',
    STP_LATITUDE: "19.43",
    STP_LONGITUDE: "-99.13",
};
before(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "pf-stp-tests-"));
    const pair = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
    });
    config.STP_PRIVATE_KEY_PATH = path.join(directory, "test.pem");
    await writeFile(config.STP_PRIVATE_KEY_PATH, pair.privateKey, {
        mode: 0o600,
    });
    for (const key of Object.keys(config)) {
        previousEnv[key] = process.env[key];
        process.env[key] = config[key];
    }
    memory = installMemoryDatabase([Attempt, Billing, BankSession, StpPennyTest]);
});
beforeEach(async () => {
    memory.clear();
    calls = 0;
    process.env.NODE_ENV = "development";
    process.env.STP_ENABLED = "true";
    process.env.VERIFICAMEX_API_KEY = config.VERIFICAMEX_API_KEY;
    process.env.VERIFICAMEX_WEBHOOK_URL = "";
    await BankSession.create({
        sessionId: "session-test",
        clientId: "test",
        websiteUsernameId: "user",
        customerName: "ANA MARIA GARCIA LOPEZ",
        bankAttempts: 0,
        expiresAt: new Date(Date.now() + 600000),
    });
});
after(async () => {
    memory.restore();
    globalThis.fetch = previousFetch;
    for (const key of Object.keys(config)) {
        if (previousEnv[key] === undefined) delete process.env[key];
        else process.env[key] = previousEnv[key];
    }
    await rm(directory, { recursive: true, force: true });
});
const realPolicy = ({ fallback = false } = {}) => {
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.verificamex.enabled = true;
    policy.providers.stp.enabled = fallback;
    policy.fallbackEnabled = fallback;
    return policy;
};
const response = (uuid = "vmx-fixture") => ({
    ok: true, status: 200,
    headers: { get: () => "application/json" },
    json: async () => ({ data: { uuid, status: "PENDING" } })
});
const withRealPolicy = (extra = {}) => ({ ...context, providerPolicy: realPolicy(), ...extra });
const assertNothingSent = async () => {
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 0);
    assert.equal(await Billing.countDocuments({}), 0);
    assert.equal(await StpPennyTest.countDocuments({}), 0);
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
};
const accept = uuid => async (url, options) => {
    calls++;
    assert.ok(String(url).includes("api.verificamex.com"));
    assert.equal(options.method, "POST");
    return response(uuid);
};

test("Verificamex: un envío y un intento pendiente de factura; repetir recupera seguimiento", async () => {
    globalThis.fetch = accept("vmx-idempotent-1");
    const first = await createBillableClabeValidation(clabe, withRealPolicy());
    const replay = await createBillableClabeValidation(clabe, withRealPolicy());
    assert.equal(first.data.uuid, "vmx-idempotent-1");
    assert.equal(first.data.uuid, replay.data.uuid);
    assert.equal(calls, 1);
    assert.equal(await Billing.countDocuments({}), 0);
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 1);
});

for (const mode of ["timeout", "connection_reset", "http500", "http422", "json-invalido", "respuesta-vacia"])
    test("Verificamex " + mode + ": conserva incertidumbre, no cobra, reenvía ni usa STP", async () => {
        globalThis.fetch = async (url) => {
            calls++;
            assert.ok(String(url).includes("api.verificamex.com"));
            if (mode === "timeout") throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
            if (mode === "connection_reset") throw new Error("reset", { cause: { code: "ECONNRESET" } });
            return {
                ok: !mode.startsWith("http"), status: mode === "http500" ? 500 : mode === "http422" ? 422 : 200,
                headers: { get: () => "application/json" },
                json: async () => {
                    if (mode === "json-invalido") throw new SyntaxError("json");
                    return {};
                },
            };
        };
        const input = withRealPolicy({providerPolicy: realPolicy({fallback: true})});
        await assert.rejects(createBillableClabeValidation(clabe, input));
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.status, "uncertain");
        assert.equal(attempt.providerAttempts.length, 1);
        assert.equal(attempt.providerAttempts[0].provider, "verificamex");
        assert.equal(await Billing.countDocuments({}), 0);
        await assert.rejects(createBillableClabeValidation(clabe, input), { code: "VALIDATION_RECONCILIATION_REQUIRED" });
        assert.equal(calls, 1);
        assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 1);
        assert.equal(await StpPennyTest.countDocuments({}), 0);
    });

test("Falta de credencial Verificamex no reserva ni envía", async () => {
    delete process.env.VERIFICAMEX_API_KEY;
    globalThis.fetch = async () => { calls++; throw new Error("No debe salir"); };
    await assert.rejects(createBillableClabeValidation(clabe, withRealPolicy()), { code: "VERIFICAMEX_NOT_CONFIGURED" });
    await assertNothingSent();
});

test("Cinco intentos agotados impiden un sexto envío al proveedor real; vence la ventana", async () => {
    for (let i = 0; i < 5; i++) {
        await Attempt.create({ clientId: "test", websiteUsernameId: "user", clabe: String(i).padStart(18, "0"),
            source: "manual", operationReference: "otra-sesion-" + i, bankProvider: "verificamex",
            id: "previo-" + i, status: i === 0 ? "uncertain" : "accepted", date: "2026-11-10", time: "12:00:00" });
    }
    globalThis.fetch = accept("vmx-after-window");
    await assert.rejects(createBillableClabeValidation(clabe, withRealPolicy()), { code: "BANK_ATTEMPT_LIMIT" });
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 5);
    await Attempt.updateOne({id: "previo-0"}, {$set: {createdAt: new Date(Date.now() - 31 * 60000)}});
    await createBillableClabeValidation(clabe, withRealPolicy());
    assert.equal(calls, 1);
});

test("Datos malformados no consumen intentos del proveedor real", async () => {
    globalThis.fetch = accept("never");
    await assert.rejects(createBillableClabeValidation("123", withRealPolicy()), { code: "INVALID_CLABE" });
    await assert.rejects(createBillableClabeValidation(clabe, withRealPolicy({expectedBeneficiaryName: ""})), { code: "BANK_HOLDER_REQUIRED" });
    await assertNothingSent();
});

for (const envMode of ["development", "test", "production"]) {
    for (const enabled of ["true", "false"]) {
        test(envMode + " STP_ENABLED=" + enabled + ": STP no reserva, activa respaldo ni ejecuta órdenes sandbox", async () => {
            process.env.NODE_ENV = envMode;
            process.env.STP_ENABLED = enabled;
            const policy = defaultBankProviderPolicy();
            policy.providers.verificamex.enabled = true;
            policy.fallbackEnabled = true;
            globalThis.fetch = async () => { calls++; throw new Error("No debe enviar"); };
            await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }), {
                code: "STP_PRODUCTION_UNSUPPORTED", reconciliationRequired: false,
            });
            await assert.rejects(enviarOrdenStp({ monto: "0.01", firma: "fixture" }), {
                code: "STP_PRODUCTION_UNSUPPORTED",
            });
            await assertNothingSent();
        });
    }
}

for (const envMode of ["development", "production"]) {
    for (const failure of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]) {
        test(envMode + " Verificamex " + failure + ": un rechazo de conexión no autoriza fallback STP", async () => {
            process.env.NODE_ENV = envMode;
            const endpoints = [];
            globalThis.fetch = async url => {
                calls++;
                endpoints.push(String(url));
                throw new Error("fixture sin conexión", { cause: { code: failure } });
            };
            const input = withRealPolicy({ providerPolicy: realPolicy({ fallback: true }) });
            await assert.rejects(createBillableClabeValidation(clabe, input), {
                code: "STP_PRODUCTION_UNSUPPORTED", reconciliationRequired: false,
            });
            assert.equal(calls, 1);
            assert.ok(endpoints.every(url => url.includes("verificamex.com")));
            assert.equal(await StpPennyTest.countDocuments({}), 0);
            assert.equal(await Billing.countDocuments({}), 0);
            const attempt = await Attempt.findOne({ clientId: "test" });
            assert.equal(attempt.providerAttempts.length, 1);
            assert.equal(attempt.providerAttempts[0].provider, "verificamex");
            assert.equal(attempt.providerAttempts[0].status, "not_sent");
            assert.equal(attempt.billingState, "not_billable");
            assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
        });
    }
}

for (const envMode of ["development", "production"]) {
    test(envMode + " conserva una orden histórica STP y consulta su conciliación sin reenviar", async () => {
        process.env.NODE_ENV = envMode;
        const trackingCode = "PFHistorical123";
        const record = await StpPennyTest.create({
            clientId: "test", websiteUsernameId: "user", clabe,
            idempotencyKey: "historic-stp-operation", claveRastreo: trackingCode,
            empresa: config.STP_EMPRESA, stpOrderId: "123", status: "registered",
            dateAttemptPenny: "2026-11-10", timeAttemptPenny: "12:00:00",
            amountCents: 1, activeAttempt: true,
            nextQueryAt: new Date("2026-11-10T18:05:00.000Z"),
            validationParameters: {timeoutSeconds: 15, intervalSeconds: 300}
        });
        await Attempt.create({
            id: "historic-stp-billing", clientId: "test", websiteUsernameId: "user", clabe,
            source: "manual", operationReference: "session-test", bankProvider: "stp",
            trackingCode, providerStatus: "PENDING", status: "accepted", billingState: "pending",
            orderAccepted: true, providerResponded: true, date: "2026-11-10", time: "12:00:00",
        });
        globalThis.fetch = async (url, options) => {
            calls++;
            assert.ok(String(url).includes("/consultasws/"));
            assert.equal(options.method, "POST");
            const body = JSON.parse(options.body);
            assert.equal(body.claveRastreo, trackingCode);
            assert.equal(body.fechaNatural, "20261110");
            return { ok: true, status: 200, json: async () => ({ estado: 0 }) };
        };
        const replay = await createBillableClabeValidation(clabe, context);
        assert.equal(replay.data.uuid, trackingCode);
        assert.equal(calls, 0);
        const state = await consultarOrdenStp(record);
        assert.equal(state.estado, 0);
        assert.equal(calls, 1);
        assert.equal(await StpPennyTest.countDocuments({}), 1);
        assert.equal(await Attempt.countDocuments({}), 1);
        assert.equal(await Billing.countDocuments({}), 0);
        assert.deepEqual((await StpPennyTest.findOne({ claveRastreo: trackingCode })).nextQueryAt, record.nextQueryAt);
        assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
    });
}

test("Verificamex mantiene intervalo configurado y respeta el mínimo webhook de 60s", async () => {
    process.env.VERIFICAMEX_WEBHOOK_URL = "https://webhook.example.test/verificamex";
    const policy = realPolicy();
    policy.providers.verificamex.intervalSeconds = 40;
    globalThis.fetch = accept("vmx-interval");
    const beforeMs = Date.now();
    await createBillableClabeValidation(clabe, withRealPolicy({providerPolicy: policy}));
    const attempt = await Attempt.findOne({ clientId: "test" });
    const deltaSeconds = (new Date(attempt.providerNextQueryAt).getTime() - beforeMs) / 1000;
    assert.ok(deltaSeconds >= 59 && deltaSeconds <= 65, `Se esperaba ~60s para Verificamex y se obtuvo ${deltaSeconds}s`);
});

for (const envMode of ["development", "production"]) {
    test(envMode + " sin respaldo: conexión de Verificamex no enviada no factura; se recupera en sesión nueva", async () => {
        process.env.NODE_ENV = envMode;
        const urls = [];
        globalThis.fetch = async url => {
            calls++;
            urls.push(String(url));
            throw new Error("conexion rechazada", { cause: { code: "ECONNREFUSED" } });
        };
        await assert.rejects(createBillableClabeValidation(clabe, withRealPolicy()), { code: "VERIFICAMEX_CONNECTION_NOT_SENT" });
        assert.equal(calls, 1);
        assert.ok(urls.every(u => u.includes("verificamex.com")));
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.providerAttempts.length, 1);
        assert.equal(attempt.providerAttempts[0].provider, "verificamex");
        assert.equal(attempt.providerAttempts[0].status, "not_sent");
        assert.equal(attempt.billingState, "not_billable");
        assert.equal(await Billing.countDocuments({}), 0);
        // Se inicia otra sesión real, no se recobra ni se reenvía el intento original.
        await BankSession.create({
            sessionId: "session-recovery", clientId: "test", websiteUsernameId: "user",
            customerName: context.expectedBeneficiaryName, bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
        });
        globalThis.fetch = accept("vmx-recovered");
        const recovered = await createBillableClabeValidation(clabe, withRealPolicy({ operationReference: "session-recovery" }));
        assert.equal(calls, 2);
        assert.equal(recovered.data.provider, "verificamex");
        assert.equal(await Billing.countDocuments({}), 0);
        assert.equal(await StpPennyTest.countDocuments({}), 0);
    });
}

test("Aislamiento clientes 1/2: STP bloqueado en uno no impide Verificamex real en otro; rastreos separados", async () => {
    for (const clientId of ["1", "2"]) {
        await BankSession.create({
            sessionId: "session-c" + clientId, clientId, websiteUsernameId: "shared-user",
            customerName: context.expectedBeneficiaryName, bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
        });
    }
    globalThis.fetch = async (url, options) => {
        calls++;
        assert.ok(String(url).includes("api.verificamex.com"));
        assert.equal(options.method, "POST");
        return response("vmx-client-" + calls);
    };
    const c1 = { ...context, clientId: "1", websiteUsernameId: "shared-user", operationReference: "session-c1" };
    const c2 = { ...context, clientId: "2", websiteUsernameId: "shared-user", operationReference: "session-c2" };
    await assert.rejects(createBillableClabeValidation(clabe, {...c1, providerPolicy: defaultBankProviderPolicy()}), {
        code: "STP_PRODUCTION_UNSUPPORTED"
    });
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({ clientId: "1" }), 0);
    const res2 = await createBillableClabeValidation(clabe, {...c2, providerPolicy: realPolicy()});
    const res1 = await createBillableClabeValidation(clabe, {...c1, providerPolicy: realPolicy()});
    assert.equal(calls, 2);
    assert.equal(res1.data.provider, "verificamex");
    assert.equal(res2.data.provider, "verificamex");
    assert.notEqual(res1.data.uuid, res2.data.uuid);
    assert.equal(await Attempt.countDocuments({ clientId: "1" }), 1);
    assert.equal(await Attempt.countDocuments({ clientId: "2" }), 1);
    assert.equal(await Billing.countDocuments({}), 0);
});
