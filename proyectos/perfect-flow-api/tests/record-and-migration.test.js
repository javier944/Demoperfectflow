import test from "node:test";
import assert from "node:assert/strict";
import { assertCustomerIdentityMigrated, retireLegacyWithdrawalProfileIndex } from "../src/services/customerIdentityMigration.service.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import AccountVerification from "../src/models/AccountVerification.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";

test("El arranque consulta los cinco modelos y preserva la detección del campo ausente del esquema actual", async (t) => {
    const models = [
        WithdrawalProfile,
        DepositTransaction,
        AccountVerification,
        WithdrawalSession,
        ProviderBillingAttempt,
    ];
    const reached = new Set();
    let legacyModel = null;
    for (const model of models) {
        t.mock.method(model, "findOne", (filter) => {
            reached.add(model.modelName);
            assert.deepEqual(filter, { webSiteId: { $exists: true } });
            return {
                setOptions(options) {
                    assert.equal(options.strictQuery, false);
                    return this;
                },
                select(fields) {
                    assert.equal(fields, "_id");
                    return this;
                },
                async lean() {
                    return model === legacyModel ? { _id: "legacy" } : null;
                },
            };
        });
    }
    await assertCustomerIdentityMigrated();
    assert.equal(reached.size, models.length);
    for (const model of models) {
        legacyModel = model;
        await assert.rejects(assertCustomerIdentityMigrated(), /CUSTOMER_ID_MIGRATION_REQUIRED/);
    }
});

const legacyProfileIndex = {
    name: "clientId_1_webSiteId_1",
    key: { clientId: 1, webSiteId: 1 },
    unique: true,
};
const currentProfileIndex = {
    name: "clientId_1_websiteUsernameId_1",
    key: { clientId: 1, websiteUsernameId: 1 },
    unique: true,
};

function mockProfileIndexes(t, indexes, legacyDocument = null, dropError = null) {
    const collection = WithdrawalProfile.collection;
    t.mock.method(collection, "indexes", async () => indexes);
    t.mock.method(collection, "findOne", async (filter, options) => {
        assert.deepEqual(filter, { webSiteId: { $exists: true } });
        assert.deepEqual(options, { projection: { _id: 1 } });
        return legacyDocument;
    });
    return t.mock.method(collection, "dropIndex", async name => {
        assert.equal(name, legacyProfileIndex.name);
        if (dropError) throw dropError;
    });
}

test("Retira exactamente el índice de perfiles obsoleto con el reemplazo único y sin documentos legados", async t => {
    const drop = mockProfileIndexes(t, [
        { name: "_id_", key: { _id: 1 }, unique: true },
        currentProfileIndex,
        legacyProfileIndex,
    ]);
    assert.equal(await retireLegacyWithdrawalProfileIndex(), true);
    assert.equal(drop.mock.callCount(), 1);
});

test("El arranque es idempotente si ya falta el índice obsoleto", async t => {
    const drop = mockProfileIndexes(t, [currentProfileIndex]);
    assert.equal(await retireLegacyWithdrawalProfileIndex(), false);
    assert.equal(drop.mock.callCount(), 0);
});

test("Conserva el índice obsoleto si falta un reemplazo único completo", async t => {
    for (const [description, replacement] of [
        ["ausente", null],
        ["sin unicidad", { ...currentProfileIndex, unique: false }],
        ["con clave distinta", { ...currentProfileIndex, key: { websiteUsernameId: 1 } }],
        ["parcial", { ...currentProfileIndex, partialFilterExpression: { websiteUsernameId: { $type: "string" } } }],
        ["disperso", { ...currentProfileIndex, sparse: true }],
    ]) {
        await t.test(description, async t => {
            const drop = mockProfileIndexes(t, [legacyProfileIndex, ...(replacement ? [replacement] : [])]);
            await assert.rejects(retireLegacyWithdrawalProfileIndex());
            assert.equal(drop.mock.callCount(), 0);
        });
    }
});

test("No retira otro índice si solo coincide su nombre con el obsoleto", async t => {
    const differentIndex = { ...legacyProfileIndex, key: { clientId: 1, websiteUserName: 1 } };
    const drop = mockProfileIndexes(t, [differentIndex, currentProfileIndex]);
    await assert.rejects(retireLegacyWithdrawalProfileIndex(), /CUSTOMER_PROFILE_INDEX_MIGRATION_REQUIRED/);
    assert.equal(drop.mock.callCount(), 0);
});

test("Conserva el índice obsoleto cuando todavía existen perfiles con webSiteId", async t => {
    const drop = mockProfileIndexes(t, [legacyProfileIndex, currentProfileIndex], { _id: "legacy-profile" });
    await assert.rejects(retireLegacyWithdrawalProfileIndex());
    assert.equal(drop.mock.callCount(), 0);
});

test("Tolera que otra instancia retire primero el índice obsoleto", async t => {
    const error = Object.assign(new Error("index not found"), { code: 27, codeName: "IndexNotFound" });
    const drop = mockProfileIndexes(t, [legacyProfileIndex, currentProfileIndex], null, error);
    assert.equal(await retireLegacyWithdrawalProfileIndex(), false);
    assert.equal(drop.mock.callCount(), 1);
});

test("Propaga un fallo de retiro distinto de índice ausente", async t => {
    const error = Object.assign(new Error("not authorized"), { code: 13, codeName: "Unauthorized" });
    const drop = mockProfileIndexes(t, [legacyProfileIndex, currentProfileIndex], null, error);
    await assert.rejects(retireLegacyWithdrawalProfileIndex(), error);
    assert.equal(drop.mock.callCount(), 1);
});
