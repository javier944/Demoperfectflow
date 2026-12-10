import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { guide } from "../src/guide-data.js";
import { GuideExamples } from "../src/GuideExamples.js";
import { describeEndpointFields } from "../src/guides/fieldCatalog.js";
import {
    buildCurlSnippet,
    buildNodeSnippet,
    buildJsClientSnippet,
    SESSION_WINDOW_SNIPPETS,
} from "../src/guides/codeSnippets.js";
import GuideQuickstart from "../src/components/GuideQuickstart.js";

const examples = new GuideExamples();
const endpointById = new Map(guide.endpoints.map((item) => [item.id, item]));

test("fieldCatalog exige registrationIp y gameIp como obligatorios y excluye device y MAC", () => {
    const byName = (list) => new Map(list.map((row) => [row.name, row]));

    const pMap = byName(describeEndpointFields(endpointById.get("perfil"), endpointById.get("perfil").request));
    assert.equal(pMap.get("websiteUsernameId").required, "Obligatorio");
    assert.equal(pMap.get("phone").required, "Obligatorio");
    assert.equal(pMap.get("email").required, "Obligatorio");
    assert.equal(pMap.get("registrationIp").type, "string");
    assert.equal(pMap.get("registrationIp").required, "Obligatorio");
    assert.equal(pMap.has("registrationDeviceId"), false);
    assert.equal(pMap.has("registrationDeviceMac"), false);
    assert.equal(pMap.has("occupation"), false);
    assert.equal(pMap.has("countryOfBirth"), false);

    const dMap = byName(describeEndpointFields(endpointById.get("depositos"), endpointById.get("depositos").request));
    assert.equal(dMap.get("confirmedData").type, "boolean");
    assert.equal(dMap.get("confirmedData").required, "Obligatorio");
    assert.equal(dMap.get("gameIp").type, "string");
    assert.equal(dMap.get("gameIp").required, "Obligatorio");
    assert.equal(dMap.has("deviceId"), false);
    assert.equal(dMap.has("deviceMac"), false);

    const wMap = byName(describeEndpointFields(endpointById.get("retiro-iniciar"), endpointById.get("retiro-iniciar").request));
    assert.equal(wMap.get("withdrawalAmount").type, "number");
    assert.equal(wMap.get("gameIp").type, "string");
    assert.equal(wMap.get("gameIp").required, "Obligatorio");
    assert.equal(wMap.has("deviceId"), false);
    assert.equal(wMap.has("deviceMac"), false);
});

test("codeSnippets genera cURL, Node.js (fetch) y JavaScript seguro sin exponer API keys ni device/MAC", () => {
    const retiro = endpointById.get("retiro-iniciar");
    const headers = examples.headers(retiro);

    const curl = buildCurlSnippet(retiro, headers, retiro.request);
    assert.match(curl, /curl -X POST/);
    assert.match(curl, /X-Client-Id/);
    assert.match(curl, /X-API-Key/);
    assert.match(curl, /gameIp/);
    assert.doesNotMatch(curl, /deviceId|deviceMac/);

    const node = buildNodeSnippet(retiro, headers, retiro.request);
    assert.match(node, /fetch\(/);
    assert.match(node, /process\.env\.PERFECT_FLOW_API_KEY/);
    assert.match(node, /response\.ok/);

    const js = buildJsClientSnippet(retiro, retiro.request);
    assert.match(js, /window\.open/);
    assert.match(js, /\/client-api\/withdrawals\/session/);
    assert.doesNotMatch(js, /TU_API_KEY|PERFECT_FLOW_API_KEY|deviceId|deviceMac/);

    assert.match(SESSION_WINDOW_SNIPPETS.popup, /event\.origin !== PERFECT_FLOW_ORIGIN/);
    assert.match(SESSION_WINDOW_SNIPPETS.iframe, /allow", "camera; clipboard-write"/);
    assert.match(SESSION_WINDOW_SNIPPETS.backend, /gameIp/);
    assert.doesNotMatch(SESSION_WINDOW_SNIPPETS.backend, /deviceId|deviceMac/);
});

test("GuideQuickstart renderiza los 3 escenarios sin servicios independientes y permite saltar al contrato", () => {
    const prevDocument = globalThis.document;
    const makeEl = (tag) => {
        const classes = new Set();
        const attrs = new Map();
        const listeners = new Map();
        const children = [];
        const el = {
            tagName: tag.toUpperCase(),
            dataset: {},
            children,
            _text: "",
            get className() { return [...classes].join(" "); },
            set className(v) {
                classes.clear();
                for (const p of String(v || "").split(/\s+/).filter(Boolean)) classes.add(p);
            },
            classList: {
                toggle: (name, f) => (f ? classes.add(name) : classes.delete(name)),
                contains: (name) => classes.has(name),
            },
            setAttribute: (k, v) => attrs.set(k, String(v)),
            get textContent() { return el._text + children.map((c) => c.textContent || "").join(" "); },
            set textContent(v) { el._text = String(v ?? ""); children.length = 0; },
            appendChild(c) { children.push(c); return c; },
            append(...items) { items.forEach((i) => el.appendChild(i)); },
            addEventListener(type, fn) {
                const list = listeners.get(type) || [];
                list.push(fn);
                listeners.set(type, list);
            },
            click() { (listeners.get("click") || []).forEach((fn) => fn()); },
            querySelectorAll(sel) {
                const out = [];
                const walk = (n) => {
                    for (const c of n.children) {
                        if (sel.startsWith(".") && c.classList.contains(sel.slice(1))) out.push(c);
                        walk(c);
                    }
                };
                walk(el);
                return out;
            },
        };
        return el;
    };
    globalThis.document = { createElement: makeEl };

    try {
        let selected = null;
        const host = makeEl("div");
        const quickstart = new GuideQuickstart({ onSelectEndpoint: (id) => { selected = id; } });
        quickstart.render(host);

        const tabs = host.querySelectorAll(".pf-quickstart__tab");
        assert.equal(tabs.length, 3);
        tabs[2].click();
        assert.equal(host.children[0].dataset.activeScenario, "retiros");

        const jumpButtons = host.querySelectorAll(".pf-quickstart__jump");
        assert.ok(jumpButtons.length >= 4);
        jumpButtons[3].click();
        assert.equal(selected, "retiro-iniciar");

        quickstart.destroy();
        assert.equal(host.children.length, 0);
    } finally {
        globalThis.document = prevDocument;
    }
});

test("documentation.html incluye aviso integrado en hero, seccion IP obligatoria, pestañas de codigo y enlaces validos", () => {
    const html = readFileSync(new URL("../src/documentation.html", import.meta.url), "utf8");
    const heroStart = html.indexOf('class="guide-hero guide-hero-docs"');
    const noticePos = html.indexOf('class="sim-notice"');
    assert.ok(heroStart > 0 && noticePos > heroStart, "sim-notice debe vivir dentro del hero oscuro");
    assert.match(html, /id="perfil-y-dispositivo"/);
    assert.match(html, /registrationIp/);
    assert.match(html, /gameIp/);
    assert.doesNotMatch(html, /registrationDeviceId|registrationDeviceMac|\bdeviceId\b|\bdeviceMac\b/);
    assert.doesNotMatch(html, /data-route-filter="independientes"|shared-deposit-clabes|ine_document_math|name_matching/);
    for (const removedId of [
        "servicio-name-matching",
        "servicio-ine-document-math",
        "servicio-liveness-crear",
        "riesgo-evaluar",
        "cuentas-compartidas",
        "eventos-cliente",
        "capacidades-comercio",
    ]) {
        assert.equal(endpointById.has(removedId), false, `No debe publicarse ${removedId}`);
    }
    const consultaRetiro = endpointById.get("retiro-consultar");
    assert.equal(consultaRetiro.response.status, "approved");
    assert.equal(consultaRetiro.response.canWithdraw, true);
    assert.equal(consultaRetiro.response.account.clabe, "{{clabe}}");
    assert.equal(consultaRetiro.response.account.beneficiaryName, "{{beneficiaryName}}");
    assert.match(html, /id="guideQuickstart"/);
    assert.match(html, /id="endpointFieldsTable"/);
    assert.match(html, /data-code-lang="curl"/);
    assert.match(html, /data-code-lang="node"/);
    assert.match(html, /data-code-lang="javascript"/);
    assert.match(html, /data-popup-tab="popup"/);
    assert.match(html, /data-popup-tab="iframe"/);
    assert.match(html, /data-popup-tab="backend"/);
    for (const [, id] of html.matchAll(/data-doc-endpoint="([^"]+)"/g)) {
        assert.ok(endpointById.has(id), `data-doc-endpoint invalido: ${id}`);
    }
});
