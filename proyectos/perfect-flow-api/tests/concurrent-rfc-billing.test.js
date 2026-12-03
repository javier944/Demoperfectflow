import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import mongoose from "mongoose";
import { seedMerchant } from "./helpers/authFixtures.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { datosDeCarga, identidades } from "./helpers/identidadesCarga.js";
import Billing from "../src/models/BillingEvent.js";
import Profile from "../src/models/WithdrawalProfile.js";

/** Inicia Express con almacenamiento aislado, el limitador habitual y dos comercios de prueba. */
async function iniciarApi(t, escenario) {
    const { default: app } = await import("../src/app.js?carga=" + escenario);
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    });
    for (const id of ["norte", "sur"]) await seedMerchant(id, "fixture-rfc-" + id);
    const url = "http://127.0.0.1:" + server.address().port + "/api/v1/rfc/calculate";
    return async (clientId, body, key) => {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Client-Id": clientId,
                "X-API-Key": "fixture-rfc-" + clientId, "Idempotency-Key": key },
            body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
    };
}

test("RFC: 100 solicitudes simultáneas en dos comercios. Verifica cada resultado y su cargo", async t => {
    const enviar = await iniciarApi(t, "distintos");
    const jobs = [];
    for (let index = 0; index < 100; index++) {
        const position = index % 50;
        jobs.push(enviar(index < 50 ? "norte" : "sur", datosDeCarga(position), "calculo-" + (1000 + position)));
    }
    const replies = await Promise.all(jobs);
    for (const [index, reply] of replies.entries()) {
        const esperado = identidades[(index % 50) % identidades.length].esperado;
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        assert.equal(reply.body.data.rfc, esperado);
        assert.equal(reply.body.billing.billable, true);
        assert.equal(reply.body.satVerified, false);
    }
    for (const clientId of ["norte", "sur"]) {
        const rows = await Billing.find({ clientId, eventType: "rfc_calculation" });
        assert.equal(rows.length, 50);
        assert.equal(new Set(rows.map(row => row.referenceId)).size, 50);
        assert.ok(rows.every(row => row.quantity === 1 && row.status === "billable"));
    }
    const retry = await enviar("sur", datosDeCarga(0), "calculo-1000");
    assert.equal(retry.status, 200);
    assert.equal(retry.body.billing.billable, false);
    const conflicto = await enviar("sur", Object.assign(datosDeCarga(0), { nombres: "ALICIA" }), "calculo-1000");
    assert.equal(conflicto.status, 409);
    assert.equal(conflicto.body.code, "RFC_IDEMPOTENCY_CONFLICT");
    const invalido = await enviar("sur", Object.assign(datosDeCarga(0), { fechaNacimiento: "1999-02-29" }), "fecha-invalida");
    assert.equal(invalido.status, 400);
    assert.equal(invalido.body.code, "RFC_INVALID_DATA");
    assert.equal(await Billing.countDocuments({}), 100);
});

test("RFC: 100 reintentos simultáneos de una operación producen una sola unidad de billing", async t => {
    const enviar = await iniciarApi(t, "misma-operacion");
    const body = datosDeCarga(2);
    await Profile.create({ clientId: "sur", websiteUsernameId: body.websiteUsernameId, customerName: body.customerName });
    const jobs = [];
    for (let index = 0; index < 100; index++) jobs.push(enviar("sur", body, "misma-operacion"));
    const replies = await Promise.all(jobs);
    assert.equal(replies.filter(item => item.body.billing?.billable === true).length, 1);
    for (const item of replies) {
        assert.equal(item.status, 200, JSON.stringify(item.body));
        assert.equal(item.body.data.rfc, identidades[2].esperado);
    }
    const rows = await Billing.find({ clientId: "sur", eventType: "rfc_calculation" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].quantity, 1);
});
