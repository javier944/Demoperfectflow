/** Usa HTTP real, 100 perfiles aislados y los límites normales. No contacta bancos. */
import { datosDeCarga, identidades } from "./helpers/identidadesCarga.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import mongoose from "mongoose";
import api from "../src/app.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";

test("100 sesiones simultáneas por tipo con KYC de prueba", async t => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = api.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    });
    const base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    const headers = {"content-type": "application/json", "X-Client-Id": "load", "X-API-Key": "load-test-only"};
    await seedMerchant("load", headers["X-API-Key"]);
    const customers = [];
    for (let index = 0; index < 100; index++) {
        const datos = datosDeCarga(index);
        const customer = { websiteUsernameId: datos.websiteUsernameId, customerName: datos.customerName };
        customers.push(customer);
        const fiscal = identidades[index % identidades.length];
        await WithdrawalProfile.create({
            clientId: "load", websiteUsernameId: customer.websiteUsernameId, customerName: customer.customerName,
            webSiteKycStatus: "verified", kycProvider: "verified-provider-fixture", kycReferenceId: "carga-kyc-" + index,
            fiscalIdentity: { nombres: fiscal.nombres, apellidoPaterno: fiscal.apellidoPaterno,
                apellidoMaterno: fiscal.apellidoMaterno, fechaNacimiento: fiscal.fechaNacimiento, rfc: fiscal.esperado },
        });
    }
    const endpoints = process.env.PF_LOAD_BANK_FIRST === "true"
        ? ["accounts/verification-session", "withdrawals/session"]
        : ["withdrawals/session", "accounts/verification-session"];
    for (const endpoint of endpoints) {
        const results = await Promise.all(customers.map(async (customer, index) => {
            const body = endpoint === "withdrawals/session" ? Object.assign({withdrawalAmount: (index + 1) * 100, gameIp: "198.51.100.20"}, customer) : customer;
            const response = await fetch(base + "/api/v1/" + endpoint, { method:"POST", headers, body:JSON.stringify(body) });
            return { status:response.status, data:await response.json() };
        }));
        const ids = new Set();
        const counts = {};
        for (const result of results) {
            counts[result.status] = (counts[result.status] || 0) + 1;
            if (result.status === 201) {
                assert.equal(typeof result.data.sessionId, "string");
                assert.ok(result.data.sessionId.length > 0);
                ids.add(result.data.sessionId);
            }
        }
        console.log(endpoint, counts, "IDs distintos:", ids.size);
        for (const result of results) {
            if (result.status === 429) assert.equal(result.data.code, "RATE_LIMIT_EXCEEDED");
            else assert.equal(result.status, 201, JSON.stringify(result.data));
        }
        const firstBatch = endpoint === endpoints[0];
        assert.equal(counts[201], firstBatch ? 100 : 20);
        assert.equal(counts[429] || 0, firstBatch ? 0 : 80);
        const model = endpoint === "withdrawals/session" ? "WithdrawalSession" : "AccountVerificationSession";
        assert.equal(await mongoose.model(model).countDocuments({ clientId: "load" }), counts[201]);
        assert.equal(ids.size, counts[201]);
    }
    assert.equal(await mongoose.model("BillingEvent").countDocuments({ clientId: "load" }), 0);
});
