import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "dotenv";
import { randomBytes } from "node:crypto";
import { prepareEnterpriseEnvironment, formatEnvironment, buildLandingEnvironment } from "../src/services/environmentFiles.service.js";
import { prepareInstallation, finishInstallation } from "../src/services/installationEnvironment.service.js";
import { validateDemoInstallation, buildDemoInstallation } from "../src/services/demoInstallation.service.js";

const uri = (user, db) => "mongodb+srv://" + user + ":fixture%24@sample.example.net/" + db;
const configuration = {
    apiMongoUri: uri("api", "merchant2"), reportingUri: uri("report", "merchant2"),
    backofficeMongoUri: uri("bo", "merchant2_bo"), apiUrl: "http://127.0.0.1:4000",
    apiPublicUrl: "http://127.0.0.1:4000", backofficeUrl: "http://127.0.0.1:4001",
    backofficeOrigin: "http://localhost:8081", enterpriseUrl: "http://127.0.0.1:4010"
};
const demoConfiguration = { apiPublicUrl: "http://127.0.0.1:4100", demoBackendUrl: "http://127.0.0.1:3000", demoOrigin: "http://localhost:5501" };
const key = () => randomBytes(32).toString("hex");
const creds = () => ({ BACKOFFICE_JWT_SECRET: key(), BACKOFFICE_CLIENT_BRIDGE_SECRET: key(), ENTERPRISE_REPORTING_SECRET: key(), MFA_ENCRYPTION_KEY: key(), PERFECT_FLOW_API_KEY: "pfm_fixture" });

test("Enterprise nuevo genera cuatro secretos independientes; el siguiente arranque conserva las claves", () => {
    const values = prepareEnterpriseEnvironment({ ENTERPRISE_MONGO_URI: uri("enterprise", "enterprise") });
    const keys = ["ENTERPRISE_JWT_SECRET", "ENTERPRISE_REPORTING_SECRET", "ENTERPRISE_SECRETS_MASTER_KEY", "MFA_ENCRYPTION_KEY"];
    assert.equal(new Set(keys.map(name => values[name])).size, 4);
    assert.deepEqual(parse(formatEnvironment(values)), values);
    assert.deepEqual(prepareEnterpriseEnvironment(values), values);
    assert.throws(() => prepareEnterpriseEnvironment({ ENTERPRISE_MONGO_URI: uri("enterprise", "enterprise") }, { MFA_ENCRYPTION_KEY: true }));
    assert.equal(parse(buildLandingEnvironment({ mongoUri: uri("landing", "landing"), enterpriseUrl: "http://127.0.0.1:4010", frontendUrl: "http://localhost:3001" })).LANDING_MONGO_URI, uri("landing", "landing"));
});

test("aprovisiona API, Backoffice e integración sin mezclar Demo", () => {
    const a = prepareInstallation("2", "development", configuration);
    const api = parse(a.files["perfect-flow-api"]);
    assert.equal(api.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID, "2");
    assert.equal(api.PERFECT_FLOW_INFRASTRUCTURE_SECRET, a.infrastructureSecret);
    assert.notEqual(api.PERFECT_FLOW_INFRASTRUCTURE_SECRET, api.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET);
    assert.equal(api.DEMO_LAB_RESET_CLIENT_ID, undefined);
    const files = finishInstallation("2", "development", configuration, creds());
    assert.equal(parse(files["perfect-flow-backoffice"]).BACKOFFICE_CLIENT_ID, "2");
    assert.equal(parse(files["client-integration"]).PERFECT_FLOW_CLIENT_ID, "2");
    assert.equal(files["client-demo-backend"], undefined);
    assert.throws(() => prepareInstallation("2", "development", { ...configuration, includeDemo: true }), /apartado del cliente 1/);
    assert.throws(() => finishInstallation("1", "development", { ...configuration, includeDemo: true }, creds()), /apartado del cliente 1/);
    const separate = prepareInstallation("1", "development", { ...configuration, apiUrl: "http://127.0.0.1:4100" });
    assert.equal(parse(separate.files["perfect-flow-api"]).PORT, "4100");
});

test("rechaza bases mezcladas y acepta producción con HTTPS", () => {
    assert.throws(() => prepareInstallation("2", "development", { ...configuration, backofficeMongoUri: configuration.apiMongoUri }));
    const prod = Object.fromEntries(Object.entries(configuration).map(([k,v]) => [k, typeof v === "string" && v.startsWith("http://") ? "https://" + k.toLowerCase() + ".example.com" : v]));
    const result = prepareInstallation("2", "production", { ...prod, verificamexApiKey: "fixture", webhookUrl: "https://api.example.com/webhooks/verificamex", webhookSecret: "whsec_Zml4dHVyZQ==" });
    assert.equal(parse(result.files["perfect-flow-api"]).NODE_ENV, "production");
});

test("Demo es exclusivo del despliegue del cliente 1, con archivos separados y portal corporativo", () => {
    const previous = process.env.LANDING_PORTAL_API_URL;
    try {
        process.env.LANDING_PORTAL_API_URL = "https://portal.example.com";
        const deployment = { clientId: "1", apiUrl: "http://127.0.0.1:4100", reportDatabase: "merchant1" };
        const config = validateDemoInstallation("development", deployment, demoConfiguration);
        const files = buildDemoInstallation(config, "pfm_fixture");
        const demo = parse(files["client-demo-backend"]);
        const scope = parse(files["demo-api-config"]);
        assert.equal(demo.PERFECT_FLOW_CLIENT_ID, "1");
        assert.equal(demo.PERFECT_FLOW_API_URL, deployment.apiUrl);
        assert.equal(demo.DEMO_PORTAL_API_URL, "https://portal.example.com");
        assert.equal(scope.DEMO_LAB_RESET_CLIENT_ID, "1");
        assert.equal(scope.DEMO_LAB_RESET_DB_NAME, "merchant1");
        assert.equal(scope.DEMO_LAB_DEDICATED, "false");
        assert.equal(scope.PERFECT_FLOW_INFRASTRUCTURE_SECRET, undefined);
        assert.throws(() => validateDemoInstallation("development", { ...deployment, clientId: "2" }, demoConfiguration));
        assert.throws(() => validateDemoInstallation("development", deployment, { ...demoConfiguration, clientId: "2" }));
    } finally {
        if (previous === undefined) delete process.env.LANDING_PORTAL_API_URL;
        else process.env.LANDING_PORTAL_API_URL = previous;
    }
});

test("desarrollo permite guardar la firma sin URL pública y no activa webhook sin firma", () => {
    const secret = "whsec_Zml4dHVyZQ==";
    const result = prepareInstallation("2", "development", { ...configuration, verificamexApiKey: "fixture", webhookSecret: secret });
    const env = parse(result.files["perfect-flow-api"]);
    assert.equal(env.VERIFICAMEX_WEBHOOK_SECRET, secret);
    assert.equal(env.VERIFICAMEX_WEBHOOK_URL, "");
    assert.throws(() => prepareInstallation("2", "development", { ...configuration, webhookUrl: "https://api.example.com/webhooks/verificamex" }), /clave de firma/);
    assert.throws(() => prepareInstallation("2", "development", { ...configuration, webhookSecret: "invalid" }), /whsec_/);
});