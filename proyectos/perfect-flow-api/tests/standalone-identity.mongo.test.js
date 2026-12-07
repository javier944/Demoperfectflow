/** Replica set local de laboratorio. No usa Atlas ni proveedores externos. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { defaultStandaloneIdentityServices, readStandaloneIdentityPolicy, saveStandaloneIdentityPolicy } from "../src/services/standaloneIdentityPolicy.service.js";
import { runStandaloneIdentityOperation, getStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { recordBillingEvent } from "../src/services/billingEvents.service.js";

const suppliedUri = process.env.PF_TEST_MONGO_URI;
let testDatabaseName = null;
const env = {
    IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64),
    AWS_PROFILE: "synthetic-mongo-test",
    AWS_REGION: "us-east-1",
    VERIFICAMEX_API_KEY: "synthetic-mongo-test-only",
    PLD_IDENTITY_ENABLED: "false"
};
const actor = { userId: "test-admin", username: "test-admin", role: "admin" };
const policyInput = (timeoutSeconds = 20) => {
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "aws", fallbackProvider: "verificamex", timeoutSeconds };
    return { expectedVersion: 0, changeId: randomUUID(), reason: "Configuracion sintetica de laboratorio", services };
};
const sampleBody = () => ({
    websiteUsernameId: "synthetic-user", consent: true,
    image: { mimeType: "image/png", base64: Buffer.from("89504e470d0a1a0a", "hex").toString("base64") }
});
const requestFor = clientId => ({ clientId, serviceId: "ine_ocr_front", idempotencyKey: randomUUID(), body: sampleBody() });

before(async () => {
    if (!suppliedUri) return;
    const local = new URL(suppliedUri);
    if (local.protocol !== "mongodb:" || !["localhost", "127.0.0.1", "[::1]"].includes(local.hostname) ||
        local.username || local.password || !/^\/pf_test_[a-zA-Z0-9_]+$/.test(local.pathname) ||
        [...local.searchParams.keys()].some(key => !["replicaSet", "directConnection"].includes(key))) {
        throw new Error("Usa exclusivamente un replica set local de laboratorio y una base pf_test_ nueva.");
    }
    // Ignorar siempre la base proporcionada. Generar una nueva para no tocar colecciones anteriores.
    testDatabaseName = "pf_test_identity_" + randomUUID().replace(/-/g, "");
    local.pathname = "/" + testDatabaseName;
    await mongoose.connect(local.toString(), { serverSelectionTimeoutMS: 5000 });
    for (const model of [StandaloneIdentityOperation, StandaloneIdentityServicePolicy, BillingEvent]) await model.init();
});

after(async () => {
    if (mongoose.connection.readyState === 1 && testDatabaseName && mongoose.connection.db.databaseName === testDatabaseName) {
        // Borrar solamente la base efimera creada por este proceso.
        await mongoose.connection.dropDatabase();
    }
    if (suppliedUri) await mongoose.disconnect();
});

test("Mongo local: cambios concurrentes de politica conservan version unica y auditoria", { skip: !suppliedUri }, async () => {
    const clientId = "policy-concurrency";
    const inputs = [policyInput(10), policyInput(35)];
    const race = await Promise.allSettled(inputs.map(input => saveStandaloneIdentityPolicy(clientId, input, actor, {}, env)));
    const successful = race.filter(row => row.status === "fulfilled");
    const rejected = race.filter(row => row.status === "rejected");
    assert.equal(successful.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "IDENTITY_SERVICE_VERSION_CONFLICT");
    const rows = await StandaloneIdentityServicePolicy.find({ clientId }).lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, 1);
    assert.equal(rows[0].actor.userId, actor.userId);
    const replay = await saveStandaloneIdentityPolicy(clientId, inputs.find(input => input.changeId === rows[0].changeId), actor, {}, env);
    assert.equal(replay.policy.version, 1);
    const other = await readStandaloneIdentityPolicy("other-merchant", env);
    assert.equal(other.policy.version, 0);
    assert.equal(other.policy.services.ine_ocr_front.enabled, false);
});

test("Mongo local: doce solicitudes simultaneas reservan una operacion y un evento facturable", { skip: !suppliedUri }, async () => {
    const clientId = "race-merchant";
    await saveStandaloneIdentityPolicy(clientId, policyInput(), actor, {}, env);
    const request = requestFor(clientId);
    let providerCalls = 0;
    const provider = async () => {
        providerCalls++;
        await new Promise(resolve => setTimeout(resolve, 100));
        return { side: "front", fields: { nombres: "SYNTHETIC" }, officialValidation: false };
    };
    const race = await Promise.all(Array.from({ length: 12 }, () => runStandaloneIdentityOperation(request, { env, execute: provider })));
    assert.equal(providerCalls, 1);
    assert.equal(new Set(race.map(row => row.operationId)).size, 1);
    assert.ok(race.every(row => ["pending", "completed"].includes(row.status)));
    const referenceId = race[0].operationId;
    const scope = { clientId, operationId: referenceId };
    const rows = await StandaloneIdentityOperation.find(scope).select("+encryptedResult").lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "completed");
    assert.equal(rows[0].providerSteps.length, 1);
    assert.equal(typeof rows[0].encryptedResult, "string");
    assert.doesNotMatch(rows[0].encryptedResult, /SYNTHETIC/);
    assert.ok(!JSON.stringify(rows[0]).includes(request.body.image.base64));
    const bill = await BillingEvent.find({ clientId, referenceId }).lean();
    assert.equal(bill.length, 1);
    assert.equal(bill[0].eventType, "identity_ocr_front");
    assert.equal(bill[0].billingKey, "standalone_identity_operation:" + referenceId);
    assert.equal(bill[0].quantity, 1);
    assert.equal(bill[0].providerExecution.steps[0].status, "accepted");
    const replay = await runStandaloneIdentityOperation(request, { env, execute: provider });
    assert.equal(replay.status, "completed");
    assert.equal(replay.operationId, referenceId);
    assert.equal(replay.result.fields.nombres, "SYNTHETIC");
    assert.equal(providerCalls, 1);
    await assert.rejects(runStandaloneIdentityOperation({ ...request, body: { ...request.body, websiteUsernameId: "other-user" } }, { env, execute: provider }), { code: "IDENTITY_SERVICE_IDEMPOTENCY_CONFLICT" });
    await assert.rejects(getStandaloneIdentityOperation("other-merchant", referenceId, { env }), { code: "IDENTITY_OPERATION_NOT_FOUND" });
});

test("Mongo local: fallo durante transaccion revierte resultado y factura sin reenviar al proveedor", { skip: !suppliedUri }, async () => {
    const clientId = "rollback-merchant";
    await saveStandaloneIdentityPolicy(clientId, policyInput(), actor, {}, env);
    const request = requestFor(clientId);
    let calls = 0;
    const execute = async () => { calls++; return { side: "front", fields: { nombres: "SYNTHETIC" } }; };
    await assert.rejects(runStandaloneIdentityOperation(request, {
        env, execute, bill: async (values, session) => {
            await recordBillingEvent(values, session);
            throw new Error("synthetic-billing-rollback");
        }
    }), /synthetic-billing-rollback/);
    const rows = await StandaloneIdentityOperation.find({ clientId }).select("+encryptedResult").lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "pending");
    assert.equal(rows[0].encryptedResult, null);
    assert.equal(rows[0].providerSteps[0].status, "uncertain");
    assert.equal(await BillingEvent.countDocuments({ clientId }), 0);
    const replay = await runStandaloneIdentityOperation(request, { env, execute });
    assert.equal(replay.status, "pending");
    assert.equal(replay.result, null);
    assert.equal(calls, 1);
    assert.equal(await BillingEvent.countDocuments({ clientId }), 0);
});

test("Mongo local: respaldo autorizado conserva intentos y factura solamente al proveedor efectivo", { skip: !suppliedUri }, async () => {
    const clientId = "fallback-merchant";
    await saveStandaloneIdentityPolicy(clientId, policyInput(), actor, {}, env);
    const request = requestFor(clientId);
    const calls = [];
    const result = await runStandaloneIdentityOperation(request, { env, execute: async ({ provider }) => {
        calls.push(provider);
        if (provider === "aws") throw Object.assign(new Error("not sent"), { requestNotSentConfirmed: true });
        return { side: "front", fields: { nombres: "SYNTHETIC" } };
    } });
    assert.deepEqual(calls, ["aws", "verificamex"]);
    assert.equal(result.fallbackUsed, true);
    assert.deepEqual(result.steps.map(step => step.status), ["not_sent", "accepted"]);
    const events = await BillingEvent.find({ clientId, referenceId: result.operationId }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].verificationSource, "verificamex");
    assert.deepEqual(events[0].providerExecution.steps.map(step => step.status), ["not_sent", "accepted"]);
});
