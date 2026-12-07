/** Consumos reales: Verificamex definitivo factura una sola vez; STP sandbox histórico no genera cargos. */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import Billing from "../src/models/BillingEvent.js";
import Attempt from "../src/models/ProviderBillingAttempt.js";
import {
    recordProviderCharge,
    createBillableClabeValidation,
} from "../src/services/bankBilling.service.js";
import { bankBillingEventType } from "../src/config/billingEvents.js";
let memory;
before(() => {
    memory = installMemoryDatabase([Billing, Attempt]);
});
beforeEach(() => memory.clear());
after(() => memory.restore());
for (const bankProvider of ["stp", "verificamex"])
for (const source of ["manual", "external_validation", "withdrawal"])
    for (const accepted of [false, true])
        for (const replay of [false, true])
            test(`${bankProvider} origen=${source}; aceptada=${accepted}; repetida=${replay}`, async () => {
                const attempt = {
                    id: "attempt",
                    clientId: "merchant",
                    websiteUsernameId: "user",
                    clabe: "014180140430065410",
                    source,
                    bankProvider,
                    orderAccepted: accepted,
                    providerResponded: true,
                    billingState: accepted ? "pending" : "not_billable",
                    status: "accepted",
                    trackingCode: "PFTEST",
                    date: "2026-11-06",
                    time: "12:00:00",
                };
                await Attempt.create(attempt);
                await recordProviderCharge(attempt);
                assert.equal(await Billing.countDocuments({}), 0);
                await Attempt.updateOne({ id: attempt.id }, { $set: {
                    status: "completed", providerEvidenceAppliedAt: new Date()
                } });
                await recordProviderCharge(attempt);
                if (replay) await recordProviderCharge(attempt);
                const rows = await Billing.find({});
                assert.equal(rows.length, bankProvider === "verificamex" && accepted ? 1 : 0);
                if (rows.length) {
                    assert.equal(
                        rows[0].eventType,
                        source === "manual"
                            ? "manual_bank_account_verification"
                            : "bank_account_verification",
                    );
                    assert.equal(rows[0].verificationSource, source);
                    assert.equal(rows[0].quantity, 1);
                    assert.equal(rows[0].amount, undefined);
                }
            });
for (const source of ["payment_processor", "unknown", undefined])
    test("Origen no bancario " + source + " no se cobra", async () => {
        assert.equal(bankBillingEventType(source), null);
        await assert.rejects(createBillableClabeValidation("721180100045293748", { source }), {
            code: "INVALID_BILLING_SOURCE",
        });
        assert.equal(await Billing.countDocuments({}), 0);
    });
test("Un rastreo en otro comercio no reutiliza su cargo", async () => {
    for (const clientId of ["one", "two"])
        await recordProviderCharge(await Attempt.create({
            id: clientId,
            clientId,
            websiteUsernameId: "same-user",
            clabe: "014180140430065410",
            date: "2026-11-16",
            time: "12:00:00",
            source: "manual",
            bankProvider: "verificamex",
            orderAccepted: true,
            providerResponded: true,
            billingState: "pending",
            trackingCode: "PFTEST",
            status: "completed",
            providerEvidenceAppliedAt: new Date(),
        }));
    assert.equal(await Billing.countDocuments({}), 2);
});
test("Metadatos persistidos sin aceptación comprobada o evidencia real no producen consumo", async () => {
    let index = 0;
    for (const value of [
        { bankProvider: "verificamex", providerResponded: true },
        { bankProvider: "verificamex", providerResponded: true, orderAccepted: false },
        { bankProvider: "verificamex", providerResponded: false, orderAccepted: true },
        { bankProvider: "verificamex", providerResponded: true, orderAccepted: true, billingState: "uncertain" },
        { bankProvider: "verificamex", providerResponded: true, orderAccepted: true, providerEvidenceAppliedAt: null },
        { bankProvider: "stp", providerResponded: true, orderAccepted: true }
    ]) {
        const attempt = await Attempt.create({
            id: "meta-" + index, clientId: "one", websiteUsernameId: "user",
            source: "manual", trackingCode: "PFTEST" + index++, clabe: "014180140430065410",
            date: "2026-11-16", time: "12:00:00", billingState: "pending",
            status: "completed", activeClaim: false, providerEvidenceAppliedAt: new Date(), ...value
        });
        await recordProviderCharge(attempt);
    }
    assert.equal(await Billing.countDocuments({}), 0);
});

test("un intento aceptado pero inexistente en la base no fabrica un cargo", async () => {
    await recordProviderCharge({ id: "deleted", clientId: "one", websiteUsernameId: "user",
        source: "manual", bankProvider: "verificamex", orderAccepted: true, providerResponded: true, billingState: "pending" });
    assert.equal(await Billing.countDocuments({}), 0);
});
