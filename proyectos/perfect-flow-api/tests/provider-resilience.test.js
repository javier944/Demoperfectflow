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
const respond = (body) => {
    calls++;
    return Promise.resolve({ ok: true, status: 200, json: async () => body });
};
test("Aceptación: un envío y un intento pendiente de factura; repetir recupera rastreo", async () => {
    globalThis.fetch = () => respond({ resultado: { id: 123 } });
    const first = await createBillableClabeValidation(clabe, context);
    const replay = await createBillableClabeValidation(clabe, context);
    assert.equal(first.data.uuid, replay.data.uuid);
    assert.equal(calls, 1);
    assert.equal(
        await Billing.countDocuments({
            eventType: "manual_bank_account_verification",
        }),
        0,
    );
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 1);
});
for (const mode of ["timeout", "json-invalido", "respuesta-vacia"])
    test(mode + ": conserva incertidumbre, no cobra ni reenvía", async () => {
        globalThis.fetch = async () => {
            calls++;
            if (mode === "timeout") throw new Error("timeout");
            return {
                ok: true,
                status: 200,
                json: async () => {
                    if (mode === "json-invalido") throw new SyntaxError("json");
                    return {};
                },
            };
        };
        await assert.rejects(createBillableClabeValidation(clabe, context));
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.status, "uncertain");
        assert.equal(await Billing.countDocuments({}), 0);
        await assert.rejects(createBillableClabeValidation(clabe, context), {
            code: "VALIDATION_RECONCILIATION_REQUIRED",
        });
        assert.equal(calls, 1);
        assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 1);
    });
test("Rechazo explícito no factura una orden no aceptada", async () => {
    globalThis.fetch = () =>
        respond({
            resultado: { id: 0, descripcionError: "rechazo de prueba" },
        });
    await assert.rejects(createBillableClabeValidation(clabe, context));
    assert.equal(await Billing.countDocuments({}), 0);
    await assert.rejects(createBillableClabeValidation(clabe, context));
    assert.equal(calls, 1);
});
test("Falta de configuración no reserva ni envía", async () => {
    process.env.STP_ENABLED = "false";
    globalThis.fetch = () => {
        calls++;
        throw new Error("No debe salir");
    };
    await assert.rejects(createBillableClabeValidation(clabe, context), {
        code: "STP_DISABLED",
    });
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 0);
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
});
test("Cinco intentos agotados impiden un sexto envío", async () => {
    for (let i = 0; i < 5; i++) {
        await Attempt.create({ clientId: "test", websiteUsernameId: "user", clabe: String(i).padStart(18, "0"),
            source: "manual", operationReference: "otra-sesion-" + i, bankProvider: "stp",
            id: "previo-" + i, status: i === 0 ? "uncertain" : "accepted", date: "2026-11-10", time: "12:00:00" });
    }
    globalThis.fetch = () => respond({ resultado: { id: 321 } });
    await assert.rejects(createBillableClabeValidation(clabe, context), { code: "BANK_ATTEMPT_LIMIT" });
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 5);
    await Attempt.updateOne({id: "previo-0"}, {$set: {createdAt: new Date(Date.now() - 31 * 60000)}});
    await createBillableClabeValidation(clabe, context);
    assert.equal(calls, 1);
});
test("Datos malformados no consumen intentos", async () => {
    const bad = Object.assign({}, context, {
        expectedBeneficiaryName: "NOMBRE|INVALIDO",
    });
    globalThis.fetch = () => respond({ resultado: { id: 123 } });
    await assert.rejects(createBillableClabeValidation(clabe, bad));
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 0);
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
});

test("Producción: nueva orden STP se rechaza antes de reservar y no utiliza respaldo por configuración", async () => {
    process.env.NODE_ENV = "production";
    globalThis.fetch = () => {
        calls++;
        throw new Error("No debe salir una solicitud");
    };
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }), {
        code: "STP_PRODUCTION_UNSUPPORTED", reconciliationRequired: false,
    });
    assert.equal(calls, 0);
    assert.equal(await Attempt.countDocuments({}), 0);
    assert.equal(await Billing.countDocuments({}), 0);
    assert.equal(await StpPennyTest.countDocuments({}), 0);
    assert.equal((await BankSession.findOne({ sessionId: "session-test" })).bankAttempts, 0);
    // El envío de bajo nivel tampoco puede ejecutar una orden nueva por otro camino.
    await assert.rejects(enviarOrdenStp({ monto: "0.01", firma: "fixture" }), {
        code: "STP_PRODUCTION_UNSUPPORTED",
    });
    assert.equal(calls, 0);
});

test("Producción: Verificamex puede operar, pero el respaldo STP histórico no reserva un envío", async () => {
    process.env.NODE_ENV = "production";
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const endpoints = [];
    globalThis.fetch = async (url) => {
        calls++;
        endpoints.push(String(url));
        // Fallo controlado previo a una conexión; habilitaría el respaldo en desarrollo.
        throw new Error("fixture sin conexión", { cause: { code: "ECONNREFUSED" } });
    };
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }), {
        code: "STP_PRODUCTION_UNSUPPORTED", reconciliationRequired: false,
    });
    assert.equal(calls, 1);
    assert.ok(endpoints.every(url => url.includes("verificamex.com")));
    assert.equal(await StpPennyTest.countDocuments({}), 0);
    assert.equal(await Billing.countDocuments({}), 0);
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 1);
    assert.equal(attempt.providerAttempts[0].provider, "verificamex");
    assert.equal(attempt.billingState, "not_billable");
});

test("Conciliación de una orden histórica STP sobrevive al entorno productivo sin reenviar", async () => {
    globalThis.fetch = () => respond({ resultado: { id: 123 } });
    const accepted = await createBillableClabeValidation(clabe, context);
    assert.equal(calls, 1);
    const record = await StpPennyTest.findOne({ clientId: "test" });
    assert.ok(record);
    process.env.NODE_ENV = "production";
    const replay = await createBillableClabeValidation(clabe, context);
    assert.equal(replay.data.uuid, accepted.data.uuid);
    assert.equal(calls, 1);
    globalThis.fetch = async (url) => {
        calls++;
        assert.ok(String(url).includes("/consultasws/"));
        return { ok: true, status: 200, json: async () => ({ estado: 0 }) };
    };
    const state = await consultarOrdenStp(record);
    assert.equal(state.estado, 0);
    assert.equal(calls, 2);
});

test("Matriz principal/respaldo: STP ECONNREFUSED activa respaldo Verificamex una sola vez y persiste ambos intentos", async () => {
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        if (String(url).includes("stpmex.com")) {
            throw new Error("conexion rechazada", { cause: { code: "ECONNREFUSED" } });
        }
        return {
            ok: true, status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            json: async () => ({ data: { uuid: "vmx-fallback-1", status: "PENDING" } }),
        };
    };
    const created = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    assert.equal(calls, 2);
    assert.equal(created.data.provider, "verificamex");
    assert.equal(created.data.fallbackUsed, true);
    assert.equal(created.data.uuid, "vmx-fallback-1");
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.bankProvider, "verificamex");
    assert.equal(attempt.fallbackUsed, true);
    assert.equal(attempt.providerAttempts.length, 2);
    assert.equal(attempt.providerAttempts[0].provider, "stp");
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.providerAttempts[1].provider, "verificamex");
    assert.equal(attempt.providerAttempts[1].status, "accepted");
    assert.equal(await Billing.countDocuments({}), 0);
    const replay = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    assert.equal(replay.data.uuid, "vmx-fallback-1");
    assert.equal(calls, 2);
});

test("Matriz principal/respaldo: Verificamex ECONNREFUSED activa respaldo STP en desarrollo", async () => {
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    globalThis.fetch = async (url) => {
        calls++;
        if (String(url).includes("verificamex.com")) {
            throw new Error("dns no resuelto", { cause: { code: "ENOTFOUND" } });
        }
        return { ok: true, status: 200, json: async () => ({ resultado: { id: 777 } }) };
    };
    const created = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    assert.equal(calls, 2);
    assert.equal(created.data.provider, "stp");
    assert.equal(created.data.fallbackUsed, true);
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 2);
    assert.equal(attempt.providerAttempts[0].provider, "verificamex");
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.providerAttempts[1].provider, "stp");
    assert.equal(attempt.providerAttempts[1].status, "accepted");
});

for (const failureMode of ["timeout", "econnreset", "http500", "business_reject"]) {
    test("Matriz sin respaldo inseguro: STP " + failureMode + " nunca dispara Verificamex", async () => {
        const policy = defaultBankProviderPolicy();
        policy.providers.verificamex.enabled = true;
        policy.fallbackEnabled = true;
        const urls = [];
        globalThis.fetch = async (url) => {
            calls++;
            urls.push(String(url));
            if (failureMode === "timeout") {
                const err = new Error("timeout");
                err.name = "TimeoutError";
                throw err;
            }
            if (failureMode === "econnreset") {
                throw new Error("reset", { cause: { code: "ECONNRESET" } });
            }
            if (failureMode === "http500") {
                return { ok: false, status: 500, json: async () => ({}) };
            }
            return { ok: true, status: 200, json: async () => ({ resultado: { id: 0, descripcionError: "rechazo de negocio" } }) };
        };
        await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
        assert.equal(calls, 1);
        assert.ok(urls.every(u => u.includes("stpmex.com")));
        assert.equal(await Billing.countDocuments({}), 0);
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.status, failureMode === "business_reject" ? "failed" : "uncertain");
        assert.equal(attempt.providerAttempts.length, 1);
    });
}

for (const failureMode of ["timeout", "http500", "invalid_json"]) {
    test("Matriz sin respaldo inseguro: Verificamex " + failureMode + " nunca dispara STP", async () => {
        const policy = defaultBankProviderPolicy();
        policy.primaryProvider = "verificamex";
        policy.providers.verificamex.enabled = true;
        policy.fallbackEnabled = true;
        const urls = [];
        globalThis.fetch = async (url) => {
            calls++;
            urls.push(String(url));
            if (failureMode === "timeout") {
                const err = new Error("timeout");
                err.name = "TimeoutError";
                throw err;
            }
            if (failureMode === "http500") {
                return { ok: false, status: 500, headers: { get: () => "application/json" }, json: async () => ({}) };
            }
            return { ok: true, status: 200, headers: { get: () => "text/plain" }, json: async () => ({}) };
        };
        await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
        assert.equal(calls, 1);
        assert.ok(urls.every(u => u.includes("verificamex.com")));
        assert.equal(await Billing.countDocuments({}), 0);
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.status, "uncertain");
    });
}

test("STP conserva su intervalSeconds configurado aunque exista VERIFICAMEX_WEBHOOK_URL", async () => {
    const previousWebhook = process.env.VERIFICAMEX_WEBHOOK_URL;
    process.env.VERIFICAMEX_WEBHOOK_URL = "https://webhook.example.test/verificamex";
    try {
        const policy = defaultBankProviderPolicy();
        policy.providers.stp.intervalSeconds = 40;
        globalThis.fetch = () => respond({ resultado: { id: 456 } });
        const beforeMs = Date.now();
        await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
        const attempt = await Attempt.findOne({ clientId: "test" });
        const deltaSeconds = (new Date(attempt.providerNextQueryAt).getTime() - beforeMs) / 1000;
        assert.ok(deltaSeconds >= 39 && deltaSeconds <= 45, `Se esperaba ~40s para STP y se obtuvo ${deltaSeconds}s`);
    } finally {
        if (previousWebhook === undefined) delete process.env.VERIFICAMEX_WEBHOOK_URL;
        else process.env.VERIFICAMEX_WEBHOOK_URL = previousWebhook;
    }
});

test("Matriz principal/respaldo: STP ENOTFOUND en desarrollo activa respaldo Verificamex una sola vez sin doble cobro", async () => {
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        if (String(url).includes("stpmex.com")) {
            throw new Error("dns no encontrado", { cause: { code: "ENOTFOUND" } });
        }
        return {
            ok: true, status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            json: async () => ({ data: { uuid: "vmx-enotfound-1", status: "PENDING" } }),
        };
    };
    const created = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    assert.equal(calls, 2);
    assert.ok(urls[0].includes("stpmex.com"));
    assert.ok(urls[1].includes("verificamex.com"));
    assert.equal(created.data.provider, "verificamex");
    assert.equal(created.data.fallbackUsed, true);
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 2);
    assert.equal(attempt.providerAttempts[0].provider, "stp");
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.providerAttempts[1].provider, "verificamex");
    assert.equal(attempt.providerAttempts[1].status, "accepted");
    assert.equal(await Billing.countDocuments({}), 0);
});

test("Matriz principal/respaldo: Verificamex EAI_AGAIN en producción no ejecuta respaldo STP de pruebas", async () => {
    process.env.NODE_ENV = "production";
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        throw new Error("dns temporal no disponible", { cause: { code: "EAI_AGAIN" } });
    };
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }), {
        code: "STP_PRODUCTION_UNSUPPORTED", reconciliationRequired: false,
    });
    assert.equal(calls, 1);
    assert.ok(urls.every(u => u.includes("verificamex.com")));
    assert.equal(await StpPennyTest.countDocuments({}), 0);
    assert.equal(await Billing.countDocuments({}), 0);
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 1);
    assert.equal(attempt.providerAttempts[0].provider, "verificamex");
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.billingState, "not_billable");
});

test("Matriz sin respaldo (fallback=false): STP ECONNREFUSED no dispara Verificamex y no factura", async () => {
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = false;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        throw new Error("conexion rechazada", { cause: { code: "ECONNREFUSED" } });
    };
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
    assert.equal(calls, 1);
    assert.ok(urls.every(u => u.includes("stpmex.com")));
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 1);
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.billingState, "not_billable");
    assert.equal(await Billing.countDocuments({}), 0);
});

for (const envMode of ["development", "production"]) {
    test("Matriz sin respaldo (fallback=false): Verificamex ECONNREFUSED en " + envMode + " no dispara STP ni factura", async () => {
        process.env.NODE_ENV = envMode;
        const policy = defaultBankProviderPolicy();
        policy.primaryProvider = "verificamex";
        policy.providers.stp.enabled = false;
        policy.providers.verificamex.enabled = true;
        policy.fallbackEnabled = false;
        const urls = [];
        globalThis.fetch = async (url) => {
            calls++;
            urls.push(String(url));
            throw new Error("conexion rechazada", { cause: { code: "ECONNREFUSED" } });
        };
        await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
        assert.equal(calls, 1);
        assert.ok(urls.every(u => u.includes("verificamex.com")));
        const attempt = await Attempt.findOne({ clientId: "test" });
        assert.equal(attempt.providerAttempts.length, 1);
        assert.equal(attempt.providerAttempts[0].provider, "verificamex");
        assert.equal(attempt.providerAttempts[0].status, "not_sent");
        assert.equal(attempt.billingState, "not_billable");
        assert.equal(await Billing.countDocuments({}), 0);
    });
}

test("Matriz ambos proveedores indisponibles: STP y Verificamex fallan con not_sent sin bucle infinito y reintento posterior recupera", async () => {
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        if (String(url).includes("stpmex.com")) {
            throw new Error("stp dns caido", { cause: { code: "ENOTFOUND" } });
        }
        throw new Error("verificamex rechazado", { cause: { code: "ECONNREFUSED" } });
    };
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
    assert.equal(calls, 2);
    assert.ok(urls[0].includes("stpmex.com"));
    assert.ok(urls[1].includes("verificamex.com"));
    const failed = await Attempt.findOne({ clientId: "test" });
    assert.equal(failed.providerAttempts.length, 2);
    assert.equal(failed.providerAttempts[0].status, "not_sent");
    assert.equal(failed.providerAttempts[1].status, "not_sent");
    assert.equal(failed.billingState, "not_billable");
    assert.equal(await Billing.countDocuments({}), 0);

    // Recuperación posterior cuando STP vuelve a estar disponible en una nueva sesión manual
    await BankSession.create({
        sessionId: "session-recovery", clientId: "test", websiteUsernameId: "user",
        customerName: "ANA MARIA GARCIA LOPEZ", bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
    });
    globalThis.fetch = () => respond({ resultado: { id: 901 } });
    const recovered = await createBillableClabeValidation(clabe, {
        ...context,
        operationReference: "session-recovery",
        providerPolicy: policy,
    });
    assert.equal(calls, 3);
    assert.equal(recovered.data.provider, "stp");
    assert.equal(await Billing.countDocuments({}), 0);
});

test("Matriz ambos proveedores indisponibles (inverso): Verificamex ENOTFOUND y STP ECONNREFUSED en desarrollo sin bucle ni cobro", async () => {
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        if (String(url).includes("verificamex.com")) {
            throw new Error("verificamex dns caido", { cause: { code: "ENOTFOUND" } });
        }
        throw new Error("stp rechazado", { cause: { code: "ECONNREFUSED" } });
    };
    await assert.rejects(createBillableClabeValidation(clabe, { ...context, providerPolicy: policy }));
    assert.equal(calls, 2);
    assert.ok(urls[0].includes("verificamex.com"));
    assert.ok(urls[1].includes("stpmex.com"));
    const attempt = await Attempt.findOne({ clientId: "test" });
    assert.equal(attempt.providerAttempts.length, 2);
    assert.equal(attempt.providerAttempts[0].provider, "verificamex");
    assert.equal(attempt.providerAttempts[0].status, "not_sent");
    assert.equal(attempt.providerAttempts[1].provider, "stp");
    assert.equal(attempt.providerAttempts[1].status, "not_sent");
    assert.equal(attempt.billingState, "not_billable");
    assert.equal(await Billing.countDocuments({}), 0);
});

test("Producción con Verificamex principal (sin STP): éxito, replay idempotente y rechazo de negocio sin tocar STP", async () => {
    process.env.NODE_ENV = "production";
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.stp.enabled = false;
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = false;
    const urls = [];
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        return {
            ok: true, status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            json: async () => ({ data: { uuid: "vmx-prod-ok-1", status: "PENDING" } }),
        };
    };
    const first = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    const replay = await createBillableClabeValidation(clabe, { ...context, providerPolicy: policy });
    assert.equal(first.data.uuid, "vmx-prod-ok-1");
    assert.equal(replay.data.uuid, "vmx-prod-ok-1");
    assert.equal(calls, 1);
    assert.ok(urls.every(u => u.includes("verificamex.com")));
    assert.equal(await StpPennyTest.countDocuments({}), 0);

    // Rechazo explícito de negocio en Verificamex (HTTP 422) en nueva sesión manual
    await BankSession.create({
        sessionId: "session-prod-reject", clientId: "test", websiteUsernameId: "user",
        customerName: "ANA MARIA GARCIA LOPEZ", bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
    });
    globalThis.fetch = async (url) => {
        calls++;
        urls.push(String(url));
        return {
            ok: false, status: 422,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            json: async () => ({ message: "CLABE inválida para validación" }),
        };
    };
    await assert.rejects(createBillableClabeValidation("646180157020911121", {
        ...context,
        operationReference: "session-prod-reject",
        providerPolicy: policy,
    }));
    assert.equal(calls, 2);
    assert.ok(urls.every(u => u.includes("verificamex.com")));
    assert.equal(await Billing.countDocuments({}), 0);
});

test("Aislamiento de clientes 1 y 2: misma CLABE y usuario con políticas distintas nunca se mezclan ni duplican cargos", async () => {
    const policy1 = defaultBankProviderPolicy();
    const policy2 = defaultBankProviderPolicy();
    policy2.primaryProvider = "verificamex";
    policy2.providers.stp.enabled = false;
    policy2.providers.verificamex.enabled = true;
    policy2.fallbackEnabled = false;
    await BankSession.create({
        sessionId: "session-c1", clientId: "1", websiteUsernameId: "shared-user",
        customerName: "ANA MARIA GARCIA LOPEZ", bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
    });
    await BankSession.create({
        sessionId: "session-c2", clientId: "2", websiteUsernameId: "shared-user",
        customerName: "ANA MARIA GARCIA LOPEZ", bankAttempts: 0, expiresAt: new Date(Date.now() + 600000),
    });
    globalThis.fetch = async (url) => {
        calls++;
        if (String(url).includes("stpmex.com")) {
            return { ok: true, status: 200, json: async () => ({ resultado: { id: 101 } }) };
        }
        return {
            ok: true, status: 200,
            headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null },
            json: async () => ({ data: { uuid: "vmx-client-2", status: "PENDING" } }),
        };
    };
    const res1 = await createBillableClabeValidation(clabe, {
        ...context, clientId: "1", websiteUsernameId: "shared-user", operationReference: "session-c1", providerPolicy: policy1,
    });
    const res2 = await createBillableClabeValidation(clabe, {
        ...context, clientId: "2", websiteUsernameId: "shared-user", operationReference: "session-c2", providerPolicy: policy2,
    });
    assert.equal(calls, 2);
    assert.equal(res1.data.provider, "stp");
    assert.equal(res2.data.provider, "verificamex");
    assert.notEqual(res1.data.uuid, res2.data.uuid);
    assert.equal(await Attempt.countDocuments({ clientId: "1" }), 1);
    assert.equal(await Attempt.countDocuments({ clientId: "2" }), 1);
    assert.equal(await Billing.countDocuments({}), 0);
});
