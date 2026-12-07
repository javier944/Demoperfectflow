import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import WithdrawalPortal from "../public/withdrawal/WithdrawalPortal.js";
import AccountVerificationPortal from "../public/account-verification/AccountVerificationPortal.js";
import WithdrawalPldFlow from "../public/withdrawal/WithdrawalPldFlow.js";
import { readIneImage } from "../public/withdrawal/AwsIdentityCapture.js";
import { SessionProgress } from "../public/shared/SessionProgress.js";
import IdentityDeviceChoice from "../public/withdrawal/IdentityDeviceChoice.js";
import QRCode from "../public/shared/vendor/qrcode-1.5.4.js";

const sessionId = "1e2f4321-1234-1234-1234-abcdef012345";
const identitySessionId = "2e2f4321-1234-1234-1234-abcdef012345";
const signedUrl = "https://validacionidentidad.com/verify/abcdef12-1234-1234-1234-123456abcdef?t=abc%2B%2F%3D";
const clabe = "012345678901234567";
const gated = { scenario: "pld_required", data: { required: true, ready: false, pending: ["identity"] }, clabe, customerName: "Client Example" };
const pending = { withdrawalPld: gated.data, identity: null };
const open = { status: "open", sessionId: identitySessionId, verificationUrl: signedUrl, verified: false };
const ready = { withdrawalPld: { required: true, ready: true, pending: [] }, identity: { verified: true } };

class Node {
    constructor(tag = "div") {
        this.tag = tag;
        this.children = [];
        this.textContent = "";
        this.attributes = {};
        this.events = {};
        this.dataset = {};
        const classes = new Set();
        this.classList = { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value) };
    }
    append(...nodes) {
        for (const node of nodes) {
            if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(child => child !== node);
            node.parentNode = this;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const node of this.children) node.parentNode = null;
        this.children = [];
        this.append(...nodes);
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(name, handler) { this.events[name] = handler; }
    focus() {}
    reportValidity() { return true; }
}

const find = (node, predicate) => {
    if (predicate(node)) return node;
    for (const next of node.children) { const found = find(next, predicate); if (found) return found; }
    return null;
};
const button = (node, label) => find(node, item => item.tag === "button" && item.textContent === label);
const response = data => Response.json({ success: true, data });
const installDocument = () => {
    const saved = { document: globalThis.document, window: globalThis.window };
    const content = new Node();
    const views = new Map([["#content", content]]);
    globalThis.document = { createElement: tag => new Node(tag), querySelector: key => {
        if (!views.has(key)) views.set(key, new Node());
        return views.get(key);
    } };
    globalThis.window = { location: { pathname: `/withdrawal/${sessionId}` }, clearTimeout, setTimeout };
    return { content, restore() { globalThis.document = saved.document; globalThis.window = saved.window; } };
};

test("el portal solo acepta enlaces firmados del proveedor y el codificador QR es local", () => {
    assert.equal(IdentityDeviceChoice.validProviderUrl(signedUrl), signedUrl);
    assert.equal(IdentityDeviceChoice.validProviderUrl(signedUrl.replace("validacionidentidad.com", "kyc.verificamex.com")), signedUrl.replace("validacionidentidad.com", "kyc.verificamex.com"));
    for (const url of [signedUrl.replace("https:", "http:"), signedUrl.replace("validacionidentidad.com", "example.com"), signedUrl.split("?")[0], signedUrl + "#fragment", signedUrl.replace("https://", "https://user@")]) {
        assert.equal(IdentityDeviceChoice.validProviderUrl(url), null);
    }
    const qr = QRCode.create(signedUrl, { errorCorrectionLevel: "M" });
    assert.ok(qr.modules.size >= 21);
    assert.ok(qr.modules.data.some(value => value === 1));
});

test("los portales tienen una sola animación en la etapa activa", () => {
    const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
    for (const name of ["withdrawal", "account-verification"]) {
        assert.match(read(`../public/${name}/index.html`), /<main\b[^>]*\bdata-pf-session\b/);
    }
    const css = read("../public/shared/styles.css");
    assert.match(css, /li\[data-state="loading"\]:last-child \.session-progress__marker\s*\{\s*animation: pf-session-pulse/);
    assert.match(css, /li\[data-state="loading"\]:not\(:last-child\)::after\s*\{[^}]*animation: pf-session-line/);
    assert.doesNotMatch(css, /li\[data-state="loading"\] \.session-progress__marker\s*\{[^}]*animation:/);
});

test("PLD usa la línea de progreso existente durante carga y la detiene al pedir consentimiento", async () => {
    const { content, restore } = installDocument();
    const progress = new SessionProgress(["Abrir sesión", "Confirmar cuenta", "Resultado"]);
    let release;
    const flow = new WithdrawalPldFlow({ sessionId, container: content, progress, onReady: () => {}, onReload: () => {}, send: () => new Promise(resolve => { release = resolve; }) });
    try {
        const assertLoading = () => {
            assert.equal(progress.container.dataset.state, "loading");
            assert.equal(progress.steps.filter(step => step.item.dataset.state === "loading").length, 1);
            assert.equal(content.children.length, 0);
        };
        const loading = flow.start(gated);
        assertLoading();
        release(response(pending));
        await loading;
        assert.equal(progress.container.dataset.state, "ready");
        const consent = flow.showConsent();
        assertLoading();
        release(response({ version: "fixture", text: "Acepto el tratamiento de datos" }));
        await consent;
        assert.equal(progress.container.dataset.state, "ready");
        const confirmation = find(content, item => item.tag === "input" && item.type === "checkbox");
        assert.ok(confirmation);
        confirmation.checked = true;
        confirmation.onchange();
        const submitting = content.children[0].children.at(-1).children[1].onclick();
        assert.equal(progress.steps.filter(step => step.item.dataset.state === "loading").length, 1);
        release(response(open));
        await submitting;
        assert.equal(progress.container.dataset.state, "waiting");
        assert.equal(progress.steps.filter(step => step.item.dataset.state === "loading").length, 0);
    } finally { flow.cancel(); restore(); }
});

test("PLD crea el intento consentido y conserva el mismo iframe durante una consulta", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    let approved = false;
    let row = open;
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: async selected => { assert.equal(selected, clabe); approved = true; }, onReload: () => {}, send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(row.verified ? ready : pending);
        if (url.endsWith("/consent")) return response({ version: "fixture", text: "Acepto el tratamiento de datos" });
        if (url.endsWith("/session") || url.endsWith("/session/" + identitySessionId)) return response(row);
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        await button(content, "Verificar INE y prueba de vida").onclick();
        const confirmation = find(content, item => item.tag === "input" && item.type === "checkbox");
        const initiate = button(content, "Iniciar validación");
        assert.equal(initiate.disabled, true);
        await initiate.onclick();
        assert.equal(calls.filter(call => call.options.method === "POST").length, 0);
        confirmation.checked = true;
        confirmation.onchange();
        await initiate.onclick();
        const creation = calls.find(call => call.options.method === "POST");
        assert.equal(creation.url, `/withdrawal-api/${sessionId}/pld/session`);
        assert.ok(creation.options.headers["Idempotency-Key"]);
        assert.deepEqual(JSON.parse(creation.options.body), { biometricConsent: true, consentVersion: "fixture" });
        button(content, "Continuar aquí").onclick();
        const frame = find(content, item => item.tag === "iframe");
        assert.equal(frame.src, signedUrl);
        assert.equal(frame.title, "Captura de INE y prueba de vida");
        assert.equal(frame.allow, "camera; microphone");
        assert.equal(frame.referrerPolicy, "no-referrer");
        assert.equal(frame.attributes["data-pf-session-external"], undefined);
        frame.events.load();
        assert.ok(find(content, item => item.textContent === "Completa los pasos de la verificación de tu identidad."));
        assert.equal(find(content, item => /\b(?:Amazon|AWS|Verificamex)\b/i.test(item.textContent)), null);
        assert.equal(frame.attributes["data-pf-session-external"], "true");
        await flow.pollIdentity(identitySessionId, flow.generation);
        assert.equal(find(content, item => item.tag === "iframe"), frame);
        assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
        row = { status: "verifying", sessionId: identitySessionId, providerValidated: true, verified: false, evidenceStatus: "pending", evidenceCount: 1 };
        await flow.pollIdentity(identitySessionId, flow.generation);
        assert.ok(find(content, item => item.textContent === "Comprobación de identidad recibida"));
        assert.ok(find(content, item => item.textContent.includes("conservando las imágenes y el video")));
        assert.equal(button(content, "Continuar retiro"), null);
        assert.equal(calls.filter(call => call.options.method === "POST").length, 1);
        row = { status: "verified", sessionId: identitySessionId, verified: true };
        await flow.pollIdentity(identitySessionId, flow.generation);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(find(content, item => item.tag === "iframe"), null);
        const continueButton = button(content, "Continuar retiro");
        assert.ok(continueButton && !continueButton.disabled);
        assert.equal(approved, false);
        await continueButton.onclick();
        assert.equal(approved, true);
    } finally { flow.cancel(); restore(); }
});

test("reanuda la captura ya vinculada sin crear otra verificación y cambia a teléfono en el mismo portal", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => {}, onReload: () => {}, send: async (url, options) => {
        calls.push({ url, method: options.method });
        return response({ ...pending, identitySession: open });
    } });
    try {
        await flow.start(gated);
        assert.deepEqual(calls, [{ url: `/withdrawal-api/${sessionId}/pld/expedient`, method: undefined }]);
        const choice = flow.captureChoice;
        choice.createQr = async value => { assert.equal(value, signedUrl); return "data:image/png;base64,AA=="; };
        button(content, "Continuar aquí").onclick();
        assert.ok(find(content, item => item.tag === "iframe"));
        choice.resetDevice();
        await button(content, "Continuar en mi teléfono").onclick();
        assert.equal(find(content, item => item.tag === "iframe"), null);
        assert.equal(choice.image.src, "data:image/png;base64,AA==");
        assert.equal(calls.length, 1);
        assert.equal(find(content, item => item.tag === "a"), null);
    } finally { flow.cancel(); restore(); }
});

test("portal de retiro autoriza la cuenta original solamente tras completar el expediente", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/pld/expedient")) return response(ready);
        if (url.endsWith("/select-account")) return Response.json({ success: true, scenario: "approved", account: { clabe, beneficiaryName: "Client Example" }, message: "Cuenta aprobada" });
        throw new Error("Ruta no esperada");
    } });
    try {
        await portal.render({ ...gated, data: ready.withdrawalPld });
        assert.deepEqual(calls.map(call => call.url), [`/withdrawal-api/${sessionId}/pld/expedient`]);
        await button(content, "Continuar retiro").onclick();
        assert.deepEqual(calls.map(call => call.url), [`/withdrawal-api/${sessionId}/pld/expedient`, `/withdrawal-api/${sessionId}/pld/expedient`, `/withdrawal-api/${sessionId}/select-account`]);
        assert.deepEqual(JSON.parse(calls.at(-1).options.body), { clabe });
        assert.ok(find(content, item => /Datos enviados correctamente/.test(item.textContent)));
        assert.equal(find(content, item => /Client Example|CLABE/.test(item.textContent)), null);
        assert.equal(portal.progress.title.textContent, "Solicitud de retiro autorizada");
    } finally { portal.pldFlow?.cancel(); portal.cancelRefresh(); restore(); }
});

const identityReady = (pending, extra = {}) => ({
    withdrawalPld: { required: true, ready: pending.length === 0, pending },
    identity: { verified: true },
    ...extra
});
const form = content => find(content, item => item.tag === "form");
const submitForm = content => form(content).onsubmit({ preventDefault() {} });

test("un RFC ya registrado se valida sin escribirlo; datos y documentos quedan con el comercio", async () => {
    const { content, restore } = installDocument();
    let summary = identityReady(["rfc", "profile", "declarations"], { rfcOnFile: true });
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe autorizar automáticamente"), send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(summary);
        if (url.endsWith("/rfc")) {
            assert.deepEqual(JSON.parse(options.body), {});
            summary = identityReady(["profile", "declarations"]);
            return response({ satVerified: true });
        }
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.equal(form(content), null);
        assert.equal(button(content, "Continuar retiro"), null);
        assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["expedient", "rfc", "expedient"]);
        assert.equal(form(content), null);
        assert.equal(find(content, item => item.tag === "input"), null);
        assert.equal(button(content, "Continuar retiro"), null);
        const refresh = button(content, "Consultar expediente");
        assert.ok(refresh);
        assert.ok(find(content, item => /No pudimos cargar tus declaraciones/.test(item.textContent)));
        summary = ready;
        await refresh.onclick();
        assert.ok(button(content, "Continuar retiro"));
    } finally { flow.cancel(); restore(); }
});

test("un RFC registrado que no coincide permite captura manual en la misma sesión sin autorizar", async () => {
    const { content, restore } = installDocument();
    let summary = identityReady(["rfc"], { rfcOnFile: true });
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe autorizar automáticamente"), send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(summary);
        if (url.endsWith("/rfc")) {
            const provided = JSON.parse(options.body);
            if (!provided.rfc) return Response.json({ success: false, message: "El RFC no pudo confirmarse." }, { status: 422 });
            assert.deepEqual(provided, { rfc: "ABCD990101ABC" });
            summary = ready;
            return response({ satVerified: true });
        }
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.ok(find(content, item => /El RFC no pudo confirmarse/.test(item.textContent)));
        assert.equal(button(content, "Continuar retiro"), null);
        const input = find(content, item => item.tag === "input");
        input.value = "abcd990101abc";
        await submitForm(content);
        assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["expedient", "rfc", "rfc", "expedient"]);
        assert.ok(button(content, "Continuar retiro"));
    } finally { flow.cancel(); restore(); }
});

test("un RFC registrado en espera no genera nuevos intentos automáticos", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => {}, send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(identityReady(["rfc"], { rfcOnFile: true }));
        if (url.endsWith("/rfc")) return Response.json({ success: false, code: "RFC_PROVIDER_UNAVAILABLE", message: "No fue posible confirmar la consulta." }, { status: 503 });
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.equal(form(content), null);
        assert.equal(calls.filter(call => call.url.endsWith("/rfc")).length, 1);
        assert.ok(button(content, "Consultar expediente"));
        await button(content, "Consultar expediente").onclick();
        await button(content, "Consultar expediente").onclick();
        assert.equal(calls.filter(call => call.url.endsWith("/rfc")).length, 1);
        assert.equal(button(content, "Continuar retiro"), null);
    } finally { flow.cancel(); restore(); }
});

test("Una falla técnica deja el SAT pendiente para otro retiro sin botón de reintento", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    let summary = identityReady(["rfc"], { rfcOnFile: true });
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No autorizar automáticamente"), send: async (url, options) => {
        if (url.endsWith("/expedient")) return response(summary);
        if (url.endsWith("/rfc")) {
            calls.push(JSON.parse(options.body));
            summary = { ...ready, withdrawalPld: { ...ready.withdrawalPld, fiscalDeferred: true } };
            return Response.json({ success: false, code: "RFC_PROVIDER_DEFERRED", message: "Quedó pendiente." }, { status: 503 });
        }
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.deepEqual(calls, [{}]);
        assert.equal(button(content, "Reintentar consulta SAT"), null);
        assert.ok(button(content, "Continuar retiro"));
        assert.ok(find(content, item => /consulta SAT queda pendiente para el siguiente retiro/.test(item.textContent)));
    } finally { flow.cancel(); restore(); }
});
test("si no existe RFC registrado se solicita exclusivamente ese dato", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => {}, send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(identityReady(["rfc", "profile", "declarations"], { rfcOnFile: false }));
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.ok(form(content));
        assert.equal(calls.length, 1);
        assert.equal(form(content).children.filter(item => item.tag === "label").length, 1);
        assert.equal(button(content, "Continuar retiro"), null);
    } finally { flow.cancel(); restore(); }
});

test("Las declaraciones se solicitan sin URL ni versión del aviso del casino", async () => {
    const { content, restore } = installDocument();
    const progress = new SessionProgress(["Abrir sesión", "Confirmar cuenta", "Resultado"]);
    const consent = { version: "declaration-v1", text: "Confirma tus declaraciones.", privacyNoticeVersion: null,
        privacyNoticeAcceptanceSource: "customer_confirmed_at_merchant" };
    let summary = identityReady(["declarations"], { declarationConsent: consent });
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, progress, onReady: () => assert.fail("No debe autorizar automáticamente"), send: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/expedient")) return response(summary);
        if (url.endsWith("/declarations")) {
            assert.deepEqual(JSON.parse(options.body), { fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true,
                declarationConsentVersion: "declaration-v1" });
            summary = ready;
            return response(summary);
        }
        throw new Error("Ruta no esperada");
    } });
    try {
        await flow.start(gated);
        assert.equal(find(content, item => item.tag === "a"), null);
        assert.equal(find(content, item => item.tag === "input" && item.type !== "checkbox" && !item.disabled), null);
        assert.equal(button(content, "Continuar retiro"), null);
        await submitForm(content);
        assert.equal(calls.length, 1);
        const funds = find(content, item => item.name === "fundsOwnAndOnOwnBehalf");
        const owner = find(content, item => item.name === "knowsBeneficialOwner");
        funds.value = "true";
        owner.value = "false";
        owner.onchange();
        const checkboxes = form(content).children.filter(item => item.tag === "label").map(item => item.children[0]).filter(item => item?.type === "checkbox");
        assert.equal(checkboxes.length, 2);
        checkboxes[0].checked = true;
        await submitForm(content);
        assert.equal(calls.length, 1, "No se registra aceptación no confirmada");
        checkboxes[1].checked = true;
        await submitForm(content);
        assert.equal(calls.length, 3);
        assert.ok(button(content, "Continuar retiro"));
        assert.equal(form(content), null);
    } finally { flow.cancel(); restore(); }
});

test("No se inventan declaraciones cuando no se carga su contrato", async () => {
    const { content, restore } = installDocument();
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => {}, send: async () => response(identityReady(["declarations"], {
        declarationConsent: null
    })) });
    try {
        await flow.start(gated);
        assert.equal(form(content), null);
        assert.equal(find(content, item => item.tag === "a"), null);
        assert.ok(button(content, "Consultar expediente"));
        assert.equal(button(content, "Continuar retiro"), null);
    } finally { flow.cancel(); restore(); }
});
test("En otro retiro se consulta el RFC pendiente sin pedirlo de nuevo", async () => {
    const { content, restore } = installDocument();
    const account = { clabe, rfc: "ABCD990101ZZZ", requiresIdentityConfirmation: true };
    const calls = [];
    let selections = 0;
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, body: options?.body && JSON.parse(options.body) });
        if (url.endsWith("/select-account")) {
            if (++selections === 1) return Response.json({ scenario: "identity_required", code: "KYC_IDENTITY_CONFIRMATION_REQUIRED", deferredRfc: true, success: false });
            return Response.json({ ...gated, success: false });
        }
        if (url.endsWith("/validate-rfc")) return Response.json({ success: true, code: "RFC_SAT_VERIFIED", satVerified: true });
        if (url.endsWith("/pld/expedient")) return response(pending);
        throw new Error("Ruta no esperada");
    } });
    try {
        await portal.continueSelectedAccount(account);
        const queries = calls.filter(call => call.url.endsWith("/validate-rfc"));
        assert.equal(queries.length, 1);
        assert.deepEqual(queries[0].body, { clabe });
        assert.equal(selections, 2);
        assert.equal(find(content, item => item.id === "capturedRfc"), null);
        assert.equal(button(content, "Reintentar consulta SAT"), null);
    } finally { portal.pldFlow?.cancel(); restore(); }
});
test("No es mi RFC: valida el RFC capturado ante el SAT y continúa con la misma cuenta hacia INE", async () => {
    const { content, restore } = installDocument();
    const account = { clabe, rfc: "ABCD990101ZZZ", requiresIdentityConfirmation: true };
    const calls = [];
    let release;
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/validate-rfc")) return new Promise(resolve => { release = resolve; });
        if (url.endsWith("/select-account")) return Response.json({ ...gated, success: false });
        if (url.endsWith("/pld/expedient")) return response(pending);
        throw new Error("Ruta no esperada");
    } });
    try {
        portal.renderIdentityForm(account);
        button(content, "No es mi RFC").events.click();
        const form = find(content, node => node.tag === "form");
        const input = find(content, node => node.id === "capturedRfc");
        input.value = "ABCD990101ABC";
        const event = { preventDefault() {} };
        const submit = form.events.submit(event);
        await form.events.submit(event);
        assert.deepEqual(calls.map(call => call.url), ["/withdrawal-api/" + sessionId + "/validate-rfc"]);
        const validate = calls[0];
        assert.deepEqual(JSON.parse(validate.options.body), { clabe, rfc: "ABCD990101ABC" });
        release(Response.json({ success: true, code: "RFC_SAT_VERIFIED", satVerified: true, scenario: "identity_confirmed" }));
        await submit;
        assert.deepEqual(calls.map(call => call.url), [
            "/withdrawal-api/" + sessionId + "/validate-rfc",
            "/withdrawal-api/" + sessionId + "/select-account",
            "/withdrawal-api/" + sessionId + "/pld/expedient"
        ]);
        assert.deepEqual(JSON.parse(calls[1].options.body), { clabe });
        assert.ok(button(content, "Verificar INE y prueba de vida"));
        assert.equal(button(content, "Usar esta cuenta"), null);
        assert.equal(find(content, node => node.id === "capturedRfc"), null);
    } finally { portal.pldFlow?.cancel(); portal.cancelRefresh(); restore(); }
});

test("un RFC capturado sin confirmación fiscal no permite continuar", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, options });
        return Response.json({ success: false, code: "RFC_VALIDATION_REVIEW", satVerified: false, message: "No se pudo confirmar el RFC." }, { status: 422 });
    } });
    try {
        portal.renderCapturedRfcForm({ clabe });
        const input = find(content, node => node.id === "capturedRfc");
        input.value = "ABCD990101ABC";
        await find(content, node => node.tag === "form").events.submit({ preventDefault() {} });
        assert.equal(calls.length, 1);
        assert.equal(find(content, node => node.id === "capturedRfc"), input);
        assert.equal(button(content, "Usar esta cuenta"), null);
        assert.equal(portal.progress.container.dataset.state, "error");
    } finally { portal.cancelRefresh(); restore(); }
});

test("el cliente que confirma el cálculo continúa sin reescribirlo, pero no se simula evidencia SAT", async () => {
    const { content, restore } = installDocument();
    const account = { clabe, rfc: "ABCD990101ZZZ", requiresIdentityConfirmation: true };
    const calls = [];
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/confirm-identity")) return Response.json({ success: true, scenario: "identity_confirmed", satVerified: false, code: "RFC_CUSTOMER_CONFIRMED" });
        if (url.endsWith("/select-account")) return Response.json({ ...gated, success: false });
        if (url.endsWith("/pld/expedient")) return response(pending);
        throw new Error("Ruta no esperada");
    } });
    try {
        portal.renderIdentityForm(account);
        const form = find(content, node => node.tag === "form");
        find(content, node => node.type === "checkbox").checked = true;
        await form.events.submit({ preventDefault() {} });
        assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["confirm-identity", "select-account", "expedient"]);
        assert.deepEqual(JSON.parse(calls[0].options.body), { clabe, rfc: account.rfc, confirmed: true });
        assert.ok(button(content, "Verificar INE y prueba de vida"));
        assert.equal(button(content, "Usar esta cuenta"), null);
    } finally { portal.pldFlow?.cancel(); portal.cancelRefresh(); restore(); }
});

test("no se vuelve a solicitar RFC ni a consultar SAT cuando el servidor ya lo confirmó", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const account = { clabe, beneficiaryName: "Client Example", rfc: "ABCD990101ABC", requiresIdentityConfirmation: false };
    const portal = new WithdrawalPortal({ sessionId, request: async (url, options) => {
        calls.push({ url, options });
        if (url.endsWith("/select-account")) return Response.json({ ...gated, success: false, data: { required: true, ready: false, pending: ["profile"] } });
        if (url.endsWith("/pld/expedient")) return response(identityReady(["profile"], { rfcOnFile: true }));
        throw new Error("Ruta no esperada");
    } });
    try {
        portal.render({ scenario: "select_account", accounts: [account] });
        find(content, node => node.tag === "select").value = "0";
        const select = button(content, "Usar esta cuenta");
        await select.events.click();
        assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), ["select-account", "expedient"]);
        assert.equal(form(content), null);
        assert.ok(button(content, "Consultar expediente"));
        assert.equal(button(content, "Usar esta cuenta"), null);
    } finally { portal.pldFlow?.cancel(); portal.cancelRefresh(); restore(); }
});
test("El mismo portal pregunta el domicilio sin repetir identidad ni solicitar documento si coincide", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    let confirmed = false;
    const summary = identityReady(["domicile"], { domicile: { status: "required", ineAddress: "CALLE DE PRUEBA 123" } });
    const flow = new WithdrawalPldFlow({sessionId,container:content,send:async (url,options) => {
        calls.push({url,options});
        if(url.endsWith("/domicile")) { confirmed=true; return response({status:"confirmed_ine"}); }
        return response(confirmed ? ready : summary);
    }});
    try {
        await flow.start(gated);
        assert.ok(find(content,item=>item.textContent==="CALLE DE PRUEBA 123"));
        assert.ok(button(content,"Sí, es mi domicilio"));
        button(content,"No, cambió mi domicilio").onclick();
        assert.ok(find(content,item=>item.tag==="input" && item.type==="file" && item.required===true));
        assert.equal(calls.length,1);
        button(content,"Volver").onclick();
        await button(content,"Sí, es mi domicilio").onclick();
        assert.deepEqual(JSON.parse(calls[1].options.body),{matchesIne:true});
        assert.ok(button(content,"Continuar retiro"));
        assert.equal(calls.some(call=>call.url.endsWith("/session")),false);
    } finally { flow.cancel(); restore(); }
});

test("El formulario PLD combina ocupación y declaraciones, sin pedir contactos ni repetir validaciones", async () => {
    const { content, restore } = installDocument();
    const consent = { version: "declaration-v3", text: "DECLARA REALMENTE", privacyNoticeVersion: "2026",
        privacyNoticeAcceptanceSource: "customer_confirmed_at_merchant" };
    let summary = identityReady(["profile","declarations"], { declarationConsent: consent,
        profileRequirements: { occupationRequired:true, countryOfBirthRequired:false, merchantContactRequired:false, recordRequired:true } });
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container:content, onReady:()=>assert.fail("No autorizar automáticamente"),
        send:async (url,options) => {
            calls.push({url,body:options?.body && JSON.parse(options.body)});
            if(url.endsWith("/expedient"))return response(summary);
            if(url.endsWith("/profile"))return response({profileRecorded:true});
            if(url.endsWith("/declarations")) { summary=ready;return response(summary); }
            throw new Error("Ruta inesperada");
        }
    });
    try {
        await flow.start(gated);
        const occupation = find(content,item=>item.tag==="label"&&/ocupación/i.test(item.textContent));
        assert.ok(occupation);
        occupation.children[0].value="Ingeniera";
        occupation.children[0].oninput();
        assert.equal(occupation.children[0].value,"INGENIERA");
        assert.equal(find(content,item=>item.tag==="input"&&["email","tel"].includes(item.type)),null);
        assert.equal(find(content,item=>item.tag==="label"&&/país naciste/i.test(item.textContent)),null);
        find(content,item=>item.name==="fundsOwnAndOnOwnBehalf").value="true";
        const owner = find(content,item=>item.name==="knowsBeneficialOwner");owner.value="false";owner.onchange();
        form(content).children.filter(item=>item.tag==="label").map(item=>item.children[0]).filter(item=>item?.type==="checkbox").forEach(item=>{item.checked=true});
        await submitForm(content);
        assert.deepEqual(calls.map(call=>call.url.split("/").pop()),["expedient","profile","declarations","expedient"]);
        assert.deepEqual(calls[1].body,{occupation:"INGENIERA"});
        assert.equal(calls[2].body.fundsOwnAndOnOwnBehalf,true);
        assert.ok(button(content,"Continuar retiro"));
    } finally { flow.cancel(); restore(); }
});

test("el cierre exitoso del retiro solo notifica un posible resultado, sin datos sensibles", () => {
    const { content, restore } = installDocument();
    const messages = [];
    window.parent = { postMessage(...args) { messages.push(args); } };
    const portal = new WithdrawalPortal({ sessionId });
    try {
        portal.render({ success: false, scenario: "approved", account: { clabe } });
        portal.render({ success: true, scenario: "customer_service", status: "rejected", message: "Rechazado" });
        assert.deepEqual(messages, []);
        portal.render({ success: true, scenario: "approved", account: { clabe, beneficiaryName: "Client Example", rfc: "RFC-FIXTURE" } });
        portal.render({ success: true, scenario: "approved", account: { clabe, beneficiaryName: "Client Example" } });
        assert.deepEqual(messages, [["perfectflow:session-result", "*"]]);
        assert.equal(portal.progress.container.dataset.state, "complete");
        assert.ok(find(content, item => /Todavía no confirma un pago/.test(item.textContent)));
        assert.equal(find(content, item => /Client Example|RFC-FIXTURE|012345678901234567/.test(item.textContent)), null);
    } finally { portal.cancelRefresh(); restore(); }
});

test("el portal bancario conserva la lista inicial y solo anuncia un resultado de la cuenta solicitada", () => {
    const { content, restore } = installDocument();
    const messages = [];
    window.parent = { postMessage(...args) { messages.push(args); } };
    const portal = new AccountVerificationPortal({ sessionId });
    const oldAccount = { clabe: "012345678901234567", verificationStatus: "verified", beneficiaryName: "Titular ejemplo" };
    const newAccount = { clabe: "014180140430065410", verificationStatus: "verified", beneficiaryName: "Titular ejemplo" };
    const data = { ok: true, success: true, scenario: "accounts", accounts: [oldAccount, newAccount], pendingVerifications: [] };
    // En esta prueba de estado no necesitamos montar el selector de cuentas completo.
    const rendered = [];
    portal.renderAccounts = value => rendered.push(value);
    try {
        portal.render(data);
        assert.equal(rendered.length, 1);
        assert.deepEqual(messages, []);
        portal.submittedClabe = newAccount.clabe;
        portal.render({ ...data, status: "pending", pendingVerifications: [{ clabe: newAccount.clabe }] });
        portal.render({ ...data, status: "pending" });
        portal.render({ ...data, status: "error" });
        portal.render({ ...data, reconciliationRequired: true });
        portal.render({ ...data, success: false });
        assert.deepEqual(messages, []);
        portal.render(data);
        portal.render(data);
        assert.deepEqual(messages, [["perfectflow:session-result", "*"]]);
        assert.equal(portal.progress.container.dataset.state, "complete");
        assert.ok(find(content, item => /Datos enviados correctamente/.test(item.textContent)));
        assert.equal(find(content, item => /Titular ejemplo|014180140430065410/.test(item.textContent)), null);
    } finally { portal.clearTimer(); restore(); }
});

test("el seguimiento bancario vinculado anuncia solo un resultado verificado y mantiene las pruebas como simulación", () => {
    const { content, restore } = installDocument();
    const messages = [];
    window.parent = { postMessage(...args) { messages.push(args); } };
    const portal = new AccountVerificationPortal({ sessionId });
    const data = { ok: true, success: true, scenario: "linked_validation", readOnly: true, message: "Prueba controlada" };
    try {
        portal.render({ ...data, status: "pending" });
        portal.render({ ...data, status: "review" });
        assert.deepEqual(messages, []);
        portal.render({ ...data, status: "verified", simulation: true });
        assert.deepEqual(messages, [["perfectflow:session-result", "*"]]);
        assert.ok(find(content, item => /Resultado de la prueba registrado/.test(item.textContent)));
        assert.ok(find(content, item => /Prueba controlada/.test(item.textContent)));
    } finally { portal.clearTimer(); restore(); }
});

test("el portal de retiro muestra completado solo con el estado financiero confirmado", () => {
    const { content, restore } = installDocument();
    const messages = [];
    window.parent = { postMessage(...args) { messages.push(args); } };
    const portal = new WithdrawalPortal({ sessionId });
    try {
        portal.render({ success: true, scenario: "customer_service", status: "returned", message: "Devuelto" });
        assert.deepEqual(messages, []);
        portal.render({ success: true, scenario: "customer_service", status: "completed", message: "Finalizado" });
        assert.deepEqual(messages, [["perfectflow:session-result", "*"]]);
        assert.equal(portal.progress.title.textContent, "Retiro completado");
        assert.ok(find(content, item => /El comercio informó el resultado financiero/.test(item.textContent)));
    } finally { portal.cancelRefresh(); restore(); }
});

// Los intentos históricos que no entregaron una autorización utilizable se conservan sin recaptura.
test("Una sesión histórica AWS abierta permite consultar, pero no carga INE ni envía otra validación", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const progress = new SessionProgress(["Abrir sesión", "Confirmar cuenta", "Resultado"]);
    const row = { ...open, providerMode: "aws_verificamex_hybrid", verificationUrl: null,
        awsLiveness: { sessionId: "synthetic", region: "us-east-1" } };
    const summary = { ...pending, identitySession: row };
    const flow = new WithdrawalPldFlow({ sessionId, container: content, progress, onReady: () => assert.fail("No debe continuar al retiro"), onReload: () => {},
        send: async (url, options) => { calls.push({ url, method: options.method }); return response(summary); } });
    try {
        await flow.start(gated);
        assert.ok(find(content, item => /captura de identidad no está disponible/.test(item.textContent)));
        assert.equal(find(content, item => item.tag === "input" && item.type === "file"), null);
        assert.equal(button(content, "Enviar documentos y validar identidad"), null);
        assert.equal(progress.container.dataset.state, "waiting");
        await button(content, "Consultar estado").onclick();
        assert.equal(calls.length, 2);
        assert.ok(calls.every(call => call.url.endsWith("/expedient") && !call.method));
    } finally { flow.cancel(); restore(); }
});

test("El resultado AWS con comprobaciones oficiales pendientes no anuncia éxito ni invita a repetir la captura", async () => {
    const { content, restore } = installDocument();
    const row = { ...open, status: "review", providerMode: "aws_only", providerStatus: "FINISHED", result: 100,
        reason: "OFFICIAL_IDENTITY_CHECKS_REQUIRED" };
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe continuar al retiro"), onReload: () => {},
        send: async (url, options) => { calls.push({ url, method: options.method }); return response({ ...pending, identitySession: row }); } });
    try {
        await flow.start(gated);
        assert.ok(find(content, item => /faltan comprobaciones oficiales/.test(item.textContent)));
        assert.equal(find(content, item => /Comprobación de identidad recibida \(100\/100\)/.test(item.textContent)), null);
        assert.equal(button(content, "Revisar e intentar nuevamente"), null);
        assert.ok(button(content, "Consultar estado"));
        assert.equal(calls.length, 1);
    } finally { flow.cancel(); restore(); }
});

test("Indisponibilidad del cliente AWS muestra consulta de estado y no repite el POST", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe continuar al retiro"), onReload: () => {},
        send: async (url, options) => {
            calls.push({ url, method: options.method });
            if (url.endsWith("/expedient")) return response(pending);
            if (url.endsWith("/consent")) return response({ version: "fixture", text: "Acepto el tratamiento de datos" });
            if (url.endsWith("/session")) return Response.json({ success: false, code: "AWS_LIVENESS_CAPTURE_UNAVAILABLE", message: "Captura no disponible" }, { status: 503 });
            throw new Error("Ruta no esperada");
        } });
    try {
        await flow.start(gated);
        await button(content, "Verificar INE y prueba de vida").onclick();
        const consent = find(content, item => item.tag === "input" && item.type === "checkbox");
        consent.checked = true;
        consent.onchange();
        await button(content, "Iniciar validación").onclick();
        assert.ok(find(content, item => /captura de identidad no está disponible/.test(item.textContent)));
        assert.equal(button(content, "Revisar e intentar nuevamente"), null);
        assert.ok(button(content, "Consultar estado"));
        await button(content, "Consultar estado").onclick();
        assert.equal(calls.filter(call => call.method === "POST").length, 1);
    } finally { flow.cancel(); restore(); }
});

const awsPendingStart = { ...open, providerMode: "aws_verificamex_hybrid", verificationUrl: null,
    awsLiveness: { pendingStart: true, region: "us-east-1" } };
const awsSessionId = "3e2f4321-1234-1234-1234-abcdef012345";
const sampleImages = [{ mimeType: "image/jpeg", base64: "YWJj" }, { mimeType: "image/png", base64: "ZGVm" }];
const awsAuthorization = () => ({
    awsLiveness: { sessionId: awsSessionId, region: "us-east-1", expiresAt: new Date(Date.now() + 170000).toISOString() },
    credentials: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret", sessionToken: "fixture-token", expiration: new Date(Date.now() + 900000).toISOString() }
});
const gather = (node, predicate) => [ ...(predicate(node) ? [node] : []), ...node.children.flatMap(child => gather(child, predicate)) ];
const prepareAws = async (content) => {
    assert.equal(gather(content, item => item.tag === "input" && item.type === "file").length, 0);
    const begin = button(content, "Continuar a prueba de vida");
    assert.equal(begin.disabled, true);
    await begin.onclick();
    await button(content, "Capturar frente de prueba").onclick();
    assert.equal(begin.disabled, true);
    await button(content, "Capturar reverso de prueba").onclick();
    assert.equal(begin.disabled, false);
    return begin;
};
const awsFixture = ({ startResponse, completeResponse, pollResponse, cameraSupported = true } = {}) => {
    const { content, restore } = installDocument();
    const calls = [], order = [];
    let mount, unmounted = 0, verified = false;
    const progress = new SessionProgress(["Abrir sesión", "Confirmar cuenta", "Resultado"]);
    const flow = new WithdrawalPldFlow({
        sessionId, container: content, progress, onReady: () => assert.fail("No autorizar retiro desde la captura"),
        onReload: () => {},
        awsCaptureOptions: {
            documentCaptureFactory: options => {
                assert.equal(options.allowFile, true);
                let host, front, back;
                return {
                    render(container) {
                        host = container;
                        front = new Node("button");
                        front.textContent = "Capturar frente de prueba";
                        front.onclick = () => options.onChange({ frontImage: sampleImages[0] });
                        back = new Node("button");
                        back.textContent = "Capturar reverso de prueba";
                        back.onclick = () => options.onChange({ frontImage: sampleImages[0], backImage: sampleImages[1] });
                        host.replaceChildren(front, back);
                    },
                    setDisabled(disabled) { front.disabled = back.disabled = disabled; },
                    destroy() { host.replaceChildren(); }
                };
            },
            cameraSupported: () => cameraSupported,
            loadDetector: async () => {
                order.push("detector");
                return { mount: (_host, options) => { mount = options; return () => { unmounted++; }; } };
            }
        },
        send: async (url, options) => {
            const method = options.method || "GET";
            const body = options.body && JSON.parse(options.body);
            calls.push({ url, method, body });
            if (url.endsWith("/expedient")) return response(verified ? ready : { ...pending, identitySession: awsPendingStart });
            if (url.endsWith("/aws-credentials")) {
                order.push("credentials");
                return startResponse ? startResponse() : response(awsAuthorization());
            }
            if (url.endsWith("/aws-complete")) {
                order.push("complete");
                const value = completeResponse ? completeResponse() : { ...awsPendingStart, status: "verified", verified: true };
                verified = value.verified === true;
                return response(value);
            }
            if (url.endsWith("/session/" + identitySessionId)) return response(pollResponse ? pollResponse() : { ...awsPendingStart,
                awsLiveness: awsAuthorization().awsLiveness });
            throw new Error("Ruta de prueba no esperada");
        }
    });
    return { content, restore, calls, order, flow, progress, mounted: () => mount, unmounted: () => unmounted,
        close() { flow.cancel(); restore(); } };
};

test("AWS prepara los dos documentos y carga el SDK antes de abrir una única captura oficial", async () => {
    const f = awsFixture();
    try {
        await f.flow.start(gated);
        assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
        const begin = await prepareAws(f.content);
        await begin.onclick();
        await begin.onclick();
        assert.deepEqual(f.order, ["detector", "credentials"]);
        assert.equal(f.progress.container.dataset.state, "waiting");
        const mount = f.mounted();
        assert.ok(mount);
        assert.equal(mount.sessionId, awsSessionId);
        assert.equal(mount.region, "us-east-1");
        assert.equal((await mount.credentialProvider()).sessionToken, "fixture-token");
        assert.equal(button(f.content, "Continuar retiro"), null);
        assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
        await mount.onAnalysisComplete();
        await mount.onAnalysisComplete();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(f.unmounted(), 1);
        assert.equal(button(f.content, "Continuar retiro").disabled, false);
        assert.deepEqual(f.calls.filter(call => call.method === "POST").map(call => call.body), [
            {}, { frontImage: sampleImages[0], backImage: sampleImages[1] }
        ]);
        assert.ok(f.calls.find(call => call.method === "POST" && call.url.endsWith(identitySessionId + "/aws-complete")));
        await assert.rejects(mount.credentialProvider(), /ya no está vigente/);
    } finally { f.close(); }
});

test("AWS no emite autorización si no existe una cámara segura", async () => {
    const f = awsFixture({ cameraSupported: false });
    try {
        await f.flow.start(gated);
        const begin = await prepareAws(f.content);
        await begin.onclick();
        assert.ok(find(f.content, item => item.textContent.includes("La cámara no está disponible")));
        assert.deepEqual(f.order, []);
        assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
    } finally { f.close(); }
});

test("Cancelar la captura AWS libera el SDK y solo permite consultar la misma sesión", async () => {
    const f = awsFixture();
    try {
        await f.flow.start(gated);
        await (await prepareAws(f.content)).onclick();
        const mount = f.mounted();
        mount.onUserCancel();
        assert.equal(f.unmounted(), 1);
        assert.equal(f.flow.awsCapture, null);
        assert.equal(button(f.content, "Continuar retiro"), null);
        await button(f.content, "Consultar estado").onclick();
        await mount.onAnalysisComplete();
        assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
        assert.ok(find(f.content, item => item.textContent.includes("Verificación pendiente")));
        await assert.rejects(mount.credentialProvider(), /ya no está vigente/);
    } finally { f.close(); }
});

test("AWS no reemite credenciales ante respuesta incierta o autorización vencida", async () => {
    for (const startResponse of [
        () => { throw new Error("error de red"); },
        () => response({ ...awsAuthorization(), awsLiveness: { ...awsAuthorization().awsLiveness, expiresAt: new Date(Date.now() - 1).toISOString() } })
    ]) {
        const f = awsFixture({ startResponse });
        try {
            await f.flow.start(gated);
            await (await prepareAws(f.content)).onclick();
            assert.equal(f.mounted(), undefined);
            assert.ok(find(f.content, item => item.textContent.includes("No se pudo confirmar la autorización")));
            await button(f.content, "Consultar estado").onclick();
            assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
        } finally { f.close(); }
    }
});

test("AWS utiliza respaldo solamente cuando el servidor devuelve la sesión Verificamex vinculada", async () => {
    const f = awsFixture({ startResponse: () => response({ identity: { ...open, providerMode: "verificamex_v3", fallbackUsed: true } }) });
    try {
        await f.flow.start(gated);
        await (await prepareAws(f.content)).onclick();
        assert.equal(f.mounted(), undefined);
        assert.equal(f.flow.awsCapture, null);
        assert.equal(f.flow.captureChoice.verificationUrl, signedUrl);
        assert.equal(f.calls.filter(call => call.method === "POST").length, 1);
    } finally { f.close(); }
});

test("LIVENESS_IN_PROGRESS reconsulta únicamente la finalización original, no crea otra sesión", async () => {
    let attempts = 0;
    const f = awsFixture({ completeResponse: () => ++attempts === 1 ?
        { ...awsPendingStart, status: "open", reason: "LIVENESS_IN_PROGRESS" } : { ...awsPendingStart, status: "verifying" } });
    try {
        await f.flow.start(gated);
        await (await prepareAws(f.content)).onclick();
        await f.mounted().onAnalysisComplete();
        const capture = f.flow.awsCapture;
        assert.ok(capture?.active);
        assert.equal(f.unmounted(), 1);
        assert.equal(button(f.content, "Continuar retiro"), null);
        clearTimeout(capture.timer);
        await capture.submitEvidence();
        assert.equal(f.flow.awsCapture, null);
        assert.deepEqual(f.order, ["detector", "credentials", "complete", "complete"]);
        const posts = f.calls.filter(call => call.url.endsWith("/aws-complete"));
        assert.deepEqual(posts[0].body, posts[1].body);
    } finally { f.close(); }
});

test("No se vuelve a abrir una captura AWS al recargar mientras el servidor la esté conciliando", async () => {
    const { content, restore } = installDocument();
    const calls = [];
    const started = { ...awsPendingStart, status: "open", awsLiveness: awsAuthorization().awsLiveness };
    const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe continuar"), onReload: () => {},
        send: async (url, options) => { calls.push(options.method || "GET"); return response(url.endsWith("/expedient") ?
            { ...pending, identitySession: started } : { ...started, status: "review", reason: "RECONCILIATION_PENDING" }); }
    });
    try {
        await flow.start(gated);
        assert.equal(button(content, "Continuar a prueba de vida"), null);
        await button(content, "Consultar estado").onclick();
        assert.ok(find(content, item => item.textContent.includes("pendiente de conciliación")));
        assert.equal(button(content, "Revisar e intentar nuevamente"), null);
        assert.deepEqual(calls, ["GET", "GET"]);
    } finally { flow.cancel(); restore(); }
});

test("Los archivos de INE se limitan a JPEG/PNG de 2MB y no se confía en el MIME declarado", async () => {
    for (const file of [
        new Blob(["txt"], { type: "text/plain" }),
        new Blob(["notpng"], { type: "image/png" }),
        new Blob([Buffer.alloc(2 * 1024 * 1024 + 1)], { type: "image/jpeg" }),
        new Blob([], { type: "image/png" })
    ]) await assert.rejects(readIneImage(file), /imagen JPG o PNG/);
});

test("Advertencia del proveedor y fotosensibilidad permite cancelar antes de cualquier credencial", async () => {
    const f = awsFixture();
    try {
        await f.flow.start(gated);
        assert.ok(find(f.content, item => item.textContent.includes("Virginia (Estados Unidos)") && item.textContent.includes("no el video completo") && item.textContent.includes("proveedor tecnológico externo")));
        assert.equal(find(f.content, item => /\b(?:Amazon|AWS|Verificamex|STP)\b/i.test(item.textContent)), null);
        assert.ok(find(f.content, item => item.textContent.includes("fotosensibilidad")));
        await prepareAws(f.content);
        const cancel = button(f.content, "Cancelar captura");
        assert.ok(cancel && !cancel.disabled);
        cancel.onclick();
        assert.equal(f.flow.awsCapture, null);
        assert.ok(find(f.content, item => item.textContent.includes("Has cancelado antes de iniciar la prueba")));
        assert.equal(f.calls.filter(call => call.method === "POST").length, 0);
        assert.deepEqual(f.order, []);
    } finally { f.close(); }
});

test("El portal muestra errores sin marcas ni direcciones del proveedor", async () => {
    for (const [message, display, network] of [
        ["Amazon AWS no pudo confirmar los datos.", "El servicio externo no pudo confirmar los datos.", false],
        ["Verificamex no pudo confirmar la consulta.", "El servicio externo no pudo confirmar la consulta.", true],
        ["Consulta https://rekognition.us-east-1.amazonaws.com/estado?token=sintetico", "Consulta el estado de tu sesión.", false]
    ]) {
        const { content, restore } = installDocument();
        const calls = [];
        const flow = new WithdrawalPldFlow({ sessionId, container: content, onReady: () => assert.fail("No debe autorizar retiro"), onReload: () => {},
            send: async (url, options) => {
                calls.push({ url, method: options.method });
                if (network) throw new Error(message);
                return Response.json({ success: false, code: "CAPTURE_UNAVAILABLE", message }, { status: 503 });
            } });
        try {
            await flow.start(gated);
            assert.ok(find(content, item => item.textContent.includes(display)));
            assert.equal(find(content, item => /Amazon|AWS|Verificamex|https?:\/\/|amazonaws\.com/i.test(item.textContent)), null);
            assert.ok(button(content, "Consultar nuevamente"));
            assert.equal(calls.length, 1);
            assert.ok(calls.every(call => !call.method));
        } finally { flow.cancel(); restore(); }
    }
});

test("La prueba de vida independiente mantiene la información biométrica y el aviso sin branding externo", () => {
    const html = readFileSync(new URL("../public/identity-liveness/index.html", import.meta.url), "utf8");
    assert.match(html, /proveedor tecnológico externo/);
    assert.match(html, /conserva cifradas las imágenes de referencia y auditoría/);
    assert.match(html, /no recibe el video completo/);
    assert.match(html, /aviso de privacidad del comercio/);
    assert.doesNotMatch(html, /Amazon|AWS|Verificamex|Rekognition|Textract/i);
});
