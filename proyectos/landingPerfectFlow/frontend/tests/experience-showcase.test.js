import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ExperienceShowcase from "../src/components/ExperienceShowcase.js";
import MotionEffects from "../src/components/MotionEffects.js";

function createFakeElement(tag) {
    const classes = new Set();
    const attrs = new Map();
    const styles = new Map();
    const listeners = new Map();
    const children = [];

    const el = {
        tagName: String(tag).toUpperCase(),
        dataset: {},
        children,
        parentNode: null,
        _text: "",
        get className() { return [...classes].join(" "); },
        set className(val) {
            classes.clear();
            for (const part of String(val || "").split(/\s+/).filter(Boolean)) classes.add(part);
        },
        classList: {
            add: (...names) => names.forEach((n) => classes.add(n)),
            remove: (...names) => names.forEach((n) => classes.delete(n)),
            toggle: (name, force) => {
                const next = force === undefined ? !classes.has(name) : Boolean(force);
                if (next) classes.add(name);
                else classes.delete(name);
                return next;
            },
            contains: (name) => classes.has(name),
        },
        style: {
            setProperty: (k, v) => styles.set(k, String(v)),
            removeProperty: (k) => styles.delete(k),
            getPropertyValue: (k) => styles.get(k) || "",
            transform: "",
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        get textContent() {
            if (children.length === 0) return el._text;
            return el._text + children.map((c) => (typeof c === "string" ? c : c.textContent)).join(" ");
        },
        set textContent(v) {
            el._text = String(v ?? "");
            children.length = 0;
        },
        appendChild(child) {
            if (child && typeof child === "object") child.parentNode = el;
            children.push(child);
            return child;
        },
        prepend(child) {
            if (child && typeof child === "object") child.parentNode = el;
            children.unshift(child);
            return child;
        },
        removeChild(child) {
            const idx = children.indexOf(child);
            if (idx >= 0) children.splice(idx, 1);
            if (child && typeof child === "object") child.parentNode = null;
        },
        append(...items) {
            for (const item of items) el.appendChild(item);
        },
        addEventListener(type, fn) {
            const list = listeners.get(type) || [];
            list.push(fn);
            listeners.set(type, list);
        },
        removeEventListener(type, fn) {
            const list = listeners.get(type) || [];
            listeners.set(type, list.filter((f) => f !== fn));
        },
        click() {
            for (const fn of listeners.get("click") || []) fn({ preventDefault() {} });
        },
        focus() {},
        querySelectorAll(selector) {
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    if (!child || typeof child !== "object") continue;
                    if (selector.startsWith(".") && child.classList.contains(selector.slice(1))) out.push(child);
                    walk(child);
                }
            };
            walk(el);
            return out;
        },
        querySelector(selector) {
            return el.querySelectorAll(selector)[0] || null;
        },
    };
    return el;
}

test("ExperienceShowcase renderiza las 3 experiencias visuales sin tecnicismos y cambia de pestaña", () => {
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    globalThis.document = {
        createElement: (tag) => createFakeElement(tag),
        createElementNS: (_ns, tag) => createFakeElement(tag),
    };
    globalThis.window = { matchMedia: () => ({ matches: false }) };

    try {
        const host = createFakeElement("div");
        const showcase = new ExperienceShowcase({ autoAdvanceMs: 0 });
        showcase.render(host);

        const tabs = host.querySelectorAll(".pf-experience__tab");
        assert.equal(tabs.length, 3);
        assert.equal(host.querySelector(".pf-experience").dataset.activeScenario, "identidad");
        assert.ok(host.querySelector(".pf-exp-visual--biometric"));
        assert.equal(host.querySelectorAll(".pf-experience__step").length, 3);

        tabs[1].click();
        assert.equal(host.querySelector(".pf-experience").dataset.activeScenario, "cumplimiento");
        assert.ok(host.querySelector(".pf-exp-visual--vault"));

        tabs[2].click();
        assert.equal(host.querySelector(".pf-experience").dataset.activeScenario, "retiros");
        assert.ok(host.querySelector(".pf-exp-visual--withdrawal"));

        const visibleText = host.textContent || "";
        assert.doesNotMatch(visibleText, /\b(?:api\/v1|json|curl|onnx|webhook|idempotency|http|mrz|ocr|rekognition)\b/i);

        showcase.destroy();
        assert.equal(host.children.length, 0);
    } finally {
        globalThis.document = prevDocument;
        globalThis.window = prevWindow;
    }
});

test("MotionEffects instala barra de progreso, estado de cabecera, contadores y limpia al destruir", () => {
    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;

    const body = createFakeElement("body");
    const header = createFakeElement("header");
    header.className = "header";
    const revealCard = createFakeElement("article");
    const counter = createFakeElement("strong");
    counter.dataset.countTo = "100";
    counter.dataset.countSuffix = " %";

    const winListeners = new Map();
    globalThis.window = {
        scrollY: 120,
        innerHeight: 800,
        matchMedia: () => ({ matches: true }),
        requestAnimationFrame: (fn) => { fn(0); return 1; },
        cancelAnimationFrame: () => {},
        addEventListener: (k, fn) => winListeners.set(k, fn),
        removeEventListener: (k) => winListeners.delete(k),
    };
    globalThis.document = {
        body,
        documentElement: { scrollHeight: 2400 },
        createElement: (tag) => createFakeElement(tag),
        querySelector: (sel) => (sel.includes(".header") ? header : null),
        querySelectorAll: (sel) => {
            if (sel === "[data-reveal]") return [revealCard];
            if (sel === "[data-count-to]") return [counter];
            return [];
        },
    };

    try {
        const motion = new MotionEffects();
        motion.render();

        assert.equal(body.children.length, 1);
        assert.equal(body.children[0].className, "pf-scroll-progress");
        assert.equal(header.classList.contains("header--scrolled"), true);
        assert.equal(revealCard.classList.contains("is-revealed"), true);
        assert.equal(counter.textContent, "100 %");

        motion.destroy();
        assert.equal(body.children.length, 0);
    } finally {
        globalThis.document = prevDocument;
        globalThis.window = prevWindow;
    }
});

test("Landing index.html mantiene lenguaje 100% comercial sin tecnicismos ni emojis", () => {
    const html = readFileSync(new URL("../src/index.html", import.meta.url), "utf8");
    const stripped = html
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ");

    assert.doesNotMatch(
        stripped,
        /\b(?:api\/v1|rest\b|json\b|curl\b|onnx\b|webhook|idempotency|x-client-id|x-api-key|requestid|postman|node\.js|aws\b|rekognition|mrz\b|ocr\b|http\b)\b/i
    );
    assert.match(html, /class="leadForm"/);
    assert.match(html, /id="name"/);
    assert.match(html, /id="email"/);
    assert.match(html, /id="mobile"/);
    assert.match(html, /id="message"/);
    assert.match(html, /journey-preview/);
    assert.match(html, /id="experienceShowcase"/);
});
