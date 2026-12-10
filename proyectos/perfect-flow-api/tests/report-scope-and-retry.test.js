import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import mongoose from "mongoose";
import api from "../src/app.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Alert from "../src/models/RiskAlert.js";
import Withdrawal from "../src/models/WithdrawalTransaction.js";
import { listRiskAlerts, listRiskWithdrawals } from "../src/services/risk/riskAdministration.service.js";

/** El mismo usuario del sitio existe en dos comercios. Los avisos se vinculan al retiro concreto. */
test("Dos comercios, dos retiros del mismo cliente y varias alertas en una fila", async t => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    t.after(() => memory.restore());
    const user = "demo-1001";
    for (const [merchant, id, cents] of [["A", "uno", 10000], ["A", "dos", null], ["B", "tres", 90000]]) {
        await Withdrawal.create({clientId:merchant, websiteUsernameId:user, sessionId:id, idempotencyKey:id,
            requestHash:id, customerName:"CLIENTE DEMO", expiresAt:new Date(), status:"paid", risk:{action:"notify"},
            currency:"MXN", amountCents:cents});
    }
    for (const [merchant, id, fingerprint] of [["A","dos","a1"],["A","dos","a2"],["B","tres","b1"]]) {
        await Alert.create({clientId:merchant, websiteUsernameId:user, sessionId:id, fingerprint, evaluation:{action:"notify"}});
    }
    const report = await listRiskWithdrawals("A", {websiteUsernameId:user});
    assert.equal(report.total, 2);
    assert.equal(report.rows.find(row => row.sessionId === "uno").alerts.length, 0);
    assert.equal(report.rows.find(row => row.sessionId === "dos").alerts.length, 2);
    assert.equal(report.totals.paid, 10000);
    assert.equal(report.missingAmounts, 1);
    const inbox = await listRiskAlerts("B", {websiteUsernameId:user});
    assert.equal(inbox.total, 1);
    assert.equal(inbox.rows[0].fingerprint, "b1");
    await assert.rejects(listRiskAlerts("A", {alertId:"invalido"}), {code:"INVALID_ALERT_ID"});
});

/** Enviar dos veces la misma intención debe preservar la referencia y el conteo facturable. */
test("Reintentar el mismo retiro recupera la sesión y conserva cero cargos", async t => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = api.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
    });
    const base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    await seedMerchant("retry", "test-only-key");
    const customer = {websiteUsernameId:"demo-1", customerName:"ANA MARIA GARCIA LOPEZ"};
    await Profile.create(Object.assign({}, customer, {clientId:"retry", webSiteKycStatus:"verified",
        kycProvider:"verified-provider-fixture",kycReferenceId:"provider-reference-fixture", fiscalIdentity:{nombres:"ANA MARIA", apellidoPaterno:"GARCIA",
        apellidoMaterno:"LOPEZ", fechaNacimiento:"1990-05-15", rfc:"GALA900515ABC"}}));
    const sendWithdrawal = async amount => {
        const response = await fetch(base + "/api/v1/withdrawals/session", {
            method:"POST", headers:{"Content-Type":"application/json","X-Client-Id":"retry",
                "X-API-Key":"test-only-key","Idempotency-Key":"one-intent"},
            body:JSON.stringify(Object.assign({withdrawalAmount:amount, gameIp:"198.51.100.20"},customer)),
        });
        return {status:response.status,body:await response.json()};
    };
    const first = await sendWithdrawal(100);
    assert.equal(first.status,201);
    const retry = await sendWithdrawal(100);
    assert.equal(retry.status,200);
    assert.equal(retry.body.sessionId,first.body.sessionId);
    const changed = await sendWithdrawal(200);
    assert.equal(changed.status,409);
    assert.equal(await mongoose.model("WithdrawalSession").countDocuments({clientId:"retry"}),1);
    assert.equal(await mongoose.model("BillingEvent").countDocuments({clientId:"retry"}),0);
});
