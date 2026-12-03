/** Prueba la entrega de una sesión en la misma pestaña con transporte aislado. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { moduleLoader } from "./helpers/module-loader.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const base = "http://localhost:3000";
const key = (context) => "perfect-flow-manual:v2:" + base + ":" + context;
const session = id => ({
    sessionId: id,
    verificationUrl: "http://localhost:4000/account-verification/" + id + "?mode=demo",
});
const saved = id => JSON.stringify({ session: session(id) });
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const defer = () => {
    let resolve;
    const promise = new Promise(accept => { resolve = accept; });
    return { promise, resolve };
};

function environment(options = {}) {
    const state = {
        context: A,
        storage: options.storage || new Map(),
        listeners: new Map(),
        reads: [],
        posts: [],
        closed: [],
        dialogs: [],
        navigation: [],
        results: [],
        confirmed: [],
        resultReads: [],
    };
    const window = {
        addEventListener(name, listener) { state.listeners.set(name, listener); },
        setTimeout,
        clearTimeout,
        sessionStorage: {
            getItem: name => state.storage.get(name),
            setItem: (name, value) => state.storage.set(name, value),
            removeItem: name => state.storage.delete(name),
        },
    };
    const fetch = async (url) => {
        state.reads.push(url);
        assert.equal(url, base + "/client-api/demo/config");
        return options.config ? options.config() : reply(200, { sessionContext: state.context });
    };
    const Flow = moduleLoader({ window, document: { getElementById: () => null }, fetch, AbortController, AbortSignal, URL })(
        fileURLToPath(new URL("../src/application/ManualVerificationFlow.js", import.meta.url)),
    ).default;
    state.flow = new Flow({
        WEBSITE_USERNAME_ID: "html-fixed",
        CLIENT_API_URL: base,
        getSafeExternalUrl(value) {
            try { return /^https?:$/.test(new URL(value).protocol) ? value : null; }
            catch { return null; }
        },
        createDialog() {
            const dialog = {
                closed: false,
                states: [],
                showState(value) { this.states.push(value); },
                navigate(url) { state.navigation.push(String(url)); },
                confirmResult(value) { state.confirmed.push(value); },
                focus() {},
                close() {
                    if (this.closed) return;
                    this.closed = true;
                    this.onDismiss?.();
                },
            };
            state.dialogs.push(dialog);
            return dialog;
        },
        onResult: value => state.results.push(value),
        api: {
            async getAccountVerificationSession(id, context) {
                state.resultReads.push({ id, context });
                return options.result ? options.result(id) : { success: true, status: "verified", sessionId: id, websiteUsernameId: "html-fixed" };
            },
            async closePortalSession(path, id) { state.closed.push([path, id]); },
            async createAccountVerificationSession(context, trackingCode, settings) {
                state.posts.push({ context, trackingCode, settings: settings ? { ...settings } : undefined });
                if (!trackingCode && options.verified === false) {
                    const error = new Error("Verificar cuenta está disponible únicamente para clientes con identidad verificada.");
                    error.definitiveRejection = true;
                    throw error;
                }
                return options.create ? options.create({ context, trackingCode, settings }) : session("new-" + state.posts.length);
            },
        },
    });
    state.open = (settings = {}) => state.flow.openManualVerificationFlow(settings);
    return state;
}

test("el arranque descarta la referencia antigua del HTML sin consultar ni crear sesiones", async () => {
    const state = environment({
        storage: new Map([["perfect-flow-manual:html-fixed", saved("old")]]),
    });
    await state.flow.start();
    assert.equal(state.storage.size, 0);
    assert.deepEqual(state.posts, []);
    assert.deepEqual(state.closed, []);
    assert.deepEqual(state.navigation, []);
    assert.deepEqual(state.dialogs, []);
});

test("la recarga revoca una referencia antigua del cliente activo solamente", async () => {
    const state = environment({
        storage: new Map([[key(A), saved("other")], [key(B), saved("current")]]),
    });
    state.context = B;
    await Promise.all([state.flow.start(), state.flow.start()]);
    assert.deepEqual(state.closed, [["accounts/verification-session", "current"]]);
    assert.deepEqual([...state.storage.keys()], [key(A)]);
    assert.deepEqual(state.posts, []);
    assert.deepEqual(state.navigation, []);
});

test("un diálogo carga la sesión nueva sin reutilizar implícitamente validaciones previas", async () => {
    const state = environment();
    await state.flow.start();
    await state.open();

    assert.deepEqual(state.posts, [{ context: A, trackingCode: null, settings: undefined }]);
    assert.deepEqual(state.navigation, ["http://localhost:4000/account-verification/new-1?mode=demo"]);
    assert.equal(state.dialogs.length, 1);
    assert.equal(state.dialogs[0].states[0].loading, true);
    assert.equal(state.results[0].sessionId, "new-1");
    assert.equal(state.storage.has(key(A)), false);
    assert.deepEqual(state.closed, []);
});

test("un código explícito llega al servicio y cerrar revoca la sesión una sola vez", async () => {
    const state = environment();
    await state.flow.start();
    await state.open({ trackingCode: "  bank-tracking  " });
    state.dialogs[0].close();
    state.dialogs[0].close();

    assert.deepEqual(state.posts, [{ context: A, trackingCode: "bank-tracking", settings: undefined }]);
    assert.equal(state.navigation.length, 1);
    assert.deepEqual(state.closed, [["accounts/verification-session", "new-1"]]);
});

test("abrir, cerrar y volver a abrir para el mismo cliente crea una sesión nueva sin reutilizar la anterior", async () => {
    const state = environment({
        create: ({ trackingCode }) => ({
            ...session(trackingCode ? "track-" + trackingCode : "fresh-" + state.posts.length),
            status: trackingCode ? "verified" : "pending",
            ...(trackingCode ? { trackingCode, readOnly: true } : {}),
        }),
    });
    await state.flow.start();
    await state.open({ trackingCode: "done-123" });
    assert.equal(state.results[0].trackingCode, "done-123");
    assert.equal(state.results[0].status, "verified");
    state.dialogs[0].close();

    await state.open();
    assert.equal(state.posts.length, 2);
    assert.deepEqual(state.posts[1], { context: A, trackingCode: null, settings: undefined });
    assert.equal(state.results[1].sessionId, "fresh-2");
    assert.equal(state.results[1].trackingCode, undefined);
    assert.equal(state.results[1].status, "pending");
    state.dialogs[1].close();

    await state.open({ trackingCode: "pending-456" });
    assert.equal(state.posts.length, 3);
    assert.deepEqual(state.posts[2], { context: A, trackingCode: "pending-456", settings: undefined });
    assert.equal(state.results[2].sessionId, "track-pending-456");
    assert.deepEqual(state.closed, [
        ["accounts/verification-session", "track-done-123"],
        ["accounts/verification-session", "fresh-2"],
    ]);
});

test("un rechazo definitivo 4xx libera el bloqueo y permite abrir una nueva sesión después", async () => {
    let attempts = 0;
    const state = environment({
        create: async () => {
            attempts += 1;
            if (attempts === 1) {
                const err = new Error("Permiso denegado");
                err.definitiveRejection = true;
                throw err;
            }
            return session("recovered-2");
        },
    });
    await state.flow.start();
    await state.open();
    assert.match(state.dialogs[0].states.at(-1).message, /Permiso denegado/);
    state.dialogs[0].close();

    await state.open();
    assert.equal(state.posts.length, 2);
    assert.equal(state.navigation.at(-1), "http://localhost:4000/account-verification/recovered-2?mode=demo");
});

test("dos clics simultáneos producen una sola creación", async () => {
    const request = defer();
    const state = environment({ create: () => request.promise });
    await state.flow.start();
    const first = state.open();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.flow.busy, true);
    assert.equal(state.dialogs.length, 1);
    assert.equal(state.dialogs[0].states[0].loading, true);
    assert.deepEqual(state.navigation, []);
    const second = state.open();
    request.resolve(session("new"));
    await Promise.all([first, second]);

    assert.equal(state.posts.length, 1);
    assert.equal(state.dialogs.length, 1);
    assert.equal(state.navigation.length, 1);
});

test("si se abandona la acción, la respuesta tardía del mismo cliente se revoca", async () => {
    const request = defer();
    const state = environment({ create: () => request.promise });
    await state.flow.start();
    const opening = state.open();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.posts.length, 1);
    state.dialogs[0].close();
    request.resolve(session("late"));
    await opening;

    assert.deepEqual(state.navigation, []);
    assert.deepEqual(state.closed, [["accounts/verification-session", "late"]]);
    assert.deepEqual(state.results, []);
});

test("cambiar el cliente durante el POST impide entregar o revocar con el contexto cruzado", async () => {
    const request = defer();
    const state = environment({ create: () => request.promise });
    await state.flow.start();
    const opening = state.open();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.posts.length, 1);
    state.context = B;
    await state.flow.refreshContext();
    request.resolve(session("previous-customer"));
    await opening;

    assert.deepEqual(state.navigation, []);
    assert.deepEqual(state.closed, []);
    assert.deepEqual(state.results, []);
});

test("un cliente sin contexto confirmado no puede crear ni reabrir una sesión", async () => {
    const state = environment({
        storage: new Map([[key(A), saved("current")]]),
        config: () => reply(503, {}),
    });
    await state.flow.start();
    await state.open();

    assert.deepEqual(state.posts, []);
    assert.deepEqual(state.closed, []);
    assert.deepEqual(state.navigation, []);
});

test("una respuesta sin destino seguro mantiene al cliente en el cajero", async () => {
    const state = environment({
        create: () => ({ ...session("unsafe"), verificationUrl: "javascript:void(0)" }),
    });
    await state.flow.start();
    await state.open();

    assert.equal(state.posts.length, 1);
    assert.deepEqual(state.navigation, []);
    assert.match(state.dialogs[0].states.at(-1).message, /dirección válida/);
});

test("un error de transporte evita repetir el POST antes de recargar", async () => {
    const state = environment({ create: async () => { throw new Error("Sin respuesta"); } });
    await state.flow.start();
    await state.open();
    state.dialogs[0].close();
    await state.open();

    assert.equal(state.posts.length, 1);
    assert.deepEqual(state.navigation, []);
    assert.match(state.dialogs[1].states.at(-1).message, /sin confirmar/);

    const reloaded = environment({ storage: state.storage });
    await reloaded.flow.start();
    assert.deepEqual(reloaded.posts, []);
    await reloaded.open();
    assert.equal(reloaded.posts.length, 1);
    assert.equal(reloaded.navigation.length, 1);
});

test("KYC no verificado impide una nueva verificación sin impedir la consulta explícita existente", async () => {
    const state = environment({ verified: false });
    await state.flow.start();
    await state.open();
    assert.equal(state.posts.length, 1);
    assert.equal(state.navigation.length, 0);
    assert.match(state.dialogs[0].states.at(-1).message, /identidad verificada/);
    state.dialogs[0].close();
    await state.open({ trackingCode: "existing" });
    assert.equal(state.posts.length, 2);
    assert.equal(state.posts[1].trackingCode, "existing");
});
test("el aviso del portal requiere GET auténtico antes de confirmar y cerrar", async () => {
    const state = environment();
    await state.flow.start();
    await state.open();
    assert.equal(state.resultReads.length, 0);
    await state.dialogs[0].onResult();
    await state.dialogs[0].onResult();
    assert.equal(state.resultReads.length, 1);
    assert.equal(state.confirmed.length, 1);
    assert.equal(state.confirmed[0].title, "Datos enviados correctamente");
    assert.equal(state.results.at(-1).status, "verified");
    assert.equal(state.closed.length, 0);
    state.dialogs[0].close();
    assert.deepEqual(state.closed, [["accounts/verification-session", "new-1"]]);
});
test("un resultado rechazado no activa el cierre automático", async () => {
    const state = environment({ result: id => ({ success: true, sessionId: id, status: "rejected", websiteUsernameId: "html-fixed" }) });
    await state.flow.start();
    await state.open();
    await state.dialogs[0].onResult();
    assert.equal(state.confirmed.length, 0);
    assert.equal(state.closed.length, 0);
});
