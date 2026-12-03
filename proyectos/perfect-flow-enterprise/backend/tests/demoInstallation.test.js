import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { parse } from "dotenv";
import MerchantCompany from "../src/models/MerchantCompany.js";
import MerchantDeployment from "../src/models/MerchantDeployment.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import { getDemoInstallation, generateDemoInstallation } from "../src/controllers/demoInstallation.controller.js";

const response = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    set() { return this; },
    json(payload) { this.payload = payload; return this; }
});
const key = "pfm_" + randomBytes(32).toString("hex");
const request = body => ({ body, user: { id: "admin", username: "admin" }, requestId: "fixture" });
const configuration = { demoOrigin: "http://localhost:5501", demoBackendUrl: "http://127.0.0.1:3000", existingApiKey: key };
const asQuery = value => ({ lean: async () => value });

test("la pantalla consulta exclusivamente cliente 1 y reutiliza la clave vigente sin rotarla", async () => {
    const originals = { company: MerchantCompany.findOne, deployment: MerchantDeployment.findOne, audit: AdminAuditLog.create, fetch: globalThis.fetch, mode: process.env.NODE_ENV, portal: process.env.LANDING_PORTAL_API_URL };
    let calls = 0;
    try {
        process.env.NODE_ENV = "development";
        process.env.LANDING_PORTAL_API_URL = "http://localhost:3001";
        MerchantCompany.findOne = filter => {
            assert.equal(filter.clientId, "1");
            return asQuery({ clientId: "1", active: true, credentialStatus: "active", credentialHash: createHash("sha256").update(key).digest("hex") });
        };
        MerchantDeployment.findOne = filter => {
            assert.equal(filter.clientId, "1");
            return asQuery({ clientId: "1", apiUrl: "http://127.0.0.1:4100", reportDatabase: "merchant1" });
        };
        AdminAuditLog.create = async () => ({});
        globalThis.fetch = async (url, options) => {
            calls++;
            assert.equal(url, "http://127.0.0.1:4100/api/v1/capabilities");
            assert.equal(options.headers["X-Client-Id"], "1");
            assert.equal(options.method, undefined);
            return Response.json({ success: true });
        };
        const status = response();
        await getDemoInstallation(request({}), status);
        assert.equal(status.payload.data.clientId, "1");
        const wrong = response();
        await generateDemoInstallation(request({ ...configuration, clientId: "2" }), wrong);
        assert.equal(wrong.statusCode, 400);
        assert.equal(calls, 0);
        const success = response();
        await generateDemoInstallation(request(configuration), success);
        assert.equal(success.payload.success, true);
        assert.equal(parse(success.payload.data.files["client-demo-backend"]).PERFECT_FLOW_CLIENT_ID, "1");
        assert.equal(calls, 1);
    } finally {
        MerchantCompany.findOne = originals.company; MerchantDeployment.findOne = originals.deployment;
        AdminAuditLog.create = originals.audit; globalThis.fetch = originals.fetch;
        for (const [name, value] of [["NODE_ENV", originals.mode], ["LANDING_PORTAL_API_URL", originals.portal]]) {
            if (value === undefined) delete process.env[name]; else process.env[name] = value;
        }
    }
});