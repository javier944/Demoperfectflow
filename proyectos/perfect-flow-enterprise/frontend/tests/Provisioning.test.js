import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { openHtmlPage } from "./helpers/html-dom.js";

const frontend = fileURLToPath(new URL("..", import.meta.url));
const role = "arn:aws:iam::123456789012:role/FaceLivenessClient1";
const user = { id: "operator", username: "operador", role: "admin", mfaEnabled: true };
const response = data => ({
    ok: true, status: 200, headers: { get: () => "application/json" },
    json: async () => ({ success: true, code: "OK", data })
});
const local = {
    apiUrl: "http://127.0.0.1:4100", apiPublicUrl: "http://127.0.0.1:4100",
    backofficeUrl: "http://127.0.0.1:4101", backofficeOrigin: "http://localhost:8181",
    enterpriseUrl: "http://127.0.0.1:4010"
};
const registration = { awsRegion: "us-east-1", awsLivenessRegion: "us-east-1", awsLivenessStreamRoleArn: role, awsProfile: "perfectflow", awsLivenessCaptureEnabled: false };
const internalServicesFixture = { internalOcrUrl: "http://127.0.0.1:4020", internalLivenessUrl: "http://127.0.0.1:4022" };

function fixture(environment = "development", configured = false) {
    return async (url, options) => {
        const path = url.pathname;
        if (path === "/api/auth/ready") return response({ ready: true });
        if (path === "/api/auth/me") return response({ user });
        if (path === "/api/api-errors") return response({ rows: [], total: 0 });
        if (path.endsWith("/deployment/suggestions")) return response({ addresses: environment === "development" ? local : Object.fromEntries(Object.keys(local).map(key => [key, "https://" + key + ".example.org"])) });
        if (path.endsWith("/deployment")) return response({
            environment, configured,
            awsLiveness: configured ? registration : {},
            internalServices: configured ? (environment === "production" ? { internalOcrUrl: "https://ocr.example.org", internalLivenessUrl: "https://liveness.example.org" } : internalServicesFixture) : {}
        });
        if (path.endsWith("/backoffice-secrets")) return response(options.method === "POST"
            ? { bridgeStatus: "active", apiCredentialStatus: "active", files: {} }
            : { configured: false, apiCredentialStatus: "not_issued" });
        if (path.endsWith("/installation/prepare")) {
            const config = JSON.parse(options.body).configuration;
            const awsLiveness = Object.fromEntries(Object.keys(registration).map(key => [key, config[key]]));
            const internalServices = { internalOcrUrl: config.internalOcrUrl || "", internalLivenessUrl: config.internalLivenessUrl || "" };
            return response({
                infrastructureSecret: "synthetic",
                awsLiveness,
                internalServices,
                files: {
                    "perfect-flow-api": "SYNTHETIC=true",
                    "perfect-flow-ocr": "PERFECT_FLOW_OCR_PORT='4020'",
                    "perfect-flow-liveness": "PERFECT_FLOW_LIVENESS_PORT='4022'"
                }
            });
        }
        if (path.endsWith("/backoffice-superadmin")) return response({ configured: true, user: { username: "fixture", active: true } });
        if (path.endsWith("/provisioning")) return response({ enabled: true, modules: [], limits: { maxReportDays: 31, pageSize: 30 } });
        return response({});
    };
}

async function start(environment, configured) {
    const env = await openHtmlPage(frontend, "provisioning", { fixture: fixture(environment, configured), storage: new Map([["backoffice_token", "synthetic-token"]]) });
    const input = env.document.querySelector("#provisionClientId");
    input.value = "1";
    await input.closest("form").emit("submit");
    await env.flush();
    return env;
}

test("Aprovisionamiento local: el borrador y la activación conservan la región, el ARN y perfil no secretos con captura deshabilitada", async () => {
    const env = await start("development", false);
    try {
        const doc = env.document;
        const form = doc.querySelector(".installationForm");
        assert.equal(doc.querySelector("#install-awsRegion").value, "us-east-1");
        assert.equal(doc.querySelector("#install-awsRegion").readOnly, true);
        assert.equal(doc.querySelector("#install-awsLivenessRegion").value, "us-east-1");
        assert.equal(doc.querySelector("#install-internalOcrUrl").value, "http://127.0.0.1:4020");
        assert.equal(doc.querySelector("#install-internalLivenessUrl").value, "http://127.0.0.1:4022");
        assert.equal(doc.querySelector("#install-internalOcrSecret").value, "");
        assert.equal(doc.querySelector("#install-internalLivenessSecret").value, "");
        doc.querySelector("#install-awsLivenessStreamRoleArn").value = role;
        doc.querySelector("#install-awsProfile").value = "perfectflow";
        for (const [field, value] of Object.entries({
            apiMongoUri: "mongodb+srv://operator:synthetic@fixture.example.org/one",
            reportingUri: "mongodb+srv://reader:synthetic@fixture.example.org/one",
            backofficeMongoUri: "mongodb+srv://bo:synthetic@fixture.example.org/other"
        })) doc.querySelector("#install-" + field).value = value;
        await form.emit("submit");
        await env.flush();
        const prepare = env.calls.find(call => new URL(call.url).pathname.endsWith("/installation/prepare"));
        assert.ok(prepare);
        const body = JSON.parse(prepare.options.body);
        for (const [field, value] of Object.entries(registration)) assert.equal(body.configuration[field], value);
        assert.equal(body.configuration.internalOcrUrl, "http://127.0.0.1:4020");
        assert.equal(body.configuration.internalLivenessUrl, "http://127.0.0.1:4022");
        const downloadLabels = [...doc.querySelectorAll("button")].map(b => b.textContent);
        assert.ok(downloadLabels.includes("Descargar perfect-flow-api .env"));
        assert.ok(downloadLabels.includes("Descargar perfect-flow-ocr .env"));
        assert.ok(downloadLabels.includes("Descargar perfect-flow-liveness .env"));
        assert.equal(doc.querySelector("#install-awsAccessKeyId"), null);
        assert.equal(doc.querySelector("#install-awsSecretAccessKey"), null);
        const activate = form.querySelectorAll("button").find(button => button.textContent === "Comprobar y activar instalación");
        assert.equal(activate.disabled, false);
        await activate.click();
        await env.flush();
        const save = env.calls.find(call => call.options.method === "PUT" && new URL(call.url).pathname.endsWith("/deployment"));
        assert.ok(save);
        const stored = JSON.parse(save.options.body);
        for (const [field, value] of Object.entries(registration)) assert.equal(stored[field], value);
        assert.equal(stored.internalOcrUrl, "http://127.0.0.1:4020");
        assert.equal(stored.internalLivenessUrl, "http://127.0.0.1:4022");
        assert.equal(stored.internalOcrSecret, undefined);
        assert.equal(stored.internalLivenessSecret, undefined);
    } finally { env.close(); }
});

test("Aprovisionamiento producción: presenta metadatos anteriores sin solicitar perfil local ni clave AWS", async () => {
    const env = await start("production", true);
    try {
        const doc = env.document;
        assert.equal(doc.querySelector("#install-awsLivenessStreamRoleArn").value, role);
        assert.equal(doc.querySelector("#install-awsLivenessRegion").value, "us-east-1");
        assert.equal(doc.querySelector("#install-internalOcrUrl").value, "https://ocr.example.org");
        assert.equal(doc.querySelector("#install-internalLivenessUrl").value, "https://liveness.example.org");
        assert.equal(doc.querySelector("#install-awsProfile"), null);
        assert.equal(doc.querySelector("#install-awsLivenessCaptureEnabled"), null);
        assert.match(doc.querySelector(".installationForm").textContent, /captura deshabilitada/);
    } finally { env.close(); }
});
