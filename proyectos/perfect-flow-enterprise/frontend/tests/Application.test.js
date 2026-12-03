/** Protege las páginas reales y comprueba navegación HTML; todas las respuestas son sintéticas. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";

const flush = () => new Promise(resolve => setImmediate(resolve));
function setup({ token = null, status = 200, role = "admin" } = {}) {
    const nodes = new Map();
    const calls = [];
    const navigation = [];
    const storage = new Map(token ? [["backoffice_token", token]] : []);
    const node = (tag = "div") => {
        const classes = new Set();
        const listeners = {};
        return {
            tagName: tag.toUpperCase(), nodeType: 1, dataset: {}, style: {}, children: [], attributes: [], value: "", textContent: "", disabled: false, listeners,
            classList: { add(...values) { values.forEach(value => classes.add(value)); }, remove(...values) { values.forEach(value => classes.delete(value)); }, contains(value) { return classes.has(value); }, toggle(value) { classes.has(value) ? classes.delete(value) : classes.add(value); } },
            append(...items) { this.children.push(...items); }, appendChild(item) { this.children.push(item); return item; }, replaceChildren(...items) { this.children = items; },
            setAttribute() {}, hasAttribute() { return false; }, getAttribute() { return null; }, removeAttribute() {}, querySelector() { return node("input"); }, querySelectorAll() { return []; },
            addEventListener(type, handler) { (listeners[type] ||= []).push(handler); }, reset() {}, reportValidity() { return true; }, focus() {}, remove() {},
        };
    };
    const document = {
        body: node("body"), documentElement: node("html"), createElement: node,
        querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); },
        createTreeWalker() { return { nextNode() { return null; } }; },
    };
    const sessionStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
    const user = { id: "507f1f77bcf86cd799439011", username: "operador", role };
    const window = {
        localStorage: sessionStorage, dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
        location: { assign(value) { navigation.push(value); }, reload() { navigation.push("reload"); }, origin: "http://local.test" },
    };
    const context = { document, window, sessionStorage, URLSearchParams, URL, Intl, Date, Event, AbortSignal, console, setTimeout, clearTimeout,
        NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }, MutationObserver: class { observe() {} disconnect() {} },
        fetch: async (url, options) => { calls.push({ url, options }); return { ok: status >= 200 && status < 300, status, json: async () => status === 200 ? { success: true, data: { user } } : { success: false, message: "Sesión no válida" } }; },
    };
    const Auth = moduleLoader(context)(fileURLToPath(new URL("../src/components/Auth.js", import.meta.url))).default;
    return { auth: new Auth(), calls, navigation, storage, nodes, user };
}

test("sin token no consulta datos ni ejecuta la pantalla protegida", async () => {
    const env = setup(); let opened = false;
    await env.auth.protectPage("clients", () => { opened = true; });
    assert.equal(env.calls.length, 0); assert.equal(opened, false);
    assert.equal(env.auth.session.currentUser, null);
});
test("comprueba la sesión y entrega el usuario a la página autorizada", async () => {
    const env = setup({ token: "synthetic-token" }); let received;
    await env.auth.protectPage("clients", session => { received = session.currentUser; }); await flush();
    assert.equal(received.username, "operador");
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].options.headers.Authorization, "Bearer synthetic-token");
    assert.ok(env.calls[0].url.endsWith("/api/auth/me"));
});
test("navegar abre el HTML real con filtros y conserva la sesión", async () => {
    const env = setup({ token: "synthetic-token" });
    await env.auth.protectPage("clients", () => {}); await flush();
    env.auth.navigate("withdrawals", { websiteUsernameId: "usuario 1", startDate: "2026-11-01" });
    assert.equal(env.navigation[0], "withdrawals.html?websiteUsernameId=usuario+1&startDate=2026-11-01");
    assert.equal(env.storage.get("backoffice_token"), "synthetic-token");
});
test("un rol sin permiso no abre auditoría ni realiza consultas de esa página", async () => {
    const env = setup({ token: "synthetic-token", role: "user" }); let opened = false;
    await env.auth.protectPage("audit", () => { opened = true; }); await flush();
    assert.equal(opened, false); assert.equal(env.calls.length, 1);
    env.auth.navigate("audit"); assert.equal(env.navigation.length, 0);
});
test("una sesión rechazada limpia el token y mantiene la página bloqueada", async () => {
    const env = setup({ token: "expired", status: 401 }); let opened = false;
    await env.auth.protectPage("clients", () => { opened = true; });
    assert.equal(opened, false); assert.equal(env.storage.has("backoffice_token"), false);
    assert.equal(env.auth.session.currentUser, null);
});
test("index autenticado abre dashboard mediante navegación normal", async () => {
    const env = setup({ token: "synthetic-token" });
    await env.auth.protectPage("index", () => { throw new Error("Index no debe renderizar reportes"); }); await flush();
    assert.deepEqual(env.navigation, ["dashboard.html"]);
});
