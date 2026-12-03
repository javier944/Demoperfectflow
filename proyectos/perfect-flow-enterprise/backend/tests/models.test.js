import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { adminConnection, sourceConnection } from "../src/database/connections.js";
import { adminModels } from "../src/models/index.js";
import { sourceModels } from "../src/models/source/index.js";
import AdminUser from "../src/models/AdminUser.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import MerchantCompany from "../src/models/MerchantCompany.js";
import { buildFilters, getBillingReport, getManualVerificationsReport, getDepositsReport } from "../src/services/reports.service.js";
test("Cada modelo administrativo usa su conexión y declara campos reales", () => {
    for (const model of adminModels) {
        assert.equal(model.db, adminConnection);
        assert.ok(Object.keys(model.schema.paths).length >= 2, model.modelName);
    }
    assert.equal(AdminUser.collection.name, "adminusers");
    assert.equal(MerchantCompany.collection.name, "merchantcompanies");
    assert.ok(
        AdminUser.schema.indexes().some(([keys, options]) => keys.username === 1 && options.unique),
    );
    assert.ok(
        MerchantCompany.schema
            .indexes()
            .some(([keys, options]) => keys.clientId === 1 && options.unique),
    );
});
test("Validación de usuario y rechazo de campos desconocidos", () => {
    const valid = {
        username: "admin.demo",
        passwordHash: "hash-de-prueba",
        role: "admin",
        active: true,
    };
    assert.equal(new AdminUser(valid).validateSync(), undefined);
    assert.ok(
        new AdminUser(
            Object.assign({}, valid, {
                username: "$invalid",
            }),
        ).validateSync(),
    );
    assert.ok(
        new AdminUser(
            Object.assign({}, valid, {
                passwordHash: undefined,
            }),
        ).validateSync(),
    );
    assert.throws(
        () =>
            new AdminUser(
                Object.assign({}, valid, {
                    campoInventado: true,
                }),
            ),
        /not in schema/,
    );
    assert.equal(AdminUser.schema.path("mfaSecretEncrypted").options.select, false);
});
test("Auditoría admite ObjectId y la clave estable de recuperación del cierre", () => {
    assert.equal(
        new AdminAuditLog({
            action: "login",
        }).validateSync(),
        undefined,
    );
    const recovered = new AdminAuditLog({
        _id: "usd_closing_paid:1:uuid",
        action: "usd_closing_paid",
        operatorId: null,
    });
    assert.equal(recovered.validateSync(), undefined);
    assert.equal(recovered._id, "usd_closing_paid:1:uuid");
});
test("Modelos operativos están separados y no crean colecciones ni índices", () => {
    for (const [name, model] of Object.entries(sourceModels)) {
        assert.equal(model.db, sourceConnection);
        assert.equal(model.collection.name, name);
        assert.equal(model.schema.options.autoIndex, false);
        assert.equal(model.schema.options.autoCreate, false);
    }
});
test("La conexión de consulta rechaza escrituras y agregaciones con salida", async () => {
    const model = sourceModels.accountverifications;
    await assert.rejects(
        model.updateOne(
            {
                clientId: "1",
            },
            {
                $set: {
                    status: "verified",
                },
            },
        ),
        /READ_ONLY_MODEL/,
    );
    await assert.rejects(
        model.deleteMany({
            clientId: "1",
        }),
        /READ_ONLY_MODEL/,
    );
    await assert.rejects(
        model.aggregate([
            {
                $match: {
                    clientId: "1",
                },
            },
            {
                $out: "forbidden",
            },
        ]),
        /READ_ONLY_MODEL/,
    );
});
test("Reportes separan origen manual y depósito y no suman sesiones como cargos", () => {
    const dates = {
        startDate: "2026-10-01",
        endDate: "2026-10-02",
    };
    const manual = buildFilters(
        "manual_verifications",
        Object.assign({}, dates, {
            source: "external_validation",
        }),
    );
    assert.ok(manual.$and.some((clause) => clause.source === "manual"));
    assert.ok(!manual.$and.some((clause) => clause.source === "external_validation"));
    const deposits = buildFilters(
        "validations",
        Object.assign({}, dates, {
            source: "external_validation",
        }),
    );
    assert.ok(deposits.$and.some((clause) => clause.source === "external_validation"));

});
test("Los servicios de producción no recuperan colecciones nativas", () => {
    const walk = (directory) =>
        readdirSync(directory, {
            withFileTypes: true,
        }).flatMap((entry) => {
            if (entry.name === "tests") return [];
            const path = directory + "/" + entry.name;
            return entry.isDirectory() ? walk(path) : entry.name.endsWith(".js") ? [path] : [];
        });
    const root = fileURLToPath(new URL("../src", import.meta.url));
    for (const file of walk(root))
        assert.doesNotMatch(readFileSync(file, "utf8"), /\.collection\s*\(/, file);
});
test("Resumen de actividad desglosa orígenes sin sumar sesiones ni duplicar el total", async () => {
    const { clientSummary } = await import("../src/services/enterpriseSummary.service.js");
    const originals = new Map();
    const results = {
        withdrawalprofiles: [
            {
                _id: "1",
                count: 1,
            },
        ],
        deposittransactions: [
            {
                _id: "1",
                count: 2,
            },
        ],
        accountverifications: [
            {
                _id: {
                    clientId: "1",
                    source: "external_validation",
                },
                count: 1,
            },
            {
                _id: {
                    clientId: "1",
                    source: "manual",
                },
                count: 3,
            },
            {
                _id: {
                    clientId: "1",
                    source: "payment_processor",
                },
                count: 2,
            },
        ],
        withdrawalsessions: [],
    };
    try {
        for (const [name, rows] of Object.entries(results)) {
            const model = sourceModels[name];
            originals.set(model, model.aggregate);
            model.aggregate = (pipeline) => {
                assert.deepEqual(pipeline[0].$match.clientId, "1");
                return {
                    exec: async () => rows,
                };
            };
        }
        const data = await clientSummary({
            clientId: "1",
            startDate: "2026-10-01",
            endDate: "2026-10-02",
        });
        assert.equal(data.rows.length, 1);
        assert.equal(data.rows[0].deposits, 2);
        assert.equal(data.rows[0].validations, 6);
        assert.equal(data.rows[0].depositValidations, 1);
        assert.equal(data.rows[0].manualValidations, 3);
        assert.equal(data.rows[0].certifiedAccounts, 2);
        assert.equal(data.rows[0].otherValidations, 0);
    } finally {
        for (const [model, original] of originals) model.aggregate = original;
    }
});


test("Las consultas explícitas usan los modelos operativos y conservan evidencia y paginación", async t => {
    const calls = [];
    for (const name of ["billingevents", "accountverifications", "deposittransactions"]) {
        const model = sourceModels[name];
        t.mock.method(model, "countDocuments", async filter => {
            calls.push({ model: name, count: true, filter });
            return 7;
        });
        t.mock.method(model, "find", (filter, projection) => {
            const record = { model: name, filter, projection };
            calls.push(record);
            return {
                lean() { return this; },
                sort(value) { record.sort = value; return this; },
                skip(value) { record.skip = value; return this; },
                limit(value) { record.limit = value; return this; },
                exec: async () => [],
            };
        });
    }
    const query = { startDate: "2026-10-01", endDate: "2026-10-02", page: "2", limit: "5" };
    for (const load of [getBillingReport, getManualVerificationsReport, getDepositsReport]) {
        const result = await load(query, "admin");
        assert.deepEqual(result, { page: 2, limit: 5, total: 7, rows: [] });
    }
    const billing = calls.find(item => item.model === "billingevents" && !item.count);
    assert.ok(billing.filter.$and.some(clause => Array.isArray(clause.eventType?.$in)));
    assert.equal(billing.projection.quantity, 1);
    const manual = calls.find(item => item.model === "accountverifications" && !item.count);
    assert.ok(manual.filter.$and.some(clause => clause.source === "manual"));
    const deposit = calls.find(item => item.model === "deposittransactions" && !item.count);
    assert.equal(deposit.projection.bankVerificationId, 1);
    assert.equal(deposit.projection.bankVerificationReused, 1);
    assert.equal(deposit.skip, 5);
    assert.equal(deposit.limit, 5);
    assert.deepEqual(deposit.sort, { createdDate: -1, _id: -1 });
});
