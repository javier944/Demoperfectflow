import test from "node:test";
import assert from "node:assert/strict";
import LoadingIndicator from "../public/shared/LoadingIndicator.js";

class Element {
    constructor(name) {
        this.name = name;
        this.attributes = {};
        this.options = [];
        this.visible = true;
    }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    getAttribute(name) { return this.attributes[name]; }
    append(node) { node.parentElement = this; }
    matches(selector) { return selector === "dialog[open]" && this.name === "dialog"; }
    querySelectorAll(selector) {
        if (selector.startsWith(".session-progress")) return this.options.filter(node => node.name === "progress");
        if (selector === ".pf-loading-card") return this.options.filter(node => node.name === "card");
        if (selector.startsWith("iframe")) return this.options.filter(node => node.name === "frame");
        return [];
    }
}

test("la sesión abierta elige una sola carga y entrega el control al portal visible", () => {
    const body = new Element("body");
    const session = new Element("main");
    const dialog = new Element("dialog");
    const progress = new Element("progress");
    const card = new Element("card");
    const frame = new Element("frame");
    const network = new Element("network");
    network.hidden = true;
    body.append(network);
    session.options = [card, progress];
    const sessions = [session];
    const indicator = new LoadingIndicator({ document: { body, querySelectorAll: () => sessions } });
    indicator.element = network;
    indicator.isVisible = node => node.visible;
    indicator.networkReady = true;
    indicator.syncLoading();
    assert.equal(progress.getAttribute("data-pf-loading-primary"), "true");
    assert.equal(card.getAttribute("data-pf-loading-primary"), undefined);
    assert.equal(network.hidden, true);

    progress.visible = false;
    indicator.syncLoading();
    assert.equal(progress.getAttribute("data-pf-loading-primary"), undefined);
    assert.equal(card.getAttribute("data-pf-loading-primary"), "true");

    card.visible = false;
    indicator.syncLoading();
    assert.equal(card.getAttribute("data-pf-loading-primary"), undefined);
    assert.equal(network.hidden, false);
    assert.equal(network.parentElement, session);

    session.options.push(frame);
    indicator.syncLoading();
    assert.equal(network.hidden, true);
    assert.equal(body.getAttribute("data-pf-session-active"), "true");

    sessions.unshift(dialog);
    dialog.options = [card];
    card.visible = true;
    indicator.syncLoading();
    assert.equal(indicator.primary, card);
    assert.equal(network.hidden, true);

    dialog.visible = false;
    session.visible = false;
    indicator.syncLoading();
    assert.equal(body.getAttribute("data-pf-session-active"), undefined);
    assert.equal(network.parentElement, body);
    assert.equal(network.hidden, false);
    indicator.end();
    assert.equal(network.hidden, true);
});

test("las etapas de progreso no reciben loaders genéricos", () => {
    const indicator = new LoadingIndicator({ document: {} });
    const step = new Element("step");
    step.closest = selector => selector === ".session-progress" ? {} : null;
    step.setAttribute("data-pf-loading", "true");
    indicator.updateStatus(step);
    assert.equal(step.getAttribute("data-pf-loading"), undefined);
});