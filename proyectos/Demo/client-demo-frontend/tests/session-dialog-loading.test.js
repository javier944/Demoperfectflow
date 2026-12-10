import test from "node:test";
import assert from "node:assert/strict";
import SessionDialog from "../src/components/SessionDialog.js";

function environment() {
    class Node {
        constructor() {
            this.attributes = new Map();
            this.children = [];
            this.events = new Map();
            this.dataset = {};
            this.open = false;
            this.hidden = false;
            this.classes = new Set();
            this.classList = {
                add: name => this.classes.add(name),
                remove: name => this.classes.delete(name),
                contains: name => this.classes.has(name),
                toggle: (name, active) => active ? this.classes.add(name) : this.classes.delete(name),
            };
        }
        append(...nodes) { this.children.push(...nodes); }
        replaceChildren(...nodes) { this.children = nodes; }
        setAttribute(name, value) { this.attributes.set(name, value); }
        getAttribute(name) { return this.attributes.get(name) ?? null; }
        hasAttribute(name) { return this.attributes.has(name); }
        removeAttribute(name) { this.attributes.delete(name); }
        addEventListener(name, handler) { this.events.set(name, handler); }
        showModal() { this.open = true; }
        close() { this.open = false; this.events.get("close")?.(); }
        remove() { this.removed = true; }
    }
    globalThis.document = { createElement: () => new Node(), body: new Node() };
    const timers = new Map();
    let sequence = 0;
    globalThis.window = {
        addEventListener() {}, removeEventListener() {},
        setTimeout(callback, delay) { timers.set(++sequence, { callback, delay }); return sequence; },
        clearTimeout(id) { timers.delete(id); },
        matchMedia: () => ({ matches: false }),
    };
    return timers;
}

test("El portal conserva la carga local hasta mostrarse y luego toma control de la sesion", () => {
    environment();
    const dialog = new SessionDialog("Retiro");
    assert.equal(dialog.element.getAttribute("data-pf-session"), "true");
    dialog.showState({ title: "Preparando el retiro", message: "Preparando", loading: true });
    assert.ok(dialog.progress.element.classList.contains("session-progress--busy"));
    dialog.navigate("https://example.test/withdrawal/session");
    assert.equal(dialog.element.hasAttribute("data-pf-session-external"), false);
    assert.equal(dialog.frame.hidden, true);
    dialog.frame.events.get("load")();
    assert.equal(dialog.element.getAttribute("data-pf-session-external"), "true");
    assert.equal(dialog.status.hidden, true);
    assert.equal(dialog.frame.hidden, false);
    assert.equal(dialog.progress.element.classList.contains("session-progress--busy"), false);

    dialog.navigate("https://example.test/withdrawal/other-session");
    assert.equal(dialog.element.hasAttribute("data-pf-session-external"), false);
    assert.equal(dialog.frame.hidden, true);
    assert.equal(dialog.status.hidden, false);
    assert.ok(dialog.progress.element.classList.contains("session-progress--busy"));
    dialog.frame.events.get("load")();
    assert.equal(dialog.element.getAttribute("data-pf-session-external"), "true");
    dialog.close();
    assert.equal(dialog.element.hasAttribute("data-pf-session-external"), false);
    assert.equal(dialog.element.removed, true);
});

test("Un rechazo reemplaza el progreso sin conservar una carga activa", () => {
    environment();
    const dialog = new SessionDialog("Retiro");
    dialog.showState({ title: "Preparando el retiro", message: "Preparando", loading: true });
    const progress = dialog.progress;
    dialog.showState({ title: "No disponible", message: "Intenta nuevamente" });
    assert.equal(dialog.progress, null);
    assert.equal(progress.element.classList.contains("session-progress--busy"), false);
    assert.equal(dialog.element.hasAttribute("data-pf-session-external"), false);
});

test("La confirmación espera tres segundos y conserva el diálogo hasta cerrar lentamente", () => {
    const timers = environment();
    const dialog = new SessionDialog("Retiro");
    dialog.navigate("https://example.test/withdrawal/session");
    dialog.frame.contentWindow = {};
    let requested = 0;
    dialog.onResult = () => requested++;
    dialog.onMessage({ source: {}, origin: "https://example.test", data: "perfectflow:session-result" });
    assert.equal(requested, 0);
    dialog.onMessage({ source: dialog.frame.contentWindow, origin: "https://example.test", data: "perfectflow:session-result" });
    assert.equal(requested, 1);
    assert.equal(timers.size, 0);
    dialog.confirmResult({ title: "Datos enviados correctamente", message: "Autorizado por Perfect Flow" });
    assert.equal(dialog.frame.hidden, true);
    assert.equal(dialog.closed, false);
    const [id, timer] = [...timers.entries()][0];
    assert.equal(timer.delay, 3000);
    timers.delete(id);
    timer.callback();
    assert.equal(dialog.element.classList.contains("is-closing"), true);
    assert.equal(dialog.closed, false);
    const [last, closing] = [...timers.entries()][0];
    assert.equal(closing.delay, 1500);
    timers.delete(last);
    closing.callback();
    assert.equal(dialog.closed, true);
});

test("SessionDialog habilita cámara en portales de prueba de vida y KYC y escucha avisos del mismo origen", () => {
    environment();
    for (const portalPath of ["/identity-liveness/abc", "/identity-session/abc", "/kyc-session/abc"]) {
        const dialog = new SessionDialog("Identidad");
        dialog.navigate(`https://example.test${portalPath}#token=${"a".repeat(64)}`);
        assert.match(dialog.frame.allow || "", /camera 'src'/);
        dialog.frame.contentWindow = {};
        let notified = 0;
        dialog.onResult = () => { notified += 1; };
        dialog.onMessage({ source: dialog.frame.contentWindow, origin: "https://otro.test", data: { source: "perfect-flow-liveness", status: "verified" } });
        assert.equal(notified, 0);
        dialog.onMessage({ source: dialog.frame.contentWindow, origin: "https://example.test", data: { source: "perfect-flow-liveness", status: "verified" } });
        dialog.onMessage({ source: dialog.frame.contentWindow, origin: "https://example.test", data: { source: "perfect-flow-identity-session", status: "completed" } });
        assert.equal(notified, 2);
        dialog.close();
    }

    const bankDialog = new SessionDialog("Verificación bancaria");
    bankDialog.navigate("https://example.test/account-verification/abc");
    assert.equal(bankDialog.frame.allow, undefined);
    bankDialog.close();
});
