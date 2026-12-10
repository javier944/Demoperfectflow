/** Ejecuta las clases reales con DOM controlado. No es una prueba visual ni usa servicios bancarios. */
import test from "node:test";
import assert from "node:assert/strict";
import RiskPolicyView from "../src/application/RiskPolicyView.js";
import EnterpriseRiskPolicyView from "../../../perfect-flow-enterprise/frontend/src/application/RiskPolicyView.js";
import RiskPreviewView from "../src/application/RiskPreviewView.js";
import EnterpriseRiskPreviewView from "../../../perfect-flow-enterprise/frontend/src/application/RiskPreviewView.js";
import RiskNotificationsView from "../src/application/RiskNotificationsView.js";
import { defaultRiskPolicy } from "../../../perfect-flow-api/src/services/risk/riskPolicy.js";
import { presentRiskPolicy } from "../../../perfect-flow-api/src/services/risk/riskPresentation.js";

/** Intercepta HTTP en la prueba; las vistas conservan sus fetch reales. */
const originalFetch = globalThis.fetch;
const mockHttp = (routes) => {
    globalThis.sessionStorage = { getItem: () => "test-session" };
    globalThis.fetch = async (url, options) => {
        const parsed = new URL(url, "http://test.local");
        const method = options.method.toLowerCase();
        const result = await routes[method](parsed.pathname + parsed.search, options.body ? JSON.parse(options.body) : undefined);
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ success: true, ...result }) };
    };
    return {};
};
test.after(() => { globalThis.fetch = originalFetch; });

/** DOM mínimo de prueba: mantiene etiquetas, contenido, eventos y controles de formulario. */
class Node {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.listeners = {};
        this.value = "";
        this.isConnected = true;
        this.classList = { toggle() {}, add() {} };
        this.dataset = {};
    }
    prepend(child) {
        this.children.unshift(child);
    }
    appendChild(child) {
        this.children.push(child);
        return child;
    }
    append() {
        for (const item of arguments) this.children.push(item);
    }
    replaceChildren() {
        this.children = [];
        for (const item of arguments) this.children.push(item);
        this.text = "";
    }
    set textContent(value) {
        this.text = value;
        this.children = [];
    }
    get textContent() {
        return (this.text || "") + this.children.map((child) => child.textContent || "").join(" ");
    }
    setAttribute(name, value) { this[name] = value; }
    showModal() { this.open = true; }
    close() { this.open = false; this.listeners.close?.(); }
    remove() { this.isConnected = false; }
    addEventListener(name, listener) {
        this.listeners[name] = listener;
    }
    querySelectorAll(tag) {
        const found = [];
        for (const child of this.children) {
            if (child.tag === tag) found.push(child);
            for (const descendant of child.querySelectorAll(tag)) found.push(descendant);
        }
        return found;
    }
    reportValidity() {
        return true;
    }
}
const dom = () => {
    globalThis.document = { createElement: (tag) => new Node(tag) };
    return new Node("main");
};

test("Política editable conserva versión y exige acción explícita por regla", async () => {
    const root = dom();
    const calls = [];
    const policy = presentRiskPolicy({
        clientId: "test",
        version: 2,
        settings: defaultRiskPolicy(),
    });
    const api = {
        get: async () => ({ data: policy }),
        put: async (url, body) => {
            calls.push({ url, body });
            return {
                data: presentRiskPolicy({
                    clientId: "test",
                    version: 3,
                    settings: body.settings,
                }),
            };
        },
    };
    const view = new RiskPolicyView({
        ...mockHttp(api),
        url: "/api/risk/policy",
        editable: true,
    });
    await view.render(root);
    assert.equal(Object.keys(view.rules).length, 9);
    assert.ok(view.rules.sharedIp);
    assert.equal(view.rules.sharedIp.enabled.checked, false);
    assert.equal(view.rules.sharedDevice, undefined);
    assert.equal(view.rules.sharedMac, undefined);
    assert.match(root.textContent, /Si coinciden varias reglas/);
    assert.equal(view.pldEnabled.checked, true);
    view.pldEnabled.checked = false; view.pldEnabled.listeners.change();
    assert.equal(view.fields.pldWithdrawalNumber.disabled, true);
    assert.equal(view.serialize().pldEnabled, false);
    assert.equal(view.fields.pldWithdrawalNumber.value, "1");
    assert.equal(view.fields.pldAccumulatedAmount.value, "0");
    view.fields.pldWithdrawalNumber.value = "3";
    view.fields.pldAccumulatedAmount.value = "5000.25";
    view.enabled.checked = true;
    RiskPolicyView.feedback = { open() {} };
    await view.save({
        preventDefault() {},
        currentTarget: { reportValidity: () => true },
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.version, 2);
    assert.equal(calls[0].body.settings.enabled, true);
    assert.equal(calls[0].body.settings.pldEnabled, false);
    assert.equal(calls[0].body.settings.pldWithdrawalNumber, 3);
    assert.equal(calls[0].body.settings.pldAccumulatedAmount, 5000.25);
    assert.equal(view.record.version, 3);
    for (const rule of Object.values(calls[0].body.settings.rules)) {
        assert.equal(rule.enabled, false);
        assert.equal(rule.action, null);
    }
});
test("Enterprise consulta reglas sin permitir guardarlas", async () => {
    const root = dom();
    const view = new RiskPolicyView({
        ...mockHttp({
            get: async () => ({
                data: presentRiskPolicy({
                    clientId: "test",
                    version: 1,
                    settings: defaultRiskPolicy(),
                }),
            }),
        }),
        url: "/read?clientId=test",
        editable: false,
    });
    await view.render(root);
    for (const input of Object.values(view.fields)) assert.equal(input.disabled, true);
    assert.equal(view.enabled.disabled, true);
    assert.equal(view.saveButton, undefined);
    for (const rule of Object.values(view.rules)) {
        assert.equal(rule.enabled.disabled, true);
        assert.equal(rule.action.disabled, true);
    }
    assert.equal(view.preview.url, "/read/preview?clientId=test");
});
test("Error de configuración no inventa reglas", async () => {
    const root = dom();
    await new RiskPolicyView({
        ...mockHttp({
            get: async () => {
                throw new Error("Servicio no disponible");
            },
        }),
        url: "/read",
    }).render(root);
    assert.match(root.textContent, /Servicio no disponible/);
    assert.equal(root.querySelectorAll("input").length, 0);
});
test("Política antigua se conserva hasta preparar y guardar nuevas reglas", async () => {
    const root = dom();
    const settings = defaultRiskPolicy();
    settings.engine = "score";
    const view = new RiskPolicyView({
        ...mockHttp({
            get: async () => ({
                data: presentRiskPolicy({
                    clientId: "test",
                    version: 1,
                    settings,
                }),
            }),
        }),
        url: "/policy",
        editable: true,
    });
    await view.render(root);
    assert.match(root.textContent, /Configuración anterior por score/);
    assert.equal(view.saveButton.textContent, "Guardar parámetros de identidad");
    view.fields.pldWithdrawalNumber.value = "2";
    assert.equal(view.serialize().engine, "score");
    assert.equal(view.serialize().pldWithdrawalNumber, 2);
    const button = root
        .querySelectorAll("button")
        .find((n) => n.textContent === "Preparar reglas sencillas");
    button.listeners.click();
    assert.equal(view.record.settings.engine, "score");
    assert.equal(view.serialize().engine, "rules");
});

for (const [name, View, editable] of [["Backoffice", RiskPolicyView, true], ["Enterprise", EnterpriseRiskPolicyView, false]]) {
    test(name + ": BETWEEN conserva Desde/Hasta al consultar y serializar", async () => {
        const root = dom();
        const settings = defaultRiskPolicy();
        settings.enabled = true;
        settings.newAccountMinimum = 500;
        settings.rules.newAccountAmount = { enabled: true, action: "review", operators: { newAccountMinimum: "BETWEEN" }, upperBounds: { newAccountMinimum: 1000 } };
        const view = new View({
            ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "test", version: 1, settings }) }) }),
            url: "/api/risk/policy", editable
        });
        await view.render(root);
        const rule = view.rules.newAccountAmount;
        assert.equal(rule.operators.newAccountMinimum.value, "BETWEEN");
        assert.equal(rule.upperBounds.newAccountMinimum.value, "1000");
        assert.equal(rule.upperBounds.newAccountMinimum.required, true);
        assert.equal(rule.upperBounds.newAccountMinimum.disabled, !editable);
        assert.equal(rule.upperBounds.newAccountMinimum.min, "500");
        assert.match(root.textContent, /Desde · Monto mínimo/);
        assert.deepEqual(view.serialize().rules.newAccountAmount.upperBounds, { newAccountMinimum: 1000 });
        if (editable) {
            rule.upperBounds.newAccountMinimum.value = "1500.25";
            assert.equal(view.serialize().rules.newAccountAmount.upperBounds.newAccountMinimum, 1500.25);
            rule.operators.newAccountMinimum.value = ">=";
            rule.operators.newAccountMinimum.listeners.change();
            assert.equal(rule.upperBounds.newAccountMinimum.disabled, true);
            assert.equal(view.serialize().rules.newAccountAmount.upperBounds, undefined);
            rule.operators.newAccountMinimum.value = "BETWEEN";
            rule.operators.newAccountMinimum.listeners.change();
            assert.equal(rule.upperBounds.newAccountMinimum.disabled, false);
            assert.equal(rule.upperBounds.newAccountMinimum.value, "1500.25");
        }
    });
}

for (const [name, View] of [["Backoffice", RiskPolicyView], ["Enterprise", EnterpriseRiskPolicyView]]) {
    test(name + ": explica acumulados y actualiza la frase sin cambiar la política", async () => {
        const root = dom();
        const settings = defaultRiskPolicy();
        settings.enabled = true;
        settings.periodDays = 30;
        settings.minimumAmount = 2000;
        settings.ratioMedium = 3;
        settings.rules.amountRatio = { enabled: true, action: "review", operators: { ratioMedium: ">=", minimumAmount: ">=" }, combination: "and" };
        const original = JSON.stringify(settings);
        const view = new View({ ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "test", version: 1, settings }) }) }), url: "/policy", editable: true });
        await view.render(root);
        const card = root.querySelectorAll("section").find(node => node.dataset.rule === "amountRatio");
        const advanced = card.querySelectorAll("details")[0];
        const summary = card.querySelectorAll("p").find(node => node.className === "risk-condition-summary");
        assert.equal(advanced.open, false);
        assert.match(card.textContent, /Relación entre retiros y depósitos/);
        assert.match(card.textContent, /solicitud actual \+ otros pendientes vigentes \+ aprobados/);
        assert.match(card.textContent, /últimos 30 días/);
        assert.match(summary.textContent, /Solicitar revisión.*mayor o igual a 3 veces y.*\$2,000/);
        assert.equal(JSON.stringify(settings), original);
        assert.deepEqual(view.serialize().rules.amountRatio.operators, settings.rules.amountRatio.operators);
        const rule = view.rules.amountRatio;
        rule.combination.value = "or";
        rule.combination.listeners.change();
        assert.match(summary.textContent, /3 veces o el total/);
        assert.match(card.textContent, /basta que se cumpla una de las dos comparaciones/);
        rule.operators.ratioMedium.value = "BETWEEN";
        rule.upperBounds.ratioMedium.value = "5";
        rule.operators.ratioMedium.listeners.change();
        assert.match(summary.textContent, /entre 3 y 5 veces.*límites incluidos/);
        assert.match(card.textContent, /superiores a Hasta quedan fuera/);
        view.fields.periodDays.value = "15";
        view.fields.periodDays.listeners.input();
        assert.match(card.textContent, /últimos 15 días/);
        view.enabled.checked = false;
        view.enabled.listeners.change();
        assert.match(summary.textContent, /^Análisis desactivado/);
    });
    test(name + ": conserva visibles las comparaciones avanzadas guardadas", async () => {
        const root = dom();
        const settings = defaultRiskPolicy();
        settings.rules.amountRatio = { enabled: true, action: "notify", operators: { ratioMedium: "BETWEEN", minimumAmount: ">=" }, upperBounds: { ratioMedium: 5 }, combination: "or" };
        const view = new View({ ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "test", version: 1, settings }) }) }), url: "/policy", editable: false });
        await view.render(root);
        const card = root.querySelectorAll("section").find(node => node.dataset.rule === "amountRatio");
        assert.equal(card.querySelectorAll("details")[0].open, true);
        assert.equal(view.rules.amountRatio.upperBounds.ratioMedium.disabled, true);
        assert.equal(view.serialize().rules.amountRatio.upperBounds.ratioMedium, 5);
    });
}

for (const [name, View] of [["Backoffice", RiskPreviewView], ["Enterprise", EnterpriseRiskPreviewView]]) {
    test(name + ": MAC declarada, IP e identificador se envían como señales independientes", async () => {
        const root = dom();
        let sample;
        const view = new View({ url: "/preview", settings: () => ({}) });
        mockHttp({ post: async (_, body) => {
            sample = body.sample;
            return { data: { evaluation: { score: 10, rules: [{ code: "shared_ip", label: "Dirección IP coincidente", state: "triggered", points: 10, explanation: "Dos perfiles coinciden." }] }, message: "Ejemplo" } };
        } });
        view.render(root);
        view.sharedIpProfiles.value = "2";
        view.checks.sharedIpAvailable.checked = true;
        view.approvals.shared_ip.checked = true;
        await view.evaluate({ preventDefault() {}, currentTarget: { reportValidity: () => true } });
        assert.equal(sample.sharedIpProfiles, 2);
        assert.equal(sample.sharedIpAvailable, true);
        assert.equal(sample.sharedDeviceAvailable, undefined);
        assert.equal(sample.sharedMacAvailable, undefined);
        assert.deepEqual(sample.approvedRules, ["shared_ip"]);
        assert.match(root.textContent, /Dirección IP coincidente/);
        assert.match(root.textContent, /no prueba fraude/);
    });
    test(name + ": el desglose usa el total y la decisión de la API", () => {
        dom();
        const view = new View({ url: "/preview", settings: () => ({}) });
        const result = view.amountRatioBreakdown({ metrics: { depositCents: 100000, amountCents: 100000, pendingCents: 50000, approvedCents: 150000 }, exposureCents: 320000, ratio: 3.2, rules: [{ code: "amount_ratio", state: "triggered", action: "review" }] });
        const values = result.querySelectorAll("dd").map(node => node.textContent);
        assert.deepEqual(values, ["$1,000.00", "$1,000.00", "$500.00", "$1,500.00", "$3,200.00", "3.2 veces"]);
        assert.match(result.textContent, /Se cumplen las condiciones → Solicitar revisión/);
        const unavailable = view.amountRatioBreakdown({ metrics: { amountCents: null }, exposureCents: null, ratio: null, rules: [{ code: "amount_ratio", state: "not_evaluated" }] });
        assert.match(unavailable.textContent, /Sin solicitud actual/);
        assert.match(unavailable.textContent, /No disponible/);
        assert.doesNotMatch(unavailable.textContent, /Infinity|NaN/);
        assert.equal(view.amountRatioBreakdown({ rules: [{ code: "amount_ratio", state: "disabled" }] }), null);
    });
}

test("Aviso de depósito identifica operación y primer depósito sin inventar sesión ni fechas", () => {
    dom();
    const view = new RiskNotificationsView({ canDecide: false });
    const card = view.alertCard({
        operationType: "deposit",
        relatedDepositId: "deposit-001",
        isFirstDeposit: true,
        customerName: "PRUEBA",
        websiteUsernameId: "user",
        state: "open",
        evidenceSource: "merchant:test",
        evaluation: {
            score: 35,
            action: "review",
            status: "partial",
            policyVersion: 1,
            policy: { currency: "MXN" },
            evaluatedAt: new Date(),
            evaluatedRules: 1,
            totalRules: 2,
            rules: [],
        },
    });
    assert.match(card.textContent, /Depósito deposit-001/);
    assert.match(card.textContent, /Primer depósito registrado: Sí/);
    assert.doesNotMatch(card.textContent, /Sesión null|undefined|Invalid Date|quedó rechazada/);
});

test("Alertas de IP de registro y depósito identifican coincidencias sin publicar la IP", () => {
    dom();
    const view = new RiskNotificationsView({ canDecide: true });
    const alert = {
        noticeType: "registration_signals", relatedProfiles: ["player2"], state: "open", websiteUsernameId: "player1",
        evaluation: { action: "notify", metrics: { sharedIpProfiles: 1, sharedIpFingerprint: "internal-ip-reference" }, rules: [{
            code: "SHARED_IP", label: "IP de registro coincidente", state: "triggered", points: 10, explanation: "1 perfil adicional coincide."
        }] }
    };
    const registration = view.alertCard({ ...alert, operationType: "registration" });
    assert.match(registration.textContent, /Señales de registro coincidentes/);
    assert.match(registration.textContent, /Registro de perfil/);
    assert.match(registration.textContent, /player2/);
    assert.match(registration.textContent, /IP de registro coincidente: 1 perfil adicional coincide/);
    assert.doesNotMatch(registration.textContent, /internal-ip-reference|Sesión sin referencia|Autorizar retiro/);
    const deposit = view.alertCard({ ...alert, noticeType: null, operationType: "deposit", relatedDepositId: "dep1" });
    assert.match(deposit.textContent, /Depósito dep1/);
    assert.match(deposit.textContent, /IP de registro coincidente/);
    assert.doesNotMatch(deposit.textContent, /internal-ip-reference|Autorizar retiro/);
});

test("Aviso de primer depósito sin política de riesgo", () => {
    const view = new RiskNotificationsView({});
    const card = view.alertCard({
        noticeType: "first_deposit",
        operationType: "deposit",
        isFirstDeposit: true,
        customerName: "Cliente demo",
        websiteUsernameId: "demo-1001",
        relatedDepositId: "spei-001",
        state: "open",
        evaluation: { evaluatedAt: new Date(), score: 0, customerMessage: "Aviso informativo." },
    });
    assert.match(card.textContent, /Primer depósito/);
    assert.match(card.textContent, /demo-1001/);
    assert.match(card.textContent, /spei-001/);
    assert.doesNotMatch(card.textContent, /undefined|score|Sesión null/);
});

test("Bandeja personal: distingue pendientes e historial y un doble clic produce un solo acuse", async () => {
    const root = dom();
    globalThis.Option = class extends Node { constructor(text, value) { super("option"); this.textContent = text; this.value = value; } };
    globalThis.window = { location: { search: "" } };
    const notice = { _id:"notice1", customerName:"Cliente", websiteUsernameId:"demo", createdAt:new Date(), noticeType:"first_deposit",
        operationType:"deposit", state:"open", readByMe:false, evaluation:{score:null, action:"notify"} };
    let saves = 0;
    let finish;
    let confirmations = 0;
    const api = {
        async get(url) {
            const rows = url.includes("state=open") && notice.readByMe ? [] : [notice];
            return {data:{ rows, total: rows.length, open: notice.readByMe ? 0 : 1 }};
        },
        async patch() {
            saves++;
            await new Promise(resolve => { finish = resolve; });
            notice.readByMe = true;
        },
    };
    const view = new RiskNotificationsView({...mockHttp(api), canDecide:false});
    view.confirmSaved = () => { confirmations++; };
    await view.render(root);
    assert.equal(view.stateInput.value, "open");
    const read = root.querySelectorAll("button").find(item => item.textContent === "Marcar como leída");
    const first = read.listeners.click();
    await read.listeners.click();
    assert.equal(saves, 1);
    finish();
    await first;
    assert.equal(confirmations, 1);
    assert.match(view.tab.textContent, /0 pendientes/);
    assert.doesNotMatch(view.output.textContent, /Cliente · demo/);
    const history = root.querySelectorAll("button").find(item => item.textContent === "Historial");
    history.onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.match(view.output.textContent, /Cliente · demo/);
});

for (const project of ["perfect-flow-backoffice", "perfect-flow-enterprise"]) {
    test(project + ": tarjeta distingue cero, ausencia y error; detalle conserva alertas del retiro", async () => {
        const base = "../../../" + project + "/frontend/src/";
        const { default: Card } = await import(base + "components/IndicatorCard.js");
        const { default: Alerts } = await import(base + "components/WithdrawalAlertsDialog.js");
        const root = dom();
        const card = new Card("Depósitos", "D", "blue");
        card.render(root); assert.equal(card.card.dataset.state, "loading");
        card.update(0); assert.equal(card.value.textContent, "0");
        card.update(null); assert.equal(card.card.dataset.state, "empty");
        card.update(null, true); assert.equal(card.card.dataset.state, "error");
        const record = { sessionId: "retiro-B", alerts: [
            { state: "open", evaluation: { action: "review", rules: [{ label: "Monto inusual", state: "triggered", explanation: "Superó el umbral del comercio." }] } },
            { state: "resolved", evaluation: { action: "notify", rules: [{ label: "Frecuencia", state: "triggered" }] } },
        ] };
        new Alerts(record).render(root);
        const dialog = root.querySelectorAll("dialog")[0];
        assert.equal(dialog.open, true);
        assert.match(dialog["aria-label"], /retiro-B/);
        assert.equal(dialog.querySelectorAll("article").length, 2);
        assert.match(dialog.textContent, /Superó el umbral del comercio/);
        assert.match(dialog.textContent, /Frecuencia/);
        dialog.querySelectorAll("button")[0].onclick();
        assert.equal(dialog.isConnected, false);
    });
}

test("Aviso PLD muestra coincidencias y no ofrece aprobar una sesion de retiro", () => {
    dom();
    const view = new RiskNotificationsView({ canDecide: true });
    const card = view.alertCard({ _id: "fixture-id", operationType: "identity", noticeType: "pld_shared_identity", websiteUsernameId: "player1", sessionId: "identity-1", relatedProfiles: ["player2"], state: "open", evaluation: { action: "review", customerMessage: "Identidad coincidente" } });
    assert.match(card.textContent, /Identidad coincidente/);
    assert.match(card.textContent, /player2/);
    assert.match(card.textContent, /Marcar atendida/);
    assert.doesNotMatch(card.textContent, /Actualizar evaluaci.n del retiro|Autorizar retiro|Informaci.n financiera/);
});

test("Verificación adicional se configura por comercio sin activar PLD ni score", async () => {
    const root = dom();
    const settings = defaultRiskPolicy();
    settings.pldEnabled = false;
    const availability = {
        ine_ocr_front: { contracted: true, available: true, primaryProvider: "aws" },
        ine_ocr_back: { contracted: false, available: false },
        face_liveness: { contracted: true, available: true, primaryProvider: "aws" },
        face_comparison: { contracted: true, available: true, primaryProvider: "aws" },
        ine_nominal: { contracted: false, available: false },
        curp_renapo: { contracted: true, available: false },
        trusted_ocr_auto_replace: { contracted: true, available: true }
    };
    const view = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "merchant-a", version: 2, settings }, availability) }) }),
        url: "/api/risk/policy", editable: true
    });
    await view.render(root);
    assert.match(root.textContent, /Verificación adicional de identidad en retiros/);
    assert.match(root.textContent, /No habilitado en Enterprise/);
    assert.match(root.textContent, /proveedor no configurado/);
    assert.equal(view.withdrawalIdentityEnabled.checked, false);
    assert.equal(view.withdrawalIdentityEnabled.disabled, false);
    assert.equal(view.withdrawalIdentityControls.ine_ocr_front.disabled, true);
    view.withdrawalIdentityEnabled.checked = true;
    view.withdrawalIdentityEnabled.listeners.change();
    assert.equal(view.withdrawalIdentityControls.ine_ocr_front.disabled, false);
    assert.equal(view.withdrawalIdentityControls.face_liveness.disabled, true);
    view.withdrawalIdentityControls.ine_ocr_front.checked = true;
    view.withdrawalIdentityControls.ine_ocr_front.listeners.change();
    assert.equal(view.withdrawalIdentityControls.face_liveness.disabled, false);
    assert.equal(view.withdrawalIdentityControls.face_comparison.disabled, true);
    assert.equal(view.withdrawalIdentityControls.ine_ocr_back.disabled, true);
    assert.equal(view.withdrawalIdentityControls.curp_renapo.disabled, true);
    view.withdrawalIdentityControls.face_liveness.checked = true;
    view.withdrawalIdentityControls.face_liveness.listeners.change();
    assert.equal(view.withdrawalIdentityControls.face_comparison.disabled, false);
    view.withdrawalIdentityControls.face_comparison.checked = true;
    view.withdrawalIdentityControls.face_comparison.listeners.change();
    view.fields.withdrawalIdentityNumber.value = "4";
    view.fields.withdrawalIdentityAccumulatedAmount.value = "5000.25";
    view.fields.withdrawalIdentityValidityDays.value = "30";
    assert.match(view.withdrawalIdentityAutoReplaceStatus.textContent, /Activo desde Enterprise/);
    const serialized = view.serialize();
    assert.equal(serialized.enabled, false);
    assert.equal(serialized.pldEnabled, false);
    assert.equal(serialized.withdrawalIdentityEnabled, true);
    assert.equal(serialized.withdrawalIdentityServices.face_comparison, true);
    assert.equal(serialized.withdrawalIdentityNumber, 4);
    assert.equal(serialized.withdrawalIdentityAccumulatedAmount, 5000.25);
    assert.equal(serialized.withdrawalIdentityValidityDays, 30);
    assert.equal(serialized.withdrawalIdentityAutoReplaceFromOcr, false);
    view.withdrawalIdentityEnabled.checked = false;
    view.withdrawalIdentityEnabled.listeners.change();
    assert.equal(view.fields.withdrawalIdentityNumber.disabled, true);
    assert.equal(view.serialize().withdrawalIdentityServices.face_comparison, true);
    assert.equal(view.serialize().withdrawalIdentityEnabled, false);
});

test("Sin disponibilidad confirmada no se activa identidad adicional y puede desactivarse una política existente", async () => {
    const root = dom();
    const settings = defaultRiskPolicy();
    settings.withdrawalIdentityEnabled = true;
    settings.withdrawalIdentityServices.ine_ocr_front = true;
    const view = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "merchant-b", version: 2, settings }) }) }),
        url: "/api/risk/policy", editable: true
    });
    await view.render(root);
    assert.equal(view.withdrawalIdentityValid, false);
    assert.match(root.textContent, /No se confirmó qué servicios/);
    assert.equal(view.withdrawalIdentityControls.ine_ocr_front.checked, true);
    assert.equal(view.withdrawalIdentityEnabled.disabled, false);
    view.withdrawalIdentityEnabled.checked = false;
    view.withdrawalIdentityEnabled.listeners.change();
    assert.equal(view.withdrawalIdentityValid, true);
    assert.equal(view.withdrawalIdentityEnabled.disabled, true);
    assert.equal(view.serialize().withdrawalIdentityServices.ine_ocr_front, true);
    assert.equal(view.serialize().withdrawalIdentityEnabled, false);
});

test("Sin autorización de Enterprise, Backoffice muestra el estado en solo lectura sin casilla editable", async () => {
    const root = dom();
    const settings = defaultRiskPolicy();
    settings.withdrawalIdentityEnabled = true;
    settings.withdrawalIdentityServices.ine_ocr_front = true;
    const availability = {
        ine_ocr_front: { contracted: true, available: true, primaryProvider: "perfect_flow_ocr" },
        ine_ocr_back: { contracted: true, available: true, primaryProvider: "perfect_flow_ocr" },
        face_liveness: { contracted: false, available: false },
        face_comparison: { contracted: false, available: false },
        ine_nominal: { contracted: false, available: false },
        curp_renapo: { contracted: false, available: false },
        trusted_ocr_auto_replace: { contracted: false, available: false }
    };
    const view = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "merchant-c", version: 1, settings }, availability) }) }),
        url: "/api/risk/policy", editable: true
    });
    await view.render(root);
    assert.equal(view.withdrawalIdentityAutoReplaceFromOcr, undefined);
    assert.match(view.withdrawalIdentityAutoReplaceStatus.textContent, /No habilitado en Enterprise/);
    assert.match(view.withdrawalIdentityAutoReplaceStatus.textContent, /se administra únicamente desde Enterprise/);
    assert.equal(view.withdrawalIdentityValid, true);
});

test("El modo de coincidencia muestra ejemplos sin porcentajes editables y conserva las demás reglas", async () => {
    const root = dom();
    const settings = { ...defaultRiskPolicy(), pldEnabled: false, withdrawalIdentityEnabled: false };
    delete settings.identityMatchMode;
    const view = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: presentRiskPolicy({ clientId: "merchant-a", version: 2, settings }) }) }),
        url: "/api/risk/policy", editable: true
    });
    await view.render(root);
    assert.equal(view.identityMatchMode.value, "balanced");
    assert.equal(view.identityMatchMode.disabled, false);
    assert.deepEqual(view.identityMatchMode.children.map(option => option.value), ["strict", "balanced", "flexible"]);
    assert.match(root.textContent, /Ejemplo: una diferencia ortográfica/);
    assert.match(root.textContent, /Ejemplo: una errata menor/);
    assert.match(root.textContent, /Ejemplo: si faltan comprobaciones confiables/);
    assert.match(root.textContent, /similitud del nombre, un RFC calculado/);
    view.identityMatchMode.value = "strict";
    const serialized = view.serialize();
    assert.equal(serialized.identityMatchMode, "strict");
    assert.equal(serialized.pldEnabled, false);
    assert.equal(serialized.withdrawalIdentityEnabled, false);
    assert.equal(serialized.enabled, false);
});

test("Auditor consulta el modo sin poder editar y conversión administrativa conserva la selección", async () => {
    const settings = { ...defaultRiskPolicy(), identityMatchMode: "flexible", engine: "score" };
    const record = presentRiskPolicy({ clientId: "merchant-b", version: 2, settings });
    const readOnly = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: record }) }), url: "/api/risk/policy", editable: false
    });
    await readOnly.render(dom());
    assert.equal(readOnly.identityMatchMode.value, "flexible");
    assert.equal(readOnly.identityMatchMode.disabled, true);
    const root = dom();
    const view = new RiskPolicyView({
        ...mockHttp({ get: async () => ({ data: record }) }), url: "/api/risk/policy", editable: true
    });
    await view.render(root);
    view.identityMatchMode.value = "strict";
    root.querySelectorAll("button").find(node => node.textContent === "Preparar reglas sencillas").listeners.click();
    assert.equal(view.identityMatchMode.value, "strict");
    assert.equal(view.serialize().identityMatchMode, "strict");
});