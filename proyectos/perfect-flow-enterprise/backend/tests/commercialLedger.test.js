import test from "node:test";
import assert from "node:assert/strict";
import {
    saveProtectedClosing,
    markClosingPaid,
    closingFingerprint,
    summarizeClosings,
} from "../src/services/commercialLedger.service.js";
import BillingClosingModel from "../src/models/BillingClosing.js";
const matches = (row, filter) => Object.entries(filter).every(([key, value]) => row[key] === value);
const query = (fn) => ({
    session() {
        return this;
    },
    lean: async () => structuredClone(fn()),
});
function memoryLedger() {
    let records = {
        closings: [],
        events: [],
    };
    let failure = null;
    const Closing = {
        findOne: (filter) =>
            query(() => records.closings.find((row) => matches(row, filter)) || null),
        async create(rows) {
            if (failure === "closing") throw new Error("WRITE_FAILED");
            for (const row of rows) {
                if (
                    records.closings.some(
                        (old) => old.clientId === row.clientId && old.month === row.month,
                    )
                )
                    throw Object.assign(new Error("duplicate"), {
                        code: 11000,
                    });
                records.closings.push(structuredClone(row));
            }
        },
        findOneAndUpdate(filter, operation) {
            const row = records.closings.find((item) => matches(item, filter));
            if (row) Object.assign(row, operation.$set);
            return query(() => row || null);
        },
    };
    const ClosingEvent = {
        async insertMany(rows) {
            if (failure === "events") throw new Error("WRITE_FAILED");
            for (const row of rows) {
                if (
                    records.events.some(
                        (old) => old.clientId === row.clientId && old.eventId === row.eventId,
                    )
                )
                    throw Object.assign(new Error("duplicate"), {
                        code: 11000,
                    });
                records.events.push(structuredClone(row));
            }
        },
    };
    const repository = {
        Closing,
        ClosingEvent,
        startSession: async () => ({
            async withTransaction(callback) {
                const backup = structuredClone(records);
                try {
                    await callback();
                } catch (error) {
                    records = backup;
                    throw error;
                }
            },
            async endSession() {},
        }),
    };
    return {
        repository,
        get records() {
            return records;
        },
        failAt: (value) => (failure = value),
    };
}
const snapshot = (clientId = "1", month = "2026-09") => ({
    clientId,
    month,
    startDate: `${month}-01`,
    endDate: `${month}-30`,
    currency: "USD",
    details: [
        {
            eventType: "rfc_calculation",
            quantity: 2,
            eventCount: 2,
            unitPrice: 1.25,
            amountCents: 250,
            amountUsd: 2.5,
        },
    ],
    amountCents: 250,
    amountUsd: 2.5,
    date: "2026-10-01",
    time: "00:05:00",
    createdBy: "admin",
});
const events = (clientId = "1", month = "2026-09") =>
    [1, 2].map((n) => ({
        _id: `event${n}`,
        clientId,
        eventType: "rfc_calculation",
        currency: "USD",
        createdDate: `${month}-15`,
        createdTime: "10:00:00",
        quantity: 1,
        unitPrice: 1.25,
        amountCents: 125,
        amountUsd: 1.25,
    }));
test("cierre crea reservas e importe exacto, sin documento adicional", async () => {
    const store = memoryLedger();
    const result = await saveProtectedClosing(snapshot(), events(), store.repository);
    assert.equal(result.eventCount, 2);
    assert.equal(result.amountUsd, 2.5);
    assert.equal(result.status, "closed");
    assert.equal(store.records.events.length, 2);
    assert.equal(store.records.closings.length, 1);
    assert.equal(result.sha256, closingFingerprint(result));
    assert.equal(result.alreadyRegistered, false);
});
test("misma empresa y mes devuelve mismo cierre sin duplicar cargos", async () => {
    const store = memoryLedger();
    const first = await saveProtectedClosing(snapshot(), events(), store.repository);
    const second = await saveProtectedClosing(snapshot(), events(), store.repository);
    assert.equal(second.id, first.id);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(store.records.events.length, 2);
});
test("otro comercio tiene cierre y eventos separados", async () => {
    const store = memoryLedger();
    await saveProtectedClosing(snapshot(), events(), store.repository);
    await saveProtectedClosing(snapshot("2"), events("2"), store.repository);
    assert.equal(store.records.closings.length, 2);
    assert.equal(store.records.events.length, 4);
});
test("rechaza evento ajeno, fecha ajena, moneda distinta y total incoherente", async () => {
    for (const rows of [
        events("2"),
        events().map((x) =>
            Object.assign({}, x, {
                currency: "MXN",
            }),
        ),
        events("1", "2026-08"),
    ]) {
        const store = memoryLedger();
        await assert.rejects(saveProtectedClosing(snapshot(), rows, store.repository), {
            code: "INVALID_CLOSING_EVENT",
        });
        assert.equal(store.records.closings.length, 0);
    }
    await assert.rejects(
        saveProtectedClosing(
            Object.assign({}, snapshot(), {
                amountCents: 500,
            }),
            events(),
            memoryLedger().repository,
        ),
        {
            code: "INVALID_CLOSING_TOTAL",
        },
    );
});
test("rechaza eventos repetidos antes de escribir", async () => {
    const store = memoryLedger();
    await assert.rejects(
        saveProtectedClosing(snapshot(), [events()[0], events()[0]], store.repository),
        {
            code: "DUPLICATED_BILLING_EVENT",
        },
    );
    assert.equal(store.records.events.length, 0);
});
test("un evento reservado no entra a otro mes, incluso si un error cambia su fecha", async () => {
    const store = memoryLedger();
    await saveProtectedClosing(snapshot(), events(), store.repository);
    await assert.rejects(
        saveProtectedClosing(snapshot("1", "2026-10"), events("1", "2026-10"), store.repository),
        {
            code: "BILLING_EVENT_ALREADY_CLOSED",
        },
    );
    assert.equal(store.records.closings.length, 1);
    assert.equal(store.records.events.length, 2);
});
for (const failure of ["events", "closing"]) {
    test(`fallo ${failure} revierte todo y permite reintentar`, async () => {
        const store = memoryLedger();
        store.failAt(failure);
        await assert.rejects(
            saveProtectedClosing(snapshot(), events(), store.repository),
            /WRITE_FAILED/,
        );
        assert.equal(store.records.events.length, 0);
        assert.equal(store.records.closings.length, 0);
        store.failAt(null);
        await saveProtectedClosing(snapshot(), events(), store.repository);
        assert.equal(store.records.closings.length, 1);
    });
}
test("marcar pagado es idempotente y conserva importe, precio, huella y primer operador", async () => {
    const store = memoryLedger();
    const closed = await saveProtectedClosing(snapshot(), events(), store.repository);
    const first = await markClosingPaid(
        {
            clientId: "1",
            closingId: closed.id,
            reference: "TEST-01",
            operator: "admin",
        },
        store.repository,
    );
    const second = await markClosingPaid(
        {
            clientId: "1",
            closingId: closed.id,
            reference: "OTRA",
            operator: "other",
        },
        store.repository,
    );
    assert.equal(first.status, "paid");
    assert.equal(first.remainingUsd, 0);
    assert.equal(second.alreadyRegistered, true);
    assert.equal(second.paidBy, "admin");
    assert.equal(second.paymentReference, "TEST-01");
    assert.equal(second.sha256, closed.sha256);
    assert.equal(closingFingerprint(second), closed.sha256);
    assert.equal(second.amountUsd, 2.5);
});
test("pago de otro comercio o inexistente no modifica el cierre", async () => {
    const store = memoryLedger();
    const closed = await saveProtectedClosing(snapshot(), events(), store.repository);
    await assert.rejects(
        markClosingPaid(
            {
                clientId: "2",
                closingId: closed.id,
                operator: "admin",
            },
            store.repository,
        ),
        {
            code: "CLOSING_NOT_FOUND",
        },
    );
    assert.equal(store.records.closings[0].status, "closed");
});
test("referencia de pago inválida rechazada", async () => {
    for (const reference of [{}, "x".repeat(121)])
        await assert.rejects(
            markClosingPaid(
                {
                    clientId: "1",
                    closingId: "x",
                    operator: "admin",
                    reference,
                },
                memoryLedger().repository,
            ),
            {
                code: "INVALID_PAYMENT_REFERENCE",
            },
        );
});
test("huella estable después de casting Mongoose y orden de propiedades", () => {
    const data = Object.assign({}, snapshot(), {
        id: "x",
        eventCount: 2,
        eventHash: "hash",
        status: "closed",
        version: 3,
    });
    assert.equal(
        closingFingerprint(new BillingClosingModel(data).toObject()),
        closingFingerprint(data),
    );
    assert.equal(
        closingFingerprint(
            Object.assign({}, data, {
                details: data.details.map((x) => Object.fromEntries(Object.entries(x).reverse())),
            }),
        ),
        closingFingerprint(data),
    );
});
test("estado de cuenta distingue cerrado de pagado sin tocar operaciones", () => {
    assert.deepEqual(
        summarizeClosings([
            {
                amountCents: 250,
                status: "paid",
            },
            {
                amountCents: 100,
                status: "closed",
            },
        ]),
        {
            currency: "USD",
            totalClosedUsd: 3.5,
            totalPaidUsd: 2.5,
            remainingUsd: 1,
        },
    );
});
