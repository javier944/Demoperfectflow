import test from "node:test";
import assert from "node:assert/strict";
import { getMerchantPldKey } from "../src/services/merchantPldKey.service.js";

test("la clave PLD conserva las evidencias durante rotaciones y es distinta por comercio y entorno", async () => {
    const previous = process.env.ENTERPRISE_SECRETS_MASTER_KEY;
    process.env.ENTERPRISE_SECRETS_MASTER_KEY = "ab".repeat(32);
    const rows = new Map();
    const key = scope => scope.clientId + "/" + scope.environment;
    const model = {
        findOne(scope) { return { lean: async () => rows.get(key(scope)) || null }; },
        findOneAndUpdate(scope, update) {
            return { lean: async () => {
                if (!rows.has(key(scope))) rows.set(key(scope), update.$setOnInsert);
                return rows.get(key(scope));
            } };
        }
    };
    try {
        const first = await getMerchantPldKey("1", "development", model);
        assert.match(first, /^[a-f0-9]{64}$/);
        assert.equal(await getMerchantPldKey("1", "development", model), first);
        assert.notEqual(await getMerchantPldKey("2", "development", model), first);
        assert.notEqual(await getMerchantPldKey("1", "production", model), first);
        assert.ok(!JSON.stringify([...rows.values()]).includes(first));
    } finally {
        if (previous === undefined) delete process.env.ENTERPRISE_SECRETS_MASTER_KEY; else process.env.ENTERPRISE_SECRETS_MASTER_KEY = previous;
    }
});
