/** Pruebas de regresión QA Ciclo 2 (Enterprise frontend): #23, #29, #32, #34, #38. */
import test from "node:test";
import assert from "node:assert/strict";
import MerchantSessionsView from "../src/application/MerchantSessionsView.js";
import ProviderCostView from "../src/application/ProviderCostView.js";

const makeEl = (tag = "div") => {
    const listeners = new Map();
    const el = {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        type: "",
        value: "",
        checked: false,
        disabled: false,
        hidden: false,
        textContent: "",
        children: [],
        attributes: {},
        classList: {
            add() {},
            remove() {},
            toggle() {}
        },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] ?? null; },
        append(...nodes) { this.children.push(...nodes); },
        appendChild(node) { this.children.push(node); return node; },
        replaceChildren(...nodes) { this.children = [...nodes]; },
        remove() {},
        click() { (listeners.get("click") || []).forEach(fn => fn({ preventDefault() {} })); },
        addEventListener(type, fn) {
            const list = listeners.get(type) || [];
            list.push(fn);
            listeners.set(type, list);
        },
        dispatch(type) {
            (listeners.get(type) || []).forEach(fn => fn({ preventDefault() {} }));
        },
        querySelector(sel) {
            if (sel.startsWith("#")) {
                const targetId = sel.slice(1);
                const queue = [...this.children];
                while (queue.length) {
                    const node = queue.shift();
                    if (node?.id === targetId) return node;
                    if (Array.isArray(node?.children)) queue.push(...node.children);
                }
            }
            return null;
        },
        querySelectorAll() { return []; }
    };
    return el;
};

const withDom = async fn => {
    const prevDoc = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevStorage = globalThis.sessionStorage;
    const prevURL = globalThis.URL;
    const prevBlob = globalThis.Blob;
    const body = makeEl("body");
    globalThis.document = {
        body,
        createElement: tag => makeEl(tag),
        querySelector: () => null
    };
    globalThis.sessionStorage = { getItem: () => "synth-token" };
    try {
        return await fn({ body });
    } finally {
        globalThis.document = prevDoc;
        globalThis.fetch = prevFetch;
        globalThis.sessionStorage = prevStorage;
        globalThis.URL = prevURL;
        globalThis.Blob = prevBlob;
    }
};

test("#23, #34 y #38 — MerchantSessionsView acopla guardado a loadedClientId, bloquea cambio de filtro sin recargar, conserva package y valida PLD vs retiro", async () => {
    await withDom(async () => {
        const panel = makeEl("section");
        const ids = [
            "merchantSessionsStatus", "merchantSessionsForm", "merchantSessionsRows",
            "merchantCommercialServicesRows", "merchantSessionsValidation", "merchantSessionsAuditMeta",
            "merchantSessionsSavePanel", "merchantSessionsReason", "merchantSessionsSave"
        ];
        const nodes = {};
        for (const id of ids) {
            const el = makeEl("div");
            el.id = id;
            nodes[id] = el;
            panel.append(el);
        }

        let inputClient = "merchant-A";
        const putCalls = [];
        globalThis.fetch = async (url, options = {}) => {
            if (options.method === "PUT") {
                putCalls.push({ url, body: JSON.parse(options.body) });
                return {
                    ok: true,
                    json: async () => ({
                        success: true,
                        data: {
                            pldRiskEnabled: true,
                            policy: {
                                clientId: "merchant-A",
                                version: 2,
                                explicit: true,
                                services: JSON.parse(options.body).services,
                                sessions: JSON.parse(options.body).sessions,
                                sessionBillingModes: JSON.parse(options.body).sessionBillingModes
                            },
                            sessions: [],
                            individualServices: []
                        }
                    })
                };
            }
            return {
                ok: true,
                json: async () => ({
                    success: true,
                    data: {
                        pldRiskEnabled: true,
                        policy: {
                            clientId: "merchant-A",
                            version: 1,
                            explicit: true,
                            sessionBillingModes: { identity_verification: "package" },
                            services: {
                                bank_validation: { contracted: true, enabled: true },
                                rfc_calculation: { contracted: true, enabled: true },
                                risk_evaluation: { contracted: true, enabled: true },
                                ine_ocr_front: { contracted: true, enabled: true }
                            },
                            sessions: {
                                account_verification: { contracted: true, enabled: true },
                                identity_verification: { contracted: true, enabled: true },
                                pld_expedient: { contracted: true, enabled: true },
                                withdrawal: { contracted: true, enabled: true }
                            }
                        },
                        sessions: [
                            { id: "account_verification", label: "Cuenta", contracted: true, enabled: true, coverageStatus: "complete", requiredServices: ["bank_validation"] },
                            { id: "identity_verification", label: "Identidad", contracted: true, enabled: true, coverageStatus: "complete", requiredServices: ["ine_ocr_front"] },
                            { id: "pld_expedient", label: "PLD", contracted: true, enabled: true, coverageStatus: "complete", createsPldExpedient: true, requiredServices: [] },
                            { id: "withdrawal", label: "Retiro", contracted: true, enabled: true, coverageStatus: "complete", createsPldExpedient: true, requiredServices: ["bank_validation"] }
                        ],
                        individualServices: [
                            { id: "bank_validation", label: "Bancaria", contracted: true, enabled: true, observedStatus: "configured_local" },
                            { id: "rfc_calculation", label: "RFC", contracted: true, enabled: true, observedStatus: "configured_local" },
                            { id: "risk_evaluation", label: "Riesgo", contracted: true, enabled: true, observedStatus: "configured_local" },
                            { id: "ine_ocr_front", label: "OCR frente", contracted: true, enabled: true, observedStatus: "configured_local" }
                        ]
                    }
                })
            };
        };

        const view = new MerchantSessionsView({ canEdit: true, currentClient: () => inputClient });
        view.render(panel);
        await view.load("merchant-A");
        assert.equal(view.loadedClientId, "merchant-A");
        assert.equal(view.readDraftSessionBillingModes().identity_verification, "package");

        // #38: Intentar deshabilitar pld_expedient mientras PLD está activo en Reglas de riesgo -> bloquea Save antes de enviar.
        view.sessionInputs.pld_expedient.enabled.checked = false;
        const pldErrors = view.validateDraft();
        assert.ok(pldErrors.some(e => /pld_expedient/i.test(e)));
        assert.equal(nodes.merchantSessionsSave.disabled, true);
        view.sessionInputs.pld_expedient.enabled.checked = true;
        assert.equal(view.validateDraft().length, 0);

        // #23: Cambiar el input a merchant-B sin pulsar Consultar comercio -> bloquea guardar e impide mutar merchant-B.
        inputClient = "merchant-B";
        view.onClientInputChanged();
        assert.equal(nodes.merchantSessionsSave.disabled, true);
        assert.match(nodes.merchantSessionsValidation.textContent, /merchant-A/);
        nodes.merchantSessionsReason.value = "Intento de guardar con filtro cambiado";
        await view.save();
        assert.equal(putCalls.length, 0, "NO debe enviar PUT cuando cambió el comercio sin recargar");

        // Restaurar filtro a merchant-A -> guarda sobre merchant-A preservando sessionBillingModes=package (#34).
        inputClient = "merchant-A";
        view.onClientInputChanged();
        assert.equal(nodes.merchantSessionsSave.disabled, false);
        nodes.merchantSessionsReason.value = "Confirmar guardado preservando paquete";
        await view.save();
        assert.equal(putCalls.length, 1);
        assert.ok(putCalls[0].url.includes("clientId=merchant-A"));
        assert.equal(putCalls[0].body.clientId, "merchant-A");
        assert.equal(putCalls[0].body.sessionBillingModes.identity_verification, "package");
    });
});

test("#29 y #32 — ProviderCostView.downloadCsv conserva 'No disponible'/'No estimable', incluye detalle por evento y aclara no conciliación con factura", async () => {
    await withDom(async () => {
        let capturedCsv = "";
        globalThis.Blob = class FakeBlob {
            constructor(parts) { capturedCsv = parts.join(""); }
        };
        globalThis.URL = { createObjectURL: () => "blob:synthetic", revokeObjectURL() {} };

        const origQuery = globalThis.document.querySelector;
        globalThis.document.querySelector = () => makeEl("div");
        const view = new ProviderCostView({
            user: { role: "auditor" },
            readFilters: () => ({}),
            validateFilters: () => [],
            onUnauthorized: () => {}
        });
        globalThis.document.querySelector = origQuery;
        view.data = {
            clientId: "merchant-csv-32",
            startDate: "2026-12-01",
            endDate: "2026-12-06",
            totals: { rows: 1, partialRows: 1, comparableSaleUsd: null, estimatedCostUsd: null, knownCostUsd: null, comparableMarginUsd: null },
            groups: [{
                provider: "aws", service: "ine_ocr_front", engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0",
                primaryAttempts: 1, complementAttempts: 0, fallbackAttempts: 0,
                accepted: 1, notSent: 0, unconfirmed: 0, inputTokens: 0, outputTokens: 0,
                estimatedCostUsd: null, knownCostUsd: null
            }],
            rows: [{
                date: "2026-12-06",
                eventType: "identity_verification_session",
                label: "Sesión compuesta de identidad (paquete)",
                reference: "sess-csv-1",
                providers: ["aws"],
                fallbackUsed: false,
                saleUsd: 1.5,
                estimatedCostUsd: null,
                knownCostUsd: null,
                marginUsd: null,
                steps: [{ provider: "aws", service: "ine_ocr_front", engine: "bedrock", attemptRole: "primary", status: "accepted", usage: null }]
            }]
        };
        view.downloadCsv();
        assert.match(capturedCsv, /No disponible/, "Tokens faltantes en Bedrock deben exportarse como No disponible, no 0");
        assert.match(capturedCsv, /No estimable/, "Costos/márgenes desconocidos deben exportarse como No estimable, no 0");
        assert.match(capturedCsv, /sess-csv-1/, "Debe incluir detalle por evento/sesión");
        assert.match(capturedCsv, /no conciliado con factura/i, "Debe aclarar que asociación comercial no es conciliación con factura externa");
    });
});
