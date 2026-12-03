import mongoose from "mongoose";
import { demoLabTargetMatches } from "../src/config/demoLab.js";
import test from "node:test";
import assert from "node:assert/strict";
import { requireBridgeAdmin, requireInfrastructure, requireInternalBackoffice } from "../src/backoffice/internalAuth.js";
import { clientApiKey } from "../src/middlewares/clientApiKey.js";
const response = () => ({ locals: {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test("Una API dedicada limita el aprovisionamiento y las consultas a su comercio", async () => {
    const owner = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    const original = process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET;
    try {
        process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "merchant-one";
        process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = "a".repeat(64);
        const request = { params: { clientId: "merchant-one" }, get: () => process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET };
        let continued = false;
        requireBridgeAdmin(request, response(), () => { continued = true; });
        assert.equal(continued, true);
        const rejected = response();
        requireBridgeAdmin({ ...request, params: { clientId: "merchant-two" } }, rejected, () => assert.fail("Comercio ajeno"));
        assert.equal(rejected.statusCode, 403);
        const report = response();
        await requireInternalBackoffice({ ...request, query: { clientId: "merchant-two" } }, report, () => assert.fail("Fuente ajena"));
        assert.equal(report.statusCode, 403);
        const commercial = response();
        await clientApiKey({ get: header => header === "X-Client-Id" ? "merchant-two" : "fake" }, commercial, () => assert.fail("Comercio ajeno"));
        assert.equal(commercial.statusCode, 403);
    } finally {
        if (owner === undefined) delete process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID; else process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = owner;
        if (original === undefined) delete process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET; else process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = original;
    }
});

test("la configuración de Demo no se activa para la API dedicada del cliente 2", () => {
    const keys = ["PERFECT_FLOW_DEPLOYMENT_CLIENT_ID", "DEMO_LAB_RESET_CLIENT_ID", "DEMO_LAB_RESET_DB_NAME", "MONGO_URI"];
    const originals = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const name = mongoose.connection.name;
    try {
        process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "2";
        process.env.DEMO_LAB_RESET_CLIENT_ID = "2";
        process.env.DEMO_LAB_RESET_DB_NAME = "merchant2";
        process.env.MONGO_URI = "mongodb://localhost/merchant2";
        mongoose.connection.name = "merchant2";
        assert.equal(demoLabTargetMatches("2"), false);
        process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "1";
        process.env.DEMO_LAB_RESET_CLIENT_ID = "1";
        assert.equal(demoLabTargetMatches("1"), true);
    } finally {
        mongoose.connection.name = name;
        for (const key of keys) {
            if (originals[key] === undefined) delete process.env[key]; else process.env[key] = originals[key];
        }
    }
});