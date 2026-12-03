import test from "node:test";
import assert from "node:assert/strict";
import LoadingIndicator from "../src/components/LoadingIndicator.js";

test("Loading Perfect Flow conserva solicitudes simultaneas y finaliza incluso con error", async () => {
    const timers = new Map(), requests = [], elements = []; let id = 0;
    const browser = { document: { body: { append: node => elements.push(node) }, createElement: () => ({ setAttribute() {} }) },
        fetch: (...args) => new Promise((resolve, reject) => requests.push({ args, resolve, reject })),
        setTimeout: cb => { timers.set(++id, cb); return id; }, clearTimeout: key => timers.delete(key) };
    const loading = LoadingIndicator.install(browser);
    assert.equal(LoadingIndicator.install(browser), loading);
    const a = browser.fetch("/capabilities"), b = browser.fetch("/status");
    assert.equal(elements[0].hidden, true); timers.values().next().value(); assert.equal(elements[0].hidden, false);
    requests[0].resolve({ status: 200 }); assert.equal((await a).status, 200);
    assert.equal(elements[0].hidden, false);
    requests[1].reject(new Error("Network")); await assert.rejects(b, /Network/); assert.equal(elements[0].hidden, true);
    assert.equal(loading.pending, 0);
    const attributes = {}; const node = { matches: () => true, textContent: "Consultando metodos disponibles...", setAttribute: (k,v) => attributes[k]=v, removeAttribute: k => delete attributes[k] };
    loading.updateStatus(node); assert.equal(attributes['data-pf-loading'], 'true'); node.textContent='Metodos disponibles'; loading.updateStatus(node); assert.equal(attributes['data-pf-loading'], undefined);
});

test("A loading element is recognized after its explicit state changes, even if text has not changed", () => {
    const loading = new LoadingIndicator({ document: {} });
    const attributes = { "data-state": "loading" };
    const node = {
        textContent: "Consultando...",
        matches: selector => (attributes["data-state"] === "loading" && selector.includes('[data-state="loading"]')) ||
            (attributes["data-pf-loading"] === "true" && selector.includes('[data-pf-loading="true"]')),
        getAttribute: name => attributes[name],
        setAttribute: (name, value) => attributes[name] = value,
        removeAttribute: name => delete attributes[name],
    };
    loading.updateStatus(node);
    assert.equal(attributes["data-pf-loading"], "true");
    attributes["data-state"] = "ready";
    loading.updateStatus(node);
    assert.equal(attributes["data-pf-loading"], undefined);
    attributes["data-state"] = "loading";
    node.textContent = "Configurado";
    loading.updateStatus(node);
    assert.equal(attributes["data-pf-loading"], "true");
    attributes["data-state"] = "error";
    loading.updateStatus(node);
    assert.equal(attributes["data-pf-loading"], undefined);
});
