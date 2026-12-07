import test from "node:test";
import assert from "node:assert/strict";
import { customerPldPipeline, listPldCustomers } from "../src/services/pldCustomerList.service.js";

test("La lista PLD filtra antes de paginar y une sólo expedientes/sesiones del comercio", async () => {
    for (const identityStatus of ["all", "verified", "unverified"]) {
        const filter = { clientId: "merchant-test", websiteUsernameId: "player", identityStatus, page: 2 };
        const pipeline = customerPldPipeline(filter);
        assert.deepEqual(pipeline[0].$match, { clientId: filter.clientId, websiteUsernameId: "player" });
        assert.ok(pipeline.filter(stage => stage.$lookup).every(stage => stage.$lookup.pipeline[0].$match.clientId === filter.clientId));
        assert.deepEqual(pipeline.find(stage => stage.$lookup?.as === "identities").$lookup.pipeline[0].$match, { clientId: filter.clientId, status: "verified", providerMode: { $ne: "aws_only" } });
        assert.ok(pipeline.find(stage => stage.$set?.identityVerified).$set.identityVerified.$and.some(condition => JSON.stringify(condition).includes("$identity.providerId")));
        const stateMatch = pipeline.find(stage => stage.$match && Object.hasOwn(stage.$match, "identityVerified"));
        assert.equal(stateMatch?.$match.identityVerified, identityStatus === "all" ? undefined : identityStatus === "verified");
        assert.deepEqual(pipeline.at(-1).$facet.rows[1], { $skip: 30 });
        const row = { websiteUsernameId: "player", identityVerified: identityStatus === "verified" };
        const result = await listPldCustomers(filter, { aggregate: async stages => {
            assert.deepEqual(stages, pipeline);
            return [{ rows: [row], count: [{ total: 31 }] }];
        } });
        assert.deepEqual(result, { rows: [row], total: 31, page: 2, limit: 30 });
    }
});

test("La lista PLD vacía devuelve paginación consistente", async () => {
    assert.deepEqual(await listPldCustomers({ clientId: "merchant-test", page: 1, identityStatus: "unverified" },
        { aggregate: async () => [{ rows: [], count: [] }] }), { rows: [], total: 0, page: 1, limit: 30 });
});
