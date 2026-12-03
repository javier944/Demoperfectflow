import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import * as deadline from "../src/config/bankValidationDeadline.js";

// Pruebas de comportamiento con almacén simulado: no conectan MongoDB ni proveedores reales.
const PATH = new URL("../src/services/bankValidationTimeout.service.js", import.meta.url);
let verification;
let attempt;
let charges;
let incidents;
let sessions;
let manualSession;

const cursor = value => Object.assign(Promise.resolve(value), {
    session() { return this; }
});
const matches = (record, filter) => Boolean(record) && Object.entries(filter).every(([key, value]) => {
    if (key === "$or") return value.some(condition => matches(record, condition));
    if (value?.$in) return value.$in.includes(record[key]);
    if (value?.$lte) return record[key] <= value.$lte;
    return value === null ? record[key] == null : record[key] === value;
});
const idCursor = (record, filter) => ({
    select() { return this; }, sort() { return this; }, limit() { return this; },
    lean: async () => matches(record, filter) ? [{ _id: record._id }] : []
});
const fakeVerification = {
    exists: filter => cursor(matches(verification, filter) ? { _id: verification._id } : null),
    findOneAndUpdate: async (filter, update) => {
        if (!verification || verification._id !== filter._id ||
            !filter.status.$in.includes(verification.status) ||
            verification.createdAt > filter.createdAt.$lte ||
            !filter.bankProvider.$in.includes(verification.bankProvider)) return null;
        Object.assign(verification, update.$set);
        return { ...verification };
    },
    find: filter => idCursor(verification, filter)
};
const fakeAttempt = {
    find: filter => idCursor(attempt, filter),
    findOne: filter => cursor(matches(attempt, filter) ? { ...attempt } : null),
    updateOne: async (query, update) => {
        if (attempt && (query._id === attempt._id || query.id === attempt.id))
            Object.assign(attempt, update.$set);
    }
};
const fakeCharges = {
    updateMany: async (filter, update) => {
        for (const item of charges) if (item.clientId === filter.clientId &&
            item.providerAttemptId === filter.providerAttemptId && item.status === "billable" &&
            item.billedDate == null && item.commercialStatementId == null) Object.assign(item, update.$set);
    },
    countDocuments: filter => cursor(charges.filter(item => item.clientId === filter.clientId &&
        item.providerAttemptId === filter.providerAttemptId &&
        (item.billedDate != null || item.commercialStatementId != null)).length)
};
const fakeSessions = {
    findOne: filter => cursor(matches(manualSession, filter) ? { ...manualSession } : null),
    updateMany: async (_filter, update) => sessions.push(update.$set)
};
const fakeEvents = { updateOne: async (_filter, update) => {
    const event = update.$setOnInsert;
    if (!incidents.some(item => item.eventId === event.eventId)) incidents.push(event);
} };
const mocks = {
    "../config/bankValidationDeadline.js": deadline,
    "../utils/mongoTransaction.js": { inTransaction: fn => fn({ fakeSession: true }) },
    "../utils/dateTime.js": { getDateTimeParts: () => ({ date: "2026-11-14", time: "10:10:00" }) },
    "../models/AccountVerification.js": { default: fakeVerification },
    "../models/AccountVerificationSession.js": { default: fakeSessions },
    "../models/ProviderBillingAttempt.js": { default: fakeAttempt },
    "../models/BillingEvent.js": { default: fakeCharges },
    "../models/ProcessEvent.js": { default: fakeEvents }
};
const context = vm.createContext({ console, Date, Promise, setInterval, clearInterval });
const module = new vm.SourceTextModule(fs.readFileSync(PATH, "utf8"), { context, identifier: String(PATH) });
await module.link(specifier => {
    if (!mocks[specifier]) throw new Error(`Import no previsto: ${specifier}`);
    const exports = mocks[specifier];
    return new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    }, { context });
});
await module.evaluate();
const service = module.namespace;
const start = new Date("2026-11-14T16:00:00.000Z");
const beforeDeadline = new Date(start.getTime() + 299_999);
const atDeadline = new Date(start.getTime() + 300_000);

beforeEach(() => {
    verification = { _id: "v1", clientId: "merchant-1", websiteUsernameId: "user-1", bankProvider: "verificamex", clabe: "014180140430065410",
        createdAt: start, status: "pending", clabeClaim: true, trackingCode: "provider-tracking",
        providerBillingAttemptId: "attempt-1", source: "external_validation" };
    attempt = { _id: "billing-1", id: "attempt-1", verificationId: "v1", clientId: "merchant-1",
        websiteUsernameId: "user-1", clabe: verification.clabe, source: "external_validation",
        bankProvider: "verificamex", trackingCode: verification.trackingCode, createdAt: start,
        billingState: "registered", activeClaim: true, requestId: "req-1" };
    charges = [{ clientId: "merchant-1", providerAttemptId: "attempt-1", status: "billable",
        billedDate: null, commercialStatementId: null }];
    incidents = [];
    sessions = [];
    manualSession = null;
});

test("a los 4:59.999 no caduca ni altera la facturación", async () => {
    const expired = await service.expireBankValidation("v1", beforeDeadline);
    assert.equal(expired, null);
    assert.equal(verification.status, "pending");
    assert.equal(attempt.billingState, "registered");
    assert.equal(charges[0].status, "billable");
    assert.equal(incidents.length, 0);
});

test("al minuto cinco finaliza atención, conserva conciliación y excluye el cargo", async () => {
    const expired = await service.expireBankValidation("v1", atDeadline);
    assert.equal(expired.status, "error");
    assert.equal(verification.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(verification.reconciliationRequired, true);
    assert.equal(verification.trackingCode, "provider-tracking");
    assert.equal(verification.clabeClaim, false);
    assert.equal(attempt.activeClaim, false);
    assert.equal(attempt.billingState, "not_billable");
    assert.equal(attempt.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(charges[0].status, "not_billable");
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].eventId, "bank-timeout:v1");
    assert.equal(incidents[0].severity, "error");
    assert.equal(incidents[0].phase, "incident");
    assert.equal(incidents[0].code, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(incidents[0].durationMs, 300_000);
    assert.equal(sessions[0].lastErrorCode, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(await service.expireBankValidation("v1", new Date(atDeadline.getTime() + 1000)), null);
    assert.equal(incidents.length, 1, "no duplica la notificación");
    assert.equal(sessions.length, 1);
});

test("el cierre previamente facturado se conserva y produce incidencia de ajuste", async () => {
    charges[0].billedDate = "2026-11-14";
    charges[0].commercialStatementId = "statement-1";
    await service.expireBankValidation("v1", atDeadline);
    assert.equal(charges[0].status, "billable", "no borra un cierre financiero histórico");
    assert.equal(charges[0].billedDate, "2026-11-14");
    assert.equal(charges[0].commercialStatementId, "statement-1");
    assert.ok(incidents.some(item => item.code === "BANK_BILLING_ADJUSTMENT_REQUIRED"));
});

test("el barrido del worker solo recoge solicitudes pendientes vencidas", async () => {
    assert.equal(await service.expireOverdueBankValidations(beforeDeadline), 0);
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 1);
    assert.equal(charges[0].status, "not_billable");
    assert.equal(incidents[0].code, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 0);
    assert.equal(incidents.length, 1);
});

test("un intento huérfano vence sin perder rastreo ni duplicar incidente al recuperarse", async () => {
    const saved = { ...verification };
    verification = null;
    attempt.verificationId = null;
    attempt.billingState = "pending";
    assert.equal(await service.expireOverdueBankValidations(beforeDeadline), 0);
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 1);
    assert.equal(attempt.billingState, "not_billable");
    assert.equal(attempt.activeClaim, false);
    assert.equal(attempt.trackingCode, "provider-tracking");
    assert.equal(attempt.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
    assert.equal(charges[0].status, "not_billable");
    assert.equal(incidents[0].eventId, "bank-timeout:attempt:attempt-1");
    assert.equal(incidents[0].operationId, "attempt-1");
    assert.equal(incidents[0].phase, "incident");

    verification = { ...saved, providerBillingAttemptId: null };
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 1);
    assert.equal(verification.status, "error");
    assert.equal(incidents.length, 1);
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 0);
});

test("un intento vinculado por el rastreo del mismo cliente conserva la facturación vigente", async () => {
    Object.assign(verification, { status: "verified", providerBillingAttemptId: null });
    Object.assign(attempt, { verificationId: null, billingState: "pending" });
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 0);
    assert.equal(attempt.billingState, "pending");
    assert.equal(incidents.length, 0);
    // Un rastreo coincidente de otro comercio no es enlace a esta verificación.
    verification.clientId = "other-merchant";
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 1);
    assert.equal(attempt.billingState, "not_billable");
    assert.equal(verification.status, "verified");
});

test("un intento sin rastreo libera la sesión manual y conserva la referencia técnica", async () => {
    verification = null;
    Object.assign(attempt, {
        source: "manual", verificationId: null, billingState: "uncertain", operationReference: "manual-session", trackingCode: null
    });
    manualSession = { clientId: attempt.clientId, websiteUsernameId: attempt.websiteUsernameId, clabe: attempt.clabe,
        sessionId: attempt.operationReference, providerBillingAttemptId: null };
    assert.equal(await service.expireOverdueBankValidations(atDeadline), 1);
    assert.equal(attempt.trackingCode, null);
    assert.equal(sessions[0].providerBillingAttemptId, attempt.id);
    assert.equal(sessions[0].status, "error");
    assert.equal(sessions[0].reconciliationRequired, false);
});


test("matriz de 24 escenarios: tiempo, proveedor y estado", async () => {
    for (const provider of ["stp", "verificamex", "legacy"]) {
        for (const status of ["pending", "initiating", "verified", "error"]) {
            for (const now of [beforeDeadline, atDeadline]) {
                verification = { _id: "v1", clientId: "merchant-1", websiteUsernameId: "user-1",
                    bankProvider: provider, status, createdAt: start, clabeClaim: true,
                    providerBillingAttemptId: "attempt-1" };
                attempt.billingState = "registered";
                attempt.activeClaim = true;
                charges[0].status = "billable";
                incidents.length = 0;
                const result = await service.expireBankValidation("v1", now);
                const expected = ["stp", "verificamex"].includes(provider) &&
                    ["pending", "initiating"].includes(status) && now === atDeadline;
                assert.equal(Boolean(result), expected, `${provider} / ${status} / ${now.toISOString()}`);
                assert.equal(verification.status, expected ? "error" : status);
                assert.equal(attempt.billingState, expected ? "not_billable" : "registered");
            }
        }
    }
});
