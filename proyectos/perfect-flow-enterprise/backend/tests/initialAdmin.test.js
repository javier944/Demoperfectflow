import test from "node:test";
import assert from "node:assert/strict";
import { ensureAdministrator } from "../src/services/initialAdmin.service.js";

test("Un administrador con otro nombre ya satisface el alta inicial, incluso si está inactivo", async () => {
    for (const active of [true, false]) {
        const model = {
            init: async () => {},
            findOne(filter) {
                assert.deepEqual(filter, { role: "admin" });
                return { select: () => ({ lean: async () => ({ active }) }) };
            },
        };
        await ensureAdministrator({ model });
    }
});
