import test from "node:test";
import assert from "node:assert/strict";
import { parse } from "dotenv";
import { randomBytes } from "node:crypto";
import { prepareEnterpriseEnvironment, formatEnvironment, buildLandingEnvironment } from "../src/services/environmentFiles.service.js";
import { prepareInstallation, finishInstallation, validateAwsLivenessInstallation } from "../src/services/installationEnvironment.service.js";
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

test("Prepara AWS por comercio sin activar captura, copia únicamente identificadores no secretos y conserva metadatos previos", () => {
    const aws = {
        awsRegion: "us-east-1", awsLivenessRegion: "us-east-1",
        awsLivenessStreamRoleArn: "arn:aws:iam::123456789012:role/PerfectFlow/FaceLivenessDemo",
        awsProfile: "perfectflow", awsLivenessCaptureEnabled: false,
        AWS_ACCESS_KEY_ID: "synthetic-key", AWS_SECRET_ACCESS_KEY: "synthetic-secret", AWS_SESSION_TOKEN: "synthetic-token"
    };
    const first = prepareInstallation("1", "development", { ...configuration, ...aws });
    const env = parse(first.files["perfect-flow-api"]);
    assert.equal(env.AWS_REGION, "us-east-1");
    assert.equal(env.AWS_REKOGNITION_LIVENESS_REGION, "us-east-1");
    assert.equal(env.AWS_LIVENESS_STREAM_ROLE_ARN, aws.awsLivenessStreamRoleArn);
    assert.equal(env.AWS_LIVENESS_CAPTURE_ENABLED, "false");
    assert.equal(env.AWS_PROFILE, "perfectflow");
    for (const field of ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"]) assert.equal(env[field], undefined);
    const regenerated = prepareInstallation("1", "development", configuration, key(), first.awsLiveness);
    assert.equal(parse(regenerated.files["perfect-flow-api"]).AWS_LIVENESS_STREAM_ROLE_ARN, aws.awsLivenessStreamRoleArn);
    assert.equal(parse(regenerated.files["perfect-flow-api"]).AWS_PROFILE, "perfectflow");
    const cleared = prepareInstallation("1", "development", { ...configuration, awsLivenessStreamRoleArn: "", awsProfile: "" }, key(), first.awsLiveness);
    assert.equal(parse(cleared.files["perfect-flow-api"]).AWS_LIVENESS_STREAM_ROLE_ARN, undefined);
    assert.equal(parse(cleared.files["perfect-flow-api"]).AWS_PROFILE, undefined);
    const second = parse(prepareInstallation("2", "development", configuration).files["perfect-flow-api"]);
    assert.equal(second.AWS_LIVENESS_STREAM_ROLE_ARN, undefined);
    assert.equal(second.AWS_PROFILE, undefined);
    assert.equal(second.AWS_LIVENESS_CAPTURE_ENABLED, "false");
    const backoffice = parse(finishInstallation("1", "development", { ...configuration, ...aws }, creds())["perfect-flow-backoffice"]);
    assert.equal(backoffice.AWS_REGION, undefined);
});

test("Rechaza activación por aprovisionamiento, regiones no autorizadas, ARN incorrecto y perfiles de desarrollo en producción", () => {
    const invalid = input => assert.throws(() => validateAwsLivenessInstallation(input, "development"), { code: "INSTALLATION_CONFIG_INVALID" });
    invalid({ awsLivenessCaptureEnabled: true });
    invalid({ awsLivenessCaptureEnabled: "true" });
    invalid({ awsRegion: "us-east-2" });
    invalid({ awsLivenessRegion: "eu-west-1" });
    invalid({ awsLivenessStreamRoleArn: "arn:aws:iam::123456789012:user/NotARole" });
    invalid({ awsLivenessStreamRoleArn: "arn:aws:iam::123456789012:role/test\nAWS_SECRET_ACCESS_KEY=x" });
    invalid({ awsProfile: "one profile" });
    invalid({ awsProfile: { credentials: "invalid" } });
    assert.throws(() => validateAwsLivenessInstallation({ awsProfile: "perfectflow" }, "production"), { code: "INSTALLATION_CONFIG_INVALID" });
    const production = validateAwsLivenessInstallation({ awsLivenessStreamRoleArn: "arn:aws:iam::123456789012:role/PerfectFlowCapture" }, "production");
    assert.equal(production.awsProfile, "");
    assert.equal(production.awsLivenessCaptureEnabled, false);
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
        assert.equal(demo.DEMO_LAB_PAYMENT_PROCESSOR, "test");
        assert.equal(demo.DEMO_LAB_RISK_ENABLED, "true");
        assert.equal(scope.DEMO_LAB_RISK_ENABLED, "true");
        assert.equal(scope.DEMO_BANK_VALIDATION_PROVIDER, "verificamex");
        assert.equal(scope.DEMO_BANK_VALIDATION_SIMULATION, undefined);
        assert.equal(scope.DEMO_KYC_SIMULATION_USER_IDS, undefined);
        assert.equal(scope.DEMO_LAB_RESET_CLIENT_ID, "1");
        assert.equal(scope.DEMO_LAB_RESET_DB_NAME, "merchant1");
        assert.equal(scope.DEMO_LAB_DEDICATED, "false");
        assert.equal(scope.PERFECT_FLOW_INFRASTRUCTURE_SECRET, undefined);
        assert.throws(() => validateDemoInstallation("development", { ...deployment, clientId: "2" }, demoConfiguration));
        assert.throws(() => validateDemoInstallation("development", deployment, { ...demoConfiguration, clientId: "2" }));
        assert.throws(() => validateDemoInstallation("development", deployment, { ...demoConfiguration, demoPaymentProcessor: "bad processor!" }), { code: "DEMO_INSTALLATION_INVALID" });
        const realConfig = validateDemoInstallation("development", deployment, { ...demoConfiguration, demoPaymentProcessor: "merchant-processor-real" });
        assert.equal(parse(buildDemoInstallation(realConfig, "pfm_fixture")["client-demo-backend"]).DEMO_LAB_PAYMENT_PROCESSOR, "merchant-processor-real");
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
