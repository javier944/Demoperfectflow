import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import MerchantCompany from "../src/models/MerchantCompany.js";
import MerchantBackofficeSecret from "../src/models/MerchantBackofficeSecret.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";
import { generateBackofficeSecrets } from "../src/controllers/backofficeSecrets.controller.js";
import { verifyClientReportingSecret } from "../src/middlewares/commercialInternal.middleware.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const response = () => ({ headers: {}, set(key, value) { this.headers[key] = value; return this; }, status(code) { this.statusCode = code; return this; }, json(value) { this.data = value; return this; } });
const query = value => ({ select() { return this; }, lean: async () => value });

test("Paquete inicial de cada comercio: API pfm, JWT, puente, reportes y MFA", async () => {
    const original = { companyFind: MerchantCompany.findOne, companyUpdate: MerchantCompany.updateOne, secretFind: MerchantBackofficeSecret.findOne, secretUpdate: MerchantBackofficeSecret.updateOne, audit: AdminAuditLog.create, fetch: globalThis.fetch, key: process.env.ENTERPRISE_SECRETS_MASTER_KEY };
    const companies = new Map(["1", "2"].map(clientId => [clientId, { _id: clientId, clientId, active: true, credentialStatus: "not_issued" }]));
    const secrets = new Map();
    const audits = [];
    const upstream = [];
    try {
        process.env.ENTERPRISE_SECRETS_MASTER_KEY = "a".repeat(64);
        MerchantCompany.findOne = filter => query(companies.get(filter.clientId));
        MerchantCompany.updateOne = async (filter, update) => { Object.assign(companies.get(filter._id), update.$set); return { matchedCount: 1 }; };
        MerchantBackofficeSecret.findOne = filter => query(secrets.get(filter.clientId));
        MerchantBackofficeSecret.updateOne = async (filter, update) => { secrets.set(filter.clientId, { ...secrets.get(filter.clientId), ...update.$set }); return { matchedCount: 1 }; };
        AdminAuditLog.create = async entry => { audits.push(entry); };
        globalThis.fetch = async (url, options) => { upstream.push({ path: new URL(url).pathname, method: options.method }); return Response.json({ success: true, code: "OK" }); };
        const request = (clientId, body) => ({ params: { clientId }, body, user: { id: "admin", username: "admin" }, requestId: "fixture" });
        const first = response();
        await generateBackofficeSecrets(request("1", { includeApiKey: true }), first);
        const second = response();
        await generateBackofficeSecrets(request("2", { includeApiKey: true }), second);
        assert.equal(first.statusCode, 201);
        assert.equal(second.statusCode, 201);
        const a = first.data.data, b = second.data.data;
        assert.match(a.PERFECT_FLOW_API_KEY, /^pfm_[a-f0-9]{64}$/);
        assert.equal(a.PERFECT_FLOW_CLIENT_ID, "1");
        for (const field of ["BACKOFFICE_JWT_SECRET", "BACKOFFICE_CLIENT_BRIDGE_SECRET", "ENTERPRISE_REPORTING_SECRET", "MFA_ENCRYPTION_KEY", "PERFECT_FLOW_API_KEY"]) {
            assert.notEqual(a[field], b[field]);
            assert.ok(!JSON.stringify(audits).includes(a[field]));
        }
        assert.equal(companies.get("1").credentialHash, hash(a.PERFECT_FLOW_API_KEY));
        assert.equal(secrets.get("1").reportingSecretHash, hash(a.ENTERPRISE_REPORTING_SECRET));
        assert.equal(upstream.length, 4);
        const repeat = response();
        await generateBackofficeSecrets(request("1", { includeApiKey: true }), repeat);
        assert.equal(repeat.statusCode, 409);
        assert.equal(upstream.length, 4);
        const rotated = response();
        await generateBackofficeSecrets(request("1", { includeApiKey: true, rotate: true, rotateApiKey: true }), rotated);
        assert.equal(rotated.statusCode, 201);
        assert.equal(rotated.data.data.MFA_ENCRYPTION_KEY, undefined);
        let accepted = false;
        const valid = response();
        await verifyClientReportingSecret({ params: { clientId: "2" }, get: () => b.ENTERPRISE_REPORTING_SECRET }, valid, () => { accepted = true; });
        assert.equal(accepted, true);
        const invalid = response();
        await verifyClientReportingSecret({ params: { clientId: "1" }, get: () => b.ENTERPRISE_REPORTING_SECRET }, invalid, () => assert.fail("La credencial no corresponde a este comercio"));
        assert.equal(invalid.statusCode, 401);
    } finally {
        MerchantCompany.findOne = original.companyFind;
        MerchantCompany.updateOne = original.companyUpdate;
        MerchantBackofficeSecret.findOne = original.secretFind;
        MerchantBackofficeSecret.updateOne = original.secretUpdate;
        AdminAuditLog.create = original.audit;
        globalThis.fetch = original.fetch;
        if (original.key === undefined) delete process.env.ENTERPRISE_SECRETS_MASTER_KEY; else process.env.ENTERPRISE_SECRETS_MASTER_KEY = original.key;
    }
});
