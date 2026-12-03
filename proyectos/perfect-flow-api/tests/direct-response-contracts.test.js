import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import app from "../src/app.js";
import RiskAlert from "../src/models/RiskAlert.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

const infrastructureKey = "synthetic-infrastructure-key-".repeat(3);
const merchantKey = "a".repeat(64);
const billingKey = "synthetic-commercial-key-".repeat(3);
const originalEnvironment = { ...process.env };
let memory, server, base;

before(async () => {
    // Solo claves sintéticas: además demuestra que el nombre de variable heredado sigue siendo válido.
    delete process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET;
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = infrastructureKey;
    process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET = billingKey;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port;
});
beforeEach(() => memory.clear());
after(async () => {
    await new Promise(resolve => server.close(resolve));
    memory.restore();
    process.env = originalEnvironment;
});

async function seedAlerts() {
    await BackofficeBridgeCredential.create({
        clientId: "tenant-a",
        secretHash: createHash("sha256").update(merchantKey).digest("hex"),
        active: true,
        version: 1,
    });
    for (const [clientId, day, state] of [
        ["tenant-a", "2026-11-10", "open"],
        ["tenant-b", "2026-11-11", "acknowledged"],
        ["tenant-a", "2026-11-01", "open"],
    ]) {
        await RiskAlert.create({
            clientId,
            websiteUsernameId: "same-player-id",
            operationType: "deposit",
            sessionId: clientId + ":" + day,
            fingerprint: clientId + ":" + day,
            evaluation: { action: "review", score: 40 },
            state,
            createdAt: new Date(day + "T12:00:00Z"),
        });
    }
}

async function risk(query = "", secret = infrastructureKey, tenant = undefined) {
    const headers = { "X-Backoffice-Secret": secret };
    if (tenant) headers["X-Backoffice-Client-Id"] = tenant;
    const response = await fetch(base + "/internal/backoffice/risk/alerts?startDate=2026-11-06&endDate=2026-11-12" + query, { headers });
    const body = await response.json();
    assert.equal(body.requestId, response.headers.get("X-Request-Id"));
    return { response, body };
}

test("infraestructura consulta alertas globales o filtra un comercio y conserva fechas/paginación", async () => {
    await seedAlerts();
    const all = await risk();
    assert.equal(all.response.status, 200);
    assert.equal(all.body.data.total, 2);
    assert.equal(all.body.data.page, 1);
    assert.equal(all.body.data.limit, 20);
    assert.deepEqual(new Set(all.body.data.rows.map(row => row.clientId)), new Set(["tenant-a", "tenant-b"]));
    const one = await risk("&clientId=tenant-b");
    assert.equal(one.response.status, 200);
    assert.equal(one.body.data.total, 1);
    assert.equal(one.body.data.rows[0].clientId, "tenant-b");
    assert.equal((await risk("&clientId=bad%20identifier")).response.status, 400);
});

test("una clave individual nunca consulta el agregado global ni otro comercio", async () => {
    await seedAlerts();
    const own = await risk("&clientId=tenant-a", merchantKey, "tenant-a");
    assert.equal(own.response.status, 200);
    assert.equal(own.body.data.total, 1);
    assert.equal(own.body.data.rows[0].clientId, "tenant-a");
    assert.equal((await risk("", merchantKey, "tenant-a")).response.status, 403);
    assert.equal((await risk("&clientId=tenant-b", merchantKey, "tenant-a")).response.status, 403);
    const denied = await risk("", "wrong-synthetic-key", "tenant-a");
    assert.equal(denied.response.status, 403);
    assert.equal(denied.body.code, "BACKOFFICE_ACCESS_DENIED");
});

test("el canal comercial responde JSON autenticado y no delega los errores de negocio a Express", async () => {
    const headers = { "X-Enterprise-Billing-Secret": billingKey, "Content-Type": "application/json" };
    const retired = await fetch(base + "/internal/commercial/billing-events/mark-billed", { method: "POST", headers, body: "{}" });
    const retiredBody = await retired.json();
    assert.equal(retired.status, 410);
    assert.equal(retiredBody.code, "COMMERCIAL_FLOW_SIMPLIFIED");
    assert.equal(retiredBody.requestId, retired.headers.get("X-Request-Id"));
    const reconciled = await fetch(base + "/internal/commercial/provider-attempts/reconcile", { method: "POST", headers, body: "{}" });
    assert.equal(reconciled.status, 200);
    assert.equal((await reconciled.json()).success, true);

    memory.failNext(ProviderBillingAttempt, "find", new Error("synthetic-private-failure"));
    const failure = await fetch(base + "/internal/commercial/provider-attempts/reconcile", { method: "POST", headers, body: "{}" });
    const body = await failure.json();
    assert.equal(failure.status, 500);
    assert.equal(body.success, false);
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.equal(body.requestId, failure.headers.get("X-Request-Id"));
    assert.ok(!JSON.stringify(body).includes("synthetic-private-failure"));
});

test("el parser devuelve JSON inválido con su referencia antes de ejecutar la operación", async () => {
    const response = await fetch(base + "/api/v1/deposits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.equal(body.code, "INVALID_JSON");
    assert.equal(body.requestId, response.headers.get("X-Request-Id"));
});
