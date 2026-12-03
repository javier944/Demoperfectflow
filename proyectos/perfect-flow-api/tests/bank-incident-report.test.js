import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import * as deadline from "../src/config/bankValidationDeadline.js";

/** Pruebas de filtros y atención administrativa con datos simulados. Sin MongoDB ni API bancaria. */
const pointer = new URL("../src/services/processEvent.service.js", import.meta.url);
const incidents = [{ eventId: "bank-timeout:v1", clientId: "comercio-1", phase: "incident",
    code: "BANK_VALIDATION_TIMEOUT_10M", acknowledgedAt: null, attendedAt: null,
    provider: "stp", severity: "error" }];
const recentTimeout = {
    eventId: "bank-timeout:v2", clientId: "comercio-1", phase: "incident",
    code: "BANK_VALIDATION_TIMEOUT_5M", acknowledgedAt: null, attendedAt: null,
    status: "error", provider: "verificamex", severity: "error", durationMs: 300_000,
};
incidents.push(recentTimeout, { ...recentTimeout, eventId: "info-v2", severity: "info" });
const matches = (event, query) => Object.entries(query).every(([field, value]) => {
    if (field === "code" && value?.$in) return value.$in.includes(event.code);
    if (field === "acknowledgedAt" && value === null) return event.acknowledgedAt === null;
    if (field === "attendedAt" && value?.$ne === null) return event.attendedAt !== null;
    if (field === "attendedAt" && value === null) return event.attendedAt === null;
    return event[field] === value;
});
const aggregates = [];
const model = {
    aggregate: async pipeline => { aggregates.push(pipeline); return [{ _id: "BANK_VALIDATION_TIMEOUT_10M", count: 3 }]; },
    findOneAndUpdate: async (query, update) => {
        const row = incidents.find(row => matches(row, query));
        if (!row) return null;
        Object.assign(row, update.$set);
        return { ...row };
    },
    findOne: async query => incidents.find(row => matches(row, query)) || null,
    countDocuments: async query => incidents.filter(row => matches(row, query)).length,
    find: query => ({
        sort() { return this; }, skip() { return this; }, limit() { return this; },
        lean: async () => incidents.filter(row => matches(row, query)).map(row => ({ ...row }))
    })
};
const mocks = {
    "../config/bankValidationDeadline.js": deadline,
    "../models/WithdrawalTransaction.js": { default: {} },
    "../models/WithdrawalProfile.js": { default: {} },
    "node:crypto": { randomUUID: () => "uuid-simulado" },
    "../models/ProcessEvent.js": { default: model },
};
const context = vm.createContext({ console, Date, Promise });
const source = new vm.SourceTextModule(fs.readFileSync(pointer, "utf8"), { context });
await source.link(specifier => {
    const values = mocks[specifier];
    if (!values) throw new Error(`Import no previsto: ${specifier}`);
    return new vm.SyntheticModule(Object.keys(values), function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
});
await source.evaluate();
const { buildProcessEventFilter, attendBankIncident, readBankIncidents, readProcessEvents } = source.namespace;

test("período inclusivo y segregación por comercio", () => {
    const filter = buildProcessEventFilter("comercio-1", {
        startDate: "2026-11-01", endDate: "2026-11-14", provider: "stp", code: "BANK_VALIDATION_TIMEOUT_10M"
    }, true);
    assert.equal(filter.clientId, "comercio-1");
    assert.equal(filter.provider, "stp");
    assert.equal(filter.severity, "error");
    assert.equal(filter.occurredAt.$gte.toISOString(), "2026-11-01T06:00:00.000Z");
    assert.equal(filter.occurredAt.$lt.toISOString(), "2026-11-15T06:00:00.000Z");
});

test("estado, HTTP y referencia consultados exactamente", () => {
    const filter = buildProcessEventFilter(null, { status: "error", httpStatus: "503", reference: "req-123" }, true);
    assert.equal(filter.httpStatus, 503);
    assert.equal(filter.status, "error");
    assert.equal(filter.$or.length, 3);
    assert.equal(filter.$or[0].requestId, "req-123");
});

test("impide fechas e HTTP inválidos", () => {
    assert.throws(() => buildProcessEventFilter(null, { startDate: "2026-02-30" }, true), error => error.code === "INVALID_DATE");
    assert.throws(() => buildProcessEventFilter(null, { startDate: "2026-11-15", endDate: "2026-11-14" }, true));
    assert.throws(() => buildProcessEventFilter(null, { httpStatus: "888" }, true));
});

test("Backoffice solo lee los incidentes de su comercio", async () => {
    const rows = await readBankIncidents("comercio-1", { state: "unread" });
    assert.equal(rows.total, 2);
    assert.ok(rows.rows.every(row => row.clientId === "comercio-1"));
    assert.ok(rows.rows.some(row => row.code === "BANK_VALIDATION_TIMEOUT_10M"));
    assert.equal(rows.rows.find(row => row.eventId === recentTimeout.eventId)?.durationMs, 300_000);
    assert.equal((await readBankIncidents("comercio-2")).total, 0);
});

test("El reporte de errores de Enterprise devuelve el vencimiento de cinco minutos", async () => {
    const report = await readProcessEvents("comercio-1", { code: "BANK_VALIDATION_TIMEOUT_5M" }, true);
    assert.equal(report.total, 1);
    assert.equal(report.rows[0].eventId, recentTimeout.eventId);
    assert.equal(report.rows[0].severity, "error");
    assert.equal(report.rows[0].durationMs, 300_000);
});

test("atender es idempotente y nunca altera el estado bancario", async () => {
    const event = await attendBankIncident("comercio-1", "bank-timeout:v1", "attend", "admin-001");
    assert.equal(event.attendedBy, "admin-001");
    assert.ok(event.attendedAt);
    const repeat = await attendBankIncident("comercio-1", "bank-timeout:v1", "attend", "admin-002");
    assert.equal(repeat.attendedBy, "admin-001");
    await assert.rejects(attendBankIncident("comercio-2", "bank-timeout:v1", "attend", "admin-002"),
        error => error.code === "BANK_INCIDENT_NOT_FOUND");
    assert.equal(incidents[0].code, "BANK_VALIDATION_TIMEOUT_10M");
});


test("recurrentes se agrupan por incidente y no por reconsultas del polling", async () => {
    await readProcessEvents("comercio-1", { recurrentOnly: "true" }, true);
    const pipeline = aggregates.at(-2) || aggregates.at(-1);
    assert.ok(pipeline.some(stage => stage.$addFields?.uniqueIncident), "exige clave de incidente");
    assert.ok(pipeline.some(stage => stage.$group?.item), "deduplica antes de contar");
    assert.equal(pipeline[0].$match.clientId, "comercio-1");
});
