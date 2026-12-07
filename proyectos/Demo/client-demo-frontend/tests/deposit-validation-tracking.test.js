import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { moduleLoader } from "./helpers/module-loader.js";
import { fileURLToPath } from "node:url";

function setup(responses, clock) {
    const jobs = [];
    const shown = [];
    const messages = [];
    const calls = [];
    let timerSequence = 0;
    const window = {
        setTimeout: (fn) => {
            fn.timerId = ++timerSequence;
            jobs.push(fn);
            return fn.timerId;
        },
        clearTimeout: (id) => {
            const index = jobs.findIndex((fn) => fn.timerId === id);
            if (index >= 0) jobs.splice(index, 1);
        },
    };
    const context = {
        window,
        Date: clock ? class extends Date {
            static now() { return clock.now; }
        } : Date,
        AbortController,
        document: { getElementById: () => null },
        CLIENT_API_URL: "http://localhost:3000",
        renderDepositActivity: (result) => shown.push(result),
        setOperationText: (...args) => messages.push(args),
        fetch: async (url, options) => {
            calls.push({ url, options });
            const next = responses.shift();
            if (next instanceof Error) throw next;
            return {
                ok: next.ok ?? true,
                status: next.httpStatus ?? 200,
                json: async () => next.body,
            };
        },
    };
    const Flow = moduleLoader(context)(
        fileURLToPath(new URL("../src/application/DepositFlow.js", import.meta.url)),
    ).default;
    const flow = new Flow(context);
    flow.renderDepositActivity = context.renderDepositActivity;
    context.begin = flow.watchDepositValidation;
    return { flow, begin: context.begin, jobs, shown, messages, calls };
}

test("pending se actualiza a verified con la misma referencia por GET", async () => {
    const state = setup([
        { body: { status: "verified", message: "Verificada", canWithdraw: true } },
    ]);
    state.begin({
        status: "pending",
        trackingCode: "ABC-1",
        providerResponse: { reference: "deposito-1" },
        deposit: { status: "recorded" },
    });
    await state.jobs.shift()();
    assert.equal(state.shown.at(-1).status, "verified");
    assert.equal(state.shown.at(-1).providerResponse.reference, "deposito-1");
    assert.match(state.calls[0].url, /accounts\/validation\/ABC-1/);
    assert.equal(state.calls[0].options.cache, "no-store");
    assert.equal(state.calls.length, 1);
});

test("un error de red conserva seguimiento y reintenta con GET", async () => {
    const state = setup([new Error("sin red"), { body: { status: "verified" } }]);
    state.begin({ status: "pending", trackingCode: "ABC-2" });
    await state.jobs.shift()();
    assert.equal(state.jobs.length, 1);
    await state.jobs.shift()();
    assert.equal(state.shown.at(-1).status, "verified");
    assert.equal(state.calls.length, 2);
});

test("sin trackingCode no inventa consulta ni reenvía validación", () => {
    const state = setup([]);
    state.begin({ status: "pending", providerResponse: { reference: "deposito-3" } });
    assert.equal(state.calls.length, 0);
    assert.equal(state.jobs.length, 0);
    assert.match(state.messages.at(-1)[1], /trackingCode/);
});

test("un rechazo definitivo se ve en el aviso del cajero y detiene el seguimiento", async () => {
    const state = setup([{ ok: false, httpStatus: 403, body: { message: "Acceso denegado." } }]);
    state.begin({ status: "pending", trackingCode: "FIN-1" });
    await state.jobs.shift()();
    const [id, message] = state.messages.at(-1);
    assert.equal(id, "operationNotice");
    assert.match(message, /Acceso denegado/);
    assert.doesNotMatch(message, /reintentar|nuevamente/);
    assert.equal(state.jobs.length, 0);
});

test("a los cinco minutos consulta el vencimiento sin reenviar el depósito", async () => {
    const clock = { now: Date.parse("2026-11-20T16:00:00Z") };
    const state = setup([{ body: {
        status: "error", errorCode: "BANK_VALIDATION_TIMEOUT_5M", errorCategory: "time_out",
        billable: false, retryAllowed: true, message: "La verificación venció.",
    } }], clock);
    state.begin({ status: "pending", trackingCode: "BANK-5", validationStartedAt: new Date(clock.now).toISOString() });
    clock.now += 5 * 60_000;
    await state.jobs.shift()();
    assert.equal(state.calls.length, 1);
    assert.match(state.calls[0].url, /accounts\/validation\/BANK-5/);
    assert.equal(state.calls[0].options.method, undefined);
    assert.equal(state.shown.at(-1).validation.errorCategory, "time_out");
    assert.equal(state.shown.at(-1).validation.billable, false);
    assert.equal(state.jobs.length, 0);
});

test("Ambos depósitos registrados confirman el recibo incluso con validación bancaria pendiente o fallida", async () => {
    for (const confirmedData of [true, false]) {
        const state = setup([]);
        let closed = 0;
        state.flow.progressPopup = { closeSlow: () => closed++ };
        state.flow.progressParts = {
            progress: { setBusy() {}, element: {} }, recorded: { hidden: true }, detail: {}, verify: {}, withdraw: {}, retry: {}
        };
        const result = {
            deposit: { status: "recorded", confirmedData },
            validation: { status: confirmedData ? "verified" : "error", message: "Resultado informado" },
        };
        state.flow.showProgressResult(result, !confirmedData);
        assert.equal(state.flow.progressParts.recorded.hidden, false);
        assert.equal(state.jobs.length, 1);
        state.flow.showProgressResult(result, !confirmedData);
        assert.equal(state.jobs.length, 1);
        await state.jobs.shift()();
        assert.equal(closed, 1);
    }
});
test("el depósito en revisión puede aportar evidencia en retiro sin volver a consultar al banco", () => {
    const state = setup([]);
    let withdrawalStarts = 0;
    state.flow.onWithdrawal = () => withdrawalStarts++;
    state.flow.progressPopup = { closeSlow() {} };
    state.flow.progressParts = {
        progress: { setBusy() {}, element: {} }, recorded: { hidden: true }, detail: {}, verify: {}, withdraw: {}, retry: {}
    };
    const review = {
        deposit: { status: "recorded", confirmedData: true },
        operationStage: "validation_review",
        validation: { success: true, status: "review", canWithdraw: false, code: "ACCOUNT_IDENTITY_REVIEW", message: "Requiere revisión." }
    };
    state.flow.showProgressResult(review);
    state.flow.watchDepositValidation(review);
    assert.equal(state.flow.progressParts.recorded.hidden, false);
    assert.equal(state.flow.progressParts.withdraw.hidden, false);
    assert.equal(state.flow.progressParts.withdraw.textContent, "Continuar a revisión del retiro");
    assert.equal(state.flow.progressParts.retry.hidden, true);
    assert.match(state.flow.progressParts.detail.textContent, /Cuenta en revisi[oó]n/);
    assert.equal(withdrawalStarts, 0);
    assert.equal(state.calls.length, 0);
    for (const failed of [
        { ...review, validation: { ...review.validation, reconciliationRequired: true } },
        { ...review, operationStage: "validation_error" },
        { ...review, validation: { ...review.validation, status: "rejected" } },
        { ...review, validation: { ...review.validation, success: false } },
        { ...review, validation: { ...review.validation, canWithdraw: true } },
        { ...review, validation: { ...review.validation, simulation: true } },
        { ...review, validation: { ...review.validation, code: "DEMO_BANK_VALIDATION", bankEvidenceConfirmed: false } }
    ]) {
        state.flow.showProgressResult(failed);
        assert.equal(state.flow.progressParts.withdraw.hidden, true);
    }
    state.flow.showProgressResult(review, true);
    assert.equal(state.flow.progressParts.withdraw.hidden, true);
    state.flow.showProgressResult({ ...review, operationStage: "validation_responded", validation: { success: true, status: "verified", canWithdraw: true } });
    assert.equal(state.flow.progressParts.withdraw.hidden, false);
    assert.equal(state.flow.progressParts.withdraw.textContent, "Continuar al retiro");
    assert.equal(withdrawalStarts, 0);
    assert.equal(state.calls.length, 0);
});

test("Un depósito sin recibo confirmado no muestra éxito ni programa cierre", () => {
    const state = setup([]);
    state.flow.progressParts = { progress: { setBusy() {}, update() {} }, recorded: { hidden: true }, detail: {} };
    state.flow.progressPopup = { overlay: { isConnected: true }, closeSlow: () => assert.fail("cierre sin recibo") };
    state.flow.showProgressResult({ success: false, code: "DEPOSIT_RECONCILIATION_REQUIRED" }, true);
    assert.equal(state.flow.progressParts.recorded.hidden, true);
    assert.equal(state.jobs.length, 0);
});
