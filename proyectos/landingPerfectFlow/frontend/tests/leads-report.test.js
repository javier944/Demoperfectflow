/** Comprueba filas, paginación y errores reales del módulo de contactos con DOM controlado. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));

class Element {
    constructor(tag = "div") {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.listeners = {};
        this.textContent = "";
        this.classList = { add() {}, remove() {} };
    }
    appendChild(child) { this.children.push(child); return child; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    setAttribute(name, value) { this[name] = value; }
}

const setup = (responses) => {
    const selectors = [
        ".leads__text-container", ".leads__headers-container", ".leads__data-container",
        "#reloadLeads", "#previousLeads", "#nextLeads", "#leadsStatus", "#leadsPage",
    ];
    const elements = new Map(selectors.map((selector) => [selector, new Element()]));
    const calls = [];
    const context = {
        URLSearchParams,
        AbortSignal,
        console: { error() {} },
        window: { location: { hostname: "localhost" } },
        document: {
            body: new Element("body"),
            createElement: (tag) => new Element(tag),
            querySelector: (selector) => elements.get(selector),
        },
        async fetch(url, options) {
            calls.push({ url, options });
            const response = responses.shift();
            if (response instanceof Error) throw response;
            return { ok: response.ok !== false, json: async () => response.body };
        },
    };

    moduleLoader(context)(fileURLToPath(new URL("../src/leads.js", import.meta.url)));
    return { elements, calls };
};

const payload = (page, name = "Contacto de prueba") => ({
    success: true,
    data: [{ name, email: "persona@example.test", mobile: "5512345678", message: "Solicito información" }],
    pagination: { page, limit: 25, total: 26, totalPages: 2 },
});

test("renderiza data del contrato, encabezados y paginación", async () => {
    const state = setup([{ body: payload(1, "<nombre literal>") }]);
    await flush();

    const rows = state.elements.get(".leads__data-container").children;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].children[0].textContent, "<nombre literal>");
    assert.equal(rows[0].children[1].textContent, "persona@example.test");
    assert.equal(state.elements.get(".leads__headers-container").children.length, 4);
    assert.equal(state.elements.get("#leadsPage").textContent, "Página 1 de 2");
    assert.equal(state.calls[0].options.credentials, "include");
    assert.equal(state.calls[0].options.method, "GET");
    assert.match(state.calls[0].url, /page=1&limit=25/);
});

test("un fallo de la segunda página conserva la primera y permite reintentar la misma", async () => {
    const state = setup([
        { body: payload(1) },
        new Error("Conexión temporal"),
        { body: payload(2, "Página dos") },
    ]);
    await flush();
    state.elements.get("#nextLeads").listeners.click();
    await flush();

    assert.equal(state.elements.get("#leadsStatus").dataset.state, "error");
    assert.equal(state.elements.get("#leadsPage").textContent, "Página 1 de 2");
    assert.equal(state.elements.get(".leads__data-container").children[0].children[0].textContent, "Contacto de prueba");

    state.elements.get("#nextLeads").listeners.click();
    await flush();

    assert.match(state.calls[1].url, /page=2/);
    assert.match(state.calls[2].url, /page=2/);
    assert.equal(state.elements.get("#leadsPage").textContent, "Página 2 de 2");
    assert.equal(state.elements.get("#nextLeads").disabled, true);
});

test("un cuerpo inválido muestra un error y no se presenta como lista vacía", async () => {
    const state = setup([{ body: null }]);
    await flush();
    assert.equal(state.elements.get("#leadsStatus").dataset.state, "error");
    assert.match(state.elements.get("#leadsStatus").textContent, /incompleto/);
    assert.equal(state.elements.get(".leads__data-container").children.length, 0);
});

test("una lista vacía confirmada tiene su estado propio", async () => {
    const state = setup([{ body: { success: true, data: [], pagination: { page: 1, total: 0, totalPages: 0 } } }]);
    await flush();
    assert.equal(state.elements.get("#leadsStatus").dataset.state, "ready");
    assert.match(state.elements.get(".leads__data-container").children[0].children[0].textContent, /No hay contactos/);
});
