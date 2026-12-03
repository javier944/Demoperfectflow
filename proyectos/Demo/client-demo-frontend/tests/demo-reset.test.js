import test from "node:test";
import assert from "node:assert/strict";
import ScenarioLabView from "../src/application/ScenarioLabView.js";
import DemoApp from "../src/application/DemoApp.js";
import ResetDemoTests from "../src/components/ResetDemoTests.js";

class Node {
    constructor(tag) {
        this.tag = tag;
        this.classList = { add() {} };
        this.children = [];
        this.events = {};
        this.attributes = {};
    }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    setAttribute(name, value) { this.attributes[name] = value; }
    focus() { this.focused = true; }
    addEventListener(type, handler) { this.events[type] = handler; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    closest() { return null; }
    remove() {}
}

const resetScope = { ok: true, original: { success: true, code: "DEMO_LAB_RESET_SCOPE", data: {
    scope: "registered_test_users", database: "demo-fixture", clientId: "test-merchant",
    websiteUsernameIds: ["test-user"], scopeToken: "scope-fixture",
} } };

test("reset confirmation acts on the selected scenario exactly once", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    let reset = 0;
    const view = new ScenarioLabView({
        CLIENT_API_URL: "http://localhost:3000",
        sessionContext: "selected-context",
        demoConfig: { scenarioId: "bank-validation", customerName: "TEST CUSTOMER" },
        afterReset: (options) => {
            assert.deepEqual(options, { scenarioCleared: true });
            reset += 1;
        },
    });
    view.clearHistory = () => {};
    view.setBusy = busy => { view.busy = busy; };
    const calls = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        if (options.method === "GET") return Response.json(resetScope.original);
        return Response.json({ success: true, code: "DEMO_CUSTOMER_RESET", data: { scenarioCleared: true } });
    };
    try {
        await view.confirmReset();
        const popup = document.body.children[0];
        const actions = popup.children.find(node => node.className === "scenario-lab__buttons");
        const button = actions.children[1];
        await Promise.all([button.events.click(), button.events.click()]);
        assert.equal(popup.open, true);
        assert.equal(popup.attributes["aria-label"], "Borrado confirmado");
        assert.ok(popup.children.some(node => node.textContent === "Se borraron los datos de prueba del cliente activo."));
        const accept = popup.children.find(node => node.textContent === "Aceptar");
        assert.equal(accept.focused, true);
        accept.events.click();
        assert.equal(popup.open, false);
        assert.equal(reset, 1);
        assert.equal(calls.length, 2);
        assert.equal(calls[1].url, "http://localhost:3000/client-api/demo-lab/public/customer/reset");
        assert.deepEqual(JSON.parse(calls[1].options.body), { confirm: true, scopeToken: "scope-fixture" });
        assert.equal(calls[1].options.headers.Authorization, undefined);
        assert.equal(calls[1].options.headers["X-Demo-Scenario"], "bank-validation");
        assert.equal(calls[1].options.headers["X-Demo-Context"], "selected-context");
    } finally {
        globalThis.fetch = original;
        delete globalThis.document;
    }
});

test("un reinicio rechazado conserva el aviso de error", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    const view = new ScenarioLabView({ CLIENT_API_URL: "http://localhost:3000" });
    view.setBusy = busy => { view.busy = busy; };
    view.api.request = async () => ({ ok: false, original: { message: "Reinicio rechazado." } });

    try {
        await view.confirmReset();
        const dialog = document.body.children[0];
        const actions = dialog.children.find(node => node.className === "scenario-lab__buttons");
        await actions.children[1].events.click();

        assert.equal(dialog.open, true);
        assert.equal(dialog.attributes["aria-label"], "Reiniciar datos del cliente demo");
        assert.ok(dialog.children.some(node => node.textContent === "Reinicio rechazado."));
    } finally {
        delete globalThis.document;
    }
});

test("el reinicio individual conserva la captura y el historial hasta recibir el código de confirmación", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    const view = new ScenarioLabView({
        CLIENT_API_URL: "http://localhost:3000",
        afterReset: () => { throw new Error("No se pudo recargar el escenario."); },
    });
    view.setBusy = busy => { view.busy = busy; };
    view.renderJourney = () => {};
    view.renderHistory = () => {};
    view.identityCapture = { nombre: "Datos de prueba" };
    view.history = [{ path: "/client-api/accounts/validation/previo" }];
    view.lastTrackingCode = "previo";
    view.fields.trackingCode = { value: "previo" };
    let body = { success: true };
    view.api.request = async ({ method }) => method === "POST" ? { ok: true, original: body } : resetScope;

    try {
        await view.confirmReset();
        const dialog = document.body.children[0];
        const confirm = dialog.children.find(node => node.className === "scenario-lab__buttons").children[1];
        await confirm.events.click();
        assert.equal(dialog.attributes["aria-label"], "Reiniciar datos del cliente demo");
        assert.equal(view.identityCapture.nombre, "Datos de prueba");
        assert.equal(view.history.length, 1);
        assert.equal(view.lastTrackingCode, "previo");

        body = { success: true, code: "DEMO_CUSTOMER_RESET" };
        await confirm.events.click();
        assert.equal(dialog.attributes["aria-label"], "Borrado confirmado");
        assert.deepEqual(view.identityCapture, {});
        assert.deepEqual(view.history, []);
        assert.equal(view.lastTrackingCode, null);
        assert.equal(view.fields.trackingCode.value, "");
    } finally {
        delete globalThis.document;
    }
});

test("el borrado general confirma solamente una respuesta exitosa con el código esperado", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    let response = { code: "DEMO_LAB_RESET" };
    let ok = true;
    let applied = 0;
    const requests = [];
    const reset = new ResetDemoTests({
        request: async (options) => {
            requests.push(options);
            return options.method === "POST" ? { ok, original: response } : resetScope;
        },
        onReset: () => { applied += 1; },
    });

    try {
        reset.render(new Node("section"));
        await reset.open();
        const dialog = reset.panel;
        const form = dialog.children.find(node => node.tag === "form");
        const input = form.children[0].children[1];
        const submit = () => form.events.submit({ preventDefault() {} });
        input.value = " REINICIAR PRUEBAS ";
        await submit();
        assert.deepEqual(requests, [{ path: "demo-lab/public/reset", timeoutMs: 15_000 }]);
        input.value = "REINICIAR PRUEBAS";
        await submit();
        assert.deepEqual(requests[1], {
            path: "demo-lab/public/reset", method: "POST", body: { confirmation: "REINICIAR PRUEBAS", scopeToken: "scope-fixture" },
            timeoutMs: 65_000,
        });
        assert.equal(dialog.attributes["aria-label"], "Borrar todos los datos de prueba");
        assert.equal(applied, 0);
        ok = false;
        response = { success: false, code: "DEMO_LAB_RESET_DISABLED", message: "El comercio no tiene un Laboratorio autorizado." };
        await submit();
        assert.equal(form.children[1].textContent, "No se borraron datos. " + response.message);
        response = { success: false, code: "DEMO_RESET_BANK_VALIDATION_PROTECTED", message: "El historial bancario de los clientes está protegido." };
        await submit();
        assert.equal(form.children[1].textContent, "No se borraron datos. " + response.message);
        assert.equal(dialog.attributes["aria-label"], "Borrar todos los datos de prueba");
        assert.equal(applied, 0);
        ok = true;
        response = { success: true, code: "DEMO_LAB_RESET" };
        await submit();
        assert.equal(dialog.attributes["aria-label"], "Borrado confirmado");
        assert.equal(dialog.children[2].textContent, "Se borraron los datos de prueba del comercio.");
        assert.equal(applied, 1);
    } finally {
        delete globalThis.document;
    }
});

test("el reinicio en la base compartida muestra los registros borrados y los clientes protegidos", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    const cases = [
        {
            data: { scope: "registered_test_users", deletedCount: 3, skippedCount: 1 },
            title: "Borrado confirmado",
            message: "PerfectFlow borró 3 registros de prueba. Se conservaron los datos protegidos de 1 cliente de prueba.",
        },
        {
            data: { scope: "registered_test_users", deletedCount: 0, skippedCount: 0 },
            title: "Reinicio confirmado",
            message: "PerfectFlow no encontró registros de prueba disponibles para borrar.",
        },
    ];
    try {
        for (const { data, title, message } of cases) {
            const reset = new ResetDemoTests({
                request: async ({ method }) => method === "POST"
                    ? { ok: true, original: { success: true, code: "DEMO_LAB_RESET", data } }
                    : resetScope,
                onReset: (result) => assert.deepEqual(result, data),
            });
            reset.render(new Node("section"));
            await reset.open();
            const dialog = reset.panel;
            const form = dialog.children.find(node => node.tag === "form");
            form.children[0].children[1].value = "REINICIAR PRUEBAS";
            await form.events.submit({ preventDefault() {} });
            assert.equal(dialog.attributes["aria-label"], title);
            assert.equal(dialog.children[2].textContent, message);
        }
    } finally {
        delete globalThis.document;
    }
});

test("el reinicio público espera el alcance y rechaza el borrado operativo del comercio", async () => {
    globalThis.document = { createElement: tag => new Node(tag), body: new Node("body") };
    const data = { ...resetScope.original.data, scope: "merchant_operational" };
    const requests = [];
    let resolveScope;
    const scopeResponse = new Promise(resolve => { resolveScope = resolve; });
    const reset = new ResetDemoTests({
        request: async (options) => {
            requests.push(options);
            if (options.method !== "POST") return scopeResponse;
            return { ok: true, original: { success: true, code: "DEMO_LAB_RESET", data } };
        },
        onReset: (result) => assert.deepEqual(result, data),
    });
    try {
        reset.render(new Node("section"));
        const opened = reset.open();
        const dialog = reset.panel;
        const form = dialog.children.find(node => node.tag === "form");
        const [instruction, input] = form.children[0].children;
        const confirm = form.children[2].children[1];
        const submit = () => form.events.submit({ preventDefault() {} });
        assert.equal(input.disabled, true);
        input.value = "REINICIAR PRUEBAS";
        await submit();
        assert.deepEqual(requests, [{ path: "demo-lab/public/reset", timeoutMs: 15_000 }]);

        resolveScope({ ok: true, original: { success: true, code: "DEMO_LAB_RESET_SCOPE", data } });
        await opened;
        assert.equal(dialog.attributes["aria-label"], "Borrar todos los datos de prueba");
        assert.match(form.children[1].textContent, /No se pudo consultar el alcance/);
        assert.equal(instruction.textContent, "Escribe REINICIAR PRUEBAS");
        assert.equal(input.disabled, true);
        assert.equal(confirm.disabled, true);
        input.value = "REINICIAR PRUEBAS";
        await submit();
        assert.equal(requests.length, 1);
        input.value = "BORRAR HISTORIAL COMERCIO 1";
        input.events.input();
        assert.equal(confirm.disabled, true);
        await submit();
        assert.equal(requests.length, 1);
    } finally {
        delete globalThis.document;
    }
});

test("al borrar una captura personalizada se limpia solo el estado del cliente activo y se carga el preset", async () => {
    const app = new DemoApp();
    const context = "a".repeat(64);
    const otherContext = "b".repeat(64);
    const prefix = "perfectFlow.withdrawal:" + app.CLIENT_API_URL + ":";
    const key = prefix + "cliente:" + context;
    const relatedKey = prefix + "cliente:" + otherContext + ":intent";
    const otherKey = prefix + "cliente:otro:" + otherContext + ":intent";
    const manualPrefix = "perfect-flow-manual:v2:" + app.CLIENT_API_URL + ":";
    const entries = new Map([
        [key + ":intent", "previo"],
        [relatedKey, "previo relacionado"],
        [otherKey, "otro"],
        [manualPrefix + context, "sesión anterior"],
        [manualPrefix + otherContext, "otra sesión"],
        ["perfect-flow-manual:cliente", "sesión anterior"],
        ["perfect-flow-manual:cliente:otro", "otra sesión"],
        ["perfectFlow.demo.scenario", "custom"],
    ]);
    globalThis.window = {
        sessionStorage: {
            get length() { return entries.size; },
            key: index => [...entries.keys()][index],
            removeItem: key => entries.delete(key),
        },
    };
    const events = [];
    const labButton = { disabled: false };
    globalThis.document = {
        getElementById: () => labButton,
        querySelector: () => ({ closest: () => ({ remove: () => events.push("alerta") }) }),
    };
    app.demoConfig = { websiteUsernameId: "cliente", sessionContext: context };
    app.deposits = {
        stopDepositValidationWatch: () => events.push("seguimiento"),
        clearProgress: () => events.push("depósito"),
        progressPopup: { close: () => events.push("depósito") },
        progressParts: { trackingCode: "previo" },
        retryRequestBody: { trackingCode: "previo" },
        retryDeposit: { trackingCode: "previo" },
    };
    app.manual = { cancel: () => events.push("manual") };
    app.withdrawal = {
        withdrawalStorageKey: key,
        withdrawalSession: { sessionId: "previa" },
        lastIntentKey: "previo",
        stopWithdrawalPolling: () => events.push("retiro"),
        clearWithdrawalEvidence: () => events.push("evidencia"),
    };
    app.kyc = { cancel: () => events.push("identidad") };
    app.setOperationText = () => {};
    app.setOperationButtons = () => {};
    const initial = { scenarioId: "initial" };
    app.api = { getDemoConfig: async scenarioId => {
        assert.equal(scenarioId, null);
        assert.equal(labButton.disabled, true);
        return initial;
    } };
    app.activateScenario = config => events.push(config.scenarioId);

    try {
        assert.equal(await app.resetCustomerScenario({ scenarioCleared: true }), initial);
        assert.deepEqual(events, ["seguimiento", "depósito", "manual", "retiro", "evidencia", "alerta", "identidad", "initial"]);
        assert.equal(app.deposits.progressParts, null);
        assert.equal(app.deposits.retryDeposit, null);
        assert.equal(app.withdrawal.withdrawalSession, null);
        assert.equal(app.withdrawal.lastIntentKey, null);
        assert.equal(labButton.disabled, false);
        assert.deepEqual([...entries.keys()], [otherKey, manualPrefix + otherContext, "perfect-flow-manual:cliente:otro"]);
    } finally {
        delete globalThis.window;
        delete globalThis.document;
    }
});
