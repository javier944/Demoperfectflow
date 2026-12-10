import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";

const defer = () => {
    let resolve;
    const promise = new Promise((accept) => { resolve = accept; });
    return { promise, resolve };
};

function setup(overrides = {}) {
    const timers = new Map();
    let seq = 0;
    const statusNode = { textContent: "" };
    const state = {
        dialogs: [],
        navigations: [],
        confirmations: [],
        results: [],
        verifiedCalls: 0,
        livenessPosts: 0,
        livenessGets: 0,
        identityPosts: 0,
        identityGets: 0,
        identityCloses: [],
        timers,
    };
    const windowStub = {
        addEventListener() {},
        removeEventListener() {},
        setTimeout(cb, delay) {
            const id = ++seq;
            timers.set(id, { cb, delay });
            return id;
        },
        clearTimeout(id) {
            timers.delete(id);
        },
    };
    const documentStub = {
        getElementById(id) {
            return id === "identityPortalStatus" ? statusNode : null;
        },
    };
    const Flow = moduleLoader({
        window: windowStub,
        document: documentStub,
        crypto: globalThis.crypto,
        URL,
    })(fileURLToPath(new URL("../src/application/IdentityPortalFlow.js", import.meta.url))).default;

    const api = {
        async createLivenessSession(key) {
            state.livenessPosts += 1;
            if (overrides.createLivenessSession) return overrides.createLivenessSession(key);
            return {
                sessionId: "11111111-1111-4111-8111-111111111111",
                status: "prepared",
                portalUrl: `https://example.test/identity-liveness/11111111-1111-4111-8111-111111111111#token=${"a".repeat(64)}`,
            };
        },
        async getLivenessSession(sessionId) {
            state.livenessGets += 1;
            if (overrides.getLivenessSession) return overrides.getLivenessSession(sessionId);
            return { sessionId, status: "verified", verified: true };
        },
        async createIdentitySession(opts, key) {
            state.identityPosts += 1;
            if (overrides.createIdentitySession) return overrides.createIdentitySession(opts, key);
            return {
                sessionId: "22222222-2222-4222-8222-222222222222",
                status: "open",
                portalUrl: `https://example.test/identity-session/22222222-2222-4222-8222-222222222222#token=${"b".repeat(64)}`,
            };
        },
        async getIdentitySession(sessionId) {
            state.identityGets += 1;
            if (overrides.getIdentitySession) return overrides.getIdentitySession(sessionId);
            return { sessionId, status: "completed" };
        },
        async closeIdentitySession(sessionId) {
            state.identityCloses.push(sessionId);
        },
    };

    const flow = new Flow({
        api,
        getSafeExternalUrl(value) {
            try {
                const parsed = new URL(value);
                return ["http:", "https:"].includes(parsed.protocol) ? parsed.href : null;
            } catch {
                return null;
            }
        },
        createDialog(title) {
            const dialog = {
                title,
                closed: false,
                states: [],
                focused: 0,
                showState(payload) { this.states.push(payload); },
                navigate(url) { state.navigations.push(url); },
                confirmResult(payload) { state.confirmations.push(payload); },
                focus() { this.focused += 1; },
                close() {
                    if (this.closed) return;
                    this.closed = true;
                    this.onDismiss?.();
                },
            };
            state.dialogs.push(dialog);
            return dialog;
        },
        onResult(op, data) { state.results.push({ op, data }); },
        onVerified() { state.verifiedCalls += 1; },
    });

    return { flow, state, statusNode };
}

test("Prueba de vida evita doble creación, abre SessionDialog y confirma solo con GET autenticado", async () => {
    const request = defer();
    const { flow, state, statusNode } = setup({
        createLivenessSession: () => request.promise,
    });
    const first = flow.openLivenessSession();
    const second = flow.openLivenessSession();
    assert.equal(state.dialogs.length, 1);
    assert.equal(state.dialogs[0].focused, 1);
    assert.equal(state.dialogs[0].states[0].loading, true);

    request.resolve({
        sessionId: "11111111-1111-4111-8111-111111111111",
        status: "prepared",
        portalUrl: `https://example.test/identity-liveness/11111111-1111-4111-8111-111111111111#token=${"a".repeat(64)}`,
    });
    await Promise.all([first, second]);

    assert.equal(state.livenessPosts, 1);
    assert.equal(state.navigations.length, 1);
    assert.match(state.navigations[0], /\/identity-liveness\/11111111-/);
    assert.equal(state.confirmations.length, 0);

    // El aviso del iframe solo dispara GET al backend, nunca aprueba por sí solo.
    await state.dialogs[0].onResult();
    assert.equal(state.livenessGets, 1);
    assert.equal(state.confirmations.length, 1);
    assert.equal(state.verifiedCalls, 1);
    assert.match(statusNode.textContent, /Prueba de vida verificada/);
    assert.equal(state.timers.size, 0);
});

test("Una prueba de vida rechazada detiene el seguimiento sin cerrar automáticamente el portal", async () => {
    const { flow, state, statusNode } = setup({
        getLivenessSession: async (sessionId) => ({ sessionId, status: "rejected", verified: false }),
    });
    await flow.openLivenessSession();
    await state.dialogs[0].onResult();
    assert.equal(state.livenessGets, 1);
    assert.equal(state.confirmations.length, 0);
    assert.equal(state.verifiedCalls, 0);
    assert.match(statusNode.textContent, /no fue aprobada/i);
    assert.equal(state.timers.size, 0);
});

test("Sesión KYC abre SessionDialog y notifica cierre al backend si el usuario cierra antes de terminar", async () => {
    const { flow, state } = setup();
    await flow.openIdentitySession();
    assert.equal(state.identityPosts, 1);
    assert.equal(state.navigations.length, 1);
    assert.match(state.navigations[0], /\/identity-session\/22222222-/);
    assert.equal(state.identityCloses.length, 0);

    state.dialogs[0].close();
    assert.deepEqual(state.identityCloses, ["22222222-2222-4222-8222-222222222222"]);
    assert.equal(state.timers.size, 0);
});

test("Sesión KYC completada confirma el resultado y no intenta cerrar una sesión ya terminada", async () => {
    const { flow, state } = setup();
    await flow.openIdentitySession();
    await state.dialogs[0].onResult();
    assert.equal(state.identityGets, 1);
    assert.equal(state.confirmations.length, 1);
    assert.equal(state.verifiedCalls, 1);
    state.dialogs[0].close();
    assert.deepEqual(state.identityCloses, []);
});

test("Rechaza enlaces inválidos sin navegar el iframe", async () => {
    const { flow, state } = setup({
        createLivenessSession: async () => ({
            sessionId: "11111111-1111-4111-8111-111111111111",
            status: "prepared",
            portalUrl: "javascript:alert(1)",
        }),
    });
    await flow.openLivenessSession();
    assert.equal(state.navigations.length, 0);
    assert.match(state.dialogs[0].states.at(-1).message, /dirección válida/i);
});

test("DemoApp.getSafeExternalUrl enruta portales LAN por proxy del mismo origen cuando Demo corre en localhost", async () => {
    const DemoApp = moduleLoader({
        location: { origin: "http://localhost:5501", hostname: "localhost" },
        URL,
    })(fileURLToPath(new URL("../src/application/DemoApp.js", import.meta.url))).default;

    const app = new DemoApp();
    const token = "a".repeat(64);
    assert.equal(
        app.getSafeExternalUrl(`https://192.168.100.9:5551/identity-liveness/11111111-1111-4111-8111-111111111111#token=${token}`),
        `http://localhost:5501/identity-liveness/11111111-1111-4111-8111-111111111111#token=${token}`,
    );
    assert.equal(
        app.getSafeExternalUrl("https://api.perfectflow.example/identity-liveness/11111111-1111-4111-8111-111111111111#token=" + token),
        "https://api.perfectflow.example/identity-liveness/11111111-1111-4111-8111-111111111111#token=" + token,
    );
    assert.equal(app.getSafeExternalUrl("javascript:alert(1)"), null);
});

test("Reabrir prueba de vida reutiliza el Idempotency-Key guardado y lo limpia al completar", async () => {
    const storage = new Map();
    const receivedKeys = [];
    const windowStub = {
        addEventListener() {},
        removeEventListener() {},
        setTimeout: () => 1,
        clearTimeout() {},
        sessionStorage: {
            getItem: (k) => storage.get(k) ?? null,
            setItem: (k, v) => storage.set(k, v),
            removeItem: (k) => storage.delete(k),
        },
    };
    const Flow = moduleLoader({
        window: windowStub,
        document: { getElementById: () => ({ textContent: "" }) },
        location: { origin: "http://localhost:5501" },
        crypto: globalThis.crypto,
        URL,
    })(fileURLToPath(new URL("../src/application/IdentityPortalFlow.js", import.meta.url))).default;

    const dialogs = [];
    const flow = new Flow({
        getCustomerId: () => "pf-lab-bank-validation",
        getSafeExternalUrl: (u) => u,
        createDialog: () => {
            const d = {
                closed: false,
                showState() {},
                navigate() {},
                confirmResult() {},
                focus() {},
                close() {
                    this.closed = true;
                    this.onDismiss?.();
                },
            };
            dialogs.push(d);
            return d;
        },
        api: {
            async createLivenessSession(key) {
                receivedKeys.push(key);
                return {
                    sessionId: "11111111-1111-4111-8111-111111111111",
                    status: "prepared",
                    portalUrl: `http://localhost:5501/identity-liveness/11111111-1111-4111-8111-111111111111#token=${"a".repeat(64)}`,
                };
            },
            async getLivenessSession(sessionId) {
                return { sessionId, status: "verified", verified: true };
            },
        },
    });

    await flow.openLivenessSession();
    dialogs[0].close();
    await flow.openLivenessSession();
    assert.equal(receivedKeys.length, 2);
    assert.equal(receivedKeys[0], receivedKeys[1], "Debe reutilizar la misma clave mientras la sesión sigue activa");

    await dialogs[1].onResult();
    dialogs[1].close();
    await flow.openLivenessSession();
    assert.equal(receivedKeys.length, 3);
    assert.notEqual(receivedKeys[2], receivedKeys[1], "Tras completar debe generar una clave nueva");
});

test("Si la prueba de vida ya está en captura en el celular, reconecta el seguimiento y confirma al terminar", async () => {
    const activeSessionId = "33333333-3333-4333-8333-333333333333";
    const { flow, state } = setup({
        createLivenessSession: async () => {
            const error = new Error("Ya existe una prueba de vida activa para este usuario.");
            error.httpStatus = 409;
            error.code = "LIVENESS_SESSION_ACTIVE";
            error.data = { sessionId: activeSessionId, status: "capturing" };
            throw error;
        },
        getLivenessSession: async (sessionId) => ({
            sessionId,
            status: "verified",
            verified: true,
        }),
    });

    await flow.openLivenessSession();
    assert.equal(state.navigations.length, 0);
    assert.match(state.dialogs[0].states.at(-1).title, /otro dispositivo/i);
    assert.equal(state.dialogs[0].states.at(-1).loading, true);

    await state.dialogs[0].onResult();
    assert.equal(state.livenessGets, 1);
    assert.equal(state.confirmations.length, 1);
    assert.equal(state.verifiedCalls, 1);
});
