import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import MerchantDeployment from "../src/models/MerchantDeployment.js";
import MerchantCompany from "../src/models/MerchantCompany.js";
import BillingEvent from "../src/models/source/BillingEvent.js";
import { encryptBackofficeSecret } from "../src/services/backofficeSecrets.service.js";
import { callPerfectFlow } from "../src/services/perfectFlow.service.js";
import { initializeDeploymentRegistry, closeDeploymentPools, resolveDeployment, configureDeployment, reportIdentity, serviceOrigin, reportModel, withClientReportSource, listReportClients } from "../src/services/merchantDeployment.service.js";

const query = value => ({ select() { return this; }, lean: async () => value });
test("Las URI identifican la base sin depender de la contraseña y las URL no contienen credenciales ni rutas", () => {
    assert.equal(reportIdentity("mongodb+srv://read:one@example.mongodb.net/perfectflow").identity, reportIdentity("mongodb+srv://write:two@example.mongodb.net/perfectflow").identity);
    assert.notEqual(reportIdentity("mongodb+srv://read:one@example.mongodb.net/perfectflow").identity, reportIdentity("mongodb+srv://read:one@other.mongodb.net/perfectflow").identity);
    assert.notEqual(reportIdentity("mongodb+srv://read:one@example.mongodb.net/other").identity, reportIdentity("mongodb+srv://read:one@example.mongodb.net/perfectflow").identity);
    assert.throws(() => reportIdentity("mongodb+srv://read:one@example.mongodb.net/"), { code: "INVALID_REPORT_URI" });
    assert.equal(serviceOrigin("http://127.0.0.1:4000/"), "http://127.0.0.1:4000");
    assert.throws(() => serviceOrigin("http://example.org"), { code: "INVALID_DEPLOYMENT_URL" });
    assert.throws(() => serviceOrigin("https://user:password@example.org"), { code: "INVALID_DEPLOYMENT_URL" });
});

test("Cien despliegues: rutas y fuentes independientes, conexiones acotadas, sin volver a la API de otro comercio", async () => {
    const original = { findOne: MerchantDeployment.findOne, exists: MerchantDeployment.exists, findCompany: MerchantCompany.find, open: mongoose.createConnection, fetch: globalThis.fetch, key: process.env.ENTERPRISE_SECRETS_MASTER_KEY, env: process.env.NODE_ENV, legacy: process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON };
    const records = new Map();
    let activeConnections = 0, maximumConnections = 0;
    try {
        process.env.ENTERPRISE_SECRETS_MASTER_KEY = "a".repeat(64);
        process.env.NODE_ENV = "development";
        process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = "{}";
        for (let n = 1; n <= 100; n++) {
            const clientId = String(n);
            records.set(clientId, { clientId, environment: "development", apiUrl: `https://api-${n}.example.org`, reportingUri: encryptBackofficeSecret(`mongodb+srv://report:synthetic@db-${n}.mongodb.net/perfectflow`), infrastructureSecret: encryptBackofficeSecret(n.toString(16).padStart(64, "0")), updatedAt: new Date(0) });
        }
        MerchantDeployment.findOne = filter => query(records.get(filter.clientId));
        MerchantDeployment.exists = async () => ({ _id: "exists" });
        MerchantCompany.find = () => query([...records.keys()].map(clientId => ({ clientId })));
        mongoose.createConnection = () => {
            const connection = { models: {}, readyState: 0, async openUri(uri) { this.client = new URL(uri).hostname; this.name = "perfectflow"; this.readyState = 1; activeConnections++; maximumConnections = Math.max(maximumConnections, activeConnections); this.db = { admin: () => ({ command: async () => ({ authInfo: { authenticatedUserPrivileges: [{ resource: { db: "perfectflow" }, actions: ["find"] }] } }) }) }; return this; }, async close() { if (this.readyState === 1) activeConnections--; this.readyState = 0; }, model(name) { return this.models[name] = { client: this.client }; } };
            return connection;
        };
        globalThis.fetch = async (target, options) => {
            const n = Number(new URL(target).hostname.match(/^api-(\d+)/)[1]);
            assert.equal(options.headers["X-Backoffice-Secret"], n.toString(16).padStart(64, "0"));
            return Response.json({ success: true, code: "OK", data: { clientId: String(n) } });
        };
        initializeDeploymentRegistry();
        const clients = await listReportClients();
        assert.equal(clients.length, 100);
        for (const clientId of clients) {
            const result = await callPerfectFlow(`/processors?clientId=${clientId}`);
            assert.equal(result.data.clientId, clientId);
            await withClientReportSource(clientId, async () => assert.equal(reportModel(BillingEvent).client, `db-${clientId}.mongodb.net`));
        }
        await Promise.all(["1", "100"].map(id => withClientReportSource(id, async () => { await Promise.resolve(); assert.equal(reportModel(BillingEvent).client, `db-${id}.mongodb.net`); })));
        assert.ok(maximumConnections <= 12);
        await assert.rejects(resolveDeployment("101"), { code: "DEPLOYMENT_NOT_CONFIGURED" });
        await assert.rejects(callPerfectFlow("/processors"), { code: "DEPLOYMENT_CLIENT_REQUIRED" });
        await assert.rejects(callPerfectFlow("/processors?clientId=1", { body: { clientId: "2" } }), { code: "DEPLOYMENT_CLIENT_MISMATCH" });
    } finally {
        await closeDeploymentPools();
        MerchantDeployment.findOne = original.findOne; MerchantDeployment.exists = original.exists; MerchantCompany.find = original.findCompany; mongoose.createConnection = original.open; globalThis.fetch = original.fetch;
        for (const [k, v] of [["ENTERPRISE_SECRETS_MASTER_KEY", original.key], ["NODE_ENV", original.env], ["BACKOFFICE_PROVISIONING_TARGETS_JSON", original.legacy]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    assert.equal(activeConnections, 0);
});

test("Antes de registrar se comprueban roles de solo lectura, identidad de la base y propietario de la API", async () => {
    const original = { list: MerchantDeployment.find, find: MerchantDeployment.findOne, exists: MerchantDeployment.exists, update: MerchantDeployment.findOneAndUpdate, company: MerchantCompany.exists, open: mongoose.createConnection, fetch: globalThis.fetch, key: process.env.ENTERPRISE_SECRETS_MASTER_KEY, env: process.env.NODE_ENV };
    const uri = "mongodb+srv://read:synthetic@client-3.mongodb.net/perfectflow";
    const body = { environment: "development", apiUrl: "https://client-3.example.org", backofficeUrl: "https://backoffice-3.example.org", reportingUri: uri, infrastructureSecret: "b".repeat(64) };
    let writes = 0, identity = "incorrect", owner = "3", role = "find";
    try {
        process.env.NODE_ENV = "development";
        process.env.ENTERPRISE_SECRETS_MASTER_KEY = "a".repeat(64);
        MerchantDeployment.findOne = () => query(null);
        MerchantDeployment.find = () => query([]);
        MerchantDeployment.exists = async () => null;
        MerchantCompany.exists = async () => ({ _id: "3" });
        MerchantDeployment.findOneAndUpdate = (_filter, update) => { writes++; return query({ ...update.$set, clientId: "3" }); };
        mongoose.createConnection = () => ({ async openUri() { this.name = "perfectflow"; this.readyState = 1; this.db = { admin: () => ({ command: async () => ({ authInfo: { authenticatedUserPrivileges: [{ resource: { db: "perfectflow" }, actions: [role] }] } }) }) }; }, async close() { this.readyState = 0; } });
        globalThis.fetch = async () => Response.json({ success: true, code: "BRIDGE_CONNECTED", data: { scope: "infrastructure", databaseIdentity: identity, deploymentClientId: owner } });
        await assert.rejects(configureDeployment("3", body, "admin"), { code: "DEPLOYMENT_DATABASE_MISMATCH" });
        identity = reportIdentity(uri).identity; owner = "other";
        await assert.rejects(configureDeployment("3", body, "admin"), { code: "DEPLOYMENT_CLIENT_MISMATCH" });
        owner = "3"; role = "insert";
        await assert.rejects(configureDeployment("3", body, "admin"), { code: "DEPLOYMENT_REPORT_CONNECTION_FAILED" });
        assert.equal(writes, 0);
        role = "find";
        const aws = { awsLivenessStreamRoleArn: "arn:aws:iam::123456789012:role/Client3Capture", awsProfile: "pf-client3" };
        const internalServices = { internalOcrUrl: "http://127.0.0.1:4020", internalLivenessUrl: "http://127.0.0.1:4022" };
        const configured = await configureDeployment("3", { ...body, ...aws, ...internalServices }, "admin");
        assert.equal(configured.configured, true);
        assert.equal(configured.reportDatabase, "perfectflow");
        assert.equal(configured.reportingUri, undefined);
        assert.equal(configured.infrastructureSecret, undefined);
        assert.equal(configured.awsLiveness.awsLivenessStreamRoleArn, aws.awsLivenessStreamRoleArn);
        assert.equal(configured.awsLiveness.awsProfile, aws.awsProfile);
        assert.equal(configured.awsLiveness.awsLivenessCaptureEnabled, false);
        assert.deepEqual(configured.internalServices, internalServices);
        assert.equal(writes, 1);
        MerchantDeployment.findOne = () => query({ ...body, ...configured.awsLiveness, ...configured.internalServices });
        const preserved = await configureDeployment("3", body, "admin");
        assert.deepEqual(preserved.awsLiveness, configured.awsLiveness);
        assert.deepEqual(preserved.internalServices, internalServices);
        MerchantDeployment.findOne = () => query(null);
        const legacy = process.env.PERFECT_FLOW_INTERNAL_URL;
        try {
            delete process.env.PERFECT_FLOW_INTERNAL_URL;
            const firstLocal = await configureDeployment("3", { ...body, apiUrl: "http://127.0.0.1:4000" }, "admin");
            assert.equal(firstLocal.apiUrl, "http://127.0.0.1:4000");
        } finally {
            if (legacy === undefined) delete process.env.PERFECT_FLOW_INTERNAL_URL;
            else process.env.PERFECT_FLOW_INTERNAL_URL = legacy;
        }
    } finally {
        MerchantDeployment.find = original.list; MerchantDeployment.findOne = original.find; MerchantDeployment.exists = original.exists; MerchantDeployment.findOneAndUpdate = original.update; MerchantCompany.exists = original.company; mongoose.createConnection = original.open; globalThis.fetch = original.fetch;
        for (const [k, v] of [["ENTERPRISE_SECRETS_MASTER_KEY", original.key], ["NODE_ENV", original.env]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
});
