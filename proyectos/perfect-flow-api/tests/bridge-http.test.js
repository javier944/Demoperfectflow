import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import app from "../src/app.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import ProcessorAuthorization from "../src/models/ProcessorAuthorization.js";
const adminSecret = "c".repeat(64);
const merchantSecret = "d".repeat(64);
const clientId = "1";
const hash = createHash("sha256").update(merchantSecret).digest("hex");
test("end-to-end bridge activation, scope checks and revocation over HTTP", async () => {
    const saved = process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
    const original = {
        findOne: BackofficeBridgeCredential.findOne,
        findOneAndUpdate: BackofficeBridgeCredential.findOneAndUpdate,
        updateOne: BackofficeBridgeCredential.updateOne,
        processorsFind: ProcessorAuthorization.find,
    };
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = adminSecret;
    let record = null;
    BackofficeBridgeCredential.findOne = (criteria) => ({
        // Match the database filter, including active:true after revocation.

        select: async () =>
            criteria.clientId === clientId &&
            (criteria.active === undefined || record?.active === criteria.active)
                ? record
                : null,
    });
    BackofficeBridgeCredential.findOneAndUpdate = async ({ clientId: requested }, changes) => {
        assert.equal(requested, clientId);
        record = {
            clientId,
            active: true,
            secretHash: changes.$set.secretHash,
            version: 1,
        };
        return record;
    };
    BackofficeBridgeCredential.updateOne = async () => {
        record.active = false;
        return {
            matchedCount: 1,
        };
    };
    ProcessorAuthorization.find = (criteria) => {
        assert.deepEqual(criteria, {
            clientId,
        });
        return {
            sort: () => ({
                limit: () => ({
                    lean: async () => [
                        {
                            clientId,
                            paymentProcessor: "conekta",
                            status: "active",
                        },
                    ],
                }),
            }),
        };
    };
    const server = app.listen(0);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = (
        path,
        { method = "GET", secret = merchantSecret, tenant = clientId, body } = {},
    ) =>
        fetch(
            `${origin}${path}`,
            Object.assign(
                {},
                {
                    method,
                    headers: {
                        "Content-Type": "application/json",
                        "X-Backoffice-Secret": secret,
                        "X-Backoffice-Client-Id": tenant,
                    },
                },
                body === undefined
                    ? {}
                    : {
                          body: JSON.stringify(body),
                      },
            ),
        );
    try {
        const forbidden = await request("/internal/backoffice/bridge-credentials/1", {
            method: "PUT",
            body: {
                secret: merchantSecret,
            },
        });
        assert.equal(forbidden.status, 403);
        const activated = await request("/internal/backoffice/bridge-credentials/1", {
            method: "PUT",
            secret: adminSecret,
            body: {
                secret: merchantSecret,
            },
        });
        assert.equal(activated.status, 200);
        assert.equal((await activated.json()).code, "BRIDGE_CREDENTIAL_ACTIVATED");

        // The same encrypted Enterprise credential can be retried safely.
        const repeated = await request("/internal/backoffice/bridge-credentials/1", {
            method: "PUT",
            secret: adminSecret,
            body: {
                secret: merchantSecret,
            },
        });
        assert.equal(repeated.status, 200);
        assert.equal((await repeated.json()).code, "BRIDGE_CREDENTIAL_ACTIVE");
        const own = await request("/internal/backoffice/processors?clientId=1");
        assert.equal(own.status, 200);
        assert.equal((await own.json()).data[0].paymentProcessor, "conekta");
        const other = await request("/internal/backoffice/processors?clientId=2");
        assert.equal(other.status, 403);
        const grantSelf = await request("/internal/backoffice/processors", {
            method: "PUT",
            body: {
                clientId,
                paymentProcessor: "conekta",
                status: "active",
            },
        });
        assert.equal(grantSelf.status, 403);
        const revoked = await request("/internal/backoffice/bridge-credentials/1", {
            method: "DELETE",
            secret: adminSecret,
        });
        assert.equal(revoked.status, 200);
        const after = await request("/internal/backoffice/processors?clientId=1");
        assert.equal(after.status, 403);
    } finally {
        await new Promise((resolve) => server.close(resolve));
        BackofficeBridgeCredential.findOne = original.findOne;
        BackofficeBridgeCredential.findOneAndUpdate = original.findOneAndUpdate;
        BackofficeBridgeCredential.updateOne = original.updateOne;
        ProcessorAuthorization.find = original.processorsFind;
        if (saved === undefined) delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
        else process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = saved;
    }
});
