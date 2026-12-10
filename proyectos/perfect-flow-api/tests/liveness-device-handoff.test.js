import test from "node:test";
import assert from "node:assert/strict";
import LivenessDeviceChoice, { isLikelyMobileDevice, normalizeHandoffUrl } from "../public/shared/LivenessDeviceChoice.js";
import WithdrawalIdentityCheckFlow from "../public/withdrawal/WithdrawalIdentityCheckFlow.js";
import StandaloneLivenessSession from "../src/models/StandaloneLivenessSession.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { StandaloneLivenessService } from "../src/services/standaloneLiveness.service.js";

function createDomStub() {
    const createEl = (tag) => {
        const el = {
            tagName: tag.toUpperCase(),
            textContent: "",
            className: "",
            dataset: {},
            children: [],
            attributes: {},
            hidden: false,
            value: "",
            classList: { add() {}, remove() {} },
            setAttribute(k, v) { this.attributes[k] = v; },
            append(...nodes) { this.children.push(...nodes); },
            replaceChildren(...nodes) { this.children = [...nodes]; },
            remove() { this.removed = true; },
            focus() {},
            select() {},
        };
        return el;
    };
    return createEl;
}

function findNode(root, predicate) {
    if (!root) return null;
    if (predicate(root)) return root;
    for (const child of root.children || []) {
        const found = findNode(child, predicate);
        if (found) return found;
    }
    return null;
}

test("isLikelyMobileDevice y normalizeHandoffUrl distinguen celular de laptop y rechazan enlaces inseguros", () => {
    assert.equal(isLikelyMobileDevice({ navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0" }, innerWidth: 1440 }), false);
    assert.equal(isLikelyMobileDevice({ navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" }, innerWidth: 390 }), true);
    assert.equal(isLikelyMobileDevice({ navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14)" }, innerWidth: 412 }), true);
    assert.equal(isLikelyMobileDevice({ navigator: { userAgent: "Desktop" }, innerWidth: 700, matchMedia: () => ({ matches: true }) }), true);

    assert.equal(normalizeHandoffUrl("https://192.168.100.9:5551/identity-liveness/abc#token=123"), "https://192.168.100.9:5551/identity-liveness/abc#token=123");
    assert.equal(normalizeHandoffUrl("http://localhost:5501/withdrawal/abc"), "http://localhost:5501/withdrawal/abc");
    assert.equal(normalizeHandoffUrl("http://192.168.100.9:5501/withdrawal/abc"), null);
    assert.equal(normalizeHandoffUrl("javascript:alert(1)"), null);
    assert.equal(normalizeHandoffUrl("https://user:pass@example.test/withdrawal/abc"), null);
});

test("LivenessDeviceChoice genera QR para celular y permite continuar en laptop", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: createDomStub() };
    try {
        let qrInput = null;
        let laptopClicked = 0;
        const container = globalThis.document.createElement("div");
        const choice = new LivenessDeviceChoice({
            handoffUrl: "https://192.168.100.9:5551/identity-liveness/sess-1#token=" + "a".repeat(64),
            onContinueLaptop: () => { laptopClicked += 1; },
            createQr: async (url) => {
                qrInput = url;
                return "data:image/png;base64,QUJD";
            },
        });
        choice.render(container);
        await new Promise((resolve) => setTimeout(resolve, 10));

        assert.equal(qrInput, "https://192.168.100.9:5551/identity-liveness/sess-1#token=" + "a".repeat(64));
        const img = findNode(container, (n) => n.tagName === "IMG");
        assert.ok(img);
        assert.equal(img.hidden, false);
        assert.equal(img.src, "data:image/png;base64,QUJD");

        const laptopBtn = findNode(container, (n) => n.tagName === "BUTTON" && n.dataset?.action === "continue-laptop");
        assert.ok(laptopBtn);
        assert.equal(laptopBtn.textContent, "Continuar en mi laptop");
        laptopBtn.onclick();
        assert.equal(laptopClicked, 1);

        choice.destroy();
    } finally {
        globalThis.document = prevDoc;
    }
});

test("WithdrawalIdentityCheckFlow muestra QR en laptop, permite elegir laptop y sincroniza si el celular termina", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: createDomStub() };
    try {
        // Caso 1: usuario en laptop elige continuar en su laptop
        const containerLaptop = globalThis.document.createElement("section");
        let qrUrlCaptured = null;
        const flowLaptop = new WithdrawalIdentityCheckFlow({
            sessionId: "11111111-1111-4111-8111-111111111111",
            container: containerLaptop,
            isMobileDevice: () => false,
            handoffPollMs: 5000,
            createQr: async (value) => {
                qrUrlCaptured = value;
                return "data:image/png;base64,QUJD";
            },
            send: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    data: {
                        status: "pending",
                        ready: false,
                        nextStep: "liveness",
                        livenessMode: "guided",
                        mobileOrigin: "https://192.168.100.9:5551",
                        pending: ["face_liveness"],
                        completed: [],
                    },
                }),
            }),
        });
        await flowLaptop.start({ clabe: "014180140430065410", identityCheck: {} });
        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.equal(qrUrlCaptured, "https://192.168.100.9:5551/withdrawal/11111111-1111-4111-8111-111111111111");
        const laptopBtn = findNode(containerLaptop, (n) => n.tagName === "BUTTON" && n.dataset?.action === "continue-laptop");
        assert.ok(laptopBtn);
        laptopBtn.onclick();
        const startBtn = findNode(containerLaptop, (n) => n.tagName === "BUTTON" && n.textContent === "Iniciar prueba de vida");
        assert.ok(startBtn, "Tras elegir continuar en laptop debe mostrar el consentimiento e inicio de cámara");
        const backQrBtn = findNode(containerLaptop, (n) => n.tagName === "BUTTON" && n.textContent === "Continuar en mi celular (código QR)");
        assert.ok(backQrBtn, "Debe permitir volver al código QR antes de iniciar captura");
        flowLaptop.cancel();

        // Caso 2: usuario escanea en su celular y completa allá -> la laptop avanza automáticamente
        const containerSync = globalThis.document.createElement("section");
        let reads = 0;
        let readyClabe = null;
        const flowSync = new WithdrawalIdentityCheckFlow({
            sessionId: "22222222-2222-4222-8222-222222222222",
            container: containerSync,
            isMobileDevice: () => false,
            handoffPollMs: 15,
            createQr: async () => "data:image/png;base64,QUJD",
            onReady: async (clabe) => { readyClabe = clabe; },
            send: async () => {
                reads += 1;
                const done = reads >= 2;
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        success: true,
                        data: done
                            ? { status: "verified", ready: true, pending: [], completed: ["face_liveness"] }
                            : {
                                  status: "pending",
                                  ready: false,
                                  nextStep: "liveness",
                                  livenessMode: "guided",
                                  mobileOrigin: "https://192.168.100.9:5551",
                                  pending: ["face_liveness"],
                                  completed: [],
                              },
                    }),
                };
            },
        });
        await flowSync.start({ clabe: "014180140430065410", identityCheck: {} });
        await new Promise((resolve) => setTimeout(resolve, 60));
        assert.equal(readyClabe, "014180140430065410");
        flowSync.cancel();

        // Caso 3: en celular no muestra QR, va directo a consentimiento e inicio de cámara
        const containerMobile = globalThis.document.createElement("section");
        const flowMobile = new WithdrawalIdentityCheckFlow({
            sessionId: "33333333-3333-4333-8333-333333333333",
            container: containerMobile,
            isMobileDevice: () => true,
            send: async () => ({
                ok: true,
                status: 200,
                json: async () => ({
                    success: true,
                    data: {
                        status: "pending",
                        ready: false,
                        nextStep: "liveness",
                        livenessMode: "guided",
                        mobileOrigin: "https://192.168.100.9:5551",
                        pending: ["face_liveness"],
                        completed: [],
                    },
                }),
            }),
        });
        await flowMobile.start({ clabe: "014180140430065410", identityCheck: {} });
        assert.equal(findNode(containerMobile, (n) => n.dataset?.action === "continue-laptop"), null);
        assert.ok(findNode(containerMobile, (n) => n.tagName === "BUTTON" && n.textContent === "Iniciar prueba de vida"));
        flowMobile.cancel();
    } finally {
        globalThis.document = prevDoc;
    }
});

test("StandaloneLivenessService.state devuelve mobileOrigin sin exponer el token en la respuesta", async () => {
    const db = installMemoryDatabase([StandaloneLivenessSession, BillingEvent]);
    try {
        const service = new StandaloneLivenessService({
            env: { IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64) },
            policy: async (clientId, serviceId) => ({
                clientId,
                serviceId,
                version: 1,
                primaryProvider: "perfect_flow_liveness",
                fallbackProvider: null,
                timeoutSeconds: 15,
            }),
        });
        const created = await service.create({
            clientId: "1",
            body: { websiteUsernameId: "mobile-handoff-user" },
            idempotencyKey: "handoff-test-key-01",
            baseUrl: "https://192.168.100.9:5551",
        });
        const token = new URLSearchParams(new URL(created.portalUrl).hash.slice(1)).get("token");
        const state = await service.state(created.sessionId, token, { baseUrl: "https://192.168.100.9:5551" });
        assert.equal(state.mobileOrigin, "https://192.168.100.9:5551");
        assert.equal(state.status, "prepared");
        assert.equal(JSON.stringify(state).includes(token), false);
    } finally {
        db.restore();
    }
});
