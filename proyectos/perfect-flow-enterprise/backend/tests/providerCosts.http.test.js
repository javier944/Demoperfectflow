import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";

process.env.ENTERPRISE_JWT_SECRET = "provider-costs-test-secret-never-production-1234567890";
process.env.DOTENV_CONFIG_PATH = "NO_CARGAR_CREDENCIALES.env";

test("HTTP interno: GET administrador/auditor, PUT solo administrador, comercio y versión explícitos", async t => {
    const { default: app } = await import("../src/app.js");
    const { default: AdminUser } = await import("../src/models/AdminUser.js");
    const { default: MerchantCompany } = await import("../src/models/MerchantCompany.js");
    const { default: ProviderCostRate } = await import("../src/models/ProviderCostRate.js");
    const { default: BillingRate } = await import("../src/models/BillingRate.js");
    const { default: ProviderBillingAttempt } = await import("../src/models/source/ProviderBillingAttempt.js");
    const { default: BillingEvent } = await import("../src/models/source/BillingEvent.js");
    const actors = [
        { _id: "507f1f77bcf86cd799439011", role: "admin", username: "admin-fixture" },
        { _id: "507f1f77bcf86cd799439012", role: "auditor", username: "auditor-fixture" },
        { _id: "507f1f77bcf86cd799439013", role: "systems", username: "systems-fixture" }
    ];
    const tokens = Object.fromEntries(actors.map(user => [user.role, jwt.sign({
        sub: user._id, version: 0, mfa: true, purpose: "access"
    }, process.env.ENTERPRISE_JWT_SECRET, { issuer: "perfect-flow-enterprise", audience: "perfect-flow-admin", algorithm: "HS256" })]));
    t.mock.method(AdminUser, "findOne", filter => ({ lean: async () => {
        const user = actors.find(actor => actor._id === String(filter._id));
        return user && { ...user, active: true, tokenVersion: 0, mfaEnabled: true };
    } }));
    t.mock.method(MerchantCompany, "exists", async filter => filter.clientId === "1");
    const rates = [];
    const match = (row, filter) => Object.entries(filter).every(([field, value]) => row[field] === value);
    t.mock.method(ProviderCostRate, "findOne", filter => ({ sort: () => ({ lean: async () =>
        rates.filter(row => match(row, filter)).sort((a, b) => b.version - a.version)[0] || null }) }));
    t.mock.method(ProviderCostRate, "create", async row => { rates.push(row); return row; });
    t.mock.method(ProviderCostRate, "find", filter => ({ select: () => ({ lean: async () => rates.filter(row => match(row, filter)) }) }));
    t.mock.method(BillingRate, "find", () => ({ select: () => ({ lean: async () => [] }) }));
    t.mock.method(ProviderBillingAttempt, "aggregate", async () => []);
    t.mock.method(BillingEvent, "aggregate", async () => []);
    const server = await new Promise(resolve => {
        const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    const query = "/api/provider-costs?clientId=1&startDate=2026-12-01&endDate=2026-12-02";
    const data = { clientId: "1", provider: "verificamex", service: "fiscal_rfc_validation", unitCostUsd: 0.012345, expectedVersion: 0 };
    const request = async (role, method, route, body) => {
        const response = await fetch(base + route, {
            method, headers: { ...(role ? { Authorization: "Bearer " + tokens[role] } : {}), "Content-Type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, data: await response.json() };
    };
    try {
        assert.equal((await request(null, "GET", query)).status, 401);
        assert.equal((await request("systems", "GET", query)).status, 403);
        assert.equal((await request("auditor", "PUT", "/api/provider-costs", data)).status, 403);
        const saved = await request("admin", "PUT", "/api/provider-costs", data);
        assert.equal(saved.status, 200);
        assert.equal(saved.data.data.version, 1);
        assert.equal(saved.data.data.unitCostUsd, 0.012345);
        assert.equal(rates.length, 1);
        assert.equal((await request("admin", "PUT", "/api/provider-costs", data)).status, 409);
        const returned = await request("auditor", "GET", query);
        assert.equal(returned.status, 200);
        const rate = returned.data.data.rows.find(row => row.service === "fiscal_rfc_validation").rate;
        assert.equal(rate.unitCostUsd, 0.012345);
        assert.equal(returned.data.data.rows[0].estimatedCostUsd, null);
        assert.equal((await request("admin", "GET", query.replace("clientId=1", "clientId=2"))).status, 404);
        assert.equal(rates.length, 1);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
