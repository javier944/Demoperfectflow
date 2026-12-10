import test from "node:test";
import assert from "node:assert/strict";
import {
    defaultRiskSample,
    riskFieldGroups,
    parseRiskSample,
} from "../src/application/ScenarioLabCases.js";
import ScenarioLabApi from "../src/application/ScenarioLabApi.js";
import ScenarioLabView from "../src/application/ScenarioLabView.js";
import SessionProgress from "../src/components/SessionProgress.js";

const formValues = sample => Object.fromEntries(Object.entries(sample).map(([key, value]) => [
    key,
    Array.isArray(value) ? value.join(",") : String(value ?? ""),
]));

test("todas las métricas del ejemplo base se pueden enviar a la API", () => {
    const keys = new Set(riskFieldGroups.flatMap(group => group.fields.map(field => field[0])));
    const sample = defaultRiskSample();
    assert.equal(Object.keys(sample).length, 25);
    assert.deepEqual([...keys].sort(), Object.keys(sample).sort());
    const parsed = parseRiskSample(formValues(sample));
    assert.equal(typeof parsed.withdrawalAmount, "number");
    assert.equal(typeof parsed.clabeSelected, "boolean");
    assert.ok(parsed.withdrawalAmount >= 0);
    assert.ok(Array.isArray(parsed.approvedRules));
});

test("la simulación de riesgo no deja enviar configuraciones de Backoffice", () => {
    const view = new ScenarioLabView({ CLIENT_API_URL: "http://localhost:3000", sessionContext: "contexto" });
    view.fields = Object.fromEntries(Object.entries({ ...defaultRiskSample(), sharedRfcProfiles: 2, sharedIpAvailable: true, sharedIpProfiles: 3 }).map(([key, value]) => [
        key, { value: Array.isArray(value) ? value.join(",") : String(value ?? "") },
    ]));
    view.tab = "risk-tests";
    const request = view.buildRequest();
    assert.equal(request.method, "POST");
    assert.equal(request.path, "demo-lab/risk/preview");
    assert.deepEqual(Object.keys(request.body), ["sample"]);
    assert.equal(request.body.sample.sharedRfcProfiles, 2);
    assert.equal(request.body.sample.sharedIpAvailable, true);
    assert.equal(request.body.sample.sharedIpProfiles, 3);
    assert.equal(request.body.sample.sharedMacAvailable, undefined);
    assert.equal(request.body.sample.sharedDeviceAvailable, undefined);
    assert.equal(request.body.settings, undefined);
});

test("la fecha de Identidad se envía en ISO y conserva el borrador de pantalla", () => {
    const view = new ScenarioLabView({ CLIENT_API_URL: "http://localhost:3000" });
    assert.equal(view.readIdentity().fechaNacimiento, "");
    view.identityCapture = {
        nombres: "Nombre",
        apellidoPaterno: "Apellido",
        fechaNacimiento: "29/02/2000",
    };
    assert.equal(view.readIdentity().fechaNacimiento, "2000-02-29");
    assert.equal(view.identityCapture.fechaNacimiento, "29/02/2000");
    view.identityCapture.fechaNacimiento = "29/02/2001";
    assert.equal(view.readIdentity().fechaNacimiento, "");
});

test("el laboratorio sale de espera al recibir respuesta y muestra el error de validación", async t => {
    t.mock.method(SessionProgress.prototype, "render", function () {
        this.element = { classList: { toggle() {} } };
        this.status = {};
        this.rows = [];
    });
    const view = new ScenarioLabView({ CLIENT_API_URL: "http://localhost:3000" });
    view.form = { setAttribute() {} };
    view.notice = { isConnected: true, textContent: "" };
    view.executeButton = {};
    view.batchButton = {};
    view.submitLabel = "Consultar seguimiento";
    view.tab = "trace";
    view.fields = { trackingCode: { value: "validacion-real" } };
    let respond;
    view.api.request = () => new Promise(resolve => { respond = resolve; });
    const operation = view.execute();
    assert.equal(view.busy, true);
    assert.match(view.requestProgress.status.textContent, /Esperando la respuesta/);
    assert.equal(view.executeButton.disabled, true);
    const result = { path: "/client-api/accounts/validation/validacion-real", httpStatus: 200, ok: true, original: { trackingCode: "validacion-real" } };
    respond(result);
    await operation;
    assert.equal(view.busy, false);
    assert.equal(view.requestProgress.status.hidden, true);
    assert.equal(view.notice.textContent, "");
    assert.equal(view.executeButton.textContent, "Consultar seguimiento");
    assert.equal(view.executeButton.disabled, false);
    assert.equal(view.lastResult, result);

    view.fields.trackingCode.value = "";
    await view.execute();
    assert.match(view.notice.textContent, /Escribe un c.digo de seguimiento/);
});

test("Seguimiento solo consulta el código real de la validación", () => {
    const view = new ScenarioLabView({ CLIENT_API_URL: "http://localhost:3000" });
    view.rememberOperation({
        path: "/client-api/withdrawals/session",
        ok: true,
        original: { sessionId: "retiro-real" },
    });
    assert.equal(view.lastTrackingCode, null);
    view.rememberOperation({
        path: "/client-api/deposits/simulate",
        ok: false,
        original: { deposit: { status: "recorded" }, validation: { trackingCode: "validacion-real" } },
    });
    assert.equal(view.lastTrackingCode, "validacion-real");
    assert.equal(view.lastValidationResult, null);
    view.tab = "trace";
    view.fields = { trackingCode: { value: view.lastTrackingCode } };
    assert.deepEqual(view.buildRequest(), {
        path: "accounts/validation/validacion-real",
        readOnly: true,
    });

    const previous = {
        path: "/client-api/accounts/validation/validacion-real",
        original: { trackingCode: "validacion-real" },
    };
    const unstarted = {
        path: "/client-api/deposits/simulate",
        original: { deposit: { status: "recorded" }, validation: { code: "STP_DISABLED", validationStarted: false } },
    };
    view.rememberOperation(previous);
    view.rememberOperation(unstarted);
    assert.equal(view.lastTrackingCode, null);
    assert.equal(view.lastValidationResult, null);
    assert.equal(view.fields.trackingCode.value, "");

    view.fields.trackingCode.value = "otra-referencia";
    view.rememberOperation(previous);
    view.rememberOperation(unstarted);
    assert.equal(view.fields.trackingCode.value, "otra-referencia");
    assert.equal(view.buildRequest().path, "accounts/validation/otra-referencia");
});

test("muestra el HTTP y el JSON reales recibidos por el backend", async () => {
    const fetchOld = globalThis.fetch;
    const calls = [];
    try {
        globalThis.fetch = async (url, options) => {
            calls.push({ url, options });
            return {
                status: 409,
                ok: false,
                headers: { get: name => name === "X-Request-Id" ? "request-real" : null },
                text: async () => JSON.stringify({
                    success: false,
                    code: "SESSION_EXPIRED",
                    message: "La sesión venció",
                }),
            };
        };
        const api = new ScenarioLabApi({ baseUrl: "http://localhost:3000", sessionContext: "demo-context" });
        const result = await api.request({ path: "withdrawals/session/example", method: "GET" });
        assert.equal(result.httpStatus, 409);
        assert.equal(result.response.code, "SESSION_EXPIRED");
        assert.equal(result.requestId, "request-real");
        assert.equal(result.ok, false);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, "http://localhost:3000/client-api/withdrawals/session/example");
        assert.equal(calls[0].options.headers["X-Demo-Context"], "demo-context");
    } finally {
        globalThis.fetch = fetchOld;
    }
});

test("la falta de respuesta no se convierte en un éxito simulado ni reenvía el POST", async () => {
    const fetchOld = globalThis.fetch;
    let calls = 0;
    try {
        globalThis.fetch = async () => { calls++; throw new Error("ECONNRESET"); };
        const api = new ScenarioLabApi({ baseUrl: "http://localhost:3000" });
        const result = await api.request({ path: "deposits/unconfirmed", method: "POST", body: { amount: 100 } });
        assert.equal(result.httpStatus, null);
        assert.equal(result.ok, false);
        assert.equal(result.response, null);
        assert.match(result.transportError, /ECONNRESET/);
        assert.equal(calls, 1);
    } finally {
        globalThis.fetch = fetchOld;
    }
});

test("la respuesta técnica oculta secretos y datos de cuenta", async () => {
    const fetchOld = globalThis.fetch;
    try {
        globalThis.fetch = async () => ({
            status: 200, ok: true,
            headers: { get: () => null },
            text: async () => JSON.stringify({ success: true, token: "secreto", clabe: "014180140430065410", phone: "+12025550123", email: "jugador.demo@example.test" }),
        });
        const api = new ScenarioLabApi({ baseUrl: "http://localhost:3000" });
        const result = await api.request({ path: "kyc/status" });
        assert.equal(result.response.token, "[protegido]");
        assert.equal(result.response.phone, "[dato personal]");
        assert.equal(result.response.email, "[dato personal]");
        assert.equal(result.response.clabe, "•••• 5410");
    } finally {
        globalThis.fetch = fetchOld;
    }
});
