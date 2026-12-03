import test from "node:test";
import assert from "node:assert/strict";
import KycFlow from "../src/application/KycFlow.js";

function setup(api) {
    const nodes = new Map();
    function node() {
        return {
            disabled: false,
            open: false,
            textContent: "",
            focus() {},
            showModal() { this.open = true; },
            close() { this.open = false; },
        };
    }
    globalThis.document = {
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, node());
            return nodes.get(id);
        },
    };
    const flow = new KycFlow(undefined, api);
    flow.getIdentity = () => identity;
    const progress = [];
    flow.progress = {
        update(step) { progress.push(step); },
        reset() {},
        setBusy() {},
    };
    flow.wait = async () => {};
    return { flow, progress };
}

const identity = {
    nombres: "ELENA",
    apellidoPaterno: "PRUEBA",
    apellidoMaterno: "",
    fechaNacimiento: "1991-08-01",
    rfc: "",
};

test("La identidad ya confirmada no vuelve a iniciar una simulación", async () => {
    const { flow, progress } = setup({
        getDemoKycStatus: async () => ({ alreadyVerified: true }),
        completeKycSimulation: () => assert.fail("La identidad ya estaba verificada"),
    });
    await flow.openKyc();
    assert.equal(flow.summary.textContent, "Verificada");
    assert.equal(flow.dialog.open, true);
    assert.deepEqual(progress, []);
});

test("El último paso espera la confirmación del backend y evita un segundo envío", async () => {
    let confirm;
    let requested;
    const requestStarted = new Promise((resolve) => { requested = resolve; });
    let count = 0;
    const { flow, progress } = setup({
        getDemoKycStatus: async () => ({ alreadyVerified: false, simulationEnabled: true }),
        completeKycSimulation: (signal, receivedIdentity) => {
            assert.equal(signal.aborted, false);
            assert.deepEqual(receivedIdentity, identity);
            count++;
            requested();
            return new Promise((resolve) => { confirm = resolve; });
        },
    });
    const opening = flow.openKyc();
    await requestStarted;
    await flow.openKyc();
    assert.equal(count, 1);
    assert.deepEqual(progress, [0, 1, 2, 3]);
    assert.equal(flow.summary.textContent, "Pendiente");

    confirm({ status: "verified" });
    await opening;
    assert.deepEqual(progress, [0, 1, 2, 3, 5]);
    assert.equal(flow.summary.textContent, "Verificada");
    assert.equal(flow.check.hidden, false);
});

test("Cancelar durante una revisión de INE detiene el flujo antes del envío", async () => {
    const { flow, progress } = setup({
        getDemoKycStatus: async () => ({ alreadyVerified: false, simulationEnabled: true }),
        completeKycSimulation: () => assert.fail("La solicitud fue cancelada"),
    });
    let started;
    const reviewing = new Promise((resolve) => { started = resolve; });
    flow.wait = (signal) => {
        started();
        return new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    };
    const opening = flow.openKyc();
    await reviewing;
    flow.cancel();
    await opening;
    assert.deepEqual(progress, [0]);
    assert.equal(flow.dialog.open, false);
});

test("Un rechazo mantiene la identidad pendiente y muestra el motivo", async () => {
    const { flow, progress } = setup({
        getDemoKycStatus: async () => ({ alreadyVerified: false, simulationEnabled: true }),
        completeKycSimulation: async () => { throw new Error("No se pudo confirmar este escenario."); },
    });
    await flow.openKyc();
    assert.equal(progress.includes(5), false);
    assert.equal(flow.summary.textContent, "Pendiente");
    assert.equal(flow.notice.textContent, "No se pudo confirmar este escenario.");
    assert.equal(flow.isBusy, false);
});

test("KYC pendiente sin captura dirige al laboratorio y no abre la simulación", async () => {
    const { flow, progress } = setup({
        getDemoKycStatus: async () => ({ alreadyVerified: false, simulationEnabled: true }),
        completeKycSimulation: () => assert.fail("No se capturaron datos de identidad"),
    });
    flow.getIdentity = () => ({ nombres: "ELENA" });
    let redirected = false;
    flow.openIdentityLab = () => { redirected = true; };
    await flow.openKyc();
    assert.equal(redirected, true);
    assert.equal(flow.dialog.open, false);
    assert.equal(flow.button.disabled, false);
    assert.deepEqual(progress, []);
});
