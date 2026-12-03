/** Ejecuta los manejadores reales con fetch y reloj controlados; no sustituye un navegador. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moduleLoader } from "./helpers/module-loader.js";
import { fileURLToPath } from "node:url";
function setup(name, fetch) {
    const timers = new Map();
    let id = 0;
    const context = {
        CLIENT_API_URL: "http://localhost:3000",
        fetch,
        AbortController,
        window: {
            setTimeout(fn, ms) {
                timers.set(++id, {
                    fn,
                    ms,
                });
                return id;
            },
            clearTimeout(key) {
                timers.delete(key);
            },
        },
    };
    const Api = moduleLoader(context)(
        fileURLToPath(new URL("../src/application/DemoApi.js", import.meta.url)),
    ).default;
    context.call = new Api(context)[name];
    return {
        call: context.call,
        timers,
    };
}
for (const body of [{}, [], null, "invalid"]) {
    test(`KYC no acepta un contrato vacío o inválido: ${JSON.stringify(body)}`, async () => {
        const state = setup("getDemoKycStatus", async () => ({
            ok: true,
            json: async () => body,
        }));
        await assert.rejects(state.call());
        assert.equal(state.timers.size, 0);
    });
}
test("KYC cancela una consulta sin respuesta a los 12 segundos", async () => {
    const state = setup(
        "getDemoKycStatus",
        (url, { signal }) =>
            new Promise((resolve, reject) => {
                signal.addEventListener("abort", () =>
                    reject(new DOMException("timeout", "AbortError")),
                );
            }),
    );
    const promise = state.call();
    const timer = Array.from(state.timers.values())[0];
    assert.equal(timer.ms, 12000);
    timer.fn();
    await assert.rejects(promise, {
        name: "AbortError",
    });
    assert.equal(state.timers.size, 0);
});
test("KYC conserva el rechazo real del servidor y libera el reloj", async () => {
    const state = setup("getDemoKycStatus", async () => ({
        ok: false,
        json: async () => ({
            success: false,
            message: "No autorizado",
        }),
    }));
    await assert.rejects(state.call(), /No autorizado/);
    assert.equal(state.timers.size, 0);
});
for (const mode of ["network", "invalid-json", "timeout"]) {
    test(`depósito ${mode}: una solicitud, estado incierto y limpieza de temporizador`, async () => {
        let count = 0;
        const state = setup("simulateDeposit", async (url, { signal }) => {
            count++;
            if (mode === "network") throw new TypeError("offline");
            if (mode === "invalid-json")
                return {
                    ok: true,
                    headers: new Headers(),
                    json: async () => {
                        throw new SyntaxError("invalid");
                    },
                };
            return new Promise((resolve, reject) =>
                signal.addEventListener("abort", () =>
                    reject(new DOMException("timeout", "AbortError")),
                ),
            );
        });
        const promise = state.call({
            amount: 1,
            confirmedData: false,
        });
        if (mode === "timeout") {
            const timer = Array.from(state.timers.values())[0];
            assert.equal(timer.ms, 45000);
            timer.fn();
        }
        await assert.rejects(
            promise,
            (error) => error.result?.operationStage === "operation_uncertain",
        );
        assert.equal(count, 1);
        assert.equal(state.timers.size, 0);
    });
}
test("el error del backend conserva referencia y cuerpo para conciliación", async () => {
    const body = {
        success: false,
        code: "DEPOSIT_RECONCILIATION_REQUIRED",
        operationStage: "deposit_uncertain",
        providerResponse: {
            reference: "deposit-1",
        },
    };
    const state = setup("simulateDeposit", async () => ({
        ok: false,
        status: 502,
        json: async () => body,
    }));
    await assert.rejects(
        state.call({
            amount: 1,
            confirmedData: false,
        }),
        (error) => error.result === body,
    );
    assert.equal(state.timers.size, 0);
});
