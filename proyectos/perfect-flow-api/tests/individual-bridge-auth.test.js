import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import {
    requireBridgeAdmin,
    requireInfrastructure,
    requireInternalBackoffice,
} from "../src/backoffice/internalAuth.js";

const infrastructureKey = "f".repeat(64);
const merchantKey = "a".repeat(64);
const previous = process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;

const request = ({ secret, clientId = "1", body = {}, query = {} }) => ({
    body,
    query,
    get(name) {
        if (name === "X-Backoffice-Secret") return secret;
        if (name === "X-Backoffice-Client-Id") return clientId;
        return undefined;
    },
});
const response = () => ({
    statusCode: 200,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(value) {
        this.body = value;
        return this;
    },
});
const check = (fn, req) =>
    new Promise((resolve) => {
        const res = response();
        const next = (error) => resolve({ error, res, req, passed: !error });
        const returned = fn(req, res, next);
        if (res.statusCode >= 400) resolve({ res, req, passed: false });
        if (returned?.then)
            returned.then(() => {
                if (res.statusCode >= 400) resolve({ res, req, passed: false });
            });
    });

test("infrastructure may provision; a merchant cannot", async () => {
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = infrastructureKey;
    const admin = await check(requireBridgeAdmin, request({ secret: infrastructureKey }));
    assert.equal(admin.req.backofficeAuthScope, "infrastructure");
    assert.equal(
        (await check(requireBridgeAdmin, request({ secret: merchantKey }))).res.statusCode,
        403,
    );
    const forbidden = response();
    requireInfrastructure({ backofficeAuthScope: "merchant" }, forbidden, () => {});
    assert.equal(forbidden.statusCode, 403);
});

test("valid individual secret is restricted to its own clientId and revoked secrets fail", async () => {
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = infrastructureKey;
    const original = BackofficeBridgeCredential.findOne;
    let active = true;
    BackofficeBridgeCredential.findOne = (criteria) => ({
        select: async () =>
            criteria.clientId === "1" && active
                ? {
                      clientId: "1",
                      secretHash: createHash("sha256").update(merchantKey).digest("hex"),
                  }
                : null,
    });
    try {
        const permitted = await check(
            requireInternalBackoffice,
            request({ secret: merchantKey, body: { clientId: "1" } }),
        );
        assert.equal(permitted.req.backofficeAuthScope, "merchant");
        assert.equal(permitted.req.backofficeClientId, "1");
        const crossTenant = await check(
            requireInternalBackoffice,
            request({ secret: merchantKey, query: { clientId: "2" } }),
        );
        assert.equal(crossTenant.res.statusCode, 403);
        const wrongHeader = await check(
            requireInternalBackoffice,
            request({ secret: merchantKey, clientId: "2" }),
        );
        assert.equal(wrongHeader.res.statusCode, 403);
        active = false;
        const revoked = await check(
            requireInternalBackoffice,
            request({ secret: merchantKey, query: { clientId: "1" } }),
        );
        assert.equal(revoked.res.statusCode, 403);
    } finally {
        BackofficeBridgeCredential.findOne = original;
        if (previous === undefined) delete process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
        else process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET = previous;
    }
});
