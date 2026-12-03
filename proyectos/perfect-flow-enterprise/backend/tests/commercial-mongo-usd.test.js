import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { adminConnection } from "../src/database/connections.js";
import BillingClosing from "../src/models/BillingClosing.js";
import BillingClosingEvent from "../src/models/BillingClosingEvent.js";
import { saveProtectedClosing, markClosingPaid } from "../src/services/commercialLedger.service.js";

// Esta prueba exige un replica set local de MongoDB. Nunca toma URI privadas del .env.
const uri = process.env.PF_TEST_MONGO_URI;
test(
    "MongoDB real: transacciones, unicidad concurrente y pago idempotente",
    {
        skip: !uri,
    },
    async () => {
        const url = new URL(uri);
        const database = url.pathname.slice(1);
        assert.ok(
            ["localhost", "127.0.0.1"].includes(url.hostname),
            "Solo se permite MongoDB local para esta prueba.",
        );
        assert.match(database, /^pf_test_[a-zA-Z0-9_]+$/, "La base debe comenzar con pf_test_.");
        assert.equal(process.env.NODE_ENV, "test", "Define NODE_ENV=test.");
        const clientId = `test-${randomUUID()}`;
        await adminConnection.openUri(uri, {
            serverSelectionTimeoutMS: 5000,
        });
        try {
            const hello = await adminConnection.db.admin().command({
                hello: 1,
            });
            assert.ok(
                hello.setName || hello.msg === "isdbgrid",
                "Las transacciones requieren replica set o mongos.",
            );
            await Promise.all([BillingClosing.init(), BillingClosingEvent.init()]);
            const rows = [1, 2].map((number) => ({
                _id: `${clientId}-${number}`,
                clientId,
                eventType: "rfc_calculation",
                websiteUsernameId: "test-player",
                currency: "USD",
                quantity: 1,
                unitPrice: 1.25,
                amountCents: 125,
                amountUsd: 1.25,
                createdDate: "2026-09-15",
                createdTime: "12:00:00",
            }));
            const snapshot = {
                clientId,
                month: "2026-09",
                startDate: "2026-09-01",
                endDate: "2026-09-30",
                currency: "USD",
                amountCents: 250,
                amountUsd: 2.5,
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
                date: "2026-10-01",
                time: "00:00:00",
                createdBy: "integration-test",
            };
            const results = await Promise.all([
                saveProtectedClosing(snapshot, rows),
                saveProtectedClosing(snapshot, rows),
            ]);
            assert.equal(results[0].id, results[1].id);
            assert.equal(
                await BillingClosing.countDocuments({
                    clientId,
                }),
                1,
            );
            assert.equal(
                await BillingClosingEvent.countDocuments({
                    clientId,
                }),
                2,
            );
            const paid = await Promise.all(
                [1, 2].map(() =>
                    markClosingPaid({
                        clientId,
                        closingId: results[0].id,
                        operator: "test",
                        reference: "TEST-01",
                    }),
                ),
            );
            assert.ok(paid.every((row) => row.status === "paid" && row.amountUsd === 2.5));
            assert.equal(paid.filter((row) => row.alreadyRegistered).length, 1);
            await assert.rejects(
                saveProtectedClosing(
                    Object.assign({}, snapshot, {
                        month: "2026-10",
                        startDate: "2026-10-01",
                        endDate: "2026-10-31",
                    }),
                    rows.map((row) =>
                        Object.assign({}, row, {
                            createdDate: "2026-10-15",
                        }),
                    ),
                ),
                {
                    code: "BILLING_EVENT_ALREADY_CLOSED",
                },
            );
            assert.equal(
                await BillingClosing.countDocuments({
                    clientId,
                }),
                1,
            );
        } finally {
            // Limpieza limitada a los documentos de esta ejecución; nunca se borra la base completa.
            await BillingClosingEvent.deleteMany({
                clientId,
            });
            await BillingClosing.deleteMany({
                clientId,
            });
            await adminConnection.close();
        }
    },
);
